//MAMEと同じ機種を画面なしで動かし、同じ場面の絵が一致するかを調べる。起動にかかる時間の差は、前後の画面を探して吸収する。
//使い方: node tools/mame.ts <mame.exe> <ZIP[;ZIP]> <機種> [--frames 画面数] [--every 間隔] [--play]
//ROMの写しと結果は artifacts/mame に作る(gitには入らない)。
import {execFileSync} from "node:child_process";
import {existsSync,mkdirSync,readFileSync,rmSync,writeFileSync} from "node:fs";
import {fileURLToPath} from "node:url";
import {resolve} from "node:path";
import {Machine} from "../src/core/machine.ts";
import {loadGame} from "../src/core/romset.ts";
import {bytesSource,extract,listZip} from "../src/core/zip.ts";
import {readPng} from "./common.ts";
import {script} from "./script.ts";
const args=process.argv.slice(2),[mame,paths,game]=args;
if(!game){throw new Error("MAME、ZIP、機種の順に指定してください。");}
const option=(name:string,fallback:number)=>{
    const at=args.indexOf(name);
    if(at<0){return fallback;}
    return Number(args[at+1]);
};
const frames=option("--frames",2400),every=option("--every",300),play=args.includes("--play"),SEARCH=30;
const work=resolve("artifacts/mame",game),roms=work+"/roms",home=work+"/home";
rmSync(work,{recursive:true,force:true});
mkdirSync(home,{recursive:true});
const entries=(await Promise.all(paths.split(";").map(path=>listZip(bytesSource(new Uint8Array(readFileSync(path))))))).flat();
//MAMEが求めるファイルを並べる。画像と関係ない部品や鍵が無ければ、代用品を置く
const xml=execFileSync(mame,["-listxml",game],{cwd:home,maxBuffer:1<<28}).toString();
for(const text of xml.split("<machine ").slice(1)){
    const name=/name="([^"]+)"/.exec(text)![1];
    if(name!==game&&name!=="qsound_hle"){continue;}
    mkdirSync(`${roms}/${name}`,{recursive:true});
    for(const [,attributes] of text.matchAll(/<rom ([^>]*)>/g)){
        const value=(key:string)=>new RegExp(`(?:^| )${key}="([^"]*)"`).exec(attributes)?.[1]??"";
        const file=value("name"),size=Number(value("size")),crc=parseInt(value("crc")||"0",16);
        const plain=(text:string)=>text.replace(/[^a-z0-9]/g,"").replace(/(\d)[a-z]$/,"$1");
        const entry=entries.find(item=>item.crc===crc&&item.size===size)??entries.find(item=>value("region")==="gfx"&&item.size>=size&&plain(item.name)===plain(file));
        let data:Uint8Array=new Uint8Array(size);
        if(file.endsWith(".key")){data.fill(0xff);}
        if(entry){data=(await extract(entry)).subarray(0,size);}
        writeFileSync(`${roms}/${name}/${file}`,data);
    }
}
const set=await loadGame(game,entries),environment:Record<string,string>={CPS_EVERY:String(every),CPS_FRAMES:String(frames),CPS_PLAY:String(+play)};
if(set.info.system===2){
    const bytes=Buffer.alloc(set.opcodes.length*2);
    set.opcodes.forEach((value,index)=>bytes.writeUInt16BE(value,index*2));
    environment.CPS_OPCODES=work+"/opcodes.bin";
    writeFileSync(environment.CPS_OPCODES,bytes);
}
execFileSync(mame,[game,"-rompath",roms,"-homepath",home,"-inipath",home,"-cfg_directory",home+"/cfg","-nvram_directory",home+"/nvram","-snapshot_directory",home+"/snap","-video","none","-sound","none","-nothrottle","-norotate","-skip_gameinfo","-autoboot_delay","0","-autoboot_script",fileURLToPath(new URL("mame.lua",import.meta.url))],{cwd:home,env:{...process.env,...environment},stdio:"ignore",windowsHide:true,timeout:120000});
const shots:{frame:number,pixels:Uint32Array,best:number,shift:number}[]=[];
for(let a=every;a<=frames;a+=every){
    const path=[`${home}/snap/frame${String(a).padStart(5,"0")}.png`,`${home}/snap/${game}/frame${String(a).padStart(5,"0")}.png`].find(existsSync);
    if(path){shots.push({frame:a,pixels:readPng(path).pixels,best:Infinity,shift:0});}
}
if(!shots.length){throw new Error("MAMEの画面がありません。");}
/** 色の丸め方の差は無視する。 */
function differs(p:number,q:number):boolean{
    return Math.abs((p&255)-(q&255))>8||Math.abs((p>>>8&255)-(q>>>8&255))>8||Math.abs((p>>>16&255)-(q>>>16&255))>8;
}
const machine=new Machine(set);
for(let a=1;a<=frames+SEARCH;a++){
    const near=shots.filter(shot=>Math.abs(shot.frame-a)<=SEARCH);
    if(play){machine.pads=script(a-1);}
    machine.runFrame(near.length>0);
    for(const shot of near){
        let count=0;
        for(let i=0;i<machine.frame.length&&count<shot.best;i++){
            if(differs(machine.frame[i],shot.pixels[i])){count++;}
        }
        if(count<shot.best||(count===shot.best&&Math.abs(a-shot.frame)<Math.abs(shot.shift))){
            shot.best=count;
            shot.shift=a-shot.frame;
        }
    }
}
console.log(game,shots.map(shot=>`${shot.frame}画面目: 違い${(shot.best*100/machine.frame.length).toFixed(2)}% ずれ${shot.shift}`).join(" / "));
