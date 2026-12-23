//2つのWAVの、0.5秒ごとの音量と音の高さの分布の似かたを調べる。
//使い方: node tools/compare-sound.ts <自作.wav> <MAME.wav>
import {readFileSync} from "node:fs";
function read(path:string):{rate:number,data:Float32Array}{
    const file=readFileSync(path);
    let at=12,channels=1,rate=48000;
    while(at<file.length){
        const name=file.toString("ascii",at,at+4),length=file.readUInt32LE(at+4);
        if(name==="fmt "){
            channels=file.readUInt16LE(at+10);
            rate=file.readUInt32LE(at+12);
        }
        if(name==="data"){
            const count=Math.floor((Math.min(length||file.length,file.length-at-8))/2/channels);
            const data=new Float32Array(count);
            for(let a=0;a<count;a++){data[a]=file.readInt16LE(at+8+a*2*channels)/32768;}
            return {rate,data};
        }
        at+=8+length;
    }
    throw new Error("WAVにdataがありません。");
}
/** 半音ごと(55Hzから6オクターブ)の強さ。 */
function spectrum(data:Float32Array,start:number,length:number,rate:number):number[]{
    return Array.from({length:72},(_,note)=>{
        const w=2*Math.PI*55*Math.pow(2,note/12)/rate,k=2*Math.cos(w);
        let a=0,b=0;
        for(let i=0;i<length;i++){
            const c=data[start+i]+k*a-b;
            b=a;
            a=c;
        }
        return Math.sqrt(Math.max(0,a*a+b*b-k*a*b))/length;
    });
}
function correlation(a:number[],b:number[]):number{
    const ma=a.reduce((s,v)=>s+v,0)/a.length,mb=b.reduce((s,v)=>s+v,0)/b.length;
    let ab=0,aa=0,bb=0;
    a.forEach((v,i)=>{
        ab+=(v-ma)*(b[i]-mb);
        aa+=(v-ma)**2;
        bb+=(b[i]-mb)**2;
    });
    return ab/Math.sqrt(aa*bb||1);
}
const [first,second]=process.argv.slice(2);
const x=read(first),y=read(second),block=x.rate/2;
const loudX:number[]=[],loudY:number[]=[],pitch:number[]=[];
for(let at=0;at+block<=Math.min(x.data.length,y.data.length);at+=block){
    const rms=(d:Float32Array)=>Math.sqrt(d.subarray(at,at+block).reduce((s,v)=>s+v*v,0)/block);
    loudX.push(rms(x.data));
    loudY.push(rms(y.data));
    if(loudY.at(-1)!>0.01){pitch.push(correlation(spectrum(x.data,at,block,x.rate),spectrum(y.data,at,block,y.rate)));}
}
pitch.sort((a,b)=>a-b);
const total=(d:number[])=>d.reduce((s,v)=>s+v,0)/d.length;
console.log(`区間数 ${loudX.length} 音量推移の相関 ${correlation(loudX,loudY).toFixed(3)} 平均音量の比 ${(total(loudX)/total(loudY)).toFixed(2)}`);
console.log(`音の高さの分布の相関: 中央値 ${pitch[pitch.length>>1]?.toFixed(3)} 下位1割 ${pitch[pitch.length/10|0]?.toFixed(3)}`);
