const encoder=new TextEncoder(),decoder=new TextDecoder();
function packet(type:number,body:number[]):Uint8Array{
    const header=[type];
    let length=body.length;
    do{
        let byte=length&127;
        length>>=7;
        if(length){byte|=128;}
        header.push(byte);
    }while(length);
    return Uint8Array.from([...header,...body]);
}
function text(value:string):number[]{
    const bytes=encoder.encode(value);
    return [bytes.length>>8,bytes.length&255,...bytes];
}
/** 引き合わせに必要な分だけのMQTT 3.1.1(WebSocket、QoS0)。 */
export class MqttClient{
    private readonly socket:WebSocket;
    private buffer=new Uint8Array(0);
    private ping:ReturnType<typeof setInterval>|undefined;
    constructor(url:string,topic:string,onReady:()=>void,onMessage:(payload:string)=>void){
        this.socket=new WebSocket(url,"mqtt");
        this.socket.binaryType="arraybuffer";
        this.socket.onopen=()=>{
            const id="cc"+Math.random().toString(36).slice(2,12);
            this.socket.send(packet(0x10,[...text("MQTT"),4,2,0,60,...text(id)]) as BufferSource);
        };
        this.socket.onmessage=event=>{
            const data=new Uint8Array(event.data as ArrayBuffer);
            const joined=new Uint8Array(this.buffer.length+data.length);
            joined.set(this.buffer);
            joined.set(data,this.buffer.length);
            this.buffer=joined;
            for(;;){
                let length=0,shift=0,at=1;
                for(;;){
                    if(at>=this.buffer.length){return;}
                    const byte=this.buffer[at++];
                    length|=(byte&127)<<shift;
                    shift+=7;
                    if(!(byte&128)){break;}
                }
                if(this.buffer.length<at+length){return;}
                const type=this.buffer[0]>>4,body=this.buffer.slice(at,at+length);
                this.buffer=this.buffer.slice(at+length);
                if(type===2){
                    this.socket.send(packet(0x82,[0,1,...text(topic),0]) as BufferSource);
                }else if(type===9){
                    this.ping=setInterval(()=>this.socket.send(packet(0xc0,[]) as BufferSource),30000);
                    onReady();
                }else if(type===3){
                    const skip=2+(body[0]<<8|body[1]);
                    onMessage(decoder.decode(body.subarray(skip)));
                }
            }
        };
        this.socket.onclose=()=>clearInterval(this.ping);
    }
    publish(topic:string,payload:string):void{
        if(this.socket.readyState===WebSocket.OPEN){this.socket.send(packet(0x30,[...text(topic),...encoder.encode(payload)]) as BufferSource);}
    }
    close():void{
        clearInterval(this.ping);
        this.socket.close();
    }
}
