import {MqttClient} from "./mqtt.ts";
/** 引き合わせに使う公開の中継役。複数へ同じ内容を送り、どれか1つがつながればよい。 */
const BROKERS=["wss://broker.emqx.io:8084/mqtt","wss://broker.hivemq.com:8884/mqtt","wss://test.mosquitto.org:8081/mqtt"];
const STUN:RTCIceServer[]=[{urls:"stun:stun.l.google.com:19302"},{urls:"stun:stun.cloudflare.com:3478"}];
const encoder=new TextEncoder(),decoder=new TextDecoder();
function toBase64(data:Uint8Array):string{
    let value="";
    for(const byte of data){value+=String.fromCharCode(byte);}
    return btoa(value).replace(/\+/g,"-").replace(/\//g,"_").replace(/=+$/,"");
}
function fromBase64(value:string):Uint8Array<ArrayBuffer>{
    const raw=atob(value.replace(/-/g,"+").replace(/_/g,"/"));
    const out=new Uint8Array(raw.length);
    for(let a=0;a<raw.length;a++){out[a]=raw.charCodeAt(a);}
    return out;
}
export function createRoomKey():string{
    return toBase64(crypto.getRandomValues(new Uint8Array(16)));
}
interface Signal{
    type:"join"|"offer"|"answer"|"full";
    from:string;
    to?:string;
    sdp?:string;
}
/** 鍵を知る相手とだけ読める形で、接続情報をやり取りする。 */
class Signaling{
    private readonly clients:MqttClient[]=[];
    private readonly seen=new Set<string>();
    private readonly id=toBase64(crypto.getRandomValues(new Uint8Array(6)));
    private key!:CryptoKey;
    private topic="";
    get self():string{
        return this.id;
    }
    async open(roomKey:string,onSignal:(signal:Signal)=>void,onReady:()=>void):Promise<void>{
        const raw=fromBase64(roomKey);
        this.key=await crypto.subtle.importKey("raw",raw,"AES-GCM",false,["encrypt","decrypt"]);
        const digest=new Uint8Array(await crypto.subtle.digest("SHA-256",raw));
        this.topic="claudecps1/"+toBase64(digest.subarray(0,18));
        let ready=false;
        for(const url of BROKERS){
            this.clients.push(new MqttClient(url,this.topic,()=>{
                if(!ready){
                    ready=true;
                    onReady();
                }
            },async payload=>{
                //同じ内容が複数の中継役から届くので、1回だけ扱う
                if(this.seen.has(payload)){return;}
                this.seen.add(payload);
                try{
                    const [iv,body]=payload.split(".");
                    const plain=await crypto.subtle.decrypt({name:"AES-GCM",iv:fromBase64(iv)},this.key,fromBase64(body));
                    const signal=JSON.parse(decoder.decode(plain)) as Signal;
                    if(signal.from!==this.id&&(!signal.to||signal.to===this.id)){onSignal(signal);}
                }catch{
                    //鍵が違う、または壊れた内容は読み捨てる
                }
            }));
        }
    }
    async send(signal:Omit<Signal,"from">):Promise<void>{
        const iv=crypto.getRandomValues(new Uint8Array(12));
        const data=encoder.encode(JSON.stringify({...signal,from:this.id}));
        const sealed=new Uint8Array(await crypto.subtle.encrypt({name:"AES-GCM",iv},this.key,data));
        const payload=toBase64(iv)+"."+toBase64(sealed);
        this.seen.add(payload);
        for(const client of this.clients){client.publish(this.topic,payload);}
    }
    close():void{
        for(const client of this.clients){client.close();}
        this.clients.length=0;
    }
}
export interface PeerEvents{
    status(message:string):void;
    connected():void;
    disconnected():void;
    input(data:Uint8Array):void;
    control(data:string|ArrayBuffer):void;
    voice(stream:MediaStream):void;
}
/** 相手との直接接続。操作は落ちてもよい通り道、設定や状態は確実な通り道で送る。音声も同じ接続に乗せる。 */
export class Peer{
    private readonly signaling=new Signaling();
    private connection:RTCPeerConnection|null=null;
    private inputChannel:RTCDataChannel|null=null;
    private controlChannel:RTCDataChannel|null=null;
    private sender:RTCRtpSender|null=null;
    private microphone:MediaStreamTrack|null=null;
    private guest="";
    private joinTimer:ReturnType<typeof setInterval>|undefined;
    private readonly events:PeerEvents;
    private readonly iceServers:RTCIceServer[];
    constructor(events:PeerEvents,extraServers:RTCIceServer[]=[]){
        this.events=events;
        this.iceServers=[...STUN,...extraServers];
    }
    get open():boolean{
        return this.inputChannel?.readyState==="open"&&this.controlChannel?.readyState==="open";
    }
    async host(roomKey:string):Promise<void>{
        await this.signaling.open(roomKey,async signal=>{
            if(signal.type==="join"){
                if(this.guest&&this.guest!==signal.from&&this.open){
                    await this.signaling.send({type:"full",to:signal.from});
                }else if(this.guest!==signal.from){
                    await this.offer(signal.from);
                }else if(this.connection?.localDescription&&!this.connection.remoteDescription){
                    //返事がまだなら、同じ申し出を送り直す
                    await this.signaling.send({type:"offer",to:signal.from,sdp:this.connection.localDescription.sdp});
                }
            }else if(signal.type==="answer"&&signal.from===this.guest&&this.connection?.signalingState==="have-local-offer"){
                this.events.status("相手の返事を受け取りました。つないでいます…");
                await this.connection.setRemoteDescription({type:"answer",sdp:signal.sdp!});
            }
        },()=>this.events.status("URLを相手に送って、開いてもらうのを待っています。"));
    }
    async join(roomKey:string):Promise<void>{
        this.events.status("ホストを呼んでいます…");
        await this.signaling.open(roomKey,async signal=>{
            if(signal.type==="full"){
                this.events.status("この部屋はすでに2人です。");
                clearInterval(this.joinTimer);
            }else if(signal.type==="offer"&&!this.connection){
                clearInterval(this.joinTimer);
                const connection=this.create();
                await connection.setRemoteDescription({type:"offer",sdp:signal.sdp!});
                const transceiver=connection.getTransceivers()[0];
                if(transceiver){
                    transceiver.direction="sendrecv";
                    this.sender=transceiver.sender;
                    await this.sender.replaceTrack(this.microphone);
                }
                await connection.setLocalDescription(await connection.createAnswer());
                await this.gathered(connection);
                await this.signaling.send({type:"answer",to:signal.from,sdp:connection.localDescription!.sdp});
                this.events.status("返事を送りました。つないでいます…");
            }
        },()=>{
            const call=()=>void this.signaling.send({type:"join"});
            call();
            this.joinTimer=setInterval(call,2000);
        });
    }
    private async offer(guest:string):Promise<void>{
        this.connection?.close();
        this.guest=guest;
        this.events.status("相手が来ました。つないでいます…");
        const connection=this.create();
        this.wire(connection.createDataChannel("input",{ordered:false,maxRetransmits:0}));
        this.wire(connection.createDataChannel("control"));
        this.sender=connection.addTransceiver("audio",{direction:"sendrecv"}).sender;
        await this.sender.replaceTrack(this.microphone);
        await connection.setLocalDescription(await connection.createOffer());
        await this.gathered(connection);
        await this.signaling.send({type:"offer",to:guest,sdp:connection.localDescription!.sdp});
    }
    private create():RTCPeerConnection{
        const connection=new RTCPeerConnection({iceServers:this.iceServers});
        this.connection=connection;
        connection.ondatachannel=event=>this.wire(event.channel);
        connection.ontrack=event=>{
            const receiver=event.receiver as RTCRtpReceiver&{jitterBufferTarget?:number};
            if("jitterBufferTarget" in receiver){receiver.jitterBufferTarget=40;}
            this.events.voice(new MediaStream([event.track]));
        };
        connection.onconnectionstatechange=()=>{
            if(connection!==this.connection){return;}
            if(connection.connectionState==="failed"){
                this.events.status("直接つながりませんでした。どちらかの回線がNAT越えに対応していない可能性があります。別の回線(スマートフォンのテザリングなど)を試すか、TURNサーバーを設定してください。");
                this.events.disconnected();
            }else if(connection.connectionState==="closed"||connection.connectionState==="disconnected"){
                this.events.status("接続が途切れました。");
            }
        };
        return connection;
    }
    private wire(channel:RTCDataChannel):void{
        channel.binaryType="arraybuffer";
        if(channel.label==="input"){
            this.inputChannel=channel;
            channel.onmessage=event=>this.events.input(new Uint8Array(event.data));
        }else{
            this.controlChannel=channel;
            channel.onmessage=event=>this.events.control(event.data);
        }
        channel.onopen=()=>{
            if(this.open){
                clearInterval(this.joinTimer);
                this.events.connected();
            }
        };
        channel.onclose=()=>{
            if(channel===this.controlChannel){
                this.guest="";
                this.events.disconnected();
            }
        };
    }
    /** 接続先の候補がそろうまで待つ。やり取りを1往復で済ませるため。 */
    private gathered(connection:RTCPeerConnection):Promise<void>{
        return new Promise(resolve=>{
            const done=()=>{
                if(connection.iceGatheringState==="complete"){resolve();}
            };
            connection.onicegatheringstatechange=done;
            setTimeout(resolve,2500);
            done();
        });
    }
    sendInput(data:Uint8Array):void{
        if(this.inputChannel?.readyState==="open"){this.inputChannel.send(data as BufferSource as ArrayBufferView<ArrayBuffer>);}
    }
    sendControl(data:string|Uint8Array):void{
        if(this.controlChannel?.readyState==="open"){this.controlChannel.send(data as string);}
    }
    get controlBuffered():number{
        return this.controlChannel?.bufferedAmount??0;
    }
    async setMicrophone(track:MediaStreamTrack|null):Promise<void>{
        this.microphone=track;
        if(this.sender){await this.sender.replaceTrack(track);}
    }
    async roundTrip():Promise<number|null>{
        const report=await this.connection?.getStats();
        let value:number|null=null;
        report?.forEach(entry=>{
            if(entry.type==="candidate-pair"&&entry.state==="succeeded"&&entry.currentRoundTripTime!==undefined){value=entry.currentRoundTripTime*1000;}
        });
        return value;
    }
    close():void{
        clearInterval(this.joinTimer);
        this.signaling.close();
        this.connection?.close();
        this.connection=null;
    }
}
