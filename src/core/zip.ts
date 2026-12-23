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
/** ZIPの中身を、CRC32をキーにして取り出す。名前の付け方が違うROMセットでも読めるようにする。 */
export async function unzipByCrc(zip:Uint8Array):Promise<Map<number,Uint8Array>>{
    const view=new DataView(zip.buffer,zip.byteOffset,zip.byteLength);
    let end=zip.length-22;
    while(end>=0&&view.getUint32(end,true)!==0x06054b50){end--;}
    if(end<0){throw new Error("ZIPファイルではありません。");}
    const count=view.getUint16(end+10,true);
    let at=view.getUint32(end+16,true);
    const files=new Map<number,Uint8Array>();
    for(let a=0;a<count;a++){
        const method=view.getUint16(at+10,true);
        const crc=view.getUint32(at+16,true);
        const size=view.getUint32(at+20,true);
        const next=46+view.getUint16(at+28,true)+view.getUint16(at+30,true)+view.getUint16(at+32,true);
        const local=view.getUint32(at+42,true);
        const data=local+30+view.getUint16(local+26,true)+view.getUint16(local+28,true);
        const body=zip.subarray(data,data+size);
        if(method===0){
            files.set(crc,body.slice());
        }else if(method===8){
            files.set(crc,await inflate(body));
        }
        at+=next;
    }
    return files;
}
