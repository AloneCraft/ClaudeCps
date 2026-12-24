const CS=0,CLOCK=1,PHASE=2,SHIFT=3,COUNT=4,ADDRESS=5,LOCKED=6,OUT=7;
const IDLE=0,COMMAND=1,READING=2,WRITING=3,WRITING_ALL=4,DONE=5;
/** 設定や得点を覚える小さな記憶(93C46)。1本の線で1ビットずつやり取りする。 */
export class Eeprom{
    readonly data=new Uint8Array(128).fill(0xff);
    readonly state=new Int32Array(8);
    private readonly width:number;
    private readonly addressBits:number;
    /** widthは1語のビット数。8か16。 */
    constructor(width:number){
        this.width=width;
        this.addressBits=6;
        if(width===8){this.addressBits=7;}
        this.reset();
    }
    reset():void{
        this.state.fill(0);
        this.state[LOCKED]=1;
        this.state[OUT]=1;
    }
    get output():number{
        return this.state[OUT];
    }
    write(select:number,clock:number,input:number):void{
        const state=this.state;
        if(clock&&!state[CLOCK]&&state[CS]){this.tick(input);}
        state[CLOCK]=clock;
        if(select!==state[CS]){
            state[CS]=select;
            state[PHASE]=IDLE;
            state[OUT]=1;
        }
    }
    private tick(input:number):void{
        const state=this.state;
        switch(state[PHASE]){
            case IDLE:
                if(input){
                    state[PHASE]=COMMAND;
                    state[SHIFT]=0;
                    state[COUNT]=0;
                }
                break;
            case COMMAND:
                state[SHIFT]=state[SHIFT]<<1|input;
                if(++state[COUNT]===2+this.addressBits){this.command();}
                break;
            case READING:
                if(state[COUNT]<this.width){
                    state[OUT]=this.load(state[ADDRESS])>>(this.width-1-state[COUNT])&1;
                }else{
                    state[OUT]=1;
                }
                state[COUNT]++;
                break;
            case WRITING:
            case WRITING_ALL:
                state[SHIFT]=state[SHIFT]<<1|input;
                if(++state[COUNT]===this.width){
                    if(state[PHASE]===WRITING){
                        this.store(state[ADDRESS],state[SHIFT]);
                    }else{
                        for(let a=0;a<1<<this.addressBits;a++){this.store(a,state[SHIFT]);}
                    }
                    state[PHASE]=DONE;
                }
                break;
        }
    }
    private command():void{
        const state=this.state,command=state[SHIFT]>>this.addressBits,address=state[SHIFT]&((1<<this.addressBits)-1);
        state[ADDRESS]=address;
        state[SHIFT]=0;
        state[COUNT]=0;
        state[PHASE]=DONE;
        if(command===2){
            state[PHASE]=READING;
            state[OUT]=0;
        }else if(command===1){
            state[PHASE]=WRITING;
        }else if(command===3){
            this.store(address,0xffff);
        }else{
            const kind=address>>(this.addressBits-2);
            if(kind===0){
                state[LOCKED]=1;
            }else if(kind===3){
                state[LOCKED]=0;
            }else if(kind===1){
                state[PHASE]=WRITING_ALL;
            }else{
                for(let a=0;a<1<<this.addressBits;a++){this.store(a,0xffff);}
            }
        }
    }
    private load(address:number):number{
        if(this.width===8){return this.data[address];}
        return this.data[address*2]<<8|this.data[address*2+1];
    }
    private store(address:number,value:number):void{
        if(this.state[LOCKED]){return;}
        if(this.width===8){
            this.data[address]=value;
        }else{
            this.data[address*2]=value>>8;
            this.data[address*2+1]=value;
        }
    }
}
