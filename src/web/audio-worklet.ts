//音の再生。受け取った分を順に鳴らし、ためこみが増えたら古い分を捨てて遅れを抑える。
declare const registerProcessor:(name:string,processor:unknown)=>void;
declare class AudioWorkletProcessor{
    readonly port:MessagePort;
}
const SIZE=16384,TARGET=2048,LIMIT=4800;
class Player extends AudioWorkletProcessor{
    private readonly ring=new Float32Array(SIZE);
    private read=0;
    private write=0;
    private started=false;
    constructor(){
        super();
        this.port.onmessage=event=>{
            for(const value of event.data as Float32Array){
                this.ring[this.write++%SIZE]=value;
            }
            if(this.write-this.read>LIMIT){this.read=this.write-TARGET;}
        };
    }
    process(_inputs:Float32Array[][],outputs:Float32Array[][]):boolean{
        const channels=outputs[0];
        if(!this.started&&this.write-this.read>=TARGET){this.started=true;}
        for(let a=0;a<channels[0].length;a++){
            let value=0;
            if(this.started){
                if(this.read<this.write){
                    value=this.ring[this.read++%SIZE];
                }else{
                    this.started=false;
                }
            }
            for(const channel of channels){channel[a]=value;}
        }
        return true;
    }
}
registerProcessor("player",Player);
