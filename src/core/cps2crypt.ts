//CPS2のプログラムの暗号を解く。MAMEの cps2crypt.cpp をもとにした。
//license:BSD-3-Clause
//copyright-holders:Paul Leaman, Andreas Naive, Nicola Salmoria,Charles MacDonald
//ライセンスの全文は LICENSES.txt にある。
/** 並びは 表,入力のビット(-1は鍵だけ),出力のビット。4個で1段、4段で1組。 */
type Box=[string,number[],number[]];
const FIRST:Box[]=[
    ["0220101132030312111213222332111222003131113001001221232223132013",[3,4,5,6,-1,-1],[3,6]],
    ["3022211112100023231300021223033301323331111201213231132223132300",[0,1,2,4,7,-1],[2,7]],
    ["3031102231203323010123020201001023121020210102103123131112022000",[0,1,2,3,6,7],[0,1]],
    ["3203022112321321221332101013000221010101311223203320213300301133",[0,1,3,5,6,7],[4,5]],
    ["3320303103010213130331333232231202210120330132123013012212120130",[0,1,2,3,6,-1],[1,6]],
    ["1232130110200232330122101012321322201023212121030123121320323020",[2,4,5,6,7,-1],[5,7]],
    ["0102110102221300113122231033322211303130133211001222111220032313",[1,2,3,4,5,7],[0,3]],
    ["2103332012111031133012100030303013330320212221130101011113101233",[0,1,3,4,6,7],[2,4]],
    ["0003311020200032012322103000002330011233013201332001020003133333",[0,1,5,6,7,-1],[0,5]],
    ["2323023022303202102311100102122130212330323102101223021313021113",[2,3,4,6,7,-1],[6,7]],
    ["3021131221222001231020023120003021120012311201303110023000032000",[0,2,3,4,5,6],[1,4]],
    ["0100213233210111110331100221033213303021123222100333223102303110",[0,1,2,3,5,7],[2,3]],
    ["1111101332301202330121230323201201032132312320122000213031301330",[1,2,3,4,5,7],[0,4]],
    ["3000010233130312223100201022330011302303030202010301311001332210",[0,1,2,3,5,6],[1,3]],
    ["0112013120320030301223323201001030230222110220012111230312331130",[0,2,4,5,6,7],[2,6]],
    ["0122010322113202013302233200213311131211033232303100300022212300",[0,1,3,4,6,7],[5,7]]
];
const SECOND:Box[]=[
    ["2020300311013201201202022230213001012233030230121102031122131131",[0,3,4,5,7,-1],[6,7]],
    ["1103020130201100132202222013331113132222220101123112033322311130",[1,2,3,4,6,-1],[3,5]],
    ["1022333312210121123120012312000220110020002323013000232013213113",[1,2,4,5,6,7],[1,4]],
    ["1330323132113321230310023000330123000121300102223312130003013220",[0,2,3,5,6,7],[0,2]],
    ["3130303130011303110123233122202322211330312111020330020011212110",[0,2,4,6,-1,-1],[4,6]],
    ["0303321231112023031221333212201023012011202120233102330311300120",[1,3,4,5,6,7],[0,3]],
    ["0021321012221103122321103001123133221011120123033032202212321021",[0,1,3,4,5,7],[1,7]],
    ["0212022013203230332312312200221223331100032032311110101300122320",[1,2,3,5,6,7],[2,5]],
    ["2121231322133001020331001102321211211322022333200000333012102331",[2,3,4,6,-1,-1],[3,5]],
    ["3233103020111030313101232232011230021002201002001313203310222300",[0,1,3,5,7,-1],[0,2]],
    ["2210233000131232231303033221000212220012013023213222313020210331",[0,1,2,3,5,7],[1,6]],
    ["1232021331011220011121120133111233102111210022323220223302302211",[0,2,4,5,6,7],[4,7]],
    ["2011213311120102012023023322320130202313200112311101203311133110",[0,1,3,6,7,-1],[0,3]],
    ["1221033102221010110102102102323322122313330101300012033232132102",[0,1,2,4,5,6],[4,7]],
    ["2321323002110032310122213221021203100311332010130012123210032113",[0,2,3,4,5,7],[1,2]],
    ["2003222133112003103210203223203013022133010311320302321323001321",[2,3,4,5,6,7],[5,6]]
];
const FIRST_A=[10,4,6,7,2,13,15,14],FIRST_B=[0,1,3,5,8,9,11,12];
const SECOND_A=[6,0,2,13,1,4,14,7],SECOND_B=[3,5,9,10,8,15,12,11];
const FIRST_KEY=[33,58,49,36,0,31,22,30,3,16,5,53,10,41,23,19,27,39,43,6,34,12,61,21,48,13,32,35,6,42,43,14,21,41,52,25,18,47,46,37,57,53,20,8,55,54,59,60,27,33,35,18,8,15,63,1,50,44,16,46,5,4,45,51,38,25,13,11,62,29,48,2,59,61,62,56,51,57,54,9,24,63,22,7,26,42,45,40,23,14,2,31,52,28,44,17];
const SECOND_KEY=[34,9,32,24,44,54,38,61,47,13,28,7,29,58,18,1,20,60,15,6,11,43,39,19,63,23,16,62,54,40,31,3,56,61,17,25,47,38,55,57,5,4,15,42,22,7,2,19,46,37,29,39,12,30,49,57,31,41,26,27,24,36,11,63,33,16,56,62,48,60,59,32,12,30,53,48,10,0,50,35,3,59,14,49,51,45,44,2,21,33,55,52,23,28,8,26];
const SUBKEY=[5,10,14,9,4,0,15,6,1,8,3,2,12,7,13,11,5,12,7,2,13,11,9,14,4,1,6,10,8,0,15,3,4,10,2,0,6,9,12,1,11,7,15,8,13,5,14,3,14,11,12,7,4,5,2,10,1,15,0,9,8,6,13,3];
/** 1段分の表。入力8ビットと、鍵6ビットから引く。 */
interface FastBox{
    input:Uint8Array;
    output:Uint8Array;
}
function prepare(boxes:Box[]):FastBox[]{
    return boxes.map(([table,inputs,outputs])=>{
        const input=new Uint8Array(256),output=new Uint8Array(64);
        for(let a=0;a<256;a++){
            inputs.forEach((bit,index)=>{
                if(bit>=0){input[a]|=(a>>bit&1)<<index;}
            });
        }
        for(let a=0;a<64;a++){
            const value=Number(table[a]);
            output[a]=(value&1)<<outputs[0]|(value>>1)<<outputs[1];
        }
        return {input,output};
    });
}
function round(value:number,boxes:FastBox[],at:number,key:number):number{
    return boxes[at].output[boxes[at].input[value]^(key&63)]
        |boxes[at+1].output[boxes[at+1].input[value]^(key>>6&63)]
        |boxes[at+2].output[boxes[at+2].input[value]^(key>>12&63)]
        |boxes[at+3].output[boxes[at+3].input[value]^(key>>18&63)];
}
/** 16ビットを、指定の8ビットずつ2つに分ける表と、戻す表。 */
interface Split{
    left:Uint8Array;
    right:Uint8Array;
    joinLeft:Uint16Array;
    joinRight:Uint16Array;
}
function split(a:number[],b:number[]):Split{
    const left=new Uint8Array(0x10000),right=new Uint8Array(0x10000),joinLeft=new Uint16Array(256),joinRight=new Uint16Array(256);
    for(let value=0;value<0x10000;value++){
        for(let bit=0;bit<8;bit++){
            left[value]|=(value>>b[bit]&1)<<bit;
            right[value]|=(value>>a[bit]&1)<<bit;
        }
    }
    for(let value=0;value<256;value++){
        for(let bit=0;bit<8;bit++){
            joinLeft[value]|=(value>>bit&1)<<a[bit];
            joinRight[value]|=(value>>bit&1)<<b[bit];
        }
    }
    return {left,right,joinLeft,joinRight};
}
function feistel(value:number,parts:Split,boxes:FastBox[],key:Uint32Array):number{
    let l=parts.left[value],r=parts.right[value];
    l^=round(r,boxes,0,key[0]);
    r^=round(l,boxes,4,key[1]);
    l^=round(r,boxes,8,key[2]);
    r^=round(l,boxes,12,key[3]);
    return parts.joinLeft[l]|parts.joinRight[r];
}
function expand(out:Uint32Array,low:number,high:number,bits:number[]):void{
    out.fill(0);
    for(let a=0;a<96;a++){
        const bit=bits[a];
        let word=low;
        if(bit>=32){word=high;}
        out[a/24|0]|=(word>>>(bit&31)&1)<<a%24;
    }
}
/** 入力が6本に満たない箱のために、鍵のビットを写す。 */
function copyBit(key:Uint32Array,index:number,from:number,shift:number):void{
    key[index]^=(key[index]>>>from&1)<<shift;
}
/** 命令として読むときの中身を作る。keyは20バイト。 */
export function decryptCps2(rom:Uint16Array,key:Uint8Array):Uint16Array{
    const decoded=new Uint16Array(10);
    for(let b=0;b<160;b++){
        const bit=(317-b)%160;
        if(key[bit>>3]>>((bit^7)&7)&1){decoded[b>>4]|=0x8000>>(b&15);}
    }
    const master0=(decoded[0]<<16|decoded[1])>>>0,master1=(decoded[2]<<16|decoded[3])>>>0;
    let lower=0,upper=(((~decoded[9]&0x3ff)<<14|0x3fff)+1)/2;
    if(decoded[9]===0xffff){
        //電池の切れた基板では、FF0000より後だけが暗号になる
        lower=0xff0000/2;
        upper=0xffffff>>1;
    }
    const out=rom.slice();
    if(lower>=rom.length){return out;}
    const boxes1=prepare(FIRST),boxes2=prepare(SECOND),parts1=split(FIRST_A,FIRST_B),parts2=split(SECOND_A,SECOND_B);
    const key1=new Uint32Array(4),key2=new Uint32Array(4);
    expand(key1,master0,master1,FIRST_KEY);
    copyBit(key1,0,1,4);
    copyBit(key1,0,2,5);
    copyBit(key1,0,8,11);
    copyBit(key1,1,0,5);
    copyBit(key1,1,8,11);
    copyBit(key1,2,1,5);
    copyBit(key1,2,8,11);
    for(let a=0;a<0x10000;a++){
        const seed=feistel(a,parts1,boxes1,key1);
        let sub0=master0,sub1=master1;
        for(let b=0;b<32;b++){
            sub0^=(seed>>SUBKEY[b]&1)<<b;
            sub1^=(seed>>SUBKEY[32+b]&1)<<b;
        }
        expand(key2,sub0>>>0,sub1>>>0,SECOND_KEY);
        copyBit(key2,0,0,5);
        copyBit(key2,0,6,11);
        copyBit(key2,1,0,5);
        copyBit(key2,1,1,4);
        copyBit(key2,2,2,5);
        copyBit(key2,2,3,4);
        copyBit(key2,2,7,11);
        copyBit(key2,3,1,5);
        for(let b=a;b<rom.length;b+=0x10000){
            if(b>=lower&&b<=upper){out[b]=feistel(rom[b],parts2,boxes2,key2);}
        }
    }
    return out;
}
