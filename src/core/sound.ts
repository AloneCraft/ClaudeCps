import {Z80} from "./z80.ts";
import type {BusZ80} from "./z80.ts";
import {Ym2151} from "./ym2151.ts";
import {Okim6295} from "./okim6295.ts";
import {FRAME_RATE,CPU_CLOCK} from "./machine.ts";
import type {SoundWrite} from "./machine.ts";
import type {RomSet} from "./romset.ts";
const CLOCK=3579545;
/** FMの1サンプルは音CPUの64サイクルにあたる。 */
const SOURCE_RATE=CLOCK/64;
/**
 * 音の基板。68000からは指令を受け取るだけで何も返さないので、
 * 通信の巻き戻しの対象から外し、前へ進むだけにする。
 */
export class SoundSystem implements BusZ80{
    private readonly rom:Uint8Array;
    private readonly ram=new Uint8Array(0x800);
    private readonly cpu:Z80;
    private readonly fm=new Ym2151(CLOCK);
    private readonly adpcm:Okim6295;
    private bank=0;
    private pin7=1;
    private readonly latch=new Uint8Array(2);
    private cycleDebt=0;
    private sampleDebt=0;
    private adpcmPosition=0;
    private adpcmLast=0;
    private adpcmNext=0;
    private readonly step:number;
    private position=0;
    private previous=0;
    constructor(roms:RomSet,outputRate=48000){
        this.rom=roms.sound;
        this.adpcm=new Okim6295(roms.samples);
        this.cpu=new Z80(this);
        this.cpu.reset();
        this.step=SOURCE_RATE/outputRate;
    }
    read(address:number):number{
        if(address<0x8000){return this.rom[address];}
        if(address<0xc000){return this.rom[0x8000+this.bank*0x4000+(address&0x3fff)];}
        if(address>=0xd000&&address<0xd800){return this.ram[address&0x7ff];}
        if(address===0xf000||address===0xf001){return this.fm.status();}
        if(address===0xf002){return this.adpcm.status();}
        if(address===0xf008){return this.latch[0];}
        if(address===0xf00a){return this.latch[1];}
        return 0;
    }
    write(address:number,value:number):void{
        if(address>=0xd000&&address<0xd800){
            this.ram[address&0x7ff]=value;
        }else if(address===0xf000||address===0xf001){
            this.fm.write(address&1,value);
        }else if(address===0xf002){
            this.adpcm.write(value);
        }else if(address===0xf004){
            this.bank=value&1;
        }else if(address===0xf006){
            this.pin7=value&1;
        }
    }
    /** 1画面分の音を作る。writesはその画面で68000が出した指令。 */
    runFrame(writes:SoundWrite[]):Float32Array{
        const total=CLOCK/FRAME_RATE+this.cycleDebt;
        let done=0,next=0;
        const source:number[]=[];
        while(done<total){
            while(next<writes.length&&writes[next].cycle*CLOCK/CPU_CLOCK<=done){
                this.latch[writes[next].latch]=writes[next].value;
                next++;
            }
            let used=0;
            if(this.fm.irq){used=this.cpu.interrupt();}
            if(!used){used=this.cpu.step();}
            done+=used;
            this.sampleDebt+=used;
            while(this.sampleDebt>=64){
                this.sampleDebt-=64;
                source.push(this.mix());
            }
        }
        this.cycleDebt=total-done;
        for(;next<writes.length;next++){this.latch[writes[next].latch]=writes[next].value;}
        return this.resample(source);
    }
    private mix():number{
        this.adpcmPosition+=(1_000_000/(this.pin7?132:165))/SOURCE_RATE;
        while(this.adpcmPosition>=1){
            this.adpcmPosition--;
            this.adpcmLast=this.adpcmNext;
            this.adpcmNext=this.adpcm.sample();
        }
        const voice=this.adpcmLast+(this.adpcmNext-this.adpcmLast)*this.adpcmPosition;
        return (this.fm.sample()*0.35+voice*0.6)/32768;
    }
    private resample(source:number[]):Float32Array{
        const out:number[]=[];
        while(this.position<source.length){
            const index=Math.floor(this.position);
            const left=index===0?this.previous:source[index-1];
            out.push(left+(source[index]-left)*(this.position-index));
            this.position+=this.step;
        }
        this.position-=source.length;
        if(source.length){this.previous=source[source.length-1];}
        return Float32Array.from(out,value=>Math.max(-1,Math.min(1,value)));
    }
}
