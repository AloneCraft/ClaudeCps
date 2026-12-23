const STEPS=new Int32Array(49*16);
for(let step=0;step<49;step++){
    const size=Math.floor(16*Math.pow(11/10,step));
    for(let nibble=0;nibble<16;nibble++){
        let value=size>>3;
        if(nibble&1){value+=size>>2;}
        if(nibble&2){value+=size>>1;}
        if(nibble&4){value+=size;}
        if(nibble&8){value=-value;}
        STEPS[step*16+nibble]=value;
    }
}
const INDEX=[-1,-1,-1,-1,2,4,6,8];
const VOLUME=[0x20,0x16,0x10,0x0b,0x08,0x06,0x04,0x03,0x02,0,0,0,0,0,0,0];
interface Voice{
    playing:boolean;
    at:number;
    end:number;
    step:number;
    signal:number;
    volume:number;
}
/** 4声のADPCM再生。 */
export class Okim6295{
    private readonly rom:Uint8Array;
    private readonly voices:Voice[]=[];
    private phrase=-1;
    constructor(rom:Uint8Array){
        this.rom=rom;
        for(let a=0;a<4;a++){this.voices.push({playing:false,at:0,end:0,step:0,signal:0,volume:0});}
    }
    reset():void{
        this.phrase=-1;
        for(const voice of this.voices){voice.playing=false;}
    }
    status():number{
        let value=0xf0;
        this.voices.forEach((voice,index)=>{
            if(voice.playing){value|=1<<index;}
        });
        return value;
    }
    write(value:number):void{
        if(this.phrase>=0){
            const table=this.phrase*8;
            const start=(this.rom[table]<<16|this.rom[table+1]<<8|this.rom[table+2])&0x3ffff;
            const end=(this.rom[table+3]<<16|this.rom[table+4]<<8|this.rom[table+5])&0x3ffff;
            for(let a=0;a<4;a++){
                const voice=this.voices[a];
                if(value>>(4+a)&1&&!voice.playing&&end>start){
                    voice.playing=true;
                    voice.at=start*2;
                    voice.end=(end+1)*2;
                    voice.step=0;
                    voice.signal=0;
                    voice.volume=VOLUME[value&15];
                }
            }
            this.phrase=-1;
        }else if(value&0x80){
            this.phrase=value&0x7f;
        }else{
            for(let a=0;a<4;a++){
                if(value>>(3+a)&1){this.voices[a].playing=false;}
            }
        }
    }
    /** 次の1サンプル。およそ±16384。 */
    sample():number{
        let sum=0;
        for(const voice of this.voices){
            if(!voice.playing){continue;}
            const byte=this.rom[voice.at>>1];
            const nibble=voice.at&1?byte&15:byte>>4;
            voice.signal=Math.max(-2048,Math.min(2047,voice.signal+STEPS[voice.step*16+nibble]));
            voice.step=Math.max(0,Math.min(48,voice.step+INDEX[nibble&7]));
            sum+=voice.signal*voice.volume>>2;
            if(++voice.at>=voice.end){voice.playing=false;}
        }
        return sum;
    }
}
