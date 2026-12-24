//QSound(CPS2と一部のCPS1の音の部品)。MAMEの qsoundhle.cpp をもとにした。
//license:BSD-3-Clause
//copyright-holders:superctr, Valley Bell
//ライセンスの全文は LICENSES.txt にある。
//部品の内部ROMは配れないので、左右への振り分けは計算で作り、立体的に聞かせる音の加工は省いている。
export const QSOUND_RATE=60_000_000/2/1248;
const VOICES=16,ADPCM_VOICES=3;
/** 1声あたり8個。並びは部品の登録番号の下位3ビットと同じで、最後だけは使われていないので残響の量を置く。 */
const BANK=0,ADDRESS=1,RATE=2,PHASE=3,LOOP=4,END=5,VOLUME=6,ECHO=7;
const PAN_BASE=0x110,ECHO_BASE=0x554;
/** ADPCMの刻み幅の変わり方(64分率)。 */
const STEP_SCALE=[57,57,57,57,77,102,128,153];
function signed(value:number):number{
    return value<<16>>16;
}
function clamp(value:number,limit:number):number{
    return Math.max(-limit-1,Math.min(limit,value));
}
interface AdpcmVoice{
    start:number;
    end:number;
    bank:number;
    volume:number;
    flag:number;
    gain:number;
    step:number;
    at:number;
    signal:number;
    output:number;
}
export class Qsound{
    private readonly rom:Uint8Array;
    private readonly voices=new Uint16Array(VOICES*8);
    private readonly adpcm:AdpcmVoice[]=[];
    private readonly left=new Float64Array(VOICES+ADPCM_VOICES);
    private readonly right=new Float64Array(VOICES+ADPCM_VOICES);
    private readonly echoLine=new Int16Array(1024);
    private echoAt=0;
    private echoLast=0;
    private echoLength=6;
    private feedback=0;
    private turn=0;
    readonly out=new Float64Array(2);
    constructor(rom:Uint8Array){
        this.rom=rom;
        this.reset();
    }
    private reset():void{
        this.voices.fill(0);
        for(let a=0;a<VOICES;a++){this.voices[a*8+BANK]=0x8000;}
        this.adpcm.length=0;
        for(let a=0;a<ADPCM_VOICES;a++){this.adpcm.push({start:0,end:0,bank:0x8000,volume:0,flag:0,gain:0,step:10,at:0,signal:0,output:0});}
        for(let a=0;a<this.left.length;a++){this.pan(a,PAN_BASE+0x10);}
        this.echoLine.fill(0);
        this.echoAt=this.echoLast=this.feedback=0;
        this.echoLength=6;
    }
    /** 0が左の端、32が右の端。どこでも同じ大きさに聞こえるようにする。 */
    private pan(voice:number,value:number):void{
        let place=value-PAN_BASE;
        if(place>=0x30){place-=0x30;}
        place=Math.max(0,Math.min(32,place));
        this.left[voice]=Math.sqrt((32-place)/32);
        this.right[voice]=Math.sqrt(place/32);
    }
    write(register:number,value:number):void{
        if(register<0x80){
            const voice=register>>3,part=register&7;
            if(part===BANK){
                //バンクは次の声に効く
                this.voices[(voice+1)%VOICES*8]=value;
            }else if(part!==ECHO){
                this.voices[register]=value;
            }
        }else if(register<0x93){
            this.pan(register-0x80,value);
        }else if(register===0x93){
            this.feedback=signed(value);
        }else if(register>=0xba&&register<0xca){
            this.voices[(register-0xba)*8+ECHO]=value;
        }else if(register>=0xca&&register<0xd6){
            const voice=this.adpcm[(register-0xca)>>2];
            switch((register-0xca)&3){
                case 0:voice.start=value;break;
                case 1:voice.end=value;break;
                case 2:voice.bank=value;break;
                case 3:voice.volume=signed(value);break;
            }
        }else if(register>=0xd6&&register<0xd9){
            this.adpcm[register-0xd6].flag=value;
        }else if(register===0xd9){
            this.echoLength=Math.max(0,Math.min(1024,signed(value-ECHO_BASE)));
        }else if(register===0xe3&&(value===0x288||value===0x61a)){
            this.reset();
        }
    }
    private read(bank:number,address:number):number{
        return this.rom[((bank&0x7fff)*0x10000+address)%this.rom.length]<<24>>24;
    }
    /** 1サンプル作り、outへ左右の値を入れる。 */
    sample():void{
        const {voices,out}=this;
        let left=0,right=0,echo=0;
        for(let a=0;a<VOICES;a++){
            const at=a*8,address=signed(voices[at+ADDRESS]);
            const output=signed(signed(voices[at+VOLUME])*(this.read(voices[at+BANK],voices[at+ADDRESS])<<8)>>14);
            echo+=output*signed(voices[at+ECHO])*4;
            left+=output*this.left[a];
            right+=output*this.right[a];
            let phase=voices[at+RATE]+(address*0x1000|voices[at+PHASE]>>4);
            if(phase>>12>=signed(voices[at+END])){phase-=signed(voices[at+LOOP])*0x1000;}
            phase=clamp(phase,0x7ffffff);
            voices[at+ADDRESS]=phase>>12;
            voices[at+PHASE]=phase<<4;
        }
        this.adpcm.forEach((voice,index)=>{
            if(this.turn%3===index){this.stepAdpcm(voice,this.turn>=3);}
            left+=voice.output*this.left[VOICES+index];
            right+=voice.output*this.right[VOICES+index];
        });
        this.turn=(this.turn+1)%6;
        const reverb=this.applyEcho(echo);
        out[0]=left+reverb;
        out[1]=right+reverb;
    }
    private stepAdpcm(voice:AdpcmVoice,lower:boolean):void{
        if(!lower){
            if(voice.at===voice.end){voice.gain=0;}
            if(voice.flag){
                voice.signal=0;
                voice.flag=0;
                voice.step=10;
                voice.gain=voice.volume;
                voice.at=voice.start;
            }
        }
        let nibble=this.read(voice.bank,voice.at);
        if(lower){
            nibble=nibble<<28>>28;
            voice.at=(voice.at+1)&0xffff;
        }else{
            nibble>>=4;
        }
        let delta=(1+Math.abs(nibble*2))*voice.step>>1;
        if(nibble<=0){delta=-delta;}
        voice.signal=clamp(voice.signal+delta,32767);
        voice.step=Math.max(1,Math.min(2000,STEP_SCALE[Math.min(7,Math.abs(nibble))]*voice.step>>6));
        voice.output=voice.signal*voice.gain>>16;
    }
    private applyEcho(input:number):number{
        const now=this.echoLine[this.echoAt],average=(now+this.echoLast)>>1;
        this.echoLast=now;
        this.echoLine[this.echoAt++]=(input+average*this.feedback*4)/65536;
        if(this.echoAt>=this.echoLength){this.echoAt=0;}
        return average;
    }
}
