export interface Bus68000{
    read8(address:number):number;
    read16(address:number):number;
    /** 命令として読む。暗号のある基板では、データとして読むときと中身が違う。 */
    fetch16(address:number):number;
    write8(address:number,value:number):void;
    write16(address:number,value:number):void;
}
type Handler=()=>void;
const MASK=[0xff,0xffff,0xffffffff];
const MSB=[7,15,31];
const BYTES=[1,2,4];
/** 実効アドレスの計算にかかるサイクル。並びは Dn,An,(An),(An)+,-(An),d16,d8Xn,abs.w,abs.l,d16PC,d8PCXn,#imm。 */
const EA_CYCLES=[0,0,4,4,6,8,10,8,12,8,10,4];
function eaKind(mode:number,reg:number):number{
    if(mode<7){return mode;}
    return 7+reg;
}
function eaTime(kind:number,size:number):number{
    if(kind<2){return 0;}
    if(size===2){return EA_CYCLES[kind]+4;}
    return EA_CYCLES[kind];
}
export class M68000{
    readonly d=new Int32Array(8);
    readonly a=new Int32Array(8);
    pc=0;
    x=0;
    n=0;
    z=0;
    v=0;
    c=0;
    s=1;
    imask=7;
    trace=0;
    /** 使っていないほうのスタックポインタ。 */
    otherSp=0;
    stopped=false;
    irq=0;
    cycles=0;
    private readonly bus:Bus68000;
    private readonly table:Handler[];
    private opcode=0;
    constructor(bus:Bus68000){
        this.bus=bus;
        this.table=new Array(0x10000);
        const illegal=()=>this.illegal(4);
        for(let op=0;op<0x10000;op++){this.table[op]=this.decode(op)??illegal;}
    }
    reset():void{
        this.d.fill(0);
        this.a.fill(0);
        this.s=1;
        this.imask=7;
        this.trace=0;
        this.stopped=false;
        this.irq=0;
        this.x=this.n=this.z=this.v=this.c=0;
        this.otherSp=0;
        this.a[7]=this.readProgram(0,2);
        this.pc=this.readProgram(4,2);
    }
    /** 指定サイクル以上になるまで実行し、超えた分を返す。 */
    run(budget:number):number{
        this.cycles=0;
        while(this.cycles<budget){
            if(this.irq>this.imask){
                this.interrupt();
                continue;
            }
            if(this.stopped){return 0;}
            this.step();
        }
        return this.cycles-budget;
    }
    step():void{
        const op=this.bus.fetch16(this.pc);
        this.pc=(this.pc+2)>>>0;
        this.opcode=op;
        this.table[op]();
    }
    getSr():number{
        return this.trace<<15|this.s<<13|this.imask<<8|this.x<<4|this.n<<3|this.z<<2|this.v<<1|this.c;
    }
    setCcr(value:number):void{
        this.x=value>>4&1;
        this.n=value>>3&1;
        this.z=value>>2&1;
        this.v=value>>1&1;
        this.c=value&1;
    }
    setSr(value:number):void{
        this.setCcr(value);
        this.imask=value>>8&7;
        this.trace=value>>15&1;
        this.setSupervisor(value>>13&1);
    }
    private setSupervisor(s:number):void{
        if(s!==this.s){
            const other=this.otherSp;
            this.otherSp=this.a[7];
            this.a[7]=other;
            this.s=s;
        }
    }
    private interrupt():void{
        const level=this.irq;
        this.irq=0;
        this.stopped=false;
        this.exception(24+level);
        this.imask=level;
    }
    private exception(vector:number):void{
        const sr=this.getSr();
        this.setSupervisor(1);
        this.trace=0;
        this.push32(this.pc);
        this.push16(sr);
        this.pc=this.read32(vector*4)>>>0;
        this.cycles+=44;
    }
    private illegal(vector:number):void{
        this.pc=(this.pc-2)>>>0;
        this.exception(vector);
    }
    private read32(address:number):number{
        return (this.bus.read16(address)<<16|this.bus.read16((address+2)>>>0))|0;
    }
    private write32(address:number,value:number):void{
        this.bus.write16(address,value>>>16);
        this.bus.write16((address+2)>>>0,value&0xffff);
    }
    private read(address:number,size:number):number{
        if(size===0){return this.bus.read8(address);}
        if(size===1){return this.bus.read16(address);}
        return this.read32(address)>>>0;
    }
    private write(address:number,value:number,size:number):void{
        if(size===0){
            this.bus.write8(address,value&0xff);
        }else if(size===1){
            this.bus.write16(address,value&0xffff);
        }else{
            this.write32(address,value);
        }
    }
    private push16(value:number):void{
        this.a[7]-=2;
        this.bus.write16(this.a[7]>>>0,value&0xffff);
    }
    private push32(value:number):void{
        this.a[7]-=4;
        this.write32(this.a[7]>>>0,value);
    }
    private pop16():number{
        const value=this.bus.read16(this.a[7]>>>0);
        this.a[7]+=2;
        return value;
    }
    private pop32():number{
        const value=this.read32(this.a[7]>>>0);
        this.a[7]+=4;
        return value;
    }
    private fetch16():number{
        const value=this.bus.fetch16(this.pc);
        this.pc=(this.pc+2)>>>0;
        return value;
    }
    private fetch32():number{
        const high=this.fetch16();
        return (high<<16|this.fetch16())|0;
    }
    private index(base:number):number{
        const ext=this.fetch16();
        const reg=ext>>12&7;
        let value=this.d[reg];
        if(ext&0x8000){value=this.a[reg];}
        if(!(ext&0x800)){value=value<<16>>16;}
        return (base+value+(ext<<24>>24))>>>0;
    }
    /** メモリを指す実効アドレスを求める。kindは2以上、11(即値)以外。 */
    private address(kind:number,reg:number,size:number):number{
        switch(kind){
            case 2:return this.a[reg]>>>0;
            case 3:{
                const at=this.a[reg]>>>0;
                let step=BYTES[size];
                if(reg===7&&size===0){step=2;}
                this.a[reg]+=step;
                return at;
            }
            case 4:{
                let step=BYTES[size];
                if(reg===7&&size===0){step=2;}
                this.a[reg]-=step;
                return this.a[reg]>>>0;
            }
            case 5:{
                const offset=this.fetch16()<<16>>16;
                return (this.a[reg]+offset)>>>0;
            }
            case 6:return this.index(this.a[reg]);
            case 7:return (this.fetch16()<<16>>16)>>>0;
            case 8:return this.fetch32()>>>0;
            case 9:{
                const base=this.pc;
                const offset=this.fetch16()<<16>>16;
                return (base+offset)>>>0;
            }
            default:return this.index(this.pc);
        }
    }
    private immediate(size:number):number{
        if(size===2){return this.fetch32()>>>0;}
        return this.fetch16()&MASK[size];
    }
    private readEa(kind:number,reg:number,size:number):number{
        if(kind===0){return (this.d[reg]&MASK[size])>>>0;}
        if(kind===1){return (this.a[reg]&MASK[size])>>>0;}
        if(kind===11){return this.immediate(size);}
        const at=this.address(kind,reg,size);
        if(kind>8){return this.readProgram(at,size);}
        return this.read(at,size);
    }
    /** PCを基準にした読み出しは、命令と同じ扱いになる。 */
    private readProgram(address:number,size:number):number{
        const word=this.bus.fetch16(address&~1);
        if(size===0){
            if(address&1){return word&0xff;}
            return word>>>8;
        }
        if(size===1){return word;}
        return (word<<16|this.bus.fetch16((address+2)>>>0))>>>0;
    }
    private writeD(reg:number,value:number,size:number):void{
        if(size===2){
            this.d[reg]=value;
        }else{
            this.d[reg]=(this.d[reg]&~MASK[size])|(value&MASK[size]);
        }
    }
    /** 読んで書き戻す命令の共通部分。 */
    private modify(kind:number,reg:number,size:number,operation:(value:number)=>number):void{
        if(kind===0){
            this.writeD(reg,operation((this.d[reg]&MASK[size])>>>0),size);
        }else{
            const at=this.address(kind,reg,size);
            this.write(at,operation(this.read(at,size)),size);
        }
    }
    private logicFlags(value:number,size:number):number{
        this.n=value>>>MSB[size]&1;
        this.z=+((value&MASK[size])===0);
        this.v=0;
        this.c=0;
        return value;
    }
    private add(source:number,dest:number,size:number,extend:number):number{
        const sum=(dest>>>0)+(source>>>0)+extend;
        const result=(sum&MASK[size])>>>0;
        this.c=this.x=+(sum>(MASK[size]>>>0));
        this.v=((source^result)&(dest^result))>>>MSB[size]&1;
        this.n=result>>>MSB[size]&1;
        this.z=+(result===0);
        return result;
    }
    /** 引き算。比較ではXを変えない。 */
    private sub(source:number,dest:number,size:number,extend:number,keepX=false):number{
        const difference=(dest>>>0)-(source>>>0)-extend;
        const result=(difference&MASK[size])>>>0;
        this.c=+(difference<0);
        if(!keepX){this.x=this.c;}
        this.v=((source^dest)&(result^dest))>>>MSB[size]&1;
        this.n=result>>>MSB[size]&1;
        this.z=+(result===0);
        return result;
    }
    private condition(code:number):boolean{
        switch(code){
            case 0:return true;
            case 1:return false;
            case 2:return !this.c&&!this.z;
            case 3:return !!(this.c||this.z);
            case 4:return !this.c;
            case 5:return !!this.c;
            case 6:return !this.z;
            case 7:return !!this.z;
            case 8:return !this.v;
            case 9:return !!this.v;
            case 10:return !this.n;
            case 11:return !!this.n;
            case 12:return this.n===this.v;
            case 13:return this.n!==this.v;
            case 14:return !this.z&&this.n===this.v;
            default:return !!this.z||this.n!==this.v;
        }
    }
    private privileged(body:Handler):Handler{
        return ()=>{
            if(this.s){
                body();
            }else{
                this.illegal(8);
            }
        };
    }
    private decode(op:number):Handler|null{
        const mode=op>>3&7,reg=op&7,high=op>>9&7,size=op>>6&3;
        if(mode===7&&reg>4&&(op>>12)!==6&&(op>>12)!==7&&(op>>12)!==10&&(op>>12)!==15&&(op>>12)!==14){return null;}
        const kind=eaKind(mode,reg);
        switch(op>>12){
            case 0:return this.decode0(op,kind,reg,high,size);
            case 1:return this.decodeMove(op,0);
            case 2:return this.decodeMove(op,2);
            case 3:return this.decodeMove(op,1);
            case 4:return this.decode4(op,kind,reg,high,size);
            case 5:return this.decode5(op,kind,reg,high,size);
            case 6:return this.decodeBranch(op);
            case 7:{
                if(op&0x100){return null;}
                const value=op<<24>>24;
                return ()=>{
                    this.d[high]=value;
                    this.logicFlags(value,2);
                    this.cycles+=4;
                };
            }
            case 8:{
                if(size===3){return this.decodeDivide(kind,reg,high,!!(op&0x100));}
                if((op&0x1f0)===0x100){return this.decodeBcd(op,reg,high,false);}
                return this.decodeAlu(op,kind,reg,high,size,(s,d,z)=>this.logicFlags((s|d)>>>0,z));
            }
            case 9:return this.decodeAddSub(op,kind,reg,high,size,false);
            case 10:return ()=>this.illegal(10);
            case 11:return this.decodeCompare(op,kind,reg,high,size);
            case 12:{
                if(size===3){return this.decodeMultiply(kind,reg,high,!!(op&0x100));}
                if((op&0x1f0)===0x100){return this.decodeBcd(op,reg,high,true);}
                const swap=op&0x1f8;
                if(swap===0x140||swap===0x148||swap===0x188){return this.decodeExchange(swap,reg,high);}
                return this.decodeAlu(op,kind,reg,high,size,(s,d,z)=>this.logicFlags((s&d)>>>0,z));
            }
            case 13:return this.decodeAddSub(op,kind,reg,high,size,true);
            case 14:return this.decodeShift(op,kind,reg,high,size);
            default:return ()=>this.illegal(11);
        }
    }
    private decode0(op:number,kind:number,reg:number,high:number,size:number):Handler|null{
        if(op&0x100){
            if((op>>3&7)===1){return this.decodeMovep(op,reg,high);}
            if(kind===1){return null;}
            return this.decodeBit(kind,reg,size,()=>this.d[high],0);
        }
        if(high===4){
            if(kind===1){return null;}
            return this.decodeBit(kind,reg,size,()=>this.fetch16(),4);
        }
        if(size===3||high===7){return null;}
        if(kind===11){
            //CCRとSRへの論理演算
            const combine=[(a:number,b:number)=>a|b,(a:number,b:number)=>a&b,null,null,null,(a:number,b:number)=>a^b][high];
            if(!combine||size===2){return null;}
            if(size===0){
                return ()=>{
                    this.setCcr(combine(this.getSr()&0xff,this.fetch16()&0xff));
                    this.cycles+=20;
                };
            }
            return this.privileged(()=>{
                this.setSr(combine(this.getSr(),this.fetch16()));
                this.cycles+=20;
            });
        }
        if(kind===1||kind>8){return null;}
        let operation:(source:number,dest:number)=>number;
        switch(high){
            case 0:operation=(s,d)=>this.logicFlags((s|d)>>>0,size);break;
            case 1:operation=(s,d)=>this.logicFlags((s&d)>>>0,size);break;
            case 2:operation=(s,d)=>this.sub(s,d,size,0);break;
            case 3:operation=(s,d)=>this.add(s,d,size,0);break;
            case 5:operation=(s,d)=>this.logicFlags((s^d)>>>0,size);break;
            default:operation=(s,d)=>this.sub(s,d,size,0,true);break;
        }
        if(high===6){
            let time=8;
            if(size===2){time=14;}
            if(kind!==0){
                time=8+eaTime(kind,size);
                if(size===2){time=12+eaTime(kind,size);}
            }
            return ()=>{
                const source=this.immediate(size);
                operation(source,this.readEa(kind,reg,size));
                this.cycles+=time;
            };
        }
        let time=8;
        if(size===2){time=16;}
        if(kind!==0){
            time=12+eaTime(kind,size);
            if(size===2){time=20+eaTime(kind,size);}
        }
        return ()=>{
            const source=this.immediate(size);
            this.modify(kind,reg,size,value=>operation(source,value));
            this.cycles+=time;
        };
    }
    private decodeBit(kind:number,reg:number,type:number,number:()=>number,extra:number):Handler|null{
        const change=(value:number,bit:number):number=>{
            this.z=+!(value&bit);
            if(type===1){return value^bit;}
            if(type===2){return value&~bit;}
            return value|bit;
        };
        if(kind===0){
            let time=8;
            if(type===0){time=6;}
            if(type===2){time=10;}
            return ()=>{
                const bit=1<<(number()&31);
                if(type===0){
                    this.z=+!(this.d[reg]&bit);
                }else{
                    this.d[reg]=change(this.d[reg],bit);
                }
                this.cycles+=time+extra;
            };
        }
        if(type===0){
            const time=4+eaTime(kind,0)+extra;
            return ()=>{
                const bit=1<<(number()&7);
                this.z=+!(this.readEa(kind,reg,0)&bit);
                this.cycles+=time;
            };
        }
        if(kind>8){return null;}
        const time=8+eaTime(kind,0)+extra;
        return ()=>{
            const bit=1<<(number()&7);
            this.modify(kind,reg,0,value=>change(value,bit));
            this.cycles+=time;
        };
    }
    private decodeMovep(op:number,reg:number,high:number):Handler{
        const long=!!(op&0x40),toMemory=!!(op&0x80);
        let count=2;
        if(long){count=4;}
        return ()=>{
            let at=(this.a[reg]+(this.fetch16()<<16>>16))>>>0;
            let value=this.d[high];
            for(let b=count-1;b>=0;b--){
                if(toMemory){
                    this.bus.write8(at,value>>>(b*8)&0xff);
                }else{
                    value=(value&~(0xff<<(b*8)))|this.bus.read8(at)<<(b*8);
                }
                at=(at+2)>>>0;
            }
            if(!toMemory){this.d[high]=value;}
            this.cycles+=8+count*4;
        };
    }
    private decodeMove(op:number,size:number):Handler|null{
        const sourceReg=op&7,destReg=op>>9&7,destMode=op>>6&7;
        const source=eaKind(op>>3&7,sourceReg),dest=eaKind(destMode,destReg);
        if(source===1&&size===0){return null;}
        if(destMode===1){
            if(size===0){return null;}
            const time=4+eaTime(source,size);
            return ()=>{
                let value=this.readEa(source,sourceReg,size);
                if(size===1){value=value<<16>>16;}
                this.a[destReg]=value;
                this.cycles+=time;
            };
        }
        if(dest>8){return null;}
        let time=4+eaTime(source,size)+eaTime(dest,size);
        if(dest===4){time-=2;}
        if(dest===0){
            return ()=>{
                const value=this.readEa(source,sourceReg,size);
                this.writeD(destReg,value,size);
                this.logicFlags(value,size);
                this.cycles+=time;
            };
        }
        return ()=>{
            const value=this.readEa(source,sourceReg,size);
            this.logicFlags(value,size);
            this.write(this.address(dest,destReg,size),value,size);
            this.cycles+=time;
        };
    }
    private decode4(op:number,kind:number,reg:number,high:number,size:number):Handler|null{
        const mode=op>>3&7;
        if(op&0x100){
            if(size===3){
                if(kind<2||kind===3||kind===4||kind===11){return null;}
                const time=[0,0,4,0,0,8,12,8,12,8,12][kind];
                return ()=>{
                    this.a[high]=this.address(kind,reg,2);
                    this.cycles+=time;
                };
            }
            if(size===2){
                if(kind===1){return null;}
                const time=10+eaTime(kind,1);
                return ()=>{
                    const limit=this.readEa(kind,reg,1)<<16>>16;
                    const value=this.d[high]<<16>>16;
                    this.cycles+=time;
                    if(value<0||value>limit){
                        this.n=+(value<0);
                        this.exception(6);
                    }
                };
            }
            return null;
        }
        switch(high){
            case 0:
                if(size===3){
                    if(kind===1||kind>8){return null;}
                    let time=6;
                    if(kind!==0){time=8+eaTime(kind,1);}
                    return ()=>{
                        const sr=this.getSr();
                        this.modify(kind,reg,1,()=>sr);
                        this.cycles+=time;
                    };
                }
                return this.decodeUnary(kind,reg,size,value=>{
                    const z=this.z;
                    const result=this.sub(value,0,size,this.x);
                    if(result===0){this.z=z;}
                    return result;
                });
            case 1:
                if(size===3){return null;}
                return this.decodeUnary(kind,reg,size,()=>this.logicFlags(0,size));
            case 2:
                if(size===3){return this.decodeToStatus(kind,reg,false);}
                return this.decodeUnary(kind,reg,size,value=>this.sub(value,0,size,0));
            case 3:
                if(size===3){return this.decodeToStatus(kind,reg,true);}
                return this.decodeUnary(kind,reg,size,value=>this.logicFlags((~value&MASK[size])>>>0,size));
            case 4:
                if(size===0){
                    if(kind===1||kind>8){return null;}
                    let time=6;
                    if(kind!==0){time=8+eaTime(kind,0);}
                    return ()=>{
                        this.modify(kind,reg,0,value=>this.bcdSubtract(value,0));
                        this.cycles+=time;
                    };
                }
                if(size===1){
                    if(mode===0){
                        return ()=>{
                            this.d[reg]=this.d[reg]<<16|this.d[reg]>>>16;
                            this.logicFlags(this.d[reg],2);
                            this.cycles+=4;
                        };
                    }
                    if(kind<2||kind===3||kind===4||kind===11){return null;}
                    const time=[0,0,12,0,0,16,20,16,20,16,20][kind];
                    return ()=>{
                        this.push32(this.address(kind,reg,2));
                        this.cycles+=time;
                    };
                }
                if(mode===0){
                    if(size===2){
                        return ()=>{
                            const value=this.d[reg]<<24>>24;
                            this.writeD(reg,value,1);
                            this.logicFlags(value,1);
                            this.cycles+=4;
                        };
                    }
                    return ()=>{
                        this.d[reg]=this.d[reg]<<16>>16;
                        this.logicFlags(this.d[reg],2);
                        this.cycles+=4;
                    };
                }
                return this.decodeMovemStore(kind,reg,size-1);
            case 5:
                if(size===3){
                    if(op===0x4afc){return ()=>this.illegal(4);}
                    if(kind===1||kind>8){return null;}
                    let time=4;
                    if(kind!==0){time=14+eaTime(kind,0);}
                    return ()=>{
                        this.modify(kind,reg,0,value=>{
                            this.logicFlags(value,0);
                            return value|0x80;
                        });
                        this.cycles+=time;
                    };
                }
                {
                    const time=4+eaTime(kind,size);
                    return ()=>{
                        this.logicFlags(this.readEa(kind,reg,size),size);
                        this.cycles+=time;
                    };
                }
            case 6:
                if(size<2){return null;}
                return this.decodeMovemLoad(kind,reg,size-1);
            default:return this.decodeControl(op,kind,reg,size);
        }
    }
    private decodeUnary(kind:number,reg:number,size:number,operation:(value:number)=>number):Handler|null{
        if(kind===1||kind>8){return null;}
        let time=4;
        if(size===2){time=6;}
        if(kind!==0){
            time=8+eaTime(kind,size);
            if(size===2){time=12+eaTime(kind,size);}
        }
        return ()=>{
            this.modify(kind,reg,size,operation);
            this.cycles+=time;
        };
    }
    private decodeToStatus(kind:number,reg:number,all:boolean):Handler|null{
        if(kind===1){return null;}
        const time=12+eaTime(kind,1);
        const body=()=>{
            const value=this.readEa(kind,reg,1);
            if(all){
                this.setSr(value);
            }else{
                this.setCcr(value);
            }
            this.cycles+=time;
        };
        if(all){return this.privileged(body);}
        return body;
    }
    private decodeMovemStore(kind:number,reg:number,size:number):Handler|null{
        if(kind<2||kind===3||kind>8){return null;}
        const step=BYTES[size];
        const time=4+eaTime(kind,1);
        return ()=>{
            const list=this.fetch16();
            let count=0;
            if(kind===4){
                //後ろから積むときは、登録の並びが逆になる
                let at=this.a[reg];
                for(let b=0;b<16;b++){
                    if(list>>b&1){
                        const number=15-b;
                        let value=this.d[number&7];
                        if(number>=8){value=this.a[number&7];}
                        at=(at-step)|0;
                        this.write(at>>>0,value,size);
                        count++;
                    }
                }
                this.a[reg]=at;
            }else{
                let at=this.address(kind,reg,size);
                for(let b=0;b<16;b++){
                    if(list>>b&1){
                        let value=this.d[b&7];
                        if(b>=8){value=this.a[b&7];}
                        this.write(at,value,size);
                        at=(at+step)>>>0;
                        count++;
                    }
                }
            }
            this.cycles+=time+count*step*2;
        };
    }
    private decodeMovemLoad(kind:number,reg:number,size:number):Handler|null{
        if(kind<2||kind===4||kind===11){return null;}
        const step=BYTES[size];
        const time=8+eaTime(kind,1);
        return ()=>{
            const list=this.fetch16();
            let at:number;
            if(kind===3){
                at=this.a[reg]>>>0;
            }else{
                at=this.address(kind,reg,size);
            }
            let count=0;
            for(let b=0;b<16;b++){
                if(list>>b&1){
                    let value:number;
                    if(kind>8){
                        value=this.readProgram(at,size)|0;
                    }else{
                        value=this.read(at,size)|0;
                    }
                    if(size===1){value=value<<16>>16;}
                    if(b<8){
                        this.d[b]=value;
                    }else{
                        this.a[b&7]=value;
                    }
                    at=(at+step)>>>0;
                    count++;
                }
            }
            if(kind===3){this.a[reg]=at;}
            this.cycles+=time+count*step*2;
        };
    }
    private decodeControl(op:number,kind:number,reg:number,size:number):Handler|null{
        if(size===2||size===3){
            if(kind<2||kind===3||kind===4||kind===11){return null;}
            const time=[0,0,8,0,0,10,14,10,12,10,14][kind];
            if(size===2){
                return ()=>{
                    const target=this.address(kind,reg,2);
                    this.push32(this.pc);
                    this.pc=target;
                    this.cycles+=time+8;
                };
            }
            return ()=>{
                this.pc=this.address(kind,reg,2);
                this.cycles+=time;
            };
        }
        if(size!==1){return null;}
        const low=op&0x3f;
        if(low<16){
            const vector=32+(op&15);
            return ()=>this.exception(vector);
        }
        if(low<24){
            return ()=>{
                const offset=this.fetch16()<<16>>16;
                this.push32(this.a[reg]);
                this.a[reg]=this.a[7];
                this.a[7]+=offset;
                this.cycles+=16;
            };
        }
        if(low<32){
            return ()=>{
                this.a[7]=this.a[reg];
                this.a[reg]=this.pop32();
                this.cycles+=12;
            };
        }
        if(low<40){
            return this.privileged(()=>{
                this.otherSp=this.a[reg];
                this.cycles+=4;
            });
        }
        if(low<48){
            return this.privileged(()=>{
                this.a[reg]=this.otherSp;
                this.cycles+=4;
            });
        }
        switch(low){
            case 0x30:return this.privileged(()=>{this.cycles+=132;});
            case 0x31:return ()=>{this.cycles+=4;};
            case 0x32:return this.privileged(()=>{
                this.setSr(this.fetch16());
                this.stopped=true;
                this.cycles+=4;
            });
            case 0x33:return this.privileged(()=>{
                const sr=this.pop16();
                this.pc=this.pop32()>>>0;
                this.setSr(sr);
                this.cycles+=20;
            });
            case 0x35:return ()=>{
                this.pc=this.pop32()>>>0;
                this.cycles+=16;
            };
            case 0x36:return ()=>{
                this.cycles+=4;
                if(this.v){this.exception(7);}
            };
            case 0x37:return ()=>{
                this.setCcr(this.pop16());
                this.pc=this.pop32()>>>0;
                this.cycles+=20;
            };
            default:return null;
        }
    }
    private decode5(op:number,kind:number,reg:number,high:number,size:number):Handler|null{
        if(size===3){
            const code=op>>8&15;
            if(kind===1){
                return ()=>{
                    const base=this.pc;
                    const offset=this.fetch16()<<16>>16;
                    if(this.condition(code)){
                        this.cycles+=12;
                        return;
                    }
                    const count=(this.d[reg]-1)&0xffff;
                    this.writeD(reg,count,1);
                    if(count!==0xffff){
                        this.pc=(base+offset)>>>0;
                        this.cycles+=10;
                    }else{
                        this.cycles+=14;
                    }
                };
            }
            if(kind>8){return null;}
            const time=8+eaTime(kind,0);
            return ()=>{
                let value=0;
                if(this.condition(code)){value=0xff;}
                if(kind===0){
                    this.writeD(reg,value,0);
                    if(value){
                        this.cycles+=6;
                    }else{
                        this.cycles+=4;
                    }
                }else{
                    this.write(this.address(kind,reg,0),value,0);
                    this.cycles+=time;
                }
            };
        }
        if(kind>8){return null;}
        const value=high||8;
        const subtract=!!(op&0x100);
        if(kind===1){
            if(size===0){return null;}
            let delta=value;
            if(subtract){delta=-value;}
            return ()=>{
                this.a[reg]+=delta;
                this.cycles+=8;
            };
        }
        let time=4;
        if(size===2){time=8;}
        if(kind!==0){
            time=8+eaTime(kind,size);
            if(size===2){time=12+eaTime(kind,size);}
        }
        const operation=(dest:number)=>{
            if(subtract){return this.sub(value,dest,size,0);}
            return this.add(value,dest,size,0);
        };
        return ()=>{
            this.modify(kind,reg,size,operation);
            this.cycles+=time;
        };
    }
    private decodeBranch(op:number):Handler{
        const code=op>>8&15;
        const short=op<<24>>24;
        return ()=>{
            const base=this.pc;
            let offset=short;
            if(short===0){offset=this.fetch16()<<16>>16;}
            if(code===1){
                this.push32(this.pc);
                this.pc=(base+offset)>>>0;
                this.cycles+=18;
            }else if(this.condition(code)){
                this.pc=(base+offset)>>>0;
                this.cycles+=10;
            }else if(short===0){
                this.cycles+=12;
            }else{
                this.cycles+=8;
            }
        };
    }
    /** OR/ANDの2方向。 */
    private decodeAlu(op:number,kind:number,reg:number,high:number,size:number,operation:(source:number,dest:number,size:number)=>number):Handler|null{
        if(op&0x100){
            if(kind<2||kind>8){return null;}
            let time=8+eaTime(kind,size);
            if(size===2){time=12+eaTime(kind,size);}
            return ()=>{
                const source=(this.d[high]&MASK[size])>>>0;
                this.modify(kind,reg,size,value=>operation(source,value,size));
                this.cycles+=time;
            };
        }
        if(kind===1){return null;}
        let time=4+eaTime(kind,size);
        if(size===2){
            time=6+eaTime(kind,size);
            if(kind===0||kind===11){time+=2;}
        }
        return ()=>{
            const source=this.readEa(kind,reg,size);
            this.writeD(high,operation(source,(this.d[high]&MASK[size])>>>0,size),size);
            this.cycles+=time;
        };
    }
    private decodeAddSub(op:number,kind:number,reg:number,high:number,size:number,isAdd:boolean):Handler|null{
        if(size===3){
            const width=1+(op>>8&1);
            let time=8+eaTime(kind,width);
            if(width===2){
                time=6+eaTime(kind,width);
                if(kind<2||kind===11){time+=2;}
            }
            return ()=>{
                let value=this.readEa(kind,reg,width)|0;
                if(width===1){value=value<<16>>16;}
                if(isAdd){
                    this.a[high]+=value;
                }else{
                    this.a[high]-=value;
                }
                this.cycles+=time;
            };
        }
        if(op&0x100&&kind<2){
            //ADDX/SUBX
            return ()=>{
                const z=this.z;
                let result:number;
                if(kind===0){
                    const source=(this.d[reg]&MASK[size])>>>0,dest=(this.d[high]&MASK[size])>>>0;
                    if(isAdd){
                        result=this.add(source,dest,size,this.x);
                    }else{
                        result=this.sub(source,dest,size,this.x);
                    }
                    this.writeD(high,result,size);
                    this.cycles+=4+(size>>1)*4;
                }else{
                    const source=this.read(this.address(4,reg,size),size);
                    const at=this.address(4,high,size);
                    const dest=this.read(at,size);
                    if(isAdd){
                        result=this.add(source,dest,size,this.x);
                    }else{
                        result=this.sub(source,dest,size,this.x);
                    }
                    this.write(at,result,size);
                    this.cycles+=18+(size>>1)*12;
                }
                if(result===0){this.z=z;}
            };
        }
        if(kind===1&&size===0){return null;}
        const operation=(source:number,dest:number,width:number)=>{
            if(isAdd){return this.add(source,dest,width,0);}
            return this.sub(source,dest,width,0);
        };
        if(!(op&0x100)&&kind===1){
            let time=4;
            if(size===2){time=8;}
            return ()=>{
                const source=(this.a[reg]&MASK[size])>>>0;
                this.writeD(high,operation(source,(this.d[high]&MASK[size])>>>0,size),size);
                this.cycles+=time;
            };
        }
        return this.decodeAlu(op,kind,reg,high,size,operation);
    }
    private decodeCompare(op:number,kind:number,reg:number,high:number,size:number):Handler|null{
        if(size===3){
            const width=1+(op>>8&1);
            const time=6+eaTime(kind,width);
            return ()=>{
                let value=this.readEa(kind,reg,width);
                if(width===1){value=value<<16>>16;}
                this.sub(value>>>0,this.a[high]>>>0,2,0,true);
                this.cycles+=time;
            };
        }
        if(op&0x100){
            if(kind===1){
                let time=12;
                if(size===2){time=20;}
                return ()=>{
                    const source=this.read(this.address(3,reg,size),size);
                    const dest=this.read(this.address(3,high,size),size);
                    this.sub(source,dest,size,0,true);
                    this.cycles+=time;
                };
            }
            if(kind>8){return null;}
            let time=8+eaTime(kind,size);
            if(size===2){time=12+eaTime(kind,size);}
            if(kind===0){
                time=4;
                if(size===2){time=8;}
            }
            return ()=>{
                const source=(this.d[high]&MASK[size])>>>0;
                this.modify(kind,reg,size,value=>this.logicFlags((source^value)>>>0,size));
                this.cycles+=time;
            };
        }
        if(kind===1&&size===0){return null;}
        let time=4+eaTime(kind,size);
        if(size===2){time=6+eaTime(kind,size);}
        return ()=>{
            const source=this.readEa(kind,reg,size);
            this.sub(source,(this.d[high]&MASK[size])>>>0,size,0,true);
            this.cycles+=time;
        };
    }
    private decodeMultiply(kind:number,reg:number,high:number,signed:boolean):Handler|null{
        if(kind===1){return null;}
        const base=38+eaTime(kind,1);
        return ()=>{
            const source=this.readEa(kind,reg,1);
            let bits:number;
            if(signed){
                this.d[high]=Math.imul(source<<16>>16,this.d[high]<<16>>16);
                bits=(source^(source<<1))&0xffff;
            }else{
                this.d[high]=Math.imul(source,this.d[high]&0xffff);
                bits=source;
            }
            this.logicFlags(this.d[high],2);
            let ones=0;
            while(bits){
                bits&=bits-1;
                ones++;
            }
            this.cycles+=base+ones*2;
        };
    }
    private decodeDivide(kind:number,reg:number,high:number,signed:boolean):Handler|null{
        if(kind===1){return null;}
        let base=130;
        if(signed){base=150;}
        base+=eaTime(kind,1);
        return ()=>{
            let divisor=this.readEa(kind,reg,1);
            if(divisor===0){
                this.exception(5);
                return;
            }
            let dividend=this.d[high]>>>0;
            if(signed){
                divisor=divisor<<16>>16;
                dividend=this.d[high];
            }
            const quotient=Math.trunc(dividend/divisor);
            const remainder=dividend%divisor;
            this.c=0;
            if((signed&&(quotient>32767||quotient<-32768))||(!signed&&quotient>0xffff)){
                this.v=1;
                this.n=1;
            }else{
                this.d[high]=(remainder&0xffff)<<16|(quotient&0xffff);
                this.v=0;
                this.n=quotient>>15&1;
                this.z=+((quotient&0xffff)===0);
            }
            this.cycles+=base;
        };
    }
    private bcdAdd(source:number,dest:number):number{
        let low=(source&15)+(dest&15)+this.x;
        let result=(source&0xf0)+(dest&0xf0);
        if(low>9){low+=6;}
        result+=low;
        this.c=this.x=+(result>0x99);
        if(this.c){result-=0xa0;}
        result&=0xff;
        if(result){this.z=0;}
        this.n=result>>7;
        return result;
    }
    private bcdSubtract(source:number,dest:number):number{
        let low=(dest&15)-(source&15)-this.x;
        let result=(dest&0xf0)-(source&0xf0);
        if(low<0){low-=6;}
        result+=low;
        this.c=this.x=+(result<0);
        if(result<0){result+=0xa0;}
        result&=0xff;
        if(result){this.z=0;}
        this.n=result>>7;
        return result;
    }
    private decodeBcd(op:number,reg:number,high:number,isAdd:boolean):Handler{
        const operation=(source:number,dest:number)=>{
            if(isAdd){return this.bcdAdd(source,dest);}
            return this.bcdSubtract(source,dest);
        };
        if(op&8){
            return ()=>{
                const source=this.bus.read8(this.address(4,reg,0));
                const at=this.address(4,high,0);
                this.bus.write8(at,operation(source,this.bus.read8(at)));
                this.cycles+=18;
            };
        }
        return ()=>{
            this.writeD(high,operation(this.d[reg]&0xff,this.d[high]&0xff),0);
            this.cycles+=6;
        };
    }
    private decodeExchange(type:number,reg:number,high:number):Handler{
        let left=this.d,right=this.d;
        if(type===0x148){left=right=this.a;}
        if(type===0x188){right=this.a;}
        return ()=>{
            const value=left[high];
            left[high]=right[reg];
            right[reg]=value;
            this.cycles+=6;
        };
    }
    private shift(type:number,left:boolean,value:number,count:number,size:number):number{
        const msb=MSB[size],mask=MASK[size]>>>0;
        this.v=0;
        this.c=0;
        if(type===2){this.c=this.x;}
        for(let a=0;a<count;a++){
            let out:number;
            if(left){
                out=value>>>msb&1;
                let next=(value<<1&mask)>>>0;
                if(type===2){next=(next|this.x)>>>0;}
                if(type===3){next=(next|out)>>>0;}
                if(type===0&&(next>>>msb&1)!==out){this.v=1;}
                value=next;
            }else{
                out=value&1;
                let next=value>>>1;
                if(type===0){next=(next|(value&(1<<msb)))>>>0;}
                if(type===2){next=(next|(this.x<<msb))>>>0;}
                if(type===3){next=(next|(out<<msb))>>>0;}
                value=next;
            }
            this.c=out;
            if(type!==3){this.x=out;}
        }
        this.n=value>>>msb&1;
        this.z=+(value===0);
        return value;
    }
    private decodeShift(op:number,kind:number,reg:number,high:number,size:number):Handler|null{
        const left=!!(op&0x100);
        if(size===3){
            if(high>3||kind<2||kind>8){return null;}
            const time=8+eaTime(kind,1);
            return ()=>{
                this.modify(kind,reg,1,value=>this.shift(high,left,value,1,1));
                this.cycles+=time;
            };
        }
        const type=op>>3&3,fromRegister=!!(op&0x20);
        let base=6;
        if(size===2){base=8;}
        return ()=>{
            let count=high||8;
            if(fromRegister){count=this.d[high]&63;}
            this.writeD(reg,this.shift(type,left,(this.d[reg]&MASK[size])>>>0,count,size),size);
            this.cycles+=base+count*2;
        };
    }
}
