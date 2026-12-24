//音を実行してWAVに書き出し、音量の推移を表示する。
//使い方: node tools/sound.ts <ZIP> <出力.wav> [画面数]
import {writeFileSync} from "node:fs";
import {Machine} from "../src/core/machine.ts";
import {createSound} from "../src/core/sound.ts";
import {loadRoms} from "./common.ts";
import {script} from "./script.ts";
const [rom,output="artifacts/sound.wav",count="3600",game]=process.argv.slice(2);
const roms=await loadRoms(rom,game);
const machine=new Machine(roms),sound=createSound(roms);
const samples:number[]=[];
let peak=0,commands=0;
const start=performance.now();
let soundTime=0;
for(let a=0;a<Number(count);a++){
    if(process.env.PLAY!=="0"){machine.pads=script(a);}
    machine.runFrame(false);
    commands+=machine.soundWrites.filter(write=>machine.hasQsound||(write.latch===0&&write.value!==0xff)).length;
    const before=performance.now();
    for(const value of sound.runFrame(machine.soundWrites)){
        samples.push(value);
        peak=Math.max(peak,Math.abs(value));
    }
    soundTime+=performance.now()-before;
    if((a+1)%300===0){
        console.log(`${a+1}画面 最大振幅 ${peak.toFixed(3)} 指令 ${commands}`);
        peak=0;
        commands=0;
    }
}
console.log(`全体 ${(performance.now()-start).toFixed(0)}ms うち音 ${(soundTime/Number(count)).toFixed(2)}ms/画面`);
const wav=Buffer.alloc(44+samples.length*2);
wav.write("RIFF",0);
wav.writeUInt32LE(36+samples.length*2,4);
wav.write("WAVEfmt ",8);
wav.writeUInt32LE(16,16);
wav.writeUInt16LE(1,20);
wav.writeUInt16LE(2,22);
wav.writeUInt32LE(48000,24);
wav.writeUInt32LE(192000,28);
wav.writeUInt16LE(4,32);
wav.writeUInt16LE(16,34);
wav.write("data",36);
wav.writeUInt32LE(samples.length*2,40);
samples.forEach((value,index)=>wav.writeInt16LE(Math.round(value*32767),44+index*2));
writeFileSync(output,wav);
