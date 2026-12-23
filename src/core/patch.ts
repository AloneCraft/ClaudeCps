import type {Machine} from "./machine.ts";
/** 改造の版。通信相手と同じでないと一緒に遊べない。 */
export const PATCH_VERSION=2;
//ファイナルファイト(World)の番地。作業RAMは0xFF8000が基準。
/** 敵の枠。0xC0バイトずつ13個。 */
export const ENEMY_BASE=0xff86e8,ENEMY_SIZE=0xc0,ENEMY_SLOTS=13;
/** 空き枠の数と、空き枠の一覧の先頭を指す場所。 */
const FREE_COUNT=0xffcf10,FREE_TOP=0xffcf12;
/** 画面に出ている敵の数。種類0〜2は合計、3〜6は種類ごと。 */
const ALIVE_TOTAL=0xff1154,ALIVE_BY_TYPE=0xff1155;
/** 画面の左端の位置。 */
const CAMERA_X=0xff8412;
/** 元からの敵のために空けておく枠の数。 */
const RESERVE=4;
//拡張RAMの使い方(語の位置)
const LOG_COUNT=0,LOG=1,LOG_SIZE=64,RESET_COUNT=0x80,RESET_SEEN=0x81,QUEUE_COUNT=0x82,LIST_COUNT=0x83,LIST_SEEN=0x84,LIST_AGE=0x85,QUEUE=0x100,QUEUE_SIZE=256;
/** 複製するときに写す項目(枠内のバイト位置)。位置のXは別に扱う。 */
const FIELDS=[0x00,0x0a,0x0b,0x13,0x14,0x15,0x36,0x60,0x62];
const ENTRY_WORDS=8;
const CAVE=0xe0000;
/** 拡張したスプライト一覧。実機の256個を1024個にする。2面分を交互に使う。 */
const SPRITES=1024,LIST_FIRST=0xa04000,LIST_SECOND=0xa06000;
function poke(rom:Uint16Array,address:number,expected:number[],replaced:number[]):void{
    const at=address>>>1;
    for(let a=0;a<expected.length;a++){
        if(rom[at+a]!==expected[a]){throw new Error(`改造できないROMです。(番地 ${address.toString(16)})`);}
    }
    rom.set(replaced,at);
}
/** 読み込んだ写しのROMだけを書き換える。ファイルは変えない。 */
function patchProgram(rom:Uint16Array):void{
    //画面に出る敵の数の上限をなくす。数える処理は残す
    poke(rom,0x3e6c,[0x642e],[0x4e71]);
    poke(rom,0x3e92,[0x6408],[0x4e71]);
    //敵の枠を取ったら、どの枠かを拡張RAMへ書き残す
    poke(rom,0x386e,[0x536d,0x4f10,0x7000,0x4e75],[0x4ef9,CAVE>>>16,CAVE&0xffff,0x4e71]);
    rom.set([
        0x536d,0x4f10,                  //subq.w #1,($4f10,A5)
        0x2f08,                         //move.l A0,-(A7)
        0x3039,0x00a0,LOG_COUNT*2,      //move.w $a00000.l,D0
        0x0240,LOG_SIZE-1,              //andi.w #63,D0
        0x5279,0x00a0,LOG_COUNT*2,      //addq.w #1,$a00000.l
        0x41f9,0x00a0,LOG*2,            //lea $a00002.l,A0
        0xd040,                         //add.w D0,D0
        0x318c,0x0000,                  //move.w A4,(A0,D0.w)
        0x205f,                         //movea.l (A7)+,A0
        0x7000,0x4e75                   //moveq #0,D0 / rts
    ],CAVE>>>1);
    //敵の枠を作り直したら数える。順番待ちを捨てる合図にする
    const second=CAVE+0x100;
    poke(rom,0x987c,[0x43ed,0x06e8,0x45ed,0xb300],[0x4ef9,second>>>16,second&0xffff,0x4e71]);
    rom.set([
        0x5279,0x00a0,RESET_COUNT*2,    //addq.w #1,$a00100.l
        0x43ed,0x06e8,0x45ed,0xb300,    //元の2命令
        0x4ef9,0x0000,0x9884            //jmp $9884.l
    ],second>>>1);
    //スプライト一覧の作り先を拡張RAMへ移し、上限を広げる
    const third=CAVE+0x200;
    poke(rom,0x165bc,[0x3b7c,0x0100,0x0090,0x3b7c,0x0100,0x0092,0x4df9,0x0090,0x0000],[0x4ef9,third>>>16,third&0xffff,0x4e71,0x4e71,0x4e71,0x4e71,0x4e71,0x4e71]);
    poke(rom,0x165d6,[0x4df9,0x0090,0x4000],[0x4df9,LIST_SECOND>>>16,LIST_SECOND&0xffff]);
    rom.set([
        0x5279,0x00a0,LIST_COUNT*2,                     //addq.w #1,$a00106.l
        0x3b7c,SPRITES,0x0090,0x3b7c,SPRITES,0x0092,    //残り数を1024にする
        0x4df9,LIST_FIRST>>>16,LIST_FIRST&0xffff,       //lea $a04000.l,A6
        0x4ef9,0x0001,0x65ce                            //jmp $165ce.l
    ],third>>>1);
}
/** 通常の描画処理が動いている間は拡張した一覧を表示する。演出などは実機どおりの一覧を使う。 */
function chooseList(machine:Machine):void{
    const extra=machine.extra;
    if(extra[LIST_COUNT]!==extra[LIST_SEEN]){
        extra[LIST_SEEN]=extra[LIST_COUNT];
        extra[LIST_AGE]=0;
    }else if(extra[LIST_AGE]<0xffff){
        extra[LIST_AGE]++;
    }
    if(!extra[LIST_COUNT]||extra[LIST_AGE]>8){
        machine.extraObjects=-1;
        return;
    }
    let list=LIST_FIRST;
    if(machine.cpsA[0]&0x40){list=LIST_SECOND;}
    machine.extraObjects=(list&0xffff)>>>1;
}
/** 敵の種類ごとの数を増やす。倒れたときに元の処理が減らす。 */
function count(machine:Machine,type:number):void{
    if(type>=7){return;}
    let address=ALIVE_TOTAL;
    if(type>=3){address=ALIVE_BY_TYPE+type-3;}
    machine.write8(address,(machine.read8(address)+1)&0xff);
}
/** 新しく出た敵を順番待ちに入れる。 */
function collect(machine:Machine):void{
    const extra=machine.extra;
    const total=Math.min(extra[LOG_COUNT],LOG_SIZE);
    for(let a=0;a<total;a++){
        const slot=0xff0000|extra[LOG+a];
        const index=(slot-ENEMY_BASE)/ENEMY_SIZE;
        if(!Number.isInteger(index)||index<0||index>=ENEMY_SLOTS){continue;}
        if(!machine.read8(slot)||extra[QUEUE_COUNT]>=QUEUE_SIZE){continue;}
        const at=QUEUE+extra[QUEUE_COUNT]++*ENTRY_WORDS;
        //画面の左端からの位置で覚える
        extra[at]=(machine.read16(slot+6)-machine.read16(CAMERA_X))&0xffff;
        for(let f=0;f<FIELDS.length;f++){
            const word=at+1+(f>>1),value=machine.read8(slot+FIELDS[f]);
            if(f&1){
                extra[word]|=value;
            }else{
                extra[word]=value<<8;
            }
        }
    }
    extra[LOG_COUNT]=0;
}
/** 空き枠があれば、順番待ちの敵を出す。 */
function release(machine:Machine):void{
    const extra=machine.extra;
    let done=0;
    while(done<extra[QUEUE_COUNT]&&machine.read16(FREE_COUNT)>RESERVE){
        const at=QUEUE+done*ENTRY_WORDS;
        const top=(machine.read16(FREE_TOP)<<16|machine.read16(FREE_TOP+2))>>>0;
        const slot=0xff0000|machine.read16(top);
        machine.write16(top,0);
        machine.write16(FREE_TOP+2,(top+2)&0xffff);
        machine.write16(FREE_COUNT,machine.read16(FREE_COUNT)-1);
        for(let f=0;f<FIELDS.length;f++){
            const word=extra[at+1+(f>>1)];
            let value=word&0xff;
            if(!(f&1)){value=word>>8;}
            machine.write8(slot+FIELDS[f],value);
        }
        //元の敵と重ならないよう、横へずらす。画面の外の敵は外側へ
        let offset=extra[at]<<16>>16;
        if(offset>=0xc0){
            offset+=0x20;
        }else{
            offset-=0x20;
        }
        machine.write16(slot+6,(machine.read16(CAMERA_X)+offset)&0xffff);
        //枠の区分は敵(2)
        machine.write8(slot+0x12,2);
        count(machine,machine.read8(slot+0x13));
        done++;
    }
    if(done){
        extra.copyWithin(QUEUE,QUEUE+done*ENTRY_WORDS,QUEUE+extra[QUEUE_COUNT]*ENTRY_WORDS);
        extra[QUEUE_COUNT]-=done;
    }
}
/** 画面ごとの処理。状態はすべて作業RAMと拡張RAMに置く(巻き戻しに含まれる)。 */
function update(machine:Machine):void{
    const extra=machine.extra;
    if(extra[RESET_COUNT]!==extra[RESET_SEEN]){
        extra[RESET_SEEN]=extra[RESET_COUNT];
        extra[QUEUE_COUNT]=0;
    }
    collect(machine);
    release(machine);
    chooseList(machine);
}
/** 敵を倍増する改造を入れる。 */
export function applyPatches(machine:Machine):void{
    patchProgram(machine.rom);
    machine.objects=new Uint16Array(SPRITES*4);
    machine.afterFrame=update;
}
/** 順番待ちの敵の数。確認用。 */
export function queuedEnemies(machine:Machine):number{
    return machine.extra[QUEUE_COUNT];
}
