import {Z80} from "./z80.ts";
import type {BusZ80} from "./z80.ts";
import {Ym2151} from "./ym2151.ts";
import {Okim6295} from "./okim6295.ts";
import {Qsound,QSOUND_RATE} from "./qsound.ts";
import {FRAME_RATE} from "./machine.ts";
import type {SoundWrite} from "./machine.ts";
import type {RomSet} from "./romset.ts";
const CLOCK=3579545;
/** FMの1サンプルは音CPUの64サイクルにあたる。 */
const SOURCE_RATE=CLOCK/64;
/** 1画面分の指令を受け取り、左右を交互に並べた音を返す。 */
export interface SoundSystem{
    runFrame(writes:SoundWrite[]):Float32Array;
}
export function createSound(roms:RomSet,outputRate=48000):SoundSystem{
    if(roms.info.system===2||roms.info.machine==="qsound"){return new QsoundBoard(roms,outputRate);}
    return new FmBoard(roms,outputRate);
}
/** 左右を交互に並べた音の速さを変える。 */
class Resampler{
    private readonly step:number;
    private position=0;
    private readonly previous=[0,0];
    constructor(from:number,to:number){
        this.step=from/to;
    }
    convert(source:number[]):Float32Array{
        const count=source.length/2,out:number[]=[];
        while(this.position<count){
            const index=Math.floor(this.position),part=this.position-index;
            for(let side=0;side<2;side++){
                let before=this.previous[side];
                if(index){before=source[index*2-2+side];}
                out.push(before+(source[index*2+side]-before)*part);
            }
            this.position+=this.step;
        }
        this.position-=count;
        if(count){
            this.previous[0]=source[count*2-2];
            this.previous[1]=source[count*2-1];
        }
        return Float32Array.from(out,value=>Math.max(-1,Math.min(1,value)));
    }
}
/** QSoundの音のCPUは68000側で動いているので、ここでは部品への書き込みだけを受け取る。 */
class QsoundBoard implements SoundSystem{
    private readonly chip:Qsound;
    private readonly resampler:Resampler;
    private debt=0;
    constructor(roms:RomSet,outputRate:number){
        this.chip=new Qsound(roms.samples);
        this.resampler=new Resampler(QSOUND_RATE,outputRate);
    }
    runFrame(writes:SoundWrite[]):Float32Array{
        const total=QSOUND_RATE/FRAME_RATE+this.debt,source:number[]=[];
        let next=0,done=0;
        for(;done<total;done++){
            while(next<writes.length&&writes[next].time*total<=done){
                this.chip.write(writes[next].latch,writes[next].value);
                next++;
            }
            this.chip.sample();
            source.push(this.chip.out[0]/32768,this.chip.out[1]/32768);
        }
        this.debt=total-done;
        for(;next<writes.length;next++){this.chip.write(writes[next].latch,writes[next].value);}
        return this.resampler.convert(source);
    }
}
/**
 * CPS1の音の基板。68000からは指令を受け取るだけで何も返さないので、
 * 通信の巻き戻しの対象から外し、前へ進むだけにする。
 */
class FmBoard implements SoundSystem,BusZ80{
    private readonly rom:Uint8Array;
    private readonly ram=new Uint8Array(0x800);
    private readonly cpu:Z80;
    private readonly fm=new Ym2151(CLOCK);
    private readonly adpcm:Okim6295;
    private bank=0;
    private pin7=1;
    private readonly latch=new Uint8Array(2);
    /** 遅れて分かった音の指令。まとめて置くと音のCPUが読む前に消えるので、順に見せる。 */
    private readonly late:number[]=[];
    private lateValue=-1;
    private lateWait=0;
    private cycleDebt=0;
    private sampleDebt=0;
    private adpcmPosition=0;
    private adpcmLast=0;
    private adpcmNext=0;
    private readonly resampler:Resampler;
    constructor(roms:RomSet,outputRate:number){
        this.rom=roms.sound;
        this.adpcm=new Okim6295(roms.samples);
        this.cpu=new Z80(this);
        this.cpu.reset();
        this.resampler=new Resampler(SOURCE_RATE,outputRate);
    }
    read(address:number):number{
        if(address<0x8000){return this.rom[address];}
        if(address<0xc000){return this.rom[0x10000+this.bank*0x4000+(address&0x3fff)]??0;}
        if(address>=0xd000&&address<0xd800){return this.ram[address&0x7ff];}
        if(address===0xf000||address===0xf001){return this.fm.status();}
        if(address===0xf002){return this.adpcm.status();}
        if(address===0xf008){
            if(this.lateValue>=0){return this.lateValue;}
            return this.latch[0];
        }
        if(address===0xf00a){return this.latch[1];}
        return 0;
    }
    fetch(address:number):number{
        return this.read(address);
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
    /** 1つを半画面見せ、次との間も半画面空ける。音のCPUは1画面に4回ほど指令を読む。 */
    private showLate(cycles:number):void{
        this.lateWait-=cycles;
        if(this.lateWait>0){return;}
        if(this.lateValue>=0){
            this.lateValue=-1;
        }else if(this.late.length){
            this.lateValue=this.late.shift()!;
        }else{
            this.lateWait=0;
            return;
        }
        this.lateWait=CLOCK/FRAME_RATE/2;
    }
    /** 1画面分の音を作る。writesはその画面で68000が出した指令。 */
    runFrame(writes:SoundWrite[]):Float32Array{
        const total=CLOCK/FRAME_RATE+this.cycleDebt;
        let done=0,next=0;
        const source:number[]=[];
        while(done<total){
            while(next<writes.length&&(writes[next].late||writes[next].time*total<=done)){
                const {latch,value,late}=writes[next];
                this.latch[latch]=value;
                if(late&&latch===0&&value!==0xff){this.late.push(value);}
                next++;
            }
            let used=0;
            if(this.fm.irq){used=this.cpu.interrupt();}
            if(!used){used=this.cpu.step();}
            done+=used;
            this.showLate(used);
            this.sampleDebt+=used;
            while(this.sampleDebt>=64){
                this.sampleDebt-=64;
                const value=this.mix();
                source.push(value,value);
            }
        }
        this.cycleDebt=total-done;
        for(;next<writes.length;next++){this.latch[writes[next].latch]=writes[next].value;}
        return this.resampler.convert(source);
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
}
