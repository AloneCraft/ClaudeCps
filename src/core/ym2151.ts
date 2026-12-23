const LOG_SIN=new Uint16Array(256),EXP=new Uint16Array(256);
for(let a=0;a<256;a++){
    LOG_SIN[a]=Math.round(-Math.log2(Math.sin((2*a+1)*Math.PI/1024))*256);
    EXP[a]=Math.round(Math.pow(2,1-(a+1)/256)*1024);
}
const DT1=[
    [0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0,0],
    [0,0,0,0,1,1,1,1,1,1,1,1,2,2,2,2,2,3,3,3,4,4,4,5,5,6,6,7,8,8,8,8],
    [1,1,1,1,2,2,2,2,2,3,3,3,4,4,4,5,5,6,6,7,8,8,9,10,11,12,13,14,16,16,16,16],
    [2,2,2,2,2,3,3,3,4,4,4,5,5,6,6,7,8,8,9,10,11,12,13,14,16,17,19,20,22,22,22,22]
];
const DT2_CENTS=[0,600,781,950];
const PMS_CENTS=[0,5,10,20,50,100,400,700];
const PATTERNS=[[0,1,0,1,0,1,0,1],[0,1,0,1,1,1,0,1],[0,1,1,1,0,1,1,1],[0,1,1,1,1,1,1,1]];
const HIGH=[[1,1,1,1,1,1,1,1],[1,1,1,2,1,1,1,2],[1,2,1,2,1,2,1,2],[1,2,2,2,1,2,2,2]];
const ATTACK=0,DECAY=1,SUSTAIN=2,RELEASE=3;
/** スロットの並び。レジスタ上はM1,M2,C1,C2の順。 */
const M1=0,M2=1,C1=2,C2=3;
class Slot{
    phase=0;
    step=0;
    level=1023;
    state=RELEASE;
    on=false;
    dt1=0;
    dt2=0;
    mul=0;
    tl=127;
    ks=0;
    ar=0;
    amEnable=false;
    d1r=0;
    d2r=0;
    d1l=0;
    rr=0;
}
class Channel{
    readonly slots=[new Slot(),new Slot(),new Slot(),new Slot()];
    left=false;
    right=false;
    feedback=0;
    algorithm=0;
    kc=0;
    kf=0;
    pms=0;
    ams=0;
    history0=0;
    history1=0;
}
/** FM音源。clock/64で1サンプルを作る。 */
export class Ym2151{
    private readonly channels:Channel[]=[];
    private address=0;
    private readonly clock:number;
    private egTimer=0;
    private egCounter=0;
    private noise=0;
    private noiseValue=1;
    private noiseCount=0;
    private lfoCounter=0;
    private lfoRate=0;
    private lfoWave=0;
    private amd=0;
    private pmd=0;
    private lfoNoise=0;
    private timerA=0;
    private timerB=0;
    private countA=0;
    private countB=0;
    private control=0;
    private flags=0;
    constructor(clock:number){
        this.clock=clock;
        for(let a=0;a<8;a++){this.channels.push(new Channel());}
    }
    get irq():boolean{
        return this.flags!==0;
    }
    status():number{
        return this.flags;
    }
    write(port:number,value:number):void{
        if(port===0){
            this.address=value;
        }else{
            this.register(this.address,value);
        }
    }
    private register(address:number,value:number):void{
        const channel=this.channels[address&7];
        if(address>=0x40){
            const slot=channel.slots[address>>3&3];
            switch(address&0xe0){
                case 0x40:slot.dt1=value>>4&7;slot.mul=value&15;this.pitch(channel);break;
                case 0x60:slot.tl=value&127;break;
                case 0x80:slot.ks=value>>6;slot.ar=value&31;break;
                case 0xa0:slot.amEnable=!!(value&0x80);slot.d1r=value&31;break;
                case 0xc0:slot.dt2=value>>6;slot.d2r=value&31;this.pitch(channel);break;
                default:slot.d1l=value>>4;slot.rr=value&15;break;
            }
            return;
        }
        if(address>=0x20){
            switch(address&0x38){
                case 0x20:
                    channel.left=!!(value&0x40);
                    channel.right=!!(value&0x80);
                    channel.feedback=value>>3&7;
                    channel.algorithm=value&7;
                    break;
                case 0x28:channel.kc=value&127;this.pitch(channel);break;
                case 0x30:channel.kf=value>>2;this.pitch(channel);break;
                default:channel.pms=value>>4&7;channel.ams=value&3;break;
            }
            return;
        }
        switch(address){
            case 0x08:{
                const target=this.channels[value&7];
                const order=[M1,C1,M2,C2];
                for(let a=0;a<4;a++){this.key(target,target.slots[order[a]],!!(value>>(3+a)&1));}
                break;
            }
            case 0x0f:this.noise=value;break;
            case 0x10:this.timerA=(this.timerA&3)|value<<2;break;
            case 0x11:this.timerA=(this.timerA&0x3fc)|(value&3);break;
            case 0x12:this.timerB=value;break;
            case 0x14:
                if(value&1&&!(this.control&1)){this.countA=1024-this.timerA;}
                if(value&2&&!(this.control&2)){this.countB=(256-this.timerB)*16;}
                if(value&0x10){this.flags&=~1;}
                if(value&0x20){this.flags&=~2;}
                this.control=value;
                break;
            case 0x18:this.lfoRate=value;break;
            case 0x19:
                if(value&0x80){
                    this.pmd=value&127;
                }else{
                    this.amd=value&127;
                }
                break;
            case 0x1b:this.lfoWave=value&3;break;
        }
    }
    private key(channel:Channel,slot:Slot,on:boolean):void{
        if(on&&!slot.on){
            slot.phase=0;
            slot.state=ATTACK;
            if(this.rate(channel,slot,slot.ar*2)>=62){
                slot.level=0;
                slot.state=DECAY;
            }
        }else if(!on&&slot.on){
            slot.state=RELEASE;
        }
        slot.on=on;
    }
    private rate(channel:Channel,slot:Slot,base:number):number{
        if(base===0){return 0;}
        return Math.min(63,base+((channel.kc>>2)>>(3-slot.ks)));
    }
    /** 音程から、1サンプルあたりの位相の進みを計算する。 */
    private pitch(channel:Channel):void{
        const note=channel.kc&15;
        const semitone=(((channel.kc>>4)-4)*12)+(note-(note>>2))-8+channel.kf/64;
        const rate=this.clock/64;
        //3.579545MHzのとき、オクターブ4のAが440Hz
        const base=440*this.clock/3579545;
        for(const slot of channel.slots){
            const frequency=base*Math.pow(2,(semitone+DT2_CENTS[slot.dt2]/100)/12);
            let step=frequency/rate*1048576;
            const detune=DT1[slot.dt1&3][channel.kc>>2];
            step+=slot.dt1&4?-detune:detune;
            step*=slot.mul||0.5;
            slot.step=step|0;
        }
    }
    private envelope():void{
        const counter=++this.egCounter;
        for(const channel of this.channels){
            for(const slot of channel.slots){
                let base:number;
                if(slot.state===ATTACK){
                    base=slot.ar*2;
                }else if(slot.state===DECAY){
                    base=slot.d1r*2;
                }else if(slot.state===SUSTAIN){
                    base=slot.d2r*2;
                }else{
                    if(slot.level>=1023){continue;}
                    base=slot.rr*4+2;
                }
                const rate=this.rate(channel,slot,base);
                if(rate===0){continue;}
                let increment:number;
                if(rate<48){
                    const shift=11-(rate>>2);
                    if(counter&((1<<shift)-1)){continue;}
                    increment=PATTERNS[rate&3][counter>>shift&7];
                }else{
                    increment=HIGH[rate&3][counter&7]<<Math.min(3,(rate-48)>>2);
                }
                if(slot.state===ATTACK){
                    if(increment){slot.level+=(~slot.level*increment)>>4;}
                    if(slot.level<=0){
                        slot.level=0;
                        slot.state=DECAY;
                    }
                }else{
                    slot.level=Math.min(1023,slot.level+increment);
                    const sustain=slot.d1l===15?992:slot.d1l<<5;
                    if(slot.state===DECAY&&slot.level>=sustain){slot.state=SUSTAIN;}
                }
            }
        }
    }
    private timers():void{
        if(this.control&1&&--this.countA<=0){
            this.countA=1024-this.timerA;
            if(this.control&4){this.flags|=1;}
        }
        if(this.control&2&&--this.countB<=0){
            this.countB=(256-this.timerB)*16;
            if(this.control&8){this.flags|=2;}
        }
    }
    private operator(slot:Slot,modulation:number,am:number):number{
        const level=slot.level+(slot.tl<<3)+(slot.amEnable?am:0);
        if(level>=1023){return 0;}
        const phase=((slot.phase>>>10)+modulation)&1023;
        let index=phase&255;
        if(phase&256){index^=255;}
        const total=LOG_SIN[index]+(level<<2);
        const value=(EXP[total&255]<<2)>>(total>>8);
        return phase&512?-value:value;
    }
    /** 1サンプル進めて、左右を足した値を返す。 */
    sample():number{
        this.timers();
        if(++this.egTimer>=3){
            this.egTimer=0;
            this.envelope();
        }
        //低周波発振
        this.lfoCounter=(this.lfoCounter+((16+(this.lfoRate&15))<<(this.lfoRate>>4)))%0x40000000;
        const position=this.lfoCounter>>>22;
        let amWave:number,pmWave:number;
        if(this.lfoWave===0){
            amWave=255-position;
            pmWave=position<128?position:position-256;
        }else if(this.lfoWave===1){
            amWave=position<128?255:0;
            pmWave=position<128?127:-128;
        }else if(this.lfoWave===2){
            amWave=position<128?255-position*2:position*2-256;
            pmWave=position<64?position*2:position<192?255-position*2:position*2-512;
        }else{
            if((this.egTimer&2)!==0){this.lfoNoise=Math.random()*256|0;}
            amWave=this.lfoNoise;
            pmWave=this.lfoNoise-128;
        }
        const am=amWave*this.amd>>7,pm=(pmWave*this.pmd>>7)/128;
        //雑音
        if(--this.noiseCount<=0){
            this.noiseCount=((31-(this.noise&31))>>1)+1;
            this.noiseValue=Math.random()<0.5?-1:1;
        }
        let sum=0;
        for(let index=0;index<8;index++){
            const channel=this.channels[index];
            const slots=channel.slots;
            const m1=slots[M1],m2=slots[M2],c1=slots[C1],c2=slots[C2];
            if(m1.level>=1023&&m2.level>=1023&&c1.level>=1023&&c2.level>=1023){
                channel.history0=channel.history1=0;
                continue;
            }
            const channelAm=channel.ams?am<<(channel.ams-1):0;
            const feedback=channel.feedback?(channel.history0+channel.history1)>>(10-channel.feedback):0;
            const first=this.operator(m1,feedback,channelAm);
            channel.history0=channel.history1;
            channel.history1=first;
            const out1=first>>1;
            const last=(modulation:number):number=>{
                if(index===7&&this.noise&0x80){
                    const level=Math.min(1023,c2.level+(c2.tl<<3));
                    return this.noiseValue*((1023-level)<<2);
                }
                return this.operator(c2,modulation,channelAm);
            };
            let output:number;
            switch(channel.algorithm){
                case 0:{
                    const b=this.operator(c1,out1,channelAm);
                    output=last(this.operator(m2,b>>1,channelAm)>>1);
                    break;
                }
                case 1:{
                    const b=this.operator(c1,0,channelAm);
                    output=last(this.operator(m2,(first+b)>>1,channelAm)>>1);
                    break;
                }
                case 2:{
                    const b=this.operator(c1,0,channelAm);
                    output=last((first+this.operator(m2,b>>1,channelAm))>>1);
                    break;
                }
                case 3:{
                    const b=this.operator(c1,out1,channelAm);
                    output=last((b+this.operator(m2,0,channelAm))>>1);
                    break;
                }
                case 4:output=this.operator(c1,out1,channelAm)+last(this.operator(m2,0,channelAm)>>1);break;
                case 5:output=this.operator(c1,out1,channelAm)+this.operator(m2,out1,channelAm)+last(out1);break;
                case 6:output=this.operator(c1,out1,channelAm)+this.operator(m2,0,channelAm)+last(0);break;
                default:output=first+this.operator(c1,0,channelAm)+this.operator(m2,0,channelAm)+last(0);break;
            }
            const vibrato=channel.pms&&pm?Math.pow(2,pm*PMS_CENTS[channel.pms]/1200):1;
            for(const slot of slots){slot.phase=(slot.phase+slot.step*vibrato)&0xfffff;}
            if(channel.left){sum+=output;}
            if(channel.right){sum+=output;}
        }
        return sum;
    }
}
