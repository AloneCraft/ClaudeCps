import {Machine,FRAME_RATE,defaultSettings,packState,unpackState} from "../core/machine.ts";
import type {Settings,SoundWrite} from "../core/machine.ts";
import {loadFinalFight} from "../core/romset.ts";
import type {RomSet} from "../core/romset.ts";
import {SoundSystem} from "../core/sound.ts";
import {applyPatches,PATCH_VERSION} from "../core/patch.ts";
import {WIDTH,HEIGHT} from "../core/video.ts";
import {Peer,createRoomKey} from "../net/peer.ts";
import {RollbackSession} from "../net/rollback.ts";
import {Input} from "./input.ts";
import {loadRom,saveRom} from "./storage.ts";
interface GameOptions{
    enemies:boolean;
    freePlay:boolean;
    speed:number;
}
function element<T extends HTMLElement>(id:string):T{
    return document.getElementById(id) as T;
}
const romInput=element<HTMLInputElement>("rom"),soloButton=element<HTMLButtonElement>("solo"),hostButton=element<HTMLButtonElement>("host");
const micButton=element<HTMLButtonElement>("mic"),delaySelect=element<HTMLSelectElement>("delay");
const enemiesBox=element<HTMLInputElement>("enemies"),freeBox=element<HTMLInputElement>("freeplay"),speedSelect=element<HTMLSelectElement>("speed");
const statusLine=element("status"),statsLine=element("stats"),voice=element<HTMLAudioElement>("voice");
const context=element<HTMLCanvasElement>("screen").getContext("2d",{alpha:false,desynchronized:true})!;
const image=new ImageData(WIDTH,HEIGHT);
const pixels=new Uint32Array(image.data.buffer);
const input=new Input();
const roomKey=location.hash.startsWith("#room=")?location.hash.slice(6):"";
let roms:RomSet|null=null;
let machine:Machine|null=null;
let sound:SoundSystem|null=null;
let session:RollbackSession|null=null;
let peer:Peer|null=null;
let audio:AudioContext|null=null;
let audioNode:AudioWorkletNode|null=null;
let microphone:MediaStream|null=null;
let running=false;
let player=0;
let deadline=0;
let roundTrip=0;
let resync:{size:number,data:Uint8Array,at:number,delay:number}|null=null;
function status(message:string):void{
    statusLine.textContent=message;
}
function options():GameOptions{
    return {enemies:enemiesBox.checked,freePlay:freeBox.checked,speed:Number(speedSelect.value)};
}
function createMachine(value:GameOptions):Machine{
    const settings:Settings=defaultSettings();
    settings.speed=value.speed;
    if(value.freePlay){settings.dips[2]&=~0x04;}
    const created=new Machine(roms!,settings);
    if(value.enemies){applyPatches(created);}
    return created;
}
async function startAudio():Promise<void>{
    if(!audio){
        audio=new AudioContext({sampleRate:48000,latencyHint:"interactive"});
        await audio.audioWorklet.addModule(new URL("./audio-worklet.ts",import.meta.url));
        audioNode=new AudioWorkletNode(audio,"player",{outputChannelCount:[2]});
        audioNode.connect(audio.destination);
    }
    await audio.resume();
}
function start(value:GameOptions):void{
    machine=createMachine(value);
    sound=new SoundSystem(roms!);
    deadline=0;
    running=true;
}
function playSound(writes:SoundWrite[]):void{
    const samples=sound!.runFrame(writes);
    audioNode?.port.postMessage(samples,[samples.buffer]);
}
function present():void{
    pixels.set(machine!.frame);
    context.putImageData(image,0,0);
}
/** 時刻の合図のたびに、進めるべき画面数だけ進める。 */
function tick():void{
    if(!running||!machine){return;}
    const now=performance.now(),step=1000/FRAME_RATE;
    if(!deadline||now-deadline>step*6){deadline=now;}
    let drawn=false;
    while(now>=deadline){
        deadline+=step;
        const pads=input.read();
        const last=now<deadline;
        if(session){
            const writes=session.tick(pads[0]|pads[1],last);
            if(writes){
                playSound(writes);
                drawn=last;
            }
        }else{
            machine.pads=pads;
            machine.runFrame(last);
            playSound(machine.soundWrites);
            drawn=last;
        }
    }
    if(drawn){present();}
}
new Worker(new URL("./ticker.ts",import.meta.url),{type:"module"}).onmessage=tick;
async function useRom(data:Uint8Array,remember:boolean):Promise<void>{
    try{
        roms=await loadFinalFight(data);
    }catch(error){
        status((error as Error).message);
        return;
    }
    if(remember){await saveRom(data);}
    soloButton.disabled=hostButton.disabled=!!roomKey;
    if(roomKey){
        status("ROMを読み込みました。下のボタンで参加してください。");
        hostButton.disabled=false;
        hostButton.textContent="参加する";
    }else{
        status("ROMを読み込みました。");
    }
}
async function useRomFile(file:File):Promise<void>{
    await useRom(new Uint8Array(await file.arrayBuffer()),true);
}
romInput.onchange=async()=>{
    const file=romInput.files?.[0];
    if(file){await useRomFile(file);}
};
/** ファイルを運んでいるときだけ扱う。文字の移動などは邪魔しない。 */
function draggingFile(event:DragEvent):boolean{
    return event.dataTransfer?.types.includes("Files")??false;
}
//ページのどこへ落としても読み込む。止めないとブラウザがファイルを開いてしまう
addEventListener("dragover",event=>{
    if(!draggingFile(event)){return;}
    event.preventDefault();
    document.body.classList.add("drag");
});
addEventListener("dragleave",event=>{
    if(!event.relatedTarget){document.body.classList.remove("drag");}
});
addEventListener("drop",event=>{
    document.body.classList.remove("drag");
    if(!draggingFile(event)){return;}
    event.preventDefault();
    const file=event.dataTransfer!.files[0];
    if(file){void useRomFile(file);}
});
void loadRom().then(data=>{
    if(data){void useRom(data,false);}
});
soloButton.onclick=async()=>{
    await startAudio();
    leave();
    start(options());
    soloButton.blur();
    status("プレイ中です。");
};
function leave():void{
    peer?.close();
    peer=null;
    session=null;
    running=false;
    element("invite").hidden=true;
}
/** 回線の往復時間から、入力を遅らせる画面数を決める。 */
function chooseDelay():number{
    const chosen=Number(delaySelect.value);
    if(chosen>=0){return chosen;}
    const oneWay=roundTrip/2/(1000/FRAME_RATE);
    return Math.max(1,Math.min(3,Math.round(oneWay*0.5)+1));
}
function startNetGame(value:GameOptions,delay:number):void{
    start(value);
    startSession(delay);
    status(`通信プレイ中です。あなたは${player+1}Pです。`);
}
/** 通信の区切りの番号。状態を合わせ直す前の古い操作を読み捨てる。 */
let channelNumber=0;
function startSession(delay:number):void{
    const tag=++channelNumber&255;
    session=new RollbackSession(machine!,player,delay,data=>{
        const tagged=new Uint8Array(data.length+1);
        tagged[0]=tag;
        tagged.set(data,1);
        peer?.sendInput(tagged);
    });
    session.onDesync=()=>{
        if(player===0){sendState();}
    };
}
let lastResync=0;
/** ずれたときは、ホストの状態を送ってそろえ直す。 */
function sendState():void{
    if(!session||performance.now()-lastResync<5000){return;}
    lastResync=performance.now();
    const data=packState(machine!.saveState()),delay=session.inputDelay;
    peer!.sendControl(JSON.stringify({type:"state",size:data.length,delay}));
    for(let at=0;at<data.length;at+=16000){peer!.sendControl(data.slice(at,at+16000));}
    startSession(delay);
}
const relayFields=["turnurl","turnuser","turnpass"].map(id=>element<HTMLInputElement>(id));
for(const field of relayFields){
    field.value=localStorage.getItem(field.id)??"";
    field.onchange=()=>localStorage.setItem(field.id,field.value.trim());
}
/** 利用者が入れた中継サーバー。空なら使わない。 */
function relayServers():RTCIceServer[]{
    const [url,username,credential]=relayFields.map(field=>field.value.trim());
    if(!/^turns?:/.test(url)){return [];}
    return [{urls:url,username,credential}];
}
function connect(key:string,isHost:boolean):void{
    player=isHost?0:1;
    channelNumber=0;
    peer=new Peer({
        status,
        connected:async()=>{
            running=false;
            status("つながりました。準備しています…");
            if(!isHost){return;}
            await new Promise(resolve=>setTimeout(resolve,500));
            roundTrip=await peer!.roundTrip()??0;
            const delay=chooseDelay(),value=options();
            peer!.sendControl(JSON.stringify({type:"start",crc:roms!.crc,patch:PATCH_VERSION,options:value,delay}));
        },
        disconnected:()=>{
            if(running){status("相手との接続が切れました。1人で続けます。");}
            session=null;
        },
        input:data=>{
            if(data[0]===(channelNumber&255)){session?.receive(data.subarray(1));}
        },
        control:data=>{
            if(typeof data!=="string"){
                if(!resync){return;}
                resync.data.set(new Uint8Array(data),resync.at);
                resync.at+=data.byteLength;
                if(resync.at>=resync.size){
                    machine!.loadState(unpackState(resync.data,machine!.objects.length));
                    startSession(resync.delay);
                    resync=null;
                }
                return;
            }
            const message=JSON.parse(data);
            if(message.type==="start"){
                if(message.crc!==roms!.crc||message.patch!==PATCH_VERSION){
                    peer!.sendControl(JSON.stringify({type:"reject"}));
                    status("相手とROMまたはページの版が違います。同じffight.zipを使い、両方ともページを読み込み直してください。");
                    return;
                }
                peer!.sendControl(JSON.stringify({type:"ready",options:message.options,delay:message.delay}));
                startNetGame(message.options,message.delay);
            }else if(message.type==="ready"){
                startNetGame(message.options,message.delay);
            }else if(message.type==="reject"){
                status("相手とROMまたはページの版が違います。");
            }else if(message.type==="state"){
                resync={size:message.size,data:new Uint8Array(message.size),at:0,delay:message.delay};
                session=null;
            }
        },
        voice:stream=>{
            voice.srcObject=stream;
            void voice.play().catch(()=>{});
        }
    },relayServers());
    if(microphone){void peer.setMicrophone(microphone.getAudioTracks()[0]);}
    if(isHost){
        void peer.host(key);
    }else{
        void peer.join(key);
    }
}
hostButton.onclick=async()=>{
    await startAudio();
    leave();
    hostButton.blur();
    if(roomKey){
        connect(roomKey,false);
        return;
    }
    const key=createRoomKey();
    const url=`${location.origin}${location.pathname}#room=${key}`;
    element<HTMLInputElement>("share").value=url;
    element<HTMLAnchorElement>("line").href="https://line.me/R/share?text="+encodeURIComponent("一緒に遊ぼう "+url);
    element("invite").hidden=false;
    connect(key,true);
    if(location.hostname==="localhost"){status("このURLはこのPCの中でだけ開けます。離れた相手と遊ぶには、ページを公開してください。");}
};
element("copy").onclick=()=>void navigator.clipboard.writeText(element<HTMLInputElement>("share").value);
micButton.onclick=async()=>{
    if(microphone){
        for(const track of microphone.getTracks()){track.stop();}
        microphone=null;
        await peer?.setMicrophone(null);
        micButton.textContent="マイク オフ";
    }else{
        try{
            microphone=await navigator.mediaDevices.getUserMedia({audio:{echoCancellation:true,noiseSuppression:true,autoGainControl:true}});
        }catch{
            status("マイクを使えませんでした。ブラウザの許可を確認してください。");
            return;
        }
        await peer?.setMicrophone(microphone.getAudioTracks()[0]);
        micButton.textContent="マイク オン";
    }
    micButton.blur();
};
setInterval(async()=>{
    if(!session){
        statsLine.textContent="";
        return;
    }
    roundTrip=await peer?.roundTrip()??roundTrip;
    const stats=session?.stats;
    if(stats){statsLine.textContent=`往復 ${roundTrip.toFixed(0)}ms / 入力遅延 ${session!.inputDelay} / 巻き戻し ${stats.rolledBack} / 相手待ち ${stats.stalls} / ずれ ${stats.desyncs}`;}
},1000);
//自動確認用。画面の内容と進み具合だけを返す。
Object.assign(window,{claudeCps1:{
    frames:()=>machine?.frames??0,
    checksum:()=>machine?.checksum()??0,
    stats:()=>session?.stats??null,
    load:(data:Uint8Array)=>useRom(data,false)
}});
