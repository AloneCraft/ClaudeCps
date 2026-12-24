import {Pad} from "../core/machine.ts";
import {loadSetting,saveSetting} from "./storage.ts";
export interface Action{
    id:string;
    name:string;
    bit:number;
    keys:string[];
}
/** 操作と、初めのキー。 */
export const ACTIONS:Action[]=[
    {id:"up",name:"上",bit:Pad.up,keys:["ArrowUp"]},{id:"down",name:"下",bit:Pad.down,keys:["ArrowDown"]},
    {id:"left",name:"左",bit:Pad.left,keys:["ArrowLeft"]},{id:"right",name:"右",bit:Pad.right,keys:["ArrowRight"]},
    {id:"b1",name:"ボタン1",bit:Pad.button1,keys:["KeyZ"]},{id:"b2",name:"ボタン2",bit:Pad.button2,keys:["KeyX"]},{id:"b3",name:"ボタン3",bit:Pad.button3,keys:["KeyC"]},
    {id:"b4",name:"ボタン4",bit:Pad.button4,keys:["KeyA"]},{id:"b5",name:"ボタン5",bit:Pad.button5,keys:["KeyS"]},{id:"b6",name:"ボタン6",bit:Pad.button6,keys:["KeyD"]},
    {id:"start",name:"スタート",bit:Pad.start,keys:["Enter","Digit1"]},{id:"coin",name:"コイン",bit:Pad.coin,keys:["Digit5","ShiftRight"]},
    {id:"test",name:"テスト",bit:Pad.test,keys:["F2"]},{id:"service",name:"サービスコイン",bit:Pad.service,keys:["Digit9"]}
];
const DIRECTIONS:[number,number][]=[[9,Pad.start],[8,Pad.coin],[12,Pad.up],[13,Pad.down],[14,Pad.left],[15,Pad.right]];
/** ボタンが3個までの機種と、6個の機種での、ゲームパッドの割り当て。 */
const FEW:[number,number][]=[[2,Pad.button1],[0,Pad.button2],[1,Pad.button3],[3,Pad.button1]];
const MANY:[number,number][]=[[2,Pad.button1],[3,Pad.button2],[5,Pad.button3],[0,Pad.button4],[1,Pad.button5],[7,Pad.button6]];
export class Input{
    /** ボタンを4個以上使う機種か。 */
    sixButtons=false;
    private readonly held=new Set<string>();
    private readonly changed:Record<string,string>=loadSetting("keys",{});
    private waiting:((code:string)=>void)|null=null;
    private readonly map=new Map<string,number>();
    constructor(){
        this.rebuild();
        addEventListener("keydown",event=>{
            if(this.waiting){
                event.preventDefault();
                const done=this.waiting;
                this.waiting=null;
                done(event.code);
                return;
            }
            const target=event.target;
            if(target instanceof HTMLSelectElement||(target instanceof HTMLInputElement&&["text","password"].includes(target.type))){return;}
            if(event.ctrlKey||event.altKey||event.metaKey){return;}
            if(this.map.has(event.code)){
                this.held.add(event.code);
                event.preventDefault();
            }
        });
        addEventListener("keyup",event=>this.held.delete(event.code));
        addEventListener("blur",()=>this.held.clear());
    }
    private rebuild():void{
        this.map.clear();
        this.held.clear();
        for(const action of ACTIONS){
            for(const code of this.keysOf(action)){this.map.set(code,(this.map.get(code)??0)|action.bit);}
        }
    }
    keysOf(action:Action):string[]{
        const code=this.changed[action.id];
        if(code){return [code];}
        return action.keys;
    }
    /** 次に押されたキーを、この操作に割り当てる。 */
    async assign(action:Action):Promise<void>{
        const code=await new Promise<string>(resolve=>{this.waiting=resolve;});
        if(code!=="Escape"){this.changed[action.id]=code;}
        saveSetting("keys",this.changed);
        this.rebuild();
    }
    resetKeys():void{
        for(const id of Object.keys(this.changed)){delete this.changed[id];}
        saveSetting("keys",this.changed);
        this.rebuild();
    }
    /** キーボードは1人目。ゲームパッドは接続順に1人目から4人目。 */
    read():number[]{
        const pads=[0,0,0,0];
        for(const code of this.held){pads[0]|=this.map.get(code)??0;}
        let player=0;
        for(const pad of navigator.getGamepads()){
            if(!pad||player>3){continue;}
            let value=0,buttons=FEW;
            if(this.sixButtons){buttons=MANY;}
            for(const [button,bit] of [...DIRECTIONS,...buttons]){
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
/** キーの名前を、画面に出す短い形にする。 */
export function keyName(code:string):string{
    const names:Record<string,string>={ArrowUp:"↑",ArrowDown:"↓",ArrowLeft:"←",ArrowRight:"→",ShiftRight:"右Shift",ShiftLeft:"左Shift",Space:"空白"};
    return names[code]??code.replace(/^(Key|Digit)/,"");
}
