//CPS1とCPS2の基板。機種ごとの違いは MAMEの cps1.cpp と cps2.cpp を参考にした。
//license:BSD-3-Clause
//copyright-holders:Paul Leaman, Andreas Naive, Nicola Salmoria
//ライセンスの全文は LICENSES.txt にある。
import {M68000} from "./m68000.ts";
import type {Bus68000} from "./m68000.ts";
import {Z80} from "./z80.ts";
import type {BusZ80} from "./z80.ts";
import {Eeprom} from "./eeprom.ts";
import type {GameInfo,RomSet} from "./romset.ts";
import {HEIGHT,Renderer,gfxBase} from "./video.ts";
import type {VideoState} from "./video.ts";
const LINES=262,VBLANK_LINE=240,FIRST_LINE=16;
/** 8MHzの画素を512x262個で1画面。 */
export const FRAME_RATE=8_000_000/(512*LINES);
/** QSoundの音のCPUは8MHz。1行がちょうど512サイクルになる。 */
const Z80_LINE=512,Z80_FRAME=Z80_LINE*LINES,Z80_IRQ=32000;
/** QSoundの部品が1サンプルを作る間隔(音のCPUのサイクル)。 */
const QSOUND_PERIOD=8_000_000/(60_000_000/2/1248);
/** 1人分の操作。機種表の操作の番号が、そのままビットの位置になる。 */
export const Pad={right:1,left:2,down:4,up:8,button1:16,button2:32,button3:64,start:128,coin:256,button4:512,button5:1024,button6:2048,test:4096,service:8192} as const;
/** 回すつまみを、ボタンで代用するときの向き。 */
const TURN_LEFT=Pad.button5,TURN_RIGHT=Pad.button6;
export interface Settings{
    /** 68000の速さの倍率。1で実機と同じ。 */
    speed:number;
    /** 初期値から変えたDIPスイッチ。 */
    dips:Record<string,number>;
}
export function defaultSettings():Settings{
    return {speed:1,dips:{}};
}
export interface SoundWrite{
    /** 画面の中の時刻。0から1まで。 */
    time:number;
    /** CPS1の音は指令の口(0か1)、QSoundは登録の番号。 */
    latch:number;
    value:number;
    /** 巻き戻して計算し直した画面の指令。本来の時刻は過ぎている。 */
    late?:boolean;
}
type StatePart=Uint8Array|Uint16Array|Int32Array|Uint32Array|Float64Array;
export type MachineState=StatePart[];
/** numbersの中の置き場所。 */
const CPU=0,EXTRA=24,SOUND_CPU=48,NUMBERS=80;
export class Machine implements Bus68000,VideoState{
    readonly info:GameInfo;
    readonly cpu:M68000;
    readonly eeprom:Eeprom;
    readonly ram=new Uint16Array(0x8000);
    readonly gfxRam=new Uint16Array(0x18000);
    readonly cpsA=new Uint16Array(0x20);
    readonly cpsB=new Uint16Array(0x20);
    readonly palette=new Uint32Array(0xc00);
    readonly objects:Uint16Array;
    readonly output=new Uint16Array(8);
    soundWrites:SoundWrite[]=[];
    pads:number[]=[0,0,0,0];
    frames=0;
    settings:Settings;
    readonly hasQsound:boolean;
    private readonly rom:Uint16Array;
    private readonly opcodes:Uint16Array;
    private readonly roms:RomSet;
    /** CPS2のスプライト用RAM。2面ある。 */
    private readonly objectRam=[new Uint16Array(0x1000),new Uint16Array(0x1000)];
    /** 基板に足されたRAM。使う機種だけが触る。 */
    private readonly extraRam=new Uint16Array(0x2000);
    private readonly soundCpu:Z80|null=null;
    private readonly soundRam=[new Uint8Array(0x1000),new Uint8Array(0x1000)];
    /** QSoundの各登録へ最後に書いた値。巻き戻した後に、鳴っている音とそろえるために使う。 */
    readonly soundRegisters=new Uint16Array(256);
    private readonly renderer:Renderer;
    private readonly kind:string;
    private readonly system:number;
    private readonly hackedInputs:boolean;
    private readonly eepromInCpsB:boolean;
    private readonly cpsBBase:number;
    private readonly cpsBMirror:number;
    private readonly lineCycles:number;
    private readonly numbers=new Float64Array(NUMBERS);
    private readonly parts:StatePart[];
    private portValues:Record<string,number>={};
    private overrun=0;
    private objectBank=0;
    private scanline1=0;
    private scanline2=0;
    private rasterCalls=0;
    private protection=0;
    private paddleOff=0;
    private readonly dials=[0,0];
    private readonly dialBase=[0,0];
    private soundBank=0;
    private soundReset=0;
    private soundTime=0;
    private soundRunTo=0;
    private soundNextIrq=0;
    private soundIrq=0;
    private soundReadyAt=0;
    private soundLatch=0;
    private frameStart=0;
    constructor(roms:RomSet,settings:Settings=defaultSettings()){
        this.roms=roms;
        this.info=roms.info;
        this.rom=roms.program;
        this.opcodes=roms.opcodes;
        this.settings=settings;
        this.kind=roms.info.machine;
        this.system=roms.info.system;
        this.renderer=new Renderer(roms);
        const {init}=roms.info;
        this.hasQsound=this.system===2||this.kind==="qsound";
        this.hackedInputs=init==="sf2hack"||init==="sf2rk"||["sf2m3","sf2cems6","sf2m10","varthb2","varthb3"].includes(this.kind);
        this.eepromInCpsB=init==="pang3"||init==="pang3b";
        this.cpsBBase=0x800140;
        this.cpsBMirror=0;
        if(init==="sf2ee"){this.cpsBBase=0x8001c0;}
        if(init==="sf2thndr"){this.cpsBMirror=0x8001c0;}
        let clock=10_000_000;
        if(this.system===2){
            //実機は16MHzだが、メモリの待ち時間の分だけ遅くなる
            clock=16_000_000*0.7375;
        }else if(this.kind!=="cps1_10MHz"&&this.kind!=="forgottn"&&this.kind!=="ganbare"&&this.kind!=="sf2cems6"){
            clock=12_000_000;
        }
        this.lineCycles=clock/FRAME_RATE/LINES;
        let objectWords=0x400,eepromWidth=16;
        if(this.system===2){objectWords=0x1000;}
        if(this.kind==="qsound"){eepromWidth=8;}
        this.objects=new Uint16Array(objectWords);
        this.eeprom=new Eeprom(eepromWidth);
        this.cpu=new M68000(this);
        if(this.hasQsound){this.soundCpu=new Z80(new SoundBus(this));}
        this.parts=[this.numbers,this.ram,this.gfxRam,this.cpsA,this.cpsB,this.objects,this.output,this.palette,this.eeprom.data,this.eeprom.state];
        if(this.system===2){this.parts.push(...this.objectRam);}
        if(this.system===2||this.kind==="sf2m10"){this.parts.push(this.extraRam);}
        if(this.hasQsound){this.parts.push(...this.soundRam,this.soundRegisters);}
        this.reset();
    }
    get frame():Uint32Array{
        return this.renderer.frame;
    }
    reset():void{
        for(const part of this.parts){
            if(part!==this.eeprom.data){part.fill(0);}
        }
        this.eeprom.reset();
        this.palette.fill(0xff000000);
        this.objects[3]=0xff00;
        if(this.system===2){this.objects[1]=0x8000;}
        this.cpsA.set([0x9200,0x9000,0x9040,0x9080,0x9100]);
        this.overrun=this.frames=this.objectBank=this.rasterCalls=this.protection=this.paddleOff=0;
        this.scanline1=this.scanline2=LINES;
        this.dials.fill(0);
        this.dialBase.fill(0);
        this.soundBank=this.soundReset=this.soundTime=this.soundRunTo=this.soundIrq=this.soundLatch=this.frameStart=0;
        this.soundNextIrq=Z80_IRQ;
        this.soundReadyAt=QSOUND_PERIOD*4;
        this.soundWrites=[];
        const clockRam=this.roms.timekeeper;
        if(clockRam){
            for(let a=0;a<this.ram.length;a++){this.ram[a]=clockRam[a];}
        }
        this.soundCpu?.reset();
        this.cpu.reset();
    }
    /** 1画面分進める。巻き戻しの再計算では描画を省く。 */
    runFrame(draw=true):void{
        this.soundWrites=[];
        this.readPads();
        const lineCycles=this.lineCycles*this.settings.speed;
        if(this.system===2){
            this.runCps2(lineCycles,draw);
        }else{
            this.runCps1(lineCycles,draw);
        }
        if(draw){this.renderer.finish(this);}
        if(this.system===1){
            //CPS1のスプライトは、1画面遅れて表示される
            const base=gfxBase(this.cpsA[0],0x800);
            this.objects.set(this.gfxRam.subarray(base,base+0x400));
        }
        this.frames++;
    }
    private runCps1(lineCycles:number,draw:boolean):void{
        this.cpu.irq=2;
        if(this.hasQsound||this.kind==="ganbare"){
            for(let line=0;line<LINES;line++){
                if(line===LINES-VBLANK_LINE&&this.kind==="ganbare"){this.cpu.irq=4;}
                this.overrun=this.cpu.run(lineCycles-this.overrun);
                this.runSound();
            }
        }else{
            this.overrun=this.cpu.run(Math.round(lineCycles*LINES)-this.overrun);
        }
        if(draw){this.renderer.render(this);}
    }
    private runCps2(lineCycles:number,draw:boolean):void{
        let drawn=0;
        for(let step=0;step<LINES;step++){
            const line=(VBLANK_LINE+step)%LINES;
            if(line===0){this.rasterCalls=0;}
            for(const index of [8,9]){
                if(this.cpsB[index]&0x8000){this.cpsB[index]&=0x1ff;}
                let target=this.scanline1;
                if(index===9){target=this.scanline2;}
                if(target===line||(target<line&&!this.rasterCalls)){
                    //画面の途中の割り込み。ここまでを今の設定で描いておく
                    this.cpsB[index]=0;
                    this.cpu.irq|=4;
                    this.rasterCalls++;
                    const until=Math.min(line+1-FIRST_LINE,HEIGHT);
                    if(draw&&step>=LINES-VBLANK_LINE&&until>drawn){
                        this.renderer.render(this,drawn,until);
                        drawn=until;
                    }
                }
            }
            if(line===VBLANK_LINE){
                this.cpsB[8]=this.scanline1;
                this.cpsB[9]=this.scanline2;
                this.cpu.irq|=2;
                this.objects.set(this.objectRam[this.objectBank]);
            }
            this.overrun=this.cpu.run(lineCycles-this.overrun);
            this.runSound();
        }
        if(draw){this.renderer.render(this,drawn,HEIGHT);}
    }
    /** 音のCPUを1行分進める。 */
    private runSound():void{
        const cpu=this.soundCpu;
        if(!cpu){return;}
        this.soundRunTo+=Z80_LINE;
        while(this.soundTime<this.soundRunTo){
            if(this.soundTime>=this.soundNextIrq){
                this.soundNextIrq+=Z80_IRQ;
                this.soundIrq=1;
            }
            if(this.soundReset){
                this.soundTime=this.soundRunTo;
                continue;
            }
            let used=0;
            if(this.soundIrq){
                used=cpu.interrupt();
                if(used){this.soundIrq=0;}
            }
            if(!used){used=cpu.step();}
            this.soundTime+=used;
        }
        if(this.soundRunTo-this.frameStart>=Z80_FRAME){this.frameStart=this.soundRunTo;}
    }
    /** 押されている操作から、入力の番地の値を作る。 */
    private readPads():void{
        const values:Record<string,number>={};
        for(const [name,[idle,bits]] of Object.entries(this.info.ports)){
            let value=this.settings.dips[name]??idle;
            for(const [mask,player,key] of bits){
                if((this.pads[player]??0)>>key&1){value^=mask;}
            }
            values[name]=value;
        }
        for(let player=0;player<2;player++){
            const dial=values["DIAL"+player],paddle=values["PADDLE"+(player+1)];
            if(dial===undefined&&paddle===undefined){continue;}
            let speed=20,range=0xfff;
            if(paddle!==undefined){
                speed=6;
                range=0xff;
            }
            const pad=this.pads[player]??0;
            if(pad&TURN_LEFT){this.dials[player]=(this.dials[player]-speed)&range;}
            if(pad&TURN_RIGHT){this.dials[player]=(this.dials[player]+speed)&range;}
        }
        this.portValues=values;
    }
    read8(address:number):number{
        const word=this.read16(address&~1);
        if(address&1){return word&0xff;}
        return word>>>8;
    }
    fetch16(address:number):number{
        address&=0xfffffe;
        if(address<0x400000){return this.opcodes[address>>>1];}
        return this.read16(address);
    }
    read16(address:number):number{
        address&=0xfffffe;
        if(address<0x400000){return this.rom[address>>>1];}
        if(address>=0xff0000){return this.ram[(address&0xffff)>>>1];}
        if(address>=0x900000&&address<0x930000){return this.gfxRam[(address-0x900000)>>>1];}
        if(this.system===2){return this.readCps2(address);}
        if(address>=0x800000&&address<0x800200){return this.readIo(address-0x800000);}
        return this.readOther(address);
    }
    write8(address:number,value:number):void{
        address&=0xffffff;
        const word=value<<8|value;
        if(address&1){
            this.write(address&~1,word,0x00ff);
        }else{
            this.write(address,word,0xff00);
        }
    }
    write16(address:number,value:number):void{
        address&=0xfffffe;
        if(address>=0xff0000){
            this.ram[(address&0xffff)>>>1]=value;
            if(this.kind.startsWith("dead")&&address>=0xfffff0&&address<0xfffffc){this.output[(address&15)>>1]=value;}
        }else if(address>=0x900000&&address<0x930000){
            this.gfxRam[(address-0x900000)>>>1]=value;
        }else{
            this.write(address,value,0xffff);
        }
    }
    /** maskは書かれるバイト。0xff00は上位だけ、0x00ffは下位だけ。 */
    private write(address:number,value:number,mask:number):void{
        if(address>=0xff0000){
            const at=(address&0xffff)>>>1;
            this.ram[at]=this.ram[at]&~mask|value&mask;
            if(this.kind.startsWith("dead")&&address>=0xfffff0&&address<0xfffffc){this.output[(address&15)>>1]=this.ram[at];}
        }else if(address>=0x900000&&address<0x930000){
            const at=(address-0x900000)>>>1;
            this.gfxRam[at]=this.gfxRam[at]&~mask|value&mask;
        }else if(this.system===2){
            this.writeCps2(address,value,mask);
        }else if(address>=0x800000&&address<0x800200){
            this.writeIo(address-0x800000,value,mask);
        }else{
            this.writeOther(address,value,mask);
        }
    }
    private port(name:string):number{
        return this.portValues[name]??0xffff;
    }
    /** 2つのバイトに同じ値が出る、海賊版の配線。 */
    private doubled(name:string):number{
        const value=this.port(name)&0xff;
        return value<<8|value;
    }
    private system1(index:number):number{
        const name=["IN0","DSWA","DSWB","DSWC"][index];
        if(this.hackedInputs){return this.doubled(name);}
        return (this.port(name)&0xff)<<8|0xff;
    }
    private readIo(offset:number):number{
        if(this.kind==="sf2m3"||this.kind==="sf2cems6"){
            if(offset===0x10){return this.port("IN1");}
            if(offset>=0x28&&offset<0x30){return this.system1((offset-0x28)>>1);}
            if(offset===0x186){return this.doubled("IN2");}
        }else{
            if(offset<8){return this.port("IN1");}
            if(offset>=0x18&&offset<0x20){return this.system1((offset-0x18)>>1);}
        }
        if(this.kind==="forgottn"){
            if(offset===0x52||offset===0x54){return 0xff00|this.dial(0,(offset-0x52)>>1);}
            if(offset===0x5a||offset===0x5c){return 0xff00|this.dial(1,(offset-0x5a)>>1);}
        }
        if(this.eepromInCpsB&&offset===0x17a){return this.eeprom.output;}
        const register=this.cpsBOffset(0x800000+offset);
        if(register>=0){return this.readCpsB(register);}
        return 0xffff;
    }
    private dial(player:number,part:number):number{
        const value=(this.dials[player]-this.dialBase[player])&0xfff;
        return value>>(part*8)&0xff;
    }
    /** CPS-Bの中の位置(バイト)。範囲の外なら-1。 */
    private cpsBOffset(address:number):number{
        const offset=address-this.cpsBBase;
        if(offset>=0&&offset<0x40){return offset;}
        if(this.cpsBMirror){
            const other=address-this.cpsBMirror;
            if(other>=0&&other<0x40){return other;}
        }
        return -1;
    }
    private readCpsB(offset:number):number{
        const {config}=this.info,cpsB=this.cpsB;
        if(offset===config.idAddress){return config.idValue;}
        const [factor1,factor2,low,high]=config.multiply;
        if(factor1>=0){
            if(offset===low){return Math.imul(cpsB[factor1>>1],cpsB[factor2>>1])&0xffff;}
            if(offset===high){return Math.imul(cpsB[factor1>>1],cpsB[factor2>>1])>>>16;}
        }
        if(config.in2&&offset===config.in2){return this.port("IN2");}
        if(config.in3&&offset===config.in3){return this.port("IN3");}
        if(this.system===2&&(offset===0x10||offset===0x12)){return cpsB[offset>>1];}
        return 0xffff;
    }
    private writeCpsA(register:number,value:number,mask:number):void{
        if(register>=0x20){return;}
        if(this.kind==="varthb2"){
            const fixed=[0x9100,0x90c0,0x9040,0x9080,-1,0x9000][register]??-1;
            if(fixed>=0){
                this.cpsA[register]=fixed;
                return;
            }
        }
        this.cpsA[register]=this.cpsA[register]&~mask|value&mask;
        if(register===5){this.renderer.buildPalette(this);}
    }
    private writeCpsB(register:number,value:number,mask:number):void{
        const cpsB=this.cpsB;
        cpsB[register]=cpsB[register]&~mask|value&mask;
        if(this.system===2){
            if(register===8){this.scanline1=cpsB[8]&0x1ff;}
            if(register===9){this.scanline2=cpsB[9]&0x1ff;}
        }
    }
    private writeEeprom(value:number):void{
        this.eeprom.write(value>>7&1,value>>6&1,value&1);
    }
    private command(latch:number,value:number,mask:number):void{
        let byte=value&0xff;
        if(!(mask&0xff)){
            if(latch===1){return;}
            byte=value>>8;
        }
        let time=this.cpu.cycles/(this.lineCycles*this.settings.speed*LINES);
        time=Math.min(1,Math.max(0,time));
        this.soundWrites.push({time,latch,value:byte});
    }
    private writeIo(offset:number,value:number,mask:number):void{
        if(offset>=0x100&&offset<0x140){
            this.writeCpsA((offset-0x100)>>1,value,mask);
            return;
        }
        const register=this.cpsBOffset(0x800000+offset);
        if(register>=0){
            if(this.eepromInCpsB&&offset===0x17a){
                if(mask&0xff){this.writeEeprom(value);}
                return;
            }
            this.writeCpsB(register>>1,value,mask);
            return;
        }
        if(this.kind==="sf2m3"||this.kind==="sf2cems6"){
            if(offset>=0x190&&offset<0x1a0){
                this.command(offset>>3&1,value,mask);
            }else if(offset>=0x1a0&&offset<0x1c4){
                this.writeCpsA((offset-0x1a0)>>1,value,mask);
            }else if(offset===0x1c4){
                this.writeCpsB(0x0a,value,0xffff);
            }
            return;
        }
        if(this.kind==="sf2m10"&&offset>=0x1a2&&offset<0x1b4){
            this.writeCpsA((offset-0x1a2)>>1,value,mask);
            return;
        }
        if(this.kind==="forgottn"&&mask&0xff){
            if(offset===0x40){this.dialBase[0]=this.dials[0];}
            if(offset===0x48){this.dialBase[1]=this.dials[1];}
        }
        if(offset>=0x180&&offset<0x190&&!this.hasQsound){this.command(offset>>3&1,value,mask);}
    }
    private readOther(address:number):number{
        if(this.kind==="qsound"){
            if(address<0xf00000){return 0xffff;}
            if(address<0xf10000){
                const rom=this.roms.extraRom;
                if(!rom){return 0;}
                return 0xff00|rom[(address&0xffff)>>1];
            }
            if(address>=0xf18000&&address<0xf1a000){return 0xff00|this.soundRam[0][address>>1&0xfff];}
            if(address===0xf1c000){return this.port("IN2");}
            if(address===0xf1c002){return this.port("IN3");}
            if(address===0xf1c006){return this.eeprom.output;}
            if(address>=0xf1e000&&address<0xf20000){return 0xff00|this.soundRam[1][address>>1&0xfff];}
            return 0xffff;
        }
        if(this.kind==="varthb3"){
            if(address>=0x880000&&address<0x880008){return this.port("IN1");}
            if(address>=0x880008&&address<0x880010){return this.system1((address-0x880008)>>1);}
        }
        if(this.kind==="sf2m10"){
            if(address===0xf1c000){return this.doubled("IN2");}
            if(address>=0xfeff00&&address<0xff0000){return this.extraRam[(address&0xff)>>1];}
        }
        switch(this.info.init){
            case "sf2ceblp":
                if(address===0x57a2b0){
                    if(this.protection===0){return 0x1992;}
                    if(this.protection===4){return 0x0408;}
                }
                break;
            case "pang3b4":
                if(address===0x57a2b0){
                    if((this.protection&0xff)<=7){return (this.protection&0xff)+0x20;}
                    if(this.protection===0x17){return 0x7321;}
                }
                break;
            case "dinohunt":
                if(address>=0xf18000&&address<0xf1a000){return 0xff;}
                if(address===0xfc0000){return this.port("IN2");}
                break;
        }
        return 0xffff;
    }
    private writeOther(address:number,value:number,mask:number):void{
        if(this.kind==="qsound"){
            if(!(mask&0xff)){return;}
            if(address>=0xf18000&&address<0xf1a000){
                this.soundRam[0][address>>1&0xfff]=value;
            }else if(address>=0xf1e000&&address<0xf20000){
                this.soundRam[1][address>>1&0xfff]=value;
            }else if(address===0xf1c006){
                this.writeEeprom(value);
            }
            return;
        }
        if(this.kind==="sf2m10"&&address>=0xfeff00&&address<0xff0000){
            const at=(address&0xff)>>1;
            this.extraRam[at]=this.extraRam[at]&~mask|value&mask;
        }
        if(address===0x5762b0){this.protection=this.protection&~mask|value&mask;}
    }
    private readCps2(address:number):number{
        if(address>=0x618000&&address<0x61a000){return 0xff00|this.soundRam[0][address>>1&0xfff];}
        if(address>=0x708000&&address<0x710000){return this.objectRam[this.objectBank^1][address>>1&0xfff];}
        if(address>=0x660000&&address<0x664000){return this.extraRam[(address&0x3fff)>>1];}
        if(address<0x40000c){return this.output[(address&15)>>1];}
        if(address>=0x800000&&address<0x804200){
            //入力と画像の設定は、804xxxと800xxxの両方から見える
            const offset=address&0x3ff;
            if(offset>=0x140&&offset<0x180){return this.readCpsB(offset-0x140);}
            switch(address){
                case 0x804000:
                    if(this.info.init==="pzloop2"&&!this.paddleOff){return this.dials[0]|this.dials[1]<<8;}
                    return this.port("IN0");
                case 0x804010:return this.port("IN1");
                case 0x804020:return this.port("IN2")&~1|this.eeprom.output;
                case 0x804030:
                    //音量は最大。上位は、追加のメモリや通信の部品が無いことを示す
                    if(this.info.init==="singbrd"){return 0xd000;}
                    return 0xe021;
            }
        }
        return 0xffff;
    }
    private writeCps2(address:number,value:number,mask:number):void{
        const put=(array:Uint16Array,at:number)=>{array[at]=array[at]&~mask|value&mask;};
        if(address>=0x700000&&address<0x702000){
            put(this.objectRam[this.objectBank],address>>1&0xfff);
        }else if(address>=0x708000&&address<0x710000){
            put(this.objectRam[this.objectBank^1],address>>1&0xfff);
        }else if(address>=0x618000&&address<0x61a000){
            if(mask&0xff){this.soundRam[0][address>>1&0xfff]=value;}
        }else if(address>=0x660000&&address<0x664000){
            put(this.extraRam,(address&0x3fff)>>1);
        }else if(address>=0x400000&&address<0x40000c){
            put(this.output,(address&15)>>1);
        }else if(address>=0x800000&&address<0x804200){
            const offset=address&0x3ff;
            if(offset>=0x100&&offset<0x140){
                this.writeCpsA((offset-0x100)>>1,value,mask);
            }else if(offset>=0x140&&offset<0x180){
                this.writeCpsB((offset-0x140)>>1,value,mask);
            }else if(address===0x804040){
                this.writeControl(value,mask);
            }else if(address===0x8040e0){
                if(mask&0xff){this.objectBank=value&1;}
            }
        }
    }
    private writeControl(value:number,mask:number):void{
        if(mask&0xff00){this.eeprom.write(value>>14&1,value>>13&1,value>>12&1);}
        if(mask&0xff){
            const reset=+!(value&8);
            if(this.soundReset&&!reset){this.soundCpu!.reset();}
            this.soundReset=reset;
            this.paddleOff=value&2;
        }
    }
    /** 音のCPUから見た番地。 */
    soundRead(address:number):number{
        if(address<0x8000){return this.roms.sound[address];}
        if(address<0xc000){return this.roms.sound[0x10000+this.soundBank*0x4000+(address&0x3fff)];}
        if(address<0xd000){return this.soundRam[0][address&0xfff];}
        if(address>=0xf000){return this.soundRam[1][address&0xfff];}
        if(address===0xd007&&this.soundTime>=this.soundReadyAt){return 0x80;}
        return 0;
    }
    soundFetch(address:number):number{
        if(address<0x8000){return this.roms.soundOpcodes[address];}
        return this.soundRead(address);
    }
    soundWrite(address:number,value:number):void{
        if(address>=0xf000){
            this.soundRam[1][address&0xfff]=value;
        }else if(address>=0xc000&&address<0xd000){
            this.soundRam[0][address&0xfff]=value;
        }else if(address===0xd000){
            this.soundLatch=this.soundLatch&0xff|value<<8;
        }else if(address===0xd001){
            this.soundLatch=this.soundLatch&0xff00|value;
        }else if(address===0xd002){
            this.soundRegisters[value]=this.soundLatch;
            this.soundWrites.push({time:Math.min(1,(this.soundTime-this.frameStart)/Z80_FRAME),latch:value,value:this.soundLatch});
            //書いた後は、次のサンプルを作るまで待たせる
            this.soundReadyAt=(Math.floor(this.soundTime/QSOUND_PERIOD)+1)*QSOUND_PERIOD;
        }else if(address===0xd003){
            this.soundBank=value&15;
            if(0x10000+this.soundBank*0x4000>=this.roms.sound.length){this.soundBank=0;}
        }
    }
    /** 状態を保存する。巻き戻しで毎画面使うので、配列の写しだけで作る。 */
    saveState(into?:MachineState):MachineState{
        const state=into??this.createState(),cpu=this.cpu,numbers=this.numbers;
        numbers.set(cpu.d,CPU);
        numbers.set(cpu.a,CPU+8);
        numbers.set([cpu.pc,cpu.getSr(),cpu.otherSp,+cpu.stopped,cpu.irq,this.overrun,this.frames],CPU+16);
        numbers.set([this.objectBank,this.scanline1,this.scanline2,this.rasterCalls,this.protection,this.paddleOff,...this.dials,...this.dialBase,
            this.soundBank,this.soundReset,this.soundTime,this.soundRunTo,this.soundNextIrq,this.soundIrq,this.soundReadyAt,this.soundLatch,this.frameStart],EXTRA);
        this.soundCpu?.saveTo(numbers,SOUND_CPU);
        this.parts.forEach((part,index)=>state[index].set(part));
        return state;
    }
    loadState(state:MachineState):void{
        this.parts.forEach((part,index)=>part.set(state[index]));
        const cpu=this.cpu,value=this.numbers;
        //先にSRを戻す。スタックの切り替えが起きても、後で上書きする
        cpu.setSr(value[CPU+17]);
        cpu.d.set(value.subarray(CPU,CPU+8));
        cpu.a.set(value.subarray(CPU+8,CPU+16));
        cpu.pc=value[CPU+16];
        cpu.otherSp=value[CPU+18];
        cpu.stopped=value[CPU+19]!==0;
        [cpu.irq,this.overrun,this.frames]=value.subarray(CPU+20,CPU+23);
        const extra=value.subarray(EXTRA,EXTRA+19);
        [this.objectBank,this.scanline1,this.scanline2,this.rasterCalls,this.protection,this.paddleOff,this.dials[0],this.dials[1],this.dialBase[0],this.dialBase[1],
            this.soundBank,this.soundReset,this.soundTime,this.soundRunTo,this.soundNextIrq,this.soundIrq,this.soundReadyAt,this.soundLatch,this.frameStart]=extra;
        this.soundCpu?.loadFrom(value,SOUND_CPU);
    }
    createState():MachineState{
        return this.parts.map(part=>part.slice());
    }
    /** 状態を通信で送るためのバイト列にする。 */
    packState():Uint8Array{
        const state=this.saveState();
        const out=new Uint8Array(state.reduce((sum,part)=>sum+part.byteLength,0));
        let at=0;
        for(const part of state){
            out.set(new Uint8Array(part.buffer,part.byteOffset,part.byteLength),at);
            at+=part.byteLength;
        }
        return out;
    }
    unpackState(data:Uint8Array):void{
        const state=this.createState();
        if(data.length!==state.reduce((sum,part)=>sum+part.byteLength,0)){throw new Error("状態のデータの長さが違います。");}
        let at=0;
        for(const part of state){
            new Uint8Array(part.buffer,part.byteOffset,part.byteLength).set(data.subarray(at,at+part.byteLength));
            at+=part.byteLength;
        }
        this.loadState(state);
    }
    /** ずれを調べるための照合値。 */
    checksum():number{
        let hash=0x811c9dc5;
        const mix=(value:number)=>{hash=Math.imul(hash^value,0x01000193);};
        for(const value of this.ram){mix(value);}
        for(let a=0;a<this.gfxRam.length;a+=7){mix(this.gfxRam[a]);}
        if(this.hasQsound){
            for(const value of this.soundRam[1]){mix(value);}
        }
        for(const value of this.eeprom.data){mix(value);}
        mix(this.cpu.pc);
        return hash>>>0;
    }
}
class SoundBus implements BusZ80{
    private readonly machine:Machine;
    constructor(machine:Machine){
        this.machine=machine;
    }
    read(address:number):number{
        return this.machine.soundRead(address);
    }
    fetch(address:number):number{
        return this.machine.soundFetch(address);
    }
    write(address:number,value:number):void{
        this.machine.soundWrite(address,value);
    }
}
