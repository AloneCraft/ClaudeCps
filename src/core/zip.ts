const crcTable=new Uint32Array(256);
for(let a=0;a<256;a++){
    let c=a;
    for(let b=0;b<8;b++){
        if(c&1){
            c=0xedb88320^(c>>>1);
        }else{
            c>>>=1;
        }
    }
    crcTable[a]=c;
}
export function crc32(data:Uint8Array,start=0xffffffff):number{
    let c=start;
    for(let a=0;a<data.length;a++){c=crcTable[(c^data[a])&0xff]^(c>>>8);}
    return (c^0xffffffff)>>>0;
}
async function inflate(data:Uint8Array):Promise<Uint8Array>{
    const stream=new Blob([data as BlobPart]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
    return new Uint8Array(await new Response(stream).arrayBuffer());
}
/** ZIPの読み元。大きなZIPが何本あっても、必要な所だけを読む。 */
export interface ZipSource{
    size:number;
    read(from:number,to:number):Promise<Uint8Array>;
}
export function bytesSource(data:Uint8Array):ZipSource{
    return {size:data.length,read:async(from,to)=>data.subarray(from,to)};
}
export function blobSource(blob:Blob):ZipSource{
    return {size:blob.size,read:async(from,to)=>new Uint8Array(await blob.slice(from,to).arrayBuffer())};
}
/** ZIPの中の1ファイル。中身は使うときまで読まない。 */
export interface ZipEntry{
    name:string;
    crc:number;
    size:number;
    method:number;
    packed:number;
    offset:number;
    source:ZipSource;
}
function viewOf(data:Uint8Array):DataView{
    return new DataView(data.buffer,data.byteOffset,data.byteLength);
}
/** ZIPの目録を読む。 */
export async function listZip(source:ZipSource):Promise<ZipEntry[]>{
    const tailStart=Math.max(0,source.size-0x10016),tail=viewOf(await source.read(tailStart,source.size));
    let end=tail.byteLength-22;
    while(end>=0&&tail.getUint32(end,true)!==0x06054b50){end--;}
    if(end<0){throw new Error("ZIPファイルではありません。");}
    const count=tail.getUint16(end+10,true),length=tail.getUint32(end+12,true),start=tail.getUint32(end+16,true);
    const data=await source.read(start,start+length),view=viewOf(data);
    let at=0;
    const entries:ZipEntry[]=[];
    for(let a=0;a<count;a++){
        if(at+46>data.length||view.getUint32(at,true)!==0x02014b50){throw new Error("ZIPファイルが壊れています。");}
        const nameLength=view.getUint16(at+28,true),path=new TextDecoder().decode(data.subarray(at+46,at+46+nameLength));
        entries.push({
            name:path.slice(path.lastIndexOf("/")+1).toLowerCase(),method:view.getUint16(at+10,true),crc:view.getUint32(at+16,true),
            packed:view.getUint32(at+20,true),size:view.getUint32(at+24,true),offset:view.getUint32(at+42,true),source
        });
        at+=46+nameLength+view.getUint16(at+30,true)+view.getUint16(at+32,true);
    }
    return entries.filter(entry=>entry.size>0);
}
/** 判定で何度も使う小さなファイルは、展開した結果を覚えておく。 */
const extracted=new WeakMap<ZipEntry,Uint8Array>(),KEEP_SIZE=0x80000;
export async function extract(entry:ZipEntry):Promise<Uint8Array>{
    const known=extracted.get(entry);
    if(known){return known;}
    const {source,offset}=entry,header=viewOf(await source.read(offset,offset+30));
    if(header.byteLength<30){throw new Error("ZIPファイルが壊れています。");}
    const start=offset+30+header.getUint16(26,true)+header.getUint16(28,true);
    let data=await source.read(start,start+entry.packed);
    if(entry.method===8){
        try{
            data=await inflate(data);
        }catch{
            throw new Error(entry.name+" を展開できません。ZIPファイルが壊れています。");
        }
    }else if(entry.method!==0){
        throw new Error(entry.name+" は対応していない圧縮方式です。");
    }
    if(data.length!==entry.size||crc32(data)!==entry.crc){throw new Error(entry.name+" の中身が壊れています。");}
    if(data.length<=KEEP_SIZE){extracted.set(entry,data);}
    return data;
}
