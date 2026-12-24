//画面を出さずに実行し、画面写真を書き出す。
//使い方: node tools/run.ts <ZIP[;ZIP]> <保存先> [--game 機種] [--frames 画面数] [--every 間隔] [--play]
import {mkdirSync} from "node:fs";
import {Machine} from "../src/core/machine.ts";
import {loadRoms,writePng} from "./common.ts";
import {script} from "./script.ts";
import {WIDTH,HEIGHT} from "../src/core/video.ts";
const args=process.argv.slice(2);
const option=(name:string,fallback:number)=>{
    const at=args.indexOf(name);
    if(at<0){return fallback;}
    return Number(args[at+1]);
};
const [rom,output="artifacts"]=args;
const frames=option("--frames",1200),every=option("--every",120);
let game="";
if(args.includes("--game")){game=args[args.indexOf("--game")+1];}
const play=args.includes("--play");
mkdirSync(output,{recursive:true});
const machine=new Machine(await loadRoms(rom,game));
const shots:Uint32Array[]=[];
const start=performance.now();
for(let a=0;a<frames;a++){
    if(play){machine.pads=script(a);}
    machine.runFrame((a+1)%every===0);
    if((a+1)%every===0){writePng(`${output}/frame${String(a+1).padStart(5,"0")}.png`,machine.frame);shots.push(machine.frame.slice());}
}
const elapsed=performance.now()-start;
//確認しやすいように、3列に並べた1枚も出す
const rows=Math.ceil(shots.length/3),sheet=new Uint32Array(WIDTH*3*HEIGHT*rows).fill(0xff0000ff);
shots.forEach((shot,index)=>{
    for(let y=0;y<HEIGHT-1;y++){sheet.set(shot.subarray(y*WIDTH,y*WIDTH+WIDTH-1),(Math.floor(index/3)*HEIGHT+y)*WIDTH*3+(index%3)*WIDTH);}
});
writePng(`${output}/sheet.png`,sheet,WIDTH*3,HEIGHT*rows);
console.log(`${machine.info.name} ${frames}画面 ${elapsed.toFixed(0)}ms (${(elapsed/frames).toFixed(2)}ms/画面) PC=${machine.cpu.pc.toString(16)} halted=${machine.cpu.stopped}`);
