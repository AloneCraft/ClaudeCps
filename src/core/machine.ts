import {M68000} from "./m68000.ts";
import type {Bus68000} from "./m68000.ts";
import type {RomSet} from "./romset.ts";
import {Renderer,buildPalette,gfxBase} from "./video.ts";
import type {VideoState} from "./video.ts";
export const CPU_CLOCK=10_000_000;
/** 8MHzの画素を512x262個で1画面。 */
export const FRAME_RATE=8_000_000/(512*262);
export const CYCLES_PER_FRAME=Math.round(CPU_CLOCK/FRAME_RATE);
/** 1人分の操作。 */
export const Pad={right:1,left:2,down:4,up:8,attack:16,jump:32,button3:64,start:128,coin:256} as const;
export interface Settings{
    /** 68000の速さの倍率。1で実機と同じ。 */
    speed:number;
    /** DIPスイッチ3組。 */
    dips:[number,number,number];
}
export function defaultSettings():Settings{
    return {speed:1,dips:[0xff,0xf4,0x9f]};
}
export interface SoundWrite{
    /** 画面の先頭から数えた68000のサイクル。 */
    cycle:number;
    latch:number;
    value:number;
}
const EXTRA_WORDS=0x8000;
export class Machine implements Bus68000,VideoState{
    readonly cpu:M68000;
    readonly rom:Uint16Array;
    readonly gfx:Uint8Array;
    readonly ram=new Uint16Array(0x8000);
    /** 改造プログラムが使う拡張RAM(0xA00000〜)。 */
    readonly extra=new Uint16Array(EXTRA_WORDS);
    readonly gfxRam=new Uint16Array(0x18000);
    readonly cpsA=new Uint16Array(0x20);
    readonly cpsB=new Uint16Array(0x20);
    readonly palette=new Uint32Array(0xc00);
    /** 1画面に扱えるスプライト数。実機は256。改造時は増やす。 */
    objects=new Uint16Array(0x400);
    /** 改造時、スプライト一覧を拡張RAMのこの位置(語)から読む。-1なら実機どおり。 */
    extraObjects=-1;
    readonly latch=new Uint8Array(2);
    soundWrites:SoundWrite[]=[];
    pads:[number,number]=[0,0];
    frames=0;
    settings:Settings;
    /** 改造が画面ごとに行う処理。 */
    afterFrame:((machine:Machine)=>void)|null=null;
    private overrun=0;
    private readonly renderer=new Renderer();
    constructor(roms:RomSet,settings:Settings=defaultSettings()){
        this.rom=roms.program.slice();
        this.gfx=roms.gfx;
        this.settings=settings;
        this.cpu=new M68000(this);
        this.reset();
    }
    get frame():Uint32Array{
        return this.renderer.frame;
    }
    reset():void{
        this.ram.fill(0);
        this.extra.fill(0);
        this.gfxRam.fill(0);
        this.cpsA.fill(0);
        this.cpsB.fill(0);
        this.palette.fill(0xff000000);
        this.objects.fill(0);
        this.objects[3]=0xff00;
        this.latch.fill(0);
        this.cpsA[0]=0x9200;
        this.cpsA[1]=0x9000;
        this.cpsA[2]=0x9040;
        this.cpsA[3]=0x9080;
        this.cpsA[4]=0x9100;
        this.overrun=0;
        this.frames=0;
        this.soundWrites=[];
        this.cpu.reset();
    }
    /** 1画面分進める。巻き戻しの再計算では描画を省く。 */
    runFrame(draw=true):void{
        this.soundWrites=[];
        const budget=Math.round(CYCLES_PER_FRAME*this.settings.speed);
        //垂直帰線の割り込み
        this.cpu.irq=2;
        this.overrun=this.cpu.run(budget-this.overrun);
        this.afterFrame?.(this);
        if(draw){this.renderer.render(this);}
        this.latchObjects();
        this.frames++;
    }
    draw():void{
        this.renderer.render(this);
    }
    private latchObjects():void{
        if(this.extraObjects>=0){
            this.objects.set(this.extra.subarray(this.extraObjects,this.extraObjects+this.objects.length));
        }else{
            const base=gfxBase(this.cpsA[0],0x800);
            this.objects.fill(0);
            this.objects.set(this.gfxRam.subarray(base,base+0x400));
            if(this.objects.length>0x400){this.objects[0x400+3]=0xff00;}
        }
    }
    read8(address:number):number{
        const word=this.read16(address&~1);
        if(address&1){return word&0xff;}
        return word>>>8;
    }
    read16(address:number):number{
        address&=0xfffffe;
        if(address<0x400000){
            if(address<0x100000){return this.rom[address>>>1];}
            return 0;
        }
        if(address>=0xff0000){return this.ram[(address&0xffff)>>>1];}
        if(address>=0x900000&&address<0x930000){return this.gfxRam[(address-0x900000)>>>1];}
        if(address>=0x800000&&address<0x800200){return this.readIo(address);}
        if(address>=0xa00000&&address<0xa10000){return this.extra[(address&0xffff)>>>1];}
        return 0xffff;
    }
    write8(address:number,value:number):void{
        address&=0xffffff;
        const even=address&~1;
        if(even>=0x800000&&even<0x800200){
            //音の指令は、どちらの番地へ書いても下位8ビットとして届く
            this.writeIo(even,value<<8|value);
            return;
        }
        const word=this.read16(even);
        if(address&1){
            this.write16(even,(word&0xff00)|value);
        }else{
            this.write16(even,(word&0x00ff)|value<<8);
        }
    }
    write16(address:number,value:number):void{
        address&=0xfffffe;
        if(address>=0xff0000){
            this.ram[(address&0xffff)>>>1]=value;
        }else if(address>=0x900000&&address<0x930000){
            this.gfxRam[(address-0x900000)>>>1]=value;
        }else if(address>=0x800000&&address<0x800200){
            this.writeIo(address,value);
        }else if(address>=0xa00000&&address<0xa10000){
            this.extra[(address&0xffff)>>>1]=value;
        }
    }
    private readIo(address:number):number{
        if(address<0x800008){
            const [first,second]=this.pads;
            return ~((first&0x7f)|(second&0x7f)<<8)&0xffff;
        }
        if(address>=0x800018&&address<0x800020){
            if(address===0x800018){
                const [first,second]=this.pads;
                let system=0;
                if(first&Pad.coin){system|=0x01;}
                if(second&Pad.coin){system|=0x02;}
                if(first&Pad.start){system|=0x10;}
                if(second&Pad.start){system|=0x20;}
                return (~system&0xff)<<8|0xff;
            }
            return this.settings.dips[(address-0x80001a)>>1]<<8|0xff;
        }
        if(address>=0x800140&&address<0x800180){
            if(address===0x800160){return 0x0004;}
            return 0xffff;
        }
        return 0xffff;
    }
    private writeIo(address:number,value:number):void{
        if(address>=0x800100&&address<0x800140){
            const register=(address-0x800100)>>1;
            this.cpsA[register]=value;
            if(register===5){buildPalette(this);}
        }else if(address>=0x800140&&address<0x800180){
            this.cpsB[(address-0x800140)>>1]=value;
        }else if(address>=0x800180&&address<0x800190){
            const latch=(address>>3)&1;
            this.latch[latch]=value&0xff;
            this.soundWrites.push({cycle:this.cpu.cycles,latch,value:value&0xff});
        }
    }
    /** 状態を保存する。巻き戻しで毎画面使うので、配列の写しだけで作る。 */
    saveState(into?:MachineState):MachineState{
        const state=into??createState(this.objects.length);
        const cpu=this.cpu;
        state.cpu.set(cpu.d,0);
        state.cpu.set(cpu.a,8);
        state.cpu.set([cpu.pc,cpu.getSr(),cpu.otherSp,+cpu.stopped,cpu.irq,this.overrun,this.frames,this.latch[0]|this.latch[1]<<8],16);
        state.ram.set(this.ram);
        state.extra.set(this.extra);
        state.gfxRam.set(this.gfxRam);
        state.cpsA.set(this.cpsA);
        state.cpsB.set(this.cpsB);
        state.objects.set(this.objects);
        state.palette.set(this.palette);
        return state;
    }
    loadState(state:MachineState):void{
        const cpu=this.cpu;
        const value=state.cpu;
        //先にSRを戻す。スタックの切り替えが起きても、後で上書きする
        cpu.setSr(value[17]);
        for(let a=0;a<8;a++){
            cpu.d[a]=value[a];
            cpu.a[a]=value[8+a];
        }
        cpu.pc=value[16]>>>0;
        cpu.otherSp=value[18];
        cpu.stopped=value[19]!==0;
        cpu.irq=value[20];
        this.overrun=value[21];
        this.frames=value[22];
        this.latch[0]=value[23]&0xff;
        this.latch[1]=value[23]>>8;
        this.ram.set(state.ram);
        this.extra.set(state.extra);
        this.gfxRam.set(state.gfxRam);
        this.cpsA.set(state.cpsA);
        this.cpsB.set(state.cpsB);
        this.objects.set(state.objects);
        this.palette.set(state.palette);
    }
    /** ずれを調べるための照合値。 */
    checksum():number{
        let hash=0x811c9dc5;
        const mix=(value:number)=>{hash=Math.imul(hash^value,0x01000193);};
        for(const value of this.ram){mix(value);}
        for(const value of this.extra){mix(value);}
        for(let a=0;a<this.gfxRam.length;a+=7){mix(this.gfxRam[a]);}
        mix(this.cpu.pc);
        return hash>>>0;
    }
}
export interface MachineState{
    cpu:Int32Array;
    ram:Uint16Array;
    extra:Uint16Array;
    gfxRam:Uint16Array;
    cpsA:Uint16Array;
    cpsB:Uint16Array;
    objects:Uint16Array;
    palette:Uint32Array;
}
export function createState(objectWords:number):MachineState{
    return {
        cpu:new Int32Array(24),
        ram:new Uint16Array(0x8000),
        extra:new Uint16Array(EXTRA_WORDS),
        gfxRam:new Uint16Array(0x18000),
        cpsA:new Uint16Array(0x20),
        cpsB:new Uint16Array(0x20),
        objects:new Uint16Array(objectWords),
        palette:new Uint32Array(0xc00)
    };
}
/** 状態を通信で送るためのバイト列にする。 */
export function packState(state:MachineState):Uint8Array{
    const parts=Object.values(state) as (Int32Array|Uint16Array|Uint32Array)[];
    const out=new Uint8Array(parts.reduce((sum,part)=>sum+part.byteLength,0));
    let at=0;
    for(const part of parts){
        out.set(new Uint8Array(part.buffer,part.byteOffset,part.byteLength),at);
        at+=part.byteLength;
    }
    return out;
}
export function unpackState(data:Uint8Array,objectWords:number):MachineState{
    const state=createState(objectWords);
    let at=0;
    for(const part of Object.values(state) as (Int32Array|Uint16Array|Uint32Array)[]){
        if(at+part.byteLength>data.length){throw new Error("状態のデータが短すぎます。");}
        new Uint8Array(part.buffer,part.byteOffset,part.byteLength).set(data.subarray(at,at+part.byteLength));
        at+=part.byteLength;
    }
    return state;
}
