//音の再生。左右を交互に並べた音を受け取った順に鳴らし、ためこみが増えたら古い分を捨てて遅れを抑える。
declare const registerProcessor:(name:string,processor:unknown)=>void;
declare class AudioWorkletProcessor{
    readonly port:MessagePort;
}
/** どれも左右1組を1と数える。 */
const SIZE=16384,TARGET=2048,LIMIT=4800;
class Player extends AudioWorkletProcessor{
    private readonly ring=new Float32Array(SIZE*2);
    private read=0;
    private write=0;
    private started=false;
    constructor(){
        super();
        this.port.onmessage=event=>{
            const data=event.data as Float32Array;
            for(let a=0;a<data.length;a+=2){
                const at=this.write++%SIZE*2;
                this.ring[at]=data[a];
                this.ring[at+1]=data[a+1];
            }
            if(this.write-this.read>LIMIT){this.read=this.write-TARGET;}
        };
    }
    process(_inputs:Float32Array[][],outputs:Float32Array[][]):boolean{
        const [left,right]=outputs[0];
        if(!this.started&&this.write-this.read>=TARGET){this.started=true;}
        for(let a=0;a<left.length;a++){
            let at=-1;
            if(this.started){
                if(this.read<this.write){
                    at=this.read++%SIZE*2;
                }else{
                    this.started=false;
                }
            }
            left[a]=this.ring[at]??0;
            right[a]=this.ring[at+1]??0;
            if(at<0){right[a]=0;}
        }
        return true;
    }
}
registerProcessor("player",Player);
