import {Machine,FRAME_RATE} from "../core/machine.ts";
import type {Settings,SoundWrite} from "../core/machine.ts";
import {createFreshMachine,enableDemoSound} from "../core/demo-sound.ts";
import {gameInfo,identify,loadGame} from "../core/romset.ts";
import type {Candidate,GameInfo,RomSet} from "../core/romset.ts";
import {createSound} from "../core/sound.ts";
import type {SoundSystem} from "../core/sound.ts";
import {WIDTH,HEIGHT} from "../core/video.ts";
import {blobSource,listZip} from "../core/zip.ts";
import type {ZipEntry} from "../core/zip.ts";
import {Peer,createRoomKey} from "../net/peer.ts";
import {RollbackSession} from "../net/rollback.ts";
import {ACTIONS,Input,keyName} from "./input.ts";
import {clearZips,loadSetting,loadZips,saveSetting,saveZip} from "./storage.ts";
/** 動きが変わる直しをしたら増やす。版の違う相手とは遊べない。 */
const CORE_VERSION=2;
function element<T extends HTMLElement>(id:string):T{
    return document.getElementById(id) as T;
}
const romInput=element<HTMLInputElement>("rom"),soloButton=element<HTMLButtonElement>("solo"),hostButton=element<HTMLButtonElement>("host");
const gameSelect=element<HTMLSelectElement>("game"),screen=element<HTMLCanvasElement>("screen");
const micButton=element<HTMLButtonElement>("mic"),delaySelect=element<HTMLSelectElement>("delay");
const speedSelect=element<HTMLSelectElement>("speed");
const statusLine=element("status"),statsLine=element("stats"),voice=element<HTMLAudioElement>("voice");
const context=screen.getContext("2d",{alpha:false,desynchronized:true})!;
let image=new ImageData(WIDTH,HEIGHT);
let pixels=new Uint32Array(image.data.buffer);
const input=new Input();
const roomKey=location.hash.startsWith("#room=")?location.hash.slice(6):"";
/** 名前ごとの、読み込んだZIPの目録。 */
const zips=new Map<string,ZipEntry[]>();
let entries:ZipEntry[]=[];
let ready:Candidate[]=[];
let roms:RomSet|null=null;
let machine:Machine|null=null;
let sound:SoundSystem|null=null;
let session:RollbackSession|null=null;
let peer:Peer|null=null;
let audio:AudioContext|null=null;
let audioNode:AudioWorkletNode|null=null;
let opening:Promise<void>|null=null;
/** 始めてから、ゲームが一度でも音を出したか。 */
let heard=false;
let microphone:MediaStream|null=null;
let running=false;
let player=0;
let deadline=0;
let roundTrip=0;
let resync:{size:number,data:Uint8Array,at:number,delay:number}|null=null;
const PLAYING="プレイ中です。";
/** 放置中のデモが無音の機種を、故障と間違えないように知らせる。 */
const SILENT=PLAYING+"ゲームはまだ音を出していません。コインを入れて始めると鳴ります。";
function status(message:string):void{
    statusLine.textContent=message;
}
function options():Settings{
    return {speed:Number(speedSelect.value),dips:currentDips(gameInfo(gameSelect.value))};
}
/** 選んでいる機種のROMを用意する。 */
async function prepareGame(name:string):Promise<RomSet>{
    if(roms?.info.name!==name){
        status("ROMを組み立てています…");
        roms=null;
        roms=await loadGame(name,entries);
    }
    return roms;
}
/** 音の出口を用意する。途中で失敗したら何も残さず、次に押したとき最初からやり直す。 */
async function openAudio():Promise<void>{
    const created=new AudioContext({sampleRate:48000,latencyHint:"interactive"});
    try{
        await created.audioWorklet.addModule(new URL("./audio-worklet.ts",import.meta.url));
        const node=new AudioWorkletNode(created,"player",{outputChannelCount:[2]});
        node.connect(created.destination);
        audio=created;
        audioNode=node;
        created.onstatechange=wakeAudio;
    }catch{
        void created.close();
        throw new Error("音を準備できませんでした。もう一度押すか、ページを読み込み直してください。");
    }
}
async function startAudio():Promise<void>{
    if(!audio){
        opening??=openAudio().finally(()=>{opening=null;});
        await opening;
    }
    await audio!.resume();
}
/** 着信や画面の切り替えなどで止められた音を、遊んでいる間は鳴らし直す。 */
function wakeAudio():void{
    if(running&&audio&&audio.state!=="running"){void audio.resume().catch(()=>{});}
}
for(const name of ["pointerdown","keydown","focus"]){addEventListener(name,wakeAudio);}
document.addEventListener("visibilitychange",wakeAudio);
/** memoryは、前に遊んだときのゲームの設定。無ければ初めての起動として用意する。 */
function start(value:Settings,memory:Uint8Array|null=null):void{
    if(memory?.length===128){
        machine=new Machine(roms!,value);
        machine.eeprom.data.set(memory);
    }else{
        machine=createFreshMachine(roms!,value);
    }
    sound=createSound(roms!);
    let width=WIDTH,height=HEIGHT;
    const tall=machine.info.rotate%180!==0;
    if(tall){
        width=HEIGHT;
        height=WIDTH;
    }
    screen.width=width;
    screen.height=height;
    document.body.classList.toggle("tall",tall);
    image=new ImageData(width,height);
    pixels=new Uint32Array(image.data.buffer);
    deadline=0;
    heard=false;
    running=true;
    wakeAudio();
}
function playSound(writes:SoundWrite[]):void{
    const samples=sound!.runFrame(writes);
    if(!heard&&samples.some(value=>Math.abs(value)>0.01)){
        heard=true;
        if(statusLine.textContent===SILENT){status(PLAYING);}
    }
    audioNode?.port.postMessage(samples,[samples.buffer]);
}
function present():void{
    const frame=machine!.frame,rotate=machine!.info.rotate;
    if(rotate===0){
        pixels.set(frame);
    }else if(rotate===180){
        pixels.set(frame);
        pixels.reverse();
    }else{
        //縦画面の機種は、横に作られた絵を起こして表示する
        let at=(WIDTH-1)*HEIGHT,right=-HEIGHT,down=1;
        if(rotate===90){
            at=HEIGHT-1;
            right=HEIGHT;
            down=-1;
        }
        for(let y=0;y<HEIGHT;y++){
            for(let x=0;x<WIDTH;x++){pixels[at+x*right+y*down]=frame[y*WIDTH+x];}
        }
    }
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
            const writes=session.tick(pads[0]|pads[1]|pads[2]|pads[3],last);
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
/** 手元のZIP全部から、動かせる機種の一覧を作り直す。 */
async function refresh(prefer=""):Promise<Candidate[]>{
    entries=[...zips.values()].flat();
    const found=await identify(entries),current=prefer||gameSelect.value||loadSetting("game","");
    ready=found.ready.sort((a,b)=>a.title.localeCompare(b.title));
    gameSelect.replaceChildren(...ready.map(game=>new Option(game.title,game.name)));
    if(ready.some(game=>game.name===current)){gameSelect.value=current;}
    gameSelect.disabled=!ready.length;
    soloButton.disabled=!ready.length||!!roomKey;
    hostButton.disabled=!ready.length;
    if(ready.length){showGame();}
    return found.partial;
}
async function addZips(files:File[]):Promise<void>{
    const errors:string[]=[],added:string[]=[];
    status("ZIPを調べています…");
    for(const file of files){
        try{
            const name=file.name.toLowerCase();
            zips.set(name,await listZip(blobSource(file)));
            added.push(name);
        }catch(error){
            errors.push(`${file.name}: ${(error as Error).message}`);
        }
    }
    const before=new Set(ready.map(game=>game.name));
    const partial=await refresh();
    //今入れたZIPで新しく動くようになった機種を選ぶ。ZIPと同じ名前の機種があれば優先する
    const fresh=ready.filter(game=>!before.has(game.name)),names=added.map(name=>name.replace(/\.zip$/,""));
    const chosen=ready.find(game=>names.includes(game.name))??fresh[0];
    if(chosen){
        gameSelect.value=chosen.name;
        showGame();
    }
    for(const name of added){
        const mine=zips.get(name)!;
        const result=await identify(mine);
        if(result.ready.length||fresh.length){continue;}
        const near=result.partial[0];
        if(!near){
            errors.push(`${name}: 対応しているROMが見つかりません。`);
            continue;
        }
        const whole=partial.find(game=>game.name===near.name);
        if(!whole){continue;}
        let hint="";
        if(near.parent){hint=`親の ${near.parent}.zip も一緒に入れてください。`;}
        errors.push(`${near.title} はファイルが${whole.missing.length}個足りません(${whole.missing.slice(0,4).join("、")}${whole.missing.length>4?" など":""})。${hint}`);
    }
    for(const file of files){
        if(zips.has(file.name.toLowerCase())){
            try{
                await saveZip(file.name.toLowerCase(),file);
            }catch{
                errors.push(`${file.name}: ブラウザに覚えられませんでした。次に開くときは選び直してください。`);
            }
        }
    }
    if(errors.length){
        status(errors.join(" / "));
    }else{
        showReady();
    }
}
function showReady():void{
    const odd=ready.find(game=>game.name===gameSelect.value)?.different.length??0;
    let note="";
    if(odd){note=" 中身が一覧と違う画像ファイルがあるので、絵が乱れるかもしれません。";}
    if(roomKey){
        status("ROMを読み込みました。下のボタンで参加してください。機種は相手と同じものが自動で選ばれます。"+note);
    }else{
        status(`${ready.length}機種を動かせます。`+note);
    }
}
if(roomKey){hostButton.textContent="参加する";}
romInput.onchange=async()=>{
    const files=[...romInput.files??[]];
    if(files.length){await addZips(files);}
    romInput.value="";
};
element("forget").onclick=async()=>{
    await clearZips();
    zips.clear();
    await refresh();
    status("覚えたZIPを消しました。");
};
gameSelect.onchange=()=>{
    showGame();
    showReady();
    gameSelect.blur();
};
/** その機種で使うボタンの数。 */
function buttonCount(info:GameInfo):number{
    let most=0;
    const order=[4,5,6,9,10,11];
    for(const [,bits] of Object.values(info.ports)){
        for(const [,owner,key] of bits){
            if(owner===0){most=Math.max(most,order.indexOf(key)+1);}
        }
    }
    if(info.ports.DIAL0||info.ports.PADDLE1){most=6;}
    return most;
}
function savedDips(info:GameInfo):Record<string,number>{
    return loadSetting("dips:"+info.name,{});
}
/** 保存した設定のうち、今の機種表にあるものだけを使う。 */
function currentDips(info:GameInfo):Record<string,number>{
    const saved=savedDips(info),dips:Record<string,number>={};
    for(const [name,value] of Object.entries(saved)){
        if(info.ports[name]?.[2].length){dips[name]=value;}
    }
    for(const [port,[idle,,switches]] of Object.entries(info.ports)){
        for(const [mask,,name,choices] of switches){
            const on=choices.find(([,text])=>text==="入");
            if(name==="デモの音"&&on&&dips[port]===undefined&&(idle&mask)!==on[0]){dips[port]=idle&~mask|on[0];}
        }
    }
    return dips;
}
/** 選んだ機種に合わせて、操作の説明とスイッチの欄を作る。 */
function showGame():void{
    const info=gameInfo(gameSelect.value),count=buttonCount(info);
    saveSetting("game",info.name);
    input.sixButtons=count>3;
    const used=ACTIONS.filter(action=>!/^b\d$/.test(action.id)||Number(action.id[1])<=count);
    let help=used.map(action=>`${action.name}: ${input.keysOf(action).map(keyName).join(" か ")}`).join(" / ");
    if(info.ports.DIAL0||info.ports.PADDLE1){help+="。ボタン5と6で、つまみを回します";}
    element("help").textContent=help+"。ゲームパッドも使えます。";
    const panel=element("dips");
    panel.replaceChildren();
    const dips=currentDips(info);
    for(const [port,[idle,,switches]] of Object.entries(info.ports)){
        for(const [mask,,name,choices] of switches){
            if(name==="未使用"||name==="不明"){continue;}
            const select=document.createElement("select"),label=document.createElement("label");
            select.replaceChildren(...choices.map(([value,text])=>new Option(text,String(value))));
            select.value=String((dips[port]??idle)&mask);
            select.onchange=()=>{
                const saved=savedDips(info);
                saved[port]=(saved[port]??idle)&~mask|Number(select.value);
                saveSetting("dips:"+info.name,saved);
                if(machine&&!session&&machine.info.name===info.name){machine.settings.dips=saved;}
            };
            label.append(name+" ",select);
            panel.append(label);
        }
    }
    let note="設定は次に始めたときから効きます。";
    if(!panel.childElementCount){note="この機種の設定は、遊んでいる間にテスト(F2)を押して、ゲームの画面の中で変えます。";}
    panel.append(note);
}
function showKeys():void{
    element("keys").replaceChildren(...ACTIONS.map(action=>{
        const button=document.createElement("button");
        button.textContent=`${action.name}: ${input.keysOf(action).map(keyName).join(" か ")}`;
        button.onclick=async()=>{
            button.textContent=action.name+": キーを押してください(Escで取り消し)";
            button.blur();
            await input.assign(action);
            showKeys();
            if(ready.length){showGame();}
        };
        return button;
    }));
}
showKeys();
element("resetkeys").onclick=()=>{
    input.resetKeys();
    showKeys();
    if(ready.length){showGame();}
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
    const files=[...event.dataTransfer!.files].filter(file=>/\.zip$/i.test(file.name));
    if(files.length){
        void addZips(files);
    }else{
        status("ZIPファイルを入れてください。");
    }
});
void loadZips().then(async saved=>{
    for(const [name,data] of saved){
        try{
            zips.set(name,await listZip(blobSource(data)));
        }catch{
            //壊れているものは使わない
        }
    }
    if(zips.size&&!ready.length){
        await refresh();
        if(ready.length){showReady();}
    }
}).catch(()=>{});
/** 1人で遊ぶときは、ゲームが覚えた設定や得点を次回へ引き継ぐ。 */
let remembered="";
function rememberMemory():void{
    if(!machine||!running||session||peer){return;}
    const text=[...machine.eeprom.data].map(value=>value.toString(16).padStart(2,"0")).join("");
    if(text!==remembered&&!/^f+$/.test(text)){
        remembered=text;
        saveSetting("memory:"+machine.info.name,text);
    }
}
function savedMemory(name:string):Uint8Array|null{
    remembered=loadSetting("memory:"+name,"");
    const bytes=remembered.match(/../g);
    if(!bytes){return null;}
    return Uint8Array.from(bytes,value=>parseInt(value,16));
}
/** デモの音を入れる前に覚えた設定は、一度だけ直す。その後に利用者が切ったら、そのままにする。 */
function upgradeMemory():void{
    const key="demosound:"+machine!.info.name;
    if(!loadSetting(key,false)){
        enableDemoSound(machine!);
        saveSetting(key,true);
    }
}
setInterval(rememberMemory,3000);
/** ボタンの処理。失敗したら理由を画面に出す。 */
async function attempt(action:()=>Promise<void>):Promise<void>{
    try{
        await action();
    }catch(error){
        status((error as Error).message);
    }
}
soloButton.onclick=()=>attempt(async()=>{
    soloButton.blur();
    await startAudio();
    rememberMemory();
    leave();
    await prepareGame(gameSelect.value);
    start(options(),savedMemory(gameSelect.value));
    upgradeMemory();
    status(SILENT);
});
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
function startNetGame(value:Settings,delay:number):void{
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
    const data=machine!.packState(),delay=session.inputDelay;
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
            peer!.sendControl(JSON.stringify({type:"start",version:CORE_VERSION,game:roms!.info.name,crc:roms!.crc,options:value,delay}));
        },
        disconnected:()=>{
            if(running){status("相手との接続が切れました。1人で続けます。");}
            session=null;
        },
        input:data=>{
            if(data[0]===(channelNumber&255)){session?.receive(data.subarray(1));}
        },
        control:async data=>{
            if(typeof data!=="string"){
                if(!resync){return;}
                resync.data.set(new Uint8Array(data),resync.at);
                resync.at+=data.byteLength;
                if(resync.at>=resync.size){
                    const before=machine!.soundRegisters.slice();
                    machine!.unpackState(resync.data);
                    //鳴っている音の設定も、受け取った状態にそろえる
                    const writes:SoundWrite[]=[];
                    if(machine!.hasQsound){
                        machine!.soundRegisters.forEach((value,latch)=>{
                            if(before[latch]!==value){writes.push({time:0,latch,value});}
                        });
                    }
                    playSound(writes);
                    startSession(resync.delay);
                    resync=null;
                }
                return;
            }
            const message=JSON.parse(data);
            if(message.type==="start"){
                const refuse=(mine:string,theirs:string)=>{
                    peer!.sendControl(JSON.stringify({type:"reject",reason:theirs}));
                    status(mine);
                };
                if(message.version!==CORE_VERSION){
                    refuse("相手とページの版が違います。両方ともページを読み込み直してください。","相手とページの版が違います。両方ともページを読み込み直してください。");
                    return;
                }
                const game=ready.find(item=>item.name===message.game);
                if(!game){
                    let title=String(message.game);
                    try{
                        title=gameInfo(title).title;
                    }catch{
                        //知らない名前はそのまま出す
                    }
                    refuse(`相手が選んだ ${title} のROMがありません。${message.game}.zip を入れてから、もう一度参加してください。`,"相手がこの機種のROMを持っていません。");
                    return;
                }
                try{
                    await prepareGame(game.name);
                }catch(error){
                    refuse((error as Error).message,"相手の側でROMを読み込めませんでした。");
                    return;
                }
                gameSelect.value=game.name;
                showGame();
                if(message.crc!==roms!.crc){
                    refuse("相手とROMの中身が違います。同じZIPを使ってください。","相手とROMの中身が違います。同じZIPを使ってください。");
                    return;
                }
                peer!.sendControl(JSON.stringify({type:"ready",options:message.options,delay:message.delay}));
                startNetGame(message.options,message.delay);
            }else if(message.type==="ready"){
                startNetGame(message.options,message.delay);
            }else if(message.type==="reject"){
                status(String(message.reason));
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
hostButton.onclick=()=>attempt(async()=>{
    hostButton.blur();
    await startAudio();
    rememberMemory();
    leave();
    if(roomKey){
        connect(roomKey,false);
        return;
    }
    await prepareGame(gameSelect.value);
    const key=createRoomKey();
    const url=`${location.origin}${location.pathname}#room=${key}`;
    element<HTMLInputElement>("share").value=url;
    element<HTMLAnchorElement>("line").href="https://line.me/R/share?text="+encodeURIComponent("一緒に遊ぼう "+url);
    element("invite").hidden=false;
    connect(key,true);
    if(location.hostname==="localhost"){status("このURLはこのPCの中でだけ開けます。離れた相手と遊ぶには、ページを公開してください。");}
});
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
Object.assign(window,{claudeCps:{
    frames:()=>machine?.frames??0,
    checksum:()=>machine?.checksum()??0,
    stats:()=>session?.stats??null,
    ready:()=>ready.map(game=>game.name),
    add:(name:string,data:Uint8Array<ArrayBuffer>)=>addZips([new File([data],name)])
}});
