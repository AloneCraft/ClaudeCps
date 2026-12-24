//Kabuki(音のCPUに入っている暗号)を解く。MAMEの kabuki.cpp をもとにした。
//license:BSD-3-Clause
//copyright-holders:Nicola Salmoria
//ライセンスの全文は LICENSES.txt にある。
type Key=[number,number,number,number];
/** 並びは 入れ替え1,入れ替え2,番地,反転。 */
export const KABUKI_KEYS:Record<string,Key|undefined>={
    wof:[0x01234567,0x54163072,0x5151,0x51],
    dino:[0x76543210,0x24601357,0x4343,0x43],
    punisher:[0x67452103,0x75316024,0x2222,0x22],
    slammast:[0x54321076,0x65432107,0x3131,0x19]
};
/** 隣り合う2ビットを、選ばれた組だけ入れ替える。 */
function swap(value:number,shifts:number[],select:number):number{
    for(let pair=0;pair<4;pair++){
        if(select>>(shifts[pair]&7)&1){
            const low=1<<pair*2,high=low*2;
            value=(value&~(low|high))|(value&low)<<1|(value&high)>>1;
        }
    }
    return value;
}
function rotate(value:number):number{
    return (value&0x7f)<<1|value>>7;
}
function digits(key:number,shift:number,reverse:boolean):number[]{
    const list=[key>>>shift,key>>>shift+4,key>>>shift+8,key>>>shift+12];
    if(reverse){list.reverse();}
    return list;
}
/** 先頭32KBを解く。データはromへ書き戻し、命令は別の配列で返す。 */
export function kabukiDecode(rom:Uint8Array,[key1,key2,addressKey,xor]:Key):Uint8Array{
    const steps=[digits(key1,0,false),digits(key1,16,true),digits(key2,0,true),digits(key2,16,false)];
    const decode=(value:number,select:number)=>{
        const low=select&0xff,high=select>>8&0xff;
        value=rotate(swap(value,steps[0],low));
        value=rotate(swap(value,steps[1],low)^xor);
        value=rotate(swap(value,steps[2],high));
        return swap(value,steps[3],high);
    };
    const opcodes=new Uint8Array(0x8000);
    for(let a=0;a<0x8000;a++){
        const value=rom[a];
        opcodes[a]=decode(value,a+addressKey);
        rom[a]=decode(value,(a^0x1fc0)+addressKey+1);
    }
    return opcodes;
}
