import {CHIPS,FILES,GAMES,MAPPERS,PORTS,REGIONS} from "./games.ts";
import type {GameTable,PortTable} from "./games.ts";
import {extract} from "./zip.ts";
import type {ZipEntry} from "./zip.ts";
import {decryptCps2} from "./cps2crypt.ts";
import {kabukiDecode,KABUKI_KEYS} from "./kabuki.ts";
/** CPS-Bと画像ROMの割り当て。番地はどれもバイト単位。-1は無し。 */
export interface BoardConfig{
    idAddress:number;
    idValue:number;
    /** 掛け算の部品。並びは 因数1,因数2,結果の下位,結果の上位。 */
    multiply:number[];
    layerControl:number;
    priority:number[];
    paletteControl:number;
    layerEnable:number[];
    bankSizes:number[];
    ranges:number[][];
    in2:number;
    in3:number;
    /** 海賊版の基板の違い。0なら無し。 */
    kludge:number;
}
export interface GameInfo{
    name:string;
    parent:string;
    title:string;
    maker:string;
    year:string;
    system:number;
    machine:string;
    init:string;
    rotate:number;
    ports:Record<string,PortTable>;
    config:BoardConfig;
}
export interface RomSet{
    info:GameInfo;
    /** 68000のプログラム。2バイトを上位・下位の順に1語にまとめたもの。 */
    program:Uint16Array;
    /** 命令として読むときの中身。暗号がなければprogramと同じもの。 */
    opcodes:Uint16Array;
    /** 画像。1画素1バイト(0〜15)に展開済み。 */
    gfx:Uint8Array;
    stars:Uint8Array|null;
    sound:Uint8Array;
    /** Z80の先頭32KBを命令として読むときの中身。 */
    soundOpcodes:Uint8Array;
    samples:Uint8Array;
    /** 68000から直接読める音のROM(一部の機種だけ)。 */
    extraRom:Uint8Array|null;
    timekeeper:Uint8Array|null;
    /** 使ったROM全体の照合値。通信相手と同じROMかを確かめる。 */
    crc:number;
}
interface FileInfo{
    name:string;
    crc:number;
    size:number;
}
const files:FileInfo[]=FILES.map(line=>{
    const [name,crc,size]=line.split("|");
    return {name,crc:parseInt(crc,16),size:parseInt(size,16)};
});
const knownFiles=new Set(files.map(file=>file.crc+"/"+file.size));
const WORD_SWAP=3,COPY=7,FILL=8;
const DEAD_KEY=new Uint8Array(20).fill(0xff);
const DEAD_KEY_CRC=0x2cf772b0;
export function gameInfo(name:string):GameInfo{
    const table=GAMES.find(game=>game[0]===name);
    if(!table){throw new Error(name+" は一覧にありません。");}
    return describe(table);
}
function describe(table:GameTable):GameInfo{
    const [name,parent,title,maker,year,system,machine,init,rotate,ports,[chip,mapper,in2,in3,kludge]]=table;
    const c=CHIPS[chip],{sizes,ranges}=MAPPERS[mapper];
    return {name,parent,title,maker,year,system,machine,init,rotate,ports:PORTS[ports],config:{
        idAddress:c[0],idValue:c[1],multiply:c.slice(2,6),layerControl:c[9],priority:c.slice(10,14),paletteControl:c[14],layerEnable:c.slice(15,20),
        bankSizes:sizes,ranges,in2,in3,kludge
    }};
}
export interface Candidate{
    name:string;
    title:string;
    missing:string[];
    /** 足りないファイルを持っているはずのZIPの名前。 */
    parent:string;
    /** 手元にあったファイルの数。 */
    own:number;
    /** 名前と大きさだけで認めた、中身の違うファイル。 */
    different:string[];
}
function gameFiles(table:GameTable):Map<number,string>{
    const found=new Map<number,string>();
    for(const [region,,operations] of table[11]){
        for(const operation of operations){
            if(operation[0]<COPY){found.set(operation[1],region);}
        }
    }
    return found;
}
/** 名前から記号と、末尾の部品の種類を除いたもの。avp.14 と avp.14m を同じとみなす。 */
function plainName(name:string):string{
    return name.replace(/\.(bin|rom)$/,"").replace(/[^a-z0-9]/g,"").replace(/(\d)[a-z]$/,"$1");
}
/**
 * 同じ中身のファイルを探す。昔の吸い出しは、画像の中身が少し違ったり、同じ内容を繰り返して大きかったりする。
 * そのため画像だけは名前でも認める。
 */
function findEntry(file:FileInfo,region:string,entries:ZipEntry[]):ZipEntry|undefined{
    const {known,unknown}=index(entries),same=known.get(file.crc+"/"+file.size);
    if(same||region!=="gfx"){return same;}
    const name=plainName(file.name);
    return unknown.find(item=>item.entry.size>=file.size&&item.name===name)?.entry;
}
interface EntryIndex{
    known:Map<string,ZipEntry>;
    /** 機種表に無いファイル。 */
    unknown:{name:string,entry:ZipEntry}[];
}
const indexes=new WeakMap<ZipEntry[],EntryIndex>();
/** 何度も探すので、引きやすい形を一度だけ作る。 */
function index(entries:ZipEntry[]):EntryIndex{
    let found=indexes.get(entries);
    if(!found){
        found={known:new Map(),unknown:[]};
        for(const entry of entries){
            const key=entry.crc+"/"+entry.size;
            if(!knownFiles.has(key)){
                found.unknown.push({name:plainName(entry.name),entry});
            }else if(!found.known.has(key)){
                found.known.set(key,entry);
            }
        }
        indexes.set(entries,found);
    }
    return found;
}
/**
 * 昔のROMの組に入っている、命令を元に戻すための差分ファイルを探す。
 * 名前の付け方が組によって違うので、ありそうなものを全部返す。並びは [プログラム,候補,置く位置]。
 */
function findDifferences(table:GameTable,entries:ZipEntry[]):[ZipEntry,ZipEntry[],number][]{
    const found:[ZipEntry,ZipEntry[],number][]=[];
    const split=(name:string)=>{
        const match=/^(.*?)[.\-_]?(\d\d)[a-z]?(?:\.\w+)?$/.exec(name);
        return {stem:match?.[1]??name,number:match?.[2]??""};
    };
    const program=table[11].find(region=>region[0]==="maincpu")!;
    const {known,unknown}=index(entries);
    for(const [kind,number,offset] of program[2]){
        if(kind!==WORD_SWAP){continue;}
        const actual=known.get(files[number].crc+"/"+files[number].size);
        if(!actual){continue;}
        const proper=split(files[number].name);
        const candidates=unknown.map(item=>item.entry).filter(entry=>{
            if(entry.size!==0x80000){return false;}
            const other=split(entry.name);
            return other.number===proper.number&&other.stem.endsWith("x")&&other.stem.slice(0,3)===proper.stem.slice(0,3);
        });
        if(candidates.length){found.push([actual,candidates,offset]);}
    }
    return found;
}
/** 先頭は起動時のスタックと番地なので、もっともらしいかで、差分とプログラムの版が合うかを確かめられる。 */
function plausibleStart(program:Uint8Array,difference:Uint8Array):boolean{
    const word=(at:number)=>(program[at*2+1]^difference[at*2+1])<<8|program[at*2]^difference[at*2];
    const stack=word(0)*0x10000+word(1);
    return (stack===0||stack===0x1000000||word(0)===0xff)&&word(2)<0x40&&(word(3)&1)===0&&(word(2)|word(3))!==0;
}
/** 差分を当てた結果に、関数の終わりの命令(RTS)がいくつあるか。版が合うものがいちばん多くなる。 */
function countReturns(program:Uint8Array,difference:Uint8Array):number{
    let count=0;
    for(let a=0;a<difference.length;a+=2){
        if((program[a]^difference[a])===0x75&&(program[a+1]^difference[a+1])===0x4e){count++;}
    }
    return count;
}
/**
 * 起動部分の差分が、プログラムの版と合うか。版が違っても、共通の部分だけは正しく解けて途中まで動いてしまう。
 * 調べた34機種では、合うものは951個以上、違うものは302個以下だった。
 */
const ENOUGH_RETURNS=600;
function matchesStart(program:Uint8Array,difference:Uint8Array):boolean{
    return plausibleStart(program,difference)&&countReturns(program,difference)>=ENOUGH_RETURNS;
}
/** 差分を当てて、命令として読むときの中身を作る。 */
async function applyDifferences(program:Uint16Array,table:GameTable,entries:ZipEntry[]):Promise<Uint16Array>{
    const opcodes=program.slice();
    for(const [actual,candidates,offset] of findDifferences(table,entries)){
        const source=await extract(actual);
        let best:Uint8Array|null=null,most=-1;
        for(const entry of candidates){
            const bytes=await extract(entry);
            if(offset===0&&!matchesStart(source,bytes)){continue;}
            const count=countReturns(source,bytes);
            if(count>most){
                most=count;
                best=bytes;
            }
        }
        if(!best){throw new Error(`${table[2]} の暗号を解く差分ファイルが、プログラムの版と合いません。`);}
        for(let a=0;a<best.length>>1;a++){opcodes[(offset>>1)+a]^=best[a*2+1]<<8|best[a*2];}
    }
    return opcodes;
}
/** 版の合う差分ファイルがあるか。 */
async function hasDifferences(table:GameTable,entries:ZipEntry[]):Promise<boolean>{
    const first=findDifferences(table,entries).find(([,,offset])=>offset===0);
    if(!first){return false;}
    const source=await extract(first[0]);
    for(const entry of first[1]){
        if(matchesStart(source,await extract(entry))){return true;}
    }
    return false;
}
/** 手元のファイルから、動かせる機種と、少し足りない機種を探す。 */
export async function identify(entries:ZipEntry[]):Promise<{ready:Candidate[],partial:Candidate[]}>{
    const ready:Candidate[]=[],partial:Candidate[]=[];
    for(const table of GAMES){
        const missing:string[]=[],different:string[]=[];
        let own=0,program=0;
        for(const [number,region] of gameFiles(table)){
            const file=files[number];
            const entry=findEntry(file,region,entries);
            if(entry){
                if(entry.size===file.size&&entry.crc!==file.crc){different.push(file.name);}
                if(region==="maincpu"){program++;}
                own++;
                continue;
            }
            if(region==="key"&&(file.crc===DEAD_KEY_CRC||await hasDifferences(table,entries))){continue;}
            missing.push(file.name);
        }
        const candidate={name:table[0],title:table[2],missing,parent:table[1],own,different};
        if(!missing.length){
            ready.push(candidate);
        }else if(program){
            partial.push(candidate);
        }
    }
    partial.sort((a,b)=>a.missing.length-b.missing.length||b.own-a.own);
    return {ready,partial};
}
const GROUP=[1,1,2,2,1,1,2],STEP=[1,2,2,2,4,8,8];
/** 1つの領域を、MAMEのROM定義と同じ並びで組み立てる。 */
function fill(target:Uint8Array,operations:number[][],data:Map<number,Uint8Array>,regions:Map<string,Uint8Array>):void{
    for(const [kind,a,offset,length,from] of operations){
        if(kind===COPY){
            target.set(regions.get(REGIONS[a])!.subarray(from,from+length),offset);
        }else if(kind===FILL){
            target.fill(a,offset,offset+length);
        }else{
            const file=data.get(a)!;
            if(kind===0){
                target.set(file.subarray(from,from+length),offset);
                continue;
            }
            const group=GROUP[kind],step=STEP[kind];
            for(let b=0;b<length;b+=group){
                const to=offset+b/group*step;
                if(group===1){
                    target[to]=file[from+b];
                }else if(kind===WORD_SWAP){
                    target[to]=file[from+b+1];
                    target[to+1]=file[from+b];
                }else{
                    target[to]=file[from+b];
                    target[to+1]=file[from+b+1];
                }
            }
        }
    }
}
/** 4バイトの並び(4枚の面)を、8画素分の色番号へ展開する。 */
export function decodeGfx(raw:Uint8Array):Uint8Array{
    const out=new Uint8Array(raw.length*2);
    //1つの面のバイトを、8画素へ散らした形にしておく
    const spread=new Uint32Array(512);
    for(let a=0;a<256;a++){
        for(let x=0;x<4;x++){
            spread[a*2]|=(a>>(7-x)&1)<<(x*8);
            spread[a*2+1]|=(a>>(3-x)&1)<<(x*8);
        }
    }
    const words=new Uint32Array(out.buffer);
    for(let a=0;a<raw.length;a+=4){
        const p0=raw[a]*2,p1=raw[a+1]*2,p2=raw[a+2]*2,p3=raw[a+3]*2;
        words[a>>1]=spread[p0]|spread[p1]<<1|spread[p2]<<2|spread[p3]<<3;
        words[(a>>1)+1]=spread[p0+1]|spread[p1+1]<<1|spread[p2+1]<<2|spread[p3+1]<<3;
    }
    return out;
}
/** CPS2の画像ROMは、2MBごとに8バイト単位の並びが入れ替わっている。 */
function unshuffle(raw:Uint8Array):Uint8Array{
    const count=0x40000,order=new Uint32Array(count);
    for(let a=0;a<count;a++){order[a]=a;}
    const sort=(at:number,length:number):void=>{
        if(length===2){return;}
        const half=length/2;
        sort(at,half);
        sort(at+half,half);
        for(let a=0;a<half/2;a++){
            const keep=order[at+half/2+a];
            order[at+half/2+a]=order[at+half+a];
            order[at+half+a]=keep;
        }
    };
    sort(0,count);
    const out=new Uint8Array(raw.length),from=new Uint32Array(raw.buffer),to=new Uint32Array(out.buffer);
    for(let bank=0;bank<raw.length>>2;bank+=count*2){
        for(let a=0;a<count;a++){
            to[bank+a*2]=from[bank+order[a]*2];
            to[bank+a*2+1]=from[bank+order[a]*2+1];
        }
    }
    return out;
}
function words(bytes:Uint8Array):Uint16Array{
    const out=new Uint16Array(bytes.length>>1);
    for(let a=0;a<out.length;a++){out[a]=bytes[a*2]<<8|bytes[a*2+1];}
    return out;
}
/** ビットの並べ替え。listは上位から並べた元の位置。 */
function bitSwap(value:number,list:number[]):number{
    let out=0;
    for(const bit of list){out=out*2+(value>>>bit&1);}
    return out;
}
/** 機種ごとの、ROMの中身に対する準備。 */
function prepare(init:string,program:Uint8Array,gfx:Uint8Array,regions:Map<string,Uint8Array>):void{
    const constant=(from:number,to:number,values:Record<number,number>)=>{
        program.fill(0,from,to);
        for(const [offset,value] of Object.entries(values)){
            program[from+Number(offset)]=value>>8;
            program[from+Number(offset)+1]=value&0xff;
        }
    };
    if(init==="sf2rb"){
        constant(0x200000,0x300000,{0x1200:2,0x81200:0x40});
    }else if(init==="sf2rb2"){
        constant(0x200000,0x300000,{0x81200:0x40});
    }else if(init==="sf2dongb"){
        constant(0x180000,0x200000,{0:0x210,0x77040:0x210});
    }else if(init==="sf2rk"){
        for(let a=0;a<0x600000;a++){
            if(a<0x400000||a>=0x480000){gfx[a]=bitSwap(gfx[a],[0,6,5,4,3,2,1,7]);}
        }
    }else if(init==="sf2m8"){
        const extra=regions.get("user2")!;
        let to=0x480000;
        for(let a=0x20000;a<0x80000;a+=2){
            for(const part of [0,0x100000,1,0x100001,0x80000,0x180000,0x80001,0x180001]){gfx[to++]=extra[a|part];}
        }
    }else if(init==="pang3"){
        const flips=[4,0x21,1,0x50,0x40,6,8,0x88];
        for(let a=0x80001;a<0x100000;a+=2){
            const source=program[a]^0x88;
            let value=0;
            for(let bit=0;bit<8;bit++){
                if(source>>bit&1){value^=flips[bit];}
            }
            program[a]=value;
        }
    }else if(init==="cps1mult"){
        const program2=program.slice(),gfx2=gfx.slice();
        for(let a=0;a<program.length;a++){program[a]=program2[bitSwap(a,[27,26,18,23,16,17,21,24,19,25,22,20,5,6,7,8,13,15,14,9,10,12,11,1,2,3,4,0])];}
        for(let a=0;a<gfx.length;a++){gfx[a]=gfx2[bitSwap(a,[27,1,20,21,18,19,23,25,2,26,24,22,7,8,9,10,15,17,16,11,12,14,13,3,4,5,6,0])];}
    }
}
/** 手元のファイルから、1機種分のROMを組み立てる。 */
export async function loadGame(name:string,entries:ZipEntry[]):Promise<RomSet>{
    const table=GAMES.find(game=>game[0]===name);
    if(!table){throw new Error(name+" は一覧にありません。");}
    const info=describe(table);
    const data=new Map<number,Uint8Array>();
    let crc=0;
    const mix=(value:number)=>{crc=(Math.imul(crc,31)^value)>>>0;};
    for(const [number,region] of gameFiles(table)){
        const file=files[number];
        const entry=findEntry(file,region,entries);
        if(entry){
            data.set(number,await extract(entry));
        }else if(region==="key"&&file.crc===DEAD_KEY_CRC){
            data.set(number,DEAD_KEY);
        }else if(region!=="key"){
            throw new Error(`${info.title} のROMがそろっていません。不足: ${file.name}`);
        }
        if(region!=="key"&&entry){mix(entry.crc);}
    }
    const regions=new Map<string,Uint8Array>();
    for(const [region,size,operations] of table[11]){
        if(region==="key"&&operations.some(operation=>!data.has(operation[1]))){continue;}
        const bytes=new Uint8Array(size);
        fill(bytes,operations,data,regions);
        regions.set(region,bytes);
    }
    const programBytes=regions.get("maincpu")!;
    let gfx=regions.get("gfx")!;
    prepare(info.init,programBytes,gfx,regions);
    const program=words(programBytes);
    let opcodes=program;
    if(info.system===2){
        gfx=unshuffle(gfx);
        const key=regions.get("key");
        if(key){
            opcodes=decryptCps2(program,key);
        }else if(table[11].some(region=>region[0]==="key")){
            if(!await hasDifferences(table,entries)){throw new Error(`${info.title} の暗号を解く鍵がありません。`);}
            opcodes=await applyDifferences(program,table,entries);
        }
    }
    const sound=regions.get("audiocpu")!;
    let soundOpcodes=sound;
    const kabuki=KABUKI_KEYS[info.init];
    if(kabuki){soundOpcodes=kabukiDecode(sound,kabuki);}
    let extraRom:Uint8Array|null=null;
    if(info.system===1){extraRom=regions.get("user1")??null;}
    return {
        info,program,opcodes,gfx:decodeGfx(gfx),stars:regions.get("stars")??null,sound,soundOpcodes,
        samples:regions.get("qsound")??regions.get("oki")??new Uint8Array(0x40000),extraRom,timekeeper:regions.get("timekeeper")??null,crc
    };
}
