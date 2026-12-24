import {readFileSync,writeFileSync} from "node:fs";
import {bytesSource,crc32,listZip} from "../src/core/zip.ts";
import {identify,loadGame} from "../src/core/romset.ts";
import {WIDTH,HEIGHT} from "../src/core/video.ts";
import {basename} from "node:path";
import {deflateSync,inflateSync} from "node:zlib";
/** ZIPを読む。親と子など、複数のときは ; で区切る。gameを省くと、ZIPと同じ名前か、最初に見つかった機種になる。 */
export async function loadRoms(paths=process.env.CPS_ROM??"",game=process.env.CPS_GAME??""){
    if(!paths){throw new Error("ROMの場所を引数か環境変数CPS_ROMで指定してください。");}
    const list=paths.split(";"),entries=(await Promise.all(list.map(path=>listZip(bytesSource(new Uint8Array(readFileSync(path))))))).flat();
    if(!game){
        const {ready,partial}=await identify(entries),own=basename(list[0]).replace(/\.zip$/i,"").toLowerCase();
        const found=ready.find(item=>item.name===own)??ready[0];
        if(!found){throw new Error("動かせる機種がありません。近いもの: "+partial.slice(0,3).map(item=>item.name+"("+item.missing.join(" ")+")").join(" "));}
        game=found.name;
    }
    return loadGame(game,entries);
}
function chunk(type:string,data:Uint8Array):Uint8Array{
    const out=Buffer.alloc(12+data.length);
    out.writeUInt32BE(data.length,0);
    out.write(type,4,"ascii");
    out.set(data,8);
    out.writeUInt32BE(crc32(out.subarray(4,8+data.length)),8+data.length);
    return out;
}
export function writePng(path:string,pixels:Uint32Array,width=WIDTH,height=HEIGHT):void{
    const raw=Buffer.alloc((width*4+1)*height);
    for(let y=0;y<height;y++){
        raw.set(new Uint8Array(pixels.buffer,pixels.byteOffset+y*width*4,width*4),y*(width*4+1)+1);
    }
    const header=Buffer.alloc(13);
    header.writeUInt32BE(width,0);
    header.writeUInt32BE(height,4);
    header.set([8,6,0,0,0],8);
    writeFileSync(path,Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),chunk("IHDR",header),chunk("IDAT",deflateSync(raw)),chunk("IEND",new Uint8Array(0))]));
}
/** 8ビットRGB/RGBAのPNGを読む。比較用。 */
export function readPng(path:string):{pixels:Uint32Array,width:number,height:number}{
    const data=readFileSync(path);
    let at=8,type=0,width=0,height=0;
    const parts:Buffer[]=[];
    while(at<data.length){
        const length=data.readUInt32BE(at),name=data.toString("ascii",at+4,at+8);
        if(name==="IHDR"){
            width=data.readUInt32BE(at+8);
            height=data.readUInt32BE(at+12);
            type=data[at+17];
        }
        if(name==="IDAT"){parts.push(data.subarray(at+8,at+8+length));}
        at+=12+length;
    }
    let bytes=3;
    if(type===6){bytes=4;}
    const raw=inflateSync(Buffer.concat(parts)),stride=width*bytes,out=new Uint8Array(stride*height);
    for(let y=0;y<height;y++){
        const filter=raw[y*(stride+1)];
        for(let x=0;x<stride;x++){
            let a=0,b=0,c=0;
            if(x>=bytes){a=out[y*stride+x-bytes];}
            if(y){b=out[(y-1)*stride+x];}
            if(y&&x>=bytes){c=out[(y-1)*stride+x-bytes];}
            let predicted=0;
            if(filter===1){
                predicted=a;
            }else if(filter===2){
                predicted=b;
            }else if(filter===3){
                predicted=(a+b)>>1;
            }else if(filter===4){
                const q=a+b-c,pa=Math.abs(q-a),pb=Math.abs(q-b),pc=Math.abs(q-c);
                if(pa<=pb&&pa<=pc){
                    predicted=a;
                }else if(pb<=pc){
                    predicted=b;
                }else{
                    predicted=c;
                }
            }
            out[y*stride+x]=raw[y*(stride+1)+1+x]+predicted;
        }
    }
    const pixels=new Uint32Array(width*height);
    for(let a=0;a<pixels.length;a++){pixels[a]=(0xff000000|out[a*bytes+2]<<16|out[a*bytes+1]<<8|out[a*bytes])>>>0;}
    return {pixels,width,height};
}
