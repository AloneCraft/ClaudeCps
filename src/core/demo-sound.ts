import {Machine} from "./machine.ts";
import type {Settings} from "./machine.ts";
import type {RomSet} from "./romset.ts";
/**
 * 放置中のデモの音が、初めは切れている機種の、設定の置き場所。実際に動かして、音が出ることを確かめたものだけを載せる。
 * 並びは [設定の位置,音ありにするビット,目印の位置,目印,写しまでの間隔(無ければ0)]。
 * 目印はゲームが設定と一緒に書く名前で、合わない版には触らない。
 */
const PLACES:Record<string,[number,number,number,string,number]>={
    armwar:[3,1,29,"POWERED GEAR",48],
    avsp:[3,1,40,"PREDATOR",48],
    ddtod:[12,1,48,"DUNGEONS&DRAGONS",64],
    dino:[10,1,4,"CAD",0],
    dstlk:[31,1,44,"VAMP",48],
    msh:[3,1,40,"MSH",48],
    pang3:[18,0x20,60,"PAN3",64],
    punisher:[15,1,4,"PUNISHER",0],
    ssf2:[51,1,60,"SF2Q",64],
    ssf2t:[35,1,44,"SFX",48],
    wof:[10,1,4,"TK2Q",0],
    xmcota:[3,1,40,"XMEN",48]
};
/** 初めて動かしたゲームが、設定を書き終わるまでの画面数。調べた中でいちばん遅い機種は133。 */
const SETUP_FRAMES=200;
/** 記憶にある設定を、デモの音ありに変える。変える場所が分からなければ何もしない。 */
export function enableDemoSound(machine:Machine):boolean{
    const place=PLACES[machine.info.parent||machine.info.name],data=machine.eeprom.data;
    if(!place){return false;}
    const [at,bit,nameAt,name,copy]=place;
    if(String.fromCharCode(...data.subarray(nameAt,nameAt+name.length)).toUpperCase()!==name){return false;}
    data[at]|=bit;
    if(copy){data[at+copy]|=bit;}
    return true;
}
/** 初めて電源を入れる機械を作る。別の機械でゲーム自身の初期設定を書かせ、デモの音を入れてから移す。 */
export function createFreshMachine(roms:RomSet,settings:Settings):Machine{
    const machine=new Machine(roms,settings);
    if(PLACES[roms.info.parent||roms.info.name]){
        const trial=new Machine(roms,settings);
        for(let a=0;a<SETUP_FRAMES;a++){trial.runFrame(false);}
        if(enableDemoSound(trial)){machine.eeprom.data.set(trial.eeprom.data);}
    }
    return machine;
}
