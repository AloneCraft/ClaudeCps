//2つのフォルダーにある同じ名前の画面を比べ、違う画素の割合を出す。
//使い方: node tools/compare.ts <自作の画面フォルダー> <MAMEの画面フォルダー>
import {existsSync,readdirSync} from "node:fs";
import {readPng,writePng} from "./common.ts";
const [mine,theirs]=process.argv.slice(2);
const names=readdirSync(mine).filter(name=>/^frame\d+\.png$/.test(name)&&existsSync(`${theirs}/${name}`)).sort();
const sheet:Uint32Array[]=[];
for(const name of names){
    const a=readPng(`${mine}/${name}`),b=readPng(`${theirs}/${name}`);
    let differ=0;
    for(let i=0;i<a.pixels.length;i++){
        //色の丸め方の差は無視する
        const p=a.pixels[i],q=b.pixels[i];
        if(Math.abs((p&255)-(q&255))>8||Math.abs((p>>>8&255)-(q>>>8&255))>8||Math.abs((p>>>16&255)-(q>>>16&255))>8){differ++;}
    }
    console.log(`${name} 違う画素 ${(differ*100/a.pixels.length).toFixed(2)}%`);
    sheet.push(a.pixels,b.pixels);
}
const rows=sheet.length/2,out=new Uint32Array(384*2*224*rows).fill(0xff0000ff);
sheet.forEach((shot,index)=>{
    for(let y=0;y<223;y++){out.set(shot.subarray(y*384,y*384+383),(Math.floor(index/2)*224+y)*768+(index%2)*384);}
});
writePng(`${mine}/compare.png`,out,768,224*rows);
