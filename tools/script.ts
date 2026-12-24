import {Pad} from "../src/core/machine.ts";
/** 自動確認用の操作。コインを入れて始め、右へ進みながら攻撃する。 */
export function script(frame:number):[number,number]{
    let pad=0;
    if(frame>=300&&frame<310){pad=Pad.coin;}
    //題名画面を抜けてキャラクターを選ぶまで、スタートと攻撃を交互に押す
    if(frame>=600&&frame<1100){
        if(frame%100<10){pad=Pad.start;}
        if(frame%100>=50&&frame%100<60){pad=Pad.button1;}
    }
    if(frame>=1100){
        //主に歩いて進み、ときどき攻撃する。立ち止まらないので敵が出てくる
        pad=Pad.right;
        if(frame%90<8){pad|=Pad.button1;}
    }
    return [pad,0];
}
