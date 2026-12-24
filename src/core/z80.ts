export interface BusZ80{
    read(address:number):number;
    /** 命令の1バイト目として読む。暗号のある基板では、データとして読むときと中身が違う。 */
    fetch(address:number):number;
    write(address:number,value:number):void;
}
const SF=0x80,ZF=0x40,YF=0x20,HF=0x10,XF=0x08,PF=0x04,NF=0x02,CF=0x01;
const SZP=new Uint8Array(256);
for(let a=0;a<256;a++){
    let bits=0;
    for(let b=0;b<8;b++){bits+=a>>b&1;}
    let flags=a&(SF|YF|XF);
    if(a===0){flags|=ZF;}
    if(!(bits&1)){flags|=PF;}
    SZP[a]=flags;
}
/** CPS1の音CPU。割り込みはモード1だけが使われるが、0〜2を持つ。 */
export class Z80{
    a=0;
    f=0;
    b=0;
    c=0;
    d=0;
    e=0;
    h=0;
    l=0;
    private shadow=[0,0,0,0,0,0,0,0];
    ix=0;
    iy=0;
    sp=0;
    pc=0;
    i=0;
    r=0;
    iff1=false;
    iff2=false;
    im=0;
    halted=false;
    cycles=0;
    private delay=false;
    /** 0=HL,1=IX,2=IY。DD/FDの後だけ1か2になる。 */
    private mode=0;
    private readonly bus:BusZ80;
    constructor(bus:BusZ80){
        this.bus=bus;
    }
    reset():void{
        this.a=this.f=0xff;
        this.b=this.c=this.d=this.e=this.h=this.l=0;
        this.ix=this.iy=0;
        this.sp=0xffff;
        this.pc=0;
        this.i=this.r=0;
        this.iff1=this.iff2=false;
        this.im=0;
        this.halted=false;
        this.delay=false;
    }
    /** 巻き戻しに使う状態。数だけで表す。 */
    saveTo(out:Float64Array,at:number):void{
        out.set([this.a,this.f,this.b,this.c,this.d,this.e,this.h,this.l,...this.shadow,this.ix,this.iy,this.sp,this.pc,this.i,this.r,+this.iff1,+this.iff2,this.im,+this.halted,+this.delay],at);
    }
    loadFrom(data:Float64Array,at:number):void{
        [this.a,this.f,this.b,this.c,this.d,this.e,this.h,this.l]=data.subarray(at,at+8);
        this.shadow=[...data.subarray(at+8,at+16)];
        [this.ix,this.iy,this.sp,this.pc,this.i,this.r]=data.subarray(at+16,at+22);
        this.iff1=data[at+22]!==0;
        this.iff2=data[at+23]!==0;
        this.im=data[at+24];
        this.halted=data[at+25]!==0;
        this.delay=data[at+26]!==0;
    }
    /** 割り込み線が立っていれば受け付ける。受け付けたサイクル数を返す。 */
    interrupt():number{
        if(!this.iff1||this.delay){return 0;}
        this.halted=false;
        this.iff1=this.iff2=false;
        this.push(this.pc);
        if(this.im===2){
            this.pc=this.read16(this.i<<8|0xff);
        }else{
            this.pc=0x38;
        }
        return 13;
    }
    /** 1命令を実行し、使ったサイクル数を返す。 */
    step():number{
        this.delay=false;
        if(this.halted){return 4;}
        this.cycles=0;
        this.mode=0;
        let op=this.opcode();
        while(op===0xdd||op===0xfd){
            if(op===0xdd){
                this.mode=1;
            }else{
                this.mode=2;
            }
            this.cycles+=4;
            op=this.opcode();
        }
        this.execute(op);
        return this.cycles;
    }
    private opcode():number{
        const value=this.bus.fetch(this.pc);
        this.pc=(this.pc+1)&0xffff;
        this.r=(this.r&0x80)|((this.r+1)&0x7f);
        return value;
    }
    private fetch():number{
        const value=this.bus.read(this.pc);
        this.pc=(this.pc+1)&0xffff;
        return value;
    }
    private fetch16():number{
        const low=this.fetch();
        return low|this.fetch()<<8;
    }
    private read16(address:number):number{
        return this.bus.read(address)|this.bus.read((address+1)&0xffff)<<8;
    }
    private write16(address:number,value:number):void{
        this.bus.write(address,value&0xff);
        this.bus.write((address+1)&0xffff,value>>8);
    }
    private push(value:number):void{
        this.sp=(this.sp-2)&0xffff;
        this.write16(this.sp,value);
    }
    private pop():number{
        const value=this.read16(this.sp);
        this.sp=(this.sp+2)&0xffff;
        return value;
    }
    private get hl():number{
        if(this.mode===0){return this.h<<8|this.l;}
        if(this.mode===1){return this.ix;}
        return this.iy;
    }
    private set hl(value:number){
        if(this.mode===0){
            this.h=value>>8&0xff;
            this.l=value&0xff;
        }else if(this.mode===1){
            this.ix=value&0xffff;
        }else{
            this.iy=value&0xffff;
        }
    }
    /** (HL)や(IX+d)の番地。 */
    private pointer():number{
        if(this.mode===0){return this.h<<8|this.l;}
        const offset=this.fetch()<<24>>24;
        this.cycles+=8;
        return (this.hl+offset)&0xffff;
    }
    /** 8ビットレジスタ。6は呼び出し側で扱う。 */
    private get8(index:number,plain=false):number{
        switch(index){
            case 0:return this.b;
            case 1:return this.c;
            case 2:return this.d;
            case 3:return this.e;
            case 4:
                if(plain||this.mode===0){return this.h;}
                return this.hl>>8;
            case 5:
                if(plain||this.mode===0){return this.l;}
                return this.hl&0xff;
            default:return this.a;
        }
    }
    private set8(index:number,value:number,plain=false):void{
        switch(index){
            case 0:this.b=value;break;
            case 1:this.c=value;break;
            case 2:this.d=value;break;
            case 3:this.e=value;break;
            case 4:
                if(plain||this.mode===0){
                    this.h=value;
                }else{
                    this.hl=(this.hl&0x00ff)|value<<8;
                }
                break;
            case 5:
                if(plain||this.mode===0){
                    this.l=value;
                }else{
                    this.hl=(this.hl&0xff00)|value;
                }
                break;
            default:this.a=value;break;
        }
    }
    private getPair(p:number):number{
        if(p===0){return this.b<<8|this.c;}
        if(p===1){return this.d<<8|this.e;}
        if(p===2){return this.hl;}
        return this.sp;
    }
    private setPair(p:number,value:number):void{
        value&=0xffff;
        if(p===0){
            this.b=value>>8;
            this.c=value&0xff;
        }else if(p===1){
            this.d=value>>8;
            this.e=value&0xff;
        }else if(p===2){
            this.hl=value;
        }else{
            this.sp=value;
        }
    }
    private condition(y:number):boolean{
        const flag=[ZF,CF,PF,SF][y>>1];
        return ((this.f&flag)!==0)===((y&1)!==0);
    }
    private add8(value:number,carry:number):void{
        const sum=this.a+value+carry,result=sum&0xff;
        this.f=(result&(SF|YF|XF))|(result?0:ZF)|((this.a^value^result)&HF)|(((~(this.a^value)&(this.a^result))&0x80)>>5)|(sum>>8&CF);
        this.a=result;
    }
    private sub8(value:number,carry:number,store:boolean):void{
        const difference=this.a-value-carry,result=difference&0xff;
        this.f=NF|(result&SF)|(result?0:ZF)|((this.a^value^result)&HF)|((((this.a^value)&(this.a^result))&0x80)>>5)|(difference<0?CF:0);
        if(store){
            this.f|=result&(YF|XF);
            this.a=result;
        }else{
            this.f|=value&(YF|XF);
        }
    }
    private alu(y:number,value:number):void{
        switch(y){
            case 0:this.add8(value,0);break;
            case 1:this.add8(value,this.f&CF);break;
            case 2:this.sub8(value,0,true);break;
            case 3:this.sub8(value,this.f&CF,true);break;
            case 4:
                this.a&=value;
                this.f=SZP[this.a]|HF;
                break;
            case 5:
                this.a^=value;
                this.f=SZP[this.a];
                break;
            case 6:
                this.a|=value;
                this.f=SZP[this.a];
                break;
            default:this.sub8(value,0,false);break;
        }
    }
    private increment(value:number):number{
        const result=(value+1)&0xff;
        this.f=(this.f&CF)|(result&(SF|YF|XF))|(result?0:ZF)|((result&15)===0?HF:0)|(result===0x80?PF:0);
        return result;
    }
    private decrement(value:number):number{
        const result=(value-1)&0xff;
        this.f=(this.f&CF)|NF|(result&(SF|YF|XF))|(result?0:ZF)|((result&15)===15?HF:0)|(result===0x7f?PF:0);
        return result;
    }
    private rotate(y:number,value:number):number{
        let carry:number,result:number;
        switch(y){
            case 0:carry=value>>7;result=(value<<1|carry)&0xff;break;
            case 1:carry=value&1;result=value>>1|carry<<7;break;
            case 2:carry=value>>7;result=(value<<1|(this.f&CF))&0xff;break;
            case 3:carry=value&1;result=value>>1|(this.f&CF)<<7;break;
            case 4:carry=value>>7;result=value<<1&0xff;break;
            case 5:carry=value&1;result=value>>1|(value&0x80);break;
            case 6:carry=value>>7;result=(value<<1|1)&0xff;break;
            default:carry=value&1;result=value>>1;break;
        }
        this.f=SZP[result]|carry;
        return result;
    }
    private addPair(left:number,right:number):number{
        const sum=left+right;
        this.f=(this.f&(SF|ZF|PF))|((left^right^sum)>>8&HF)|(sum>>16&CF)|(sum>>8&(YF|XF));
        return sum&0xffff;
    }
    private execute(op:number):void{
        const x=op>>6,y=op>>3&7,z=op&7,p=y>>1,q=y&1;
        if(x===1){
            if(op===0x76){
                this.halted=true;
                this.cycles+=4;
            }else if(z===6){
                this.set8(y,this.bus.read(this.pointer()),true);
                this.cycles+=7;
            }else if(y===6){
                this.bus.write(this.pointer(),this.get8(z,true));
                this.cycles+=7;
            }else{
                this.set8(y,this.get8(z));
                this.cycles+=4;
            }
            return;
        }
        if(x===2){
            if(z===6){
                this.alu(y,this.bus.read(this.pointer()));
                this.cycles+=7;
            }else{
                this.alu(y,this.get8(z));
                this.cycles+=4;
            }
            return;
        }
        if(x===0){
            this.executeLow(y,z,p,q);
        }else{
            this.executeHigh(y,z,p,q);
        }
    }
    private executeLow(y:number,z:number,p:number,q:number):void{
        switch(z){
            case 0:
                if(y===0){
                    this.cycles+=4;
                }else if(y===1){
                    const a=this.a,f=this.f;
                    this.a=this.shadow[0];
                    this.f=this.shadow[1];
                    this.shadow[0]=a;
                    this.shadow[1]=f;
                    this.cycles+=4;
                }else{
                    const offset=this.fetch()<<24>>24;
                    let taken=true;
                    if(y===2){
                        this.b=(this.b-1)&0xff;
                        taken=this.b!==0;
                        this.cycles+=1;
                    }else if(y>3){
                        taken=this.condition(y-4);
                    }
                    if(taken){
                        this.pc=(this.pc+offset)&0xffff;
                        this.cycles+=12;
                    }else{
                        this.cycles+=7;
                    }
                }
                break;
            case 1:
                if(q===0){
                    this.setPair(p,this.fetch16());
                    this.cycles+=10;
                }else{
                    this.hl=this.addPair(this.hl,this.getPair(p));
                    this.cycles+=11;
                }
                break;
            case 2:
                if(p<2){
                    const address=this.getPair(p);
                    if(q===0){
                        this.bus.write(address,this.a);
                    }else{
                        this.a=this.bus.read(address);
                    }
                    this.cycles+=7;
                }else{
                    const address=this.fetch16();
                    if(p===2){
                        if(q===0){
                            this.write16(address,this.hl);
                        }else{
                            this.hl=this.read16(address);
                        }
                        this.cycles+=16;
                    }else{
                        if(q===0){
                            this.bus.write(address,this.a);
                        }else{
                            this.a=this.bus.read(address);
                        }
                        this.cycles+=13;
                    }
                }
                break;
            case 3:
                if(q===0){
                    this.setPair(p,this.getPair(p)+1);
                }else{
                    this.setPair(p,this.getPair(p)-1);
                }
                this.cycles+=6;
                break;
            case 4:
            case 5:{
                const change=(value:number)=>{
                    if(z===4){return this.increment(value);}
                    return this.decrement(value);
                };
                if(y===6){
                    const address=this.pointer();
                    this.bus.write(address,change(this.bus.read(address)));
                    this.cycles+=11;
                }else{
                    this.set8(y,change(this.get8(y)));
                    this.cycles+=4;
                }
                break;
            }
            case 6:
                if(y===6){
                    const address=this.pointer();
                    this.bus.write(address,this.fetch());
                    this.cycles+=10;
                }else{
                    this.set8(y,this.fetch());
                    this.cycles+=7;
                }
                break;
            default:this.accumulator(y);break;
        }
    }
    private accumulator(y:number):void{
        const a=this.a,carry=this.f&CF,keep=this.f&(SF|ZF|PF);
        this.cycles+=4;
        switch(y){
            case 0:
                this.a=(a<<1|a>>7)&0xff;
                this.f=keep|(a>>7)|(this.a&(YF|XF));
                break;
            case 1:
                this.a=(a>>1|a<<7)&0xff;
                this.f=keep|(a&1)|(this.a&(YF|XF));
                break;
            case 2:
                this.a=(a<<1|carry)&0xff;
                this.f=keep|(a>>7)|(this.a&(YF|XF));
                break;
            case 3:
                this.a=(a>>1|carry<<7)&0xff;
                this.f=keep|(a&1)|(this.a&(YF|XF));
                break;
            case 4:{
                let adjust=0,nextCarry=carry;
                if((this.f&HF)||(a&15)>9){adjust=6;}
                if(carry||a>0x99){
                    adjust|=0x60;
                    nextCarry=CF;
                }
                if(this.f&NF){
                    this.a=(a-adjust)&0xff;
                }else{
                    this.a=(a+adjust)&0xff;
                }
                this.f=SZP[this.a]|(this.f&NF)|nextCarry|((a^this.a)&HF);
                break;
            }
            case 5:
                this.a=a^0xff;
                this.f=(this.f&(SF|ZF|PF|CF))|HF|NF|(this.a&(YF|XF));
                break;
            case 6:
                this.f=keep|CF|(a&(YF|XF));
                break;
            default:
                this.f=keep|(carry?HF:CF)|(a&(YF|XF));
                break;
        }
    }
    private executeHigh(y:number,z:number,p:number,q:number):void{
        switch(z){
            case 0:
                if(this.condition(y)){
                    this.pc=this.pop();
                    this.cycles+=11;
                }else{
                    this.cycles+=5;
                }
                break;
            case 1:
                if(q===0){
                    const value=this.pop();
                    if(p===3){
                        this.a=value>>8;
                        this.f=value&0xff;
                    }else{
                        this.setPair(p,value);
                    }
                    this.cycles+=10;
                }else if(p===0){
                    this.pc=this.pop();
                    this.cycles+=10;
                }else if(p===1){
                    const current=[this.b,this.c,this.d,this.e,this.h,this.l];
                    [this.b,this.c,this.d,this.e,this.h,this.l]=this.shadow.slice(2);
                    this.shadow.splice(2,6,...current);
                    this.cycles+=4;
                }else if(p===2){
                    this.pc=this.hl;
                    this.cycles+=4;
                }else{
                    this.sp=this.hl;
                    this.cycles+=6;
                }
                break;
            case 2:{
                const target=this.fetch16();
                if(this.condition(y)){this.pc=target;}
                this.cycles+=10;
                break;
            }
            case 3:this.miscellaneous(y);break;
            case 4:{
                const target=this.fetch16();
                if(this.condition(y)){
                    this.push(this.pc);
                    this.pc=target;
                    this.cycles+=17;
                }else{
                    this.cycles+=10;
                }
                break;
            }
            case 5:
                if(q===0){
                    if(p===3){
                        this.push(this.a<<8|this.f);
                    }else{
                        this.push(this.getPair(p));
                    }
                    this.cycles+=11;
                }else if(p===0){
                    const target=this.fetch16();
                    this.push(this.pc);
                    this.pc=target;
                    this.cycles+=17;
                }else if(p===2){
                    this.mode=0;
                    this.extended(this.opcode());
                }
                break;
            case 6:
                this.alu(y,this.fetch());
                this.cycles+=7;
                break;
            default:
                this.push(this.pc);
                this.pc=y*8;
                this.cycles+=11;
                break;
        }
    }
    private miscellaneous(y:number):void{
        switch(y){
            case 0:
                this.pc=this.fetch16();
                this.cycles+=10;
                break;
            case 1:this.bitOperation();break;
            case 2:
                this.fetch();
                this.cycles+=11;
                break;
            case 3:
                this.fetch();
                this.a=0xff;
                this.cycles+=11;
                break;
            case 4:{
                const value=this.read16(this.sp);
                this.write16(this.sp,this.hl);
                this.hl=value;
                this.cycles+=19;
                break;
            }
            case 5:{
                const de=this.d<<8|this.e,hl=this.h<<8|this.l;
                this.d=hl>>8;
                this.e=hl&0xff;
                this.h=de>>8;
                this.l=de&0xff;
                this.cycles+=4;
                break;
            }
            case 6:
                this.iff1=this.iff2=false;
                this.cycles+=4;
                break;
            default:
                this.iff1=this.iff2=true;
                this.delay=true;
                this.cycles+=4;
                break;
        }
    }
    private bitOperation():void{
        let address=-1;
        if(this.mode!==0){address=this.pointer();}
        let op:number;
        if(address<0){
            op=this.opcode();
        }else{
            op=this.fetch();
        }
        const x=op>>6,y=op>>3&7,z=op&7;
        if(address<0&&z===6){address=this.h<<8|this.l;}
        let value:number;
        if(address>=0){
            value=this.bus.read(address);
            this.cycles+=11;
        }else{
            value=this.get8(z,true);
            this.cycles+=8;
        }
        if(x===1){
            const bit=value&(1<<y);
            this.f=(this.f&CF)|HF|(bit?bit&SF:ZF|PF)|(value&(YF|XF));
            return;
        }
        if(x===0){
            value=this.rotate(y,value);
        }else if(x===2){
            value&=~(1<<y);
        }else{
            value|=1<<y;
        }
        if(address>=0){
            this.bus.write(address,value);
            this.cycles+=4;
            if(z!==6){this.set8(z,value,true);}
        }else{
            this.set8(z,value,true);
        }
    }
    private extended(op:number):void{
        const x=op>>6,y=op>>3&7,z=op&7,p=y>>1,q=y&1;
        this.cycles+=8;
        if(x===2&&y>=4&&z<4){
            this.block(y,z);
            return;
        }
        if(x!==1){return;}
        switch(z){
            case 0:{
                if(y!==6){this.set8(y,0xff,true);}
                this.f=(this.f&CF)|SZP[0xff];
                this.cycles+=4;
                break;
            }
            case 1:
                this.cycles+=4;
                break;
            case 2:{
                const hl=this.hl,value=this.getPair(p),carry=this.f&CF;
                let result:number;
                if(q===0){
                    const difference=hl-value-carry;
                    result=difference&0xffff;
                    this.f=NF|(difference<0?CF:0)|((((hl^value)&(hl^result))&0x8000)>>13);
                }else{
                    const sum=hl+value+carry;
                    result=sum&0xffff;
                    this.f=(sum>>16&CF)|(((~(hl^value)&(hl^result))&0x8000)>>13);
                }
                this.f|=(result>>8&(SF|YF|XF))|(result?0:ZF)|((hl^value^result)>>8&HF);
                this.hl=result;
                this.cycles+=7;
                break;
            }
            case 3:{
                const address=this.fetch16();
                if(q===0){
                    this.write16(address,this.getPair(p));
                }else{
                    this.setPair(p,this.read16(address));
                }
                this.cycles+=12;
                break;
            }
            case 4:{
                const value=this.a;
                this.a=0;
                this.sub8(value,0,true);
                break;
            }
            case 5:
                this.iff1=this.iff2;
                this.pc=this.pop();
                this.cycles+=6;
                break;
            case 6:
                this.im=[0,0,1,2,0,0,1,2][y];
                break;
            default:this.special(y);break;
        }
    }
    private special(y:number):void{
        if(y===0){
            this.i=this.a;
        }else if(y===1){
            this.r=this.a;
        }else if(y===2||y===3){
            if(y===2){
                this.a=this.i;
            }else{
                this.a=this.r;
            }
            this.f=(this.f&CF)|(SZP[this.a]&~PF)|(this.iff2?PF:0);
        }else if(y===4||y===5){
            const address=this.h<<8|this.l,value=this.bus.read(address);
            if(y===4){
                this.bus.write(address,(this.a<<4|value>>4)&0xff);
                this.a=(this.a&0xf0)|(value&15);
            }else{
                this.bus.write(address,(value<<4|(this.a&15))&0xff);
                this.a=(this.a&0xf0)|value>>4;
            }
            this.f=(this.f&CF)|SZP[this.a];
            this.cycles+=10;
        }
    }
    private block(y:number,z:number):void{
        const step=y&1?-1:1,repeat=y>=6;
        let hl=this.h<<8|this.l,bc=this.b<<8|this.c,again=false;
        this.cycles+=8;
        if(z===0){
            const de=this.d<<8|this.e,value=this.bus.read(hl);
            this.bus.write(de,value);
            this.setPair(1,de+step);
            bc=(bc-1)&0xffff;
            const n=value+this.a;
            this.f=(this.f&(SF|ZF|CF))|(bc?PF:0)|(n&XF)|(n<<4&YF);
            again=bc!==0;
        }else if(z===1){
            const value=this.bus.read(hl),carry=this.f&CF;
            this.sub8(value,0,false);
            bc=(bc-1)&0xffff;
            this.f=(this.f&~(CF|PF))|carry|(bc?PF:0);
            again=bc!==0&&!(this.f&ZF);
        }else{
            //入出力は使われないので、数だけ進める
            if(z===2){this.bus.write(hl,0xff);}
            bc=(bc-0x100)&0xffff;
            this.f=NF|((bc>>8)?0:ZF);
            again=(bc>>8)!==0;
        }
        hl=(hl+step)&0xffff;
        this.h=hl>>8;
        this.l=hl&0xff;
        this.b=bc>>8;
        this.c=bc&0xff;
        if(repeat&&again){
            this.pc=(this.pc-2)&0xffff;
            this.cycles+=5;
        }
    }
}
