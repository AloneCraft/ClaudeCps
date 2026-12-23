import {Pad} from "../core/machine.ts";
const KEYS:Record<string,number>={
    ArrowRight:Pad.right,ArrowLeft:Pad.left,ArrowDown:Pad.down,ArrowUp:Pad.up,
    KeyZ:Pad.attack,KeyX:Pad.jump,Enter:Pad.start,KeyC:Pad.coin,Digit5:Pad.coin,Digit1:Pad.start
};
const BUTTONS:[number,number][]=[[0,Pad.jump],[2,Pad.attack],[1,Pad.jump],[3,Pad.attack],[9,Pad.start],[8,Pad.coin],[12,Pad.up],[13,Pad.down],[14,Pad.left],[15,Pad.right]];
export class Input{
    private readonly held=new Set<string>();
    constructor(){
        addEventListener("keydown",event=>{
            if(event.target instanceof HTMLInputElement&&event.target.type==="text"){return;}
            if(KEYS[event.code]!==undefined){
                this.held.add(event.code);
                event.preventDefault();
            }
        });
        addEventListener("keyup",event=>this.held.delete(event.code));
        addEventListener("blur",()=>this.held.clear());
    }
    /** キーボードは1人目。ゲームパッドは接続順に1人目、2人目。 */
    read():[number,number]{
        const pads:[number,number]=[0,0];
        for(const code of this.held){pads[0]|=KEYS[code];}
        let player=0;
        for(const pad of navigator.getGamepads()){
            if(!pad||player>1){continue;}
            let value=0;
            for(const [button,bit] of BUTTONS){
                if(pad.buttons[button]?.pressed){value|=bit;}
            }
            if(pad.axes[0]>0.5){value|=Pad.right;}
            if(pad.axes[0]<-0.5){value|=Pad.left;}
            if(pad.axes[1]>0.5){value|=Pad.down;}
            if(pad.axes[1]<-0.5){value|=Pad.up;}
            pads[player++]|=value;
        }
        return pads;
    }
}
