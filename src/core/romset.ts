import {crc32,unzipByCrc} from "./zip.ts";
export interface RomSet{
    /** 68000のプログラム。2バイトを上位・下位の順に1語にまとめたもの。 */
    program:Uint16Array;
    /** 画像。1画素1バイト(0〜15)に展開済み。 */
    gfx:Uint8Array;
    sound:Uint8Array;
    samples:Uint8Array;
    /** プログラムの照合値。通信相手と同じROMかを確かめる。 */
    crc:number;
}
/** Final Fight (World)。MAMEの ffight と同じ中身。 */
const files={
    evenLow:0xf9a5ce83,oddLow:0x65f11215,evenHigh:0xe1033784,oddHigh:0x995e968a,data:0xc747696e,
    gfx0:0x9c284108,gfx1:0xa7584dfb,gfx2:0x0b605e44,gfx3:0x52291cd2,
    sound:0xb8367eb5,samples0:0x375c66e7,samples1:0x1ef137f9
};
/** 4バイトの並び(4枚の面)を、8画素分の色番号へ展開する。 */
export function decodeGfx(raw:Uint8Array):Uint8Array{
    const out=new Uint8Array(raw.length*2);
    for(let a=0;a<raw.length;a+=4){
        const p0=raw[a],p1=raw[a+1],p2=raw[a+2],p3=raw[a+3];
        for(let x=0;x<8;x++){
            const shift=7-x;
            out[a*2+x]=(p0>>shift&1)|(p1>>shift&1)<<1|(p2>>shift&1)<<2|(p3>>shift&1)<<3;
        }
    }
    return out;
}
export async function loadFinalFight(zip:Uint8Array):Promise<RomSet>{
    const found=await unzipByCrc(zip);
    const get=(crc:number):Uint8Array=>{
        const data=found.get(crc);
        if(!data||(crc32(data)!==crc)){throw new Error("Final Fight (World) のROMがそろっていません。不足: CRC "+crc.toString(16).padStart(8,"0"));}
        return data;
    };
    const program=new Uint16Array(0x80000);
    const low=[get(files.evenLow),get(files.oddLow),get(files.evenHigh),get(files.oddHigh)];
    for(let a=0;a<0x20000;a++){
        program[a]=low[0][a]<<8|low[1][a];
        program[0x20000+a]=low[2][a]<<8|low[3][a];
    }
    const data=get(files.data);
    //このファイルは2バイトずつ入れ替えて置く
    for(let a=0;a<0x40000;a++){program[0x40000+a]=data[a*2+1]<<8|data[a*2];}
    const parts=[get(files.gfx0),get(files.gfx1),get(files.gfx2),get(files.gfx3)];
    const raw=new Uint8Array(0x200000);
    for(let a=0;a<0x40000;a++){
        for(let b=0;b<4;b++){
            raw[a*8+b*2]=parts[b][a*2];
            raw[a*8+b*2+1]=parts[b][a*2+1];
        }
    }
    const samples=new Uint8Array(0x40000);
    samples.set(get(files.samples0),0);
    samples.set(get(files.samples1),0x20000);
    let crc=0;
    for(const value of Object.values(files)){crc=(Math.imul(crc,31)^value)>>>0;}
    return {program,gfx:decodeGfx(raw),sound:get(files.sound).slice(),samples,crc};
}
