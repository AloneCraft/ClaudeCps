import {Pad} from "../src/core/machine.ts";
/** 自動確認用の操作。コインを入れて始め、右へ進みながら攻撃する。 */
export function script(frame:number):[number,number]{
    let pad=0;
    if(frame>=300&&frame<310){pad=Pad.coin;}
    //題名画面を抜けてキャラクターを選ぶまで、スタートと攻撃を交互に押す
    if(frame>=600&&frame<1100){
        if(frame%100<10){pad=Pad.start;}
        if(frame%100>=50&&frame%100<60){pad=Pad.attack;}
    }
    if(frame>=1100){
        pad=Pad.right;
        if(frame%12<4){pad|=Pad.attack;}
        if(frame%240<60){pad|=Pad.up;}
        if(frame%240>=120&&frame%240<180){pad|=Pad.down;}
    }
    return [pad,0];
}
