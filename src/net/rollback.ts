import type {Machine,MachineState,SoundWrite} from "../core/machine.ts";
/** 相手の操作が届かないまま先へ進んでよい画面数。超えたら待つ。 */
export const MAX_ROLLBACK=8;
const HASH_INTERVAL=60;
export interface Stats{
    frame:number;
    /** 直近の巻き戻しで計算し直した画面数。 */
    rolledBack:number;
    /** 相手を待って止まった回数。 */
    stalls:number;
    desyncs:number;
}
/**
 * ロールバック方式の同期。自分の操作はすぐ使い、相手の操作は直前のものが続くと予測する。
 * 予測が外れたら、外れた画面の状態へ戻して描画なしで計算し直す。
 */
export class RollbackSession{
    readonly stats:Stats={frame:0,rolledBack:0,stalls:0,desyncs:0};
    private readonly machine:Machine;
    private readonly player:number;
    private readonly send:(packet:Uint8Array)=>void;
    inputDelay:number;
    private frame=0;
    private readonly local=new Map<number,number>();
    private readonly remote=new Map<number,number>();
    private readonly used=new Map<number,number>();
    private remoteNext=0;
    private peerAck=-1;
    private peerFrame=0;
    private advantage=0;
    private peerAdvantage=0;
    private skipCooldown=0;
    private wrongFrom=Infinity;
    /** 画面を進めずに待った間に分かった、まだ鳴らしていない音の指令。 */
    private carried:SoundWrite[]=[];
    private readonly states:(MachineState|undefined)[]=new Array(MAX_ROLLBACK+4);
    private readonly emitted=new Map<number,Map<number,number>>();
    /** 鳴らす側へ最後に渡した、QSoundの各登録の値。 */
    private readonly heard:Uint16Array;
    private readonly hashes=new Map<number,number>();
    private readonly peerHashes=new Map<number,number>();
    private hashFrame=-1;
    /** ずれを見つけたときに呼ぶ。 */
    onDesync:(frame:number)=>void=()=>{};
    constructor(machine:Machine,player:number,inputDelay:number,send:(packet:Uint8Array)=>void){
        this.machine=machine;
        this.player=player;
        this.inputDelay=inputDelay;
        this.send=send;
        this.heard=machine.soundRegisters.slice();
        for(let a=0;a<inputDelay;a++){this.local.set(a,0);}
    }
    get currentFrame():number{
        return this.frame;
    }
    receive(data:Uint8Array):void{
        if(data.length<25){return;}
        const view=new DataView(data.buffer,data.byteOffset,data.byteLength);
        const peerFrame=view.getInt32(0,true),ack=view.getInt32(4,true),advantage=view.getInt32(8,true)/100;
        const hashFrame=view.getInt32(12,true),hash=view.getUint32(16,true);
        const start=view.getInt32(20,true),count=view.getUint8(24);
        if(peerFrame>this.peerFrame){
            this.peerFrame=peerFrame;
            this.peerAdvantage=advantage;
        }
        this.peerAck=Math.max(this.peerAck,ack);
        for(let a=0;a<count;a++){
            const frame=start+a,pad=view.getUint16(25+a*2,true);
            if(frame<this.remoteNext||this.remote.has(frame)){continue;}
            this.remote.set(frame,pad);
            if(frame<this.frame&&this.used.get(frame)!==pad){this.wrongFrom=Math.min(this.wrongFrom,frame);}
        }
        while(this.remote.has(this.remoteNext)){this.remoteNext++;}
        if(hashFrame>=0){
            this.peerHashes.set(hashFrame,hash);
            this.compare(hashFrame);
        }
    }
    /**
     * 1画面分の時刻が来たときに呼ぶ。画面を進めたら新しい音の指令を返し、
     * 相手を待つときはnullを返す。
     */
    tick(pad:number,draw=true):SoundWrite[]|null{
        const writes=this.repair();
        const target=this.frame+this.inputDelay;
        if(!this.local.has(target)){
            //入力遅延を増やした直後は、間の画面も同じ操作で埋める
            for(let a=target;a>=0&&!this.local.has(a);a--){this.local.set(a,pad);}
        }
        this.transmit();
        if(this.frame-this.remoteNext>=MAX_ROLLBACK){
            this.stats.stalls++;
            this.carried=writes;
            return null;
        }
        //相手より先に進みすぎているときは、ときどき1画面休んで足並みをそろえる
        this.advantage=this.advantage*0.9+(this.frame-this.peerFrame)*0.1;
        if(this.skipCooldown>0){
            this.skipCooldown--;
        }else if(this.advantage-this.peerAdvantage>2){
            this.skipCooldown=30;
            this.carried=writes;
            return null;
        }
        this.step(draw,writes);
        this.confirm();
        return writes;
    }
    private repair():SoundWrite[]{
        const writes=this.carried;
        this.carried=[];
        this.stats.rolledBack=0;
        if(this.wrongFrom>=this.frame){
            this.wrongFrom=Infinity;
            return writes;
        }
        const end=this.frame;
        this.frame=this.wrongFrom;
        this.wrongFrom=Infinity;
        this.machine.loadState(this.states[this.frame%this.states.length]!);
        this.stats.rolledBack=end-this.frame;
        while(this.frame<end){this.step(false,writes);}
        this.settle(writes);
        //遅れて分かった音なので、すぐ鳴らす
        for(const write of writes){
            write.time=0;
            write.late=true;
        }
        return writes;
    }
    /** 外れた予測で鳴らした設定が残らないように、違っている登録だけを書き直す。 */
    private settle(writes:SoundWrite[]):void{
        if(!this.machine.hasQsound){return;}
        const wanted=this.machine.soundRegisters;
        for(let a=0;a<wanted.length;a++){
            if(this.heard[a]!==wanted[a]){
                this.heard[a]=wanted[a];
                writes.push({time:0,latch:a,value:wanted[a]});
            }
        }
    }
    private step(draw:boolean,writes:SoundWrite[]):void{
        const frame=this.frame,slot=frame%this.states.length;
        this.states[slot]=this.machine.saveState(this.states[slot]);
        if(frame%HASH_INTERVAL===0){this.hashes.set(frame,this.machine.checksum());}
        const mine=this.local.get(frame)??0;
        const theirs=this.remote.get(frame)??this.remote.get(this.remoteNext-1)??0;
        this.used.set(frame,theirs);
        if(this.player===0){
            this.machine.pads=[mine,theirs];
        }else{
            this.machine.pads=[theirs,mine];
        }
        this.machine.runFrame(draw);
        //計算し直した画面の音は、まだ鳴らしていない指令だけを出す。同じ指令が続くこともあるので回数で数える
        const known=this.emitted.get(frame)??new Map<number,number>(),count=new Map<number,number>();
        for(const write of this.machine.soundWrites){
            const key=write.latch*0x10000+write.value,times=(count.get(key)??0)+1;
            count.set(key,times);
            if(times>(known.get(key)??0)){
                known.set(key,times);
                this.heard[write.latch]=write.value;
                writes.push(write);
            }
        }
        this.emitted.set(frame,known);
        this.frame=frame+1;
        this.stats.frame=this.frame;
    }
    /** 両方の操作がそろった画面の照合値を確定し、古い記録を捨てる。 */
    private confirm():void{
        const confirmed=Math.min(this.remoteNext,this.frame-1);
        for(const frame of this.hashes.keys()){
            if(frame<=confirmed&&frame>this.hashFrame&&this.wrongFrom>=frame){
                this.hashFrame=frame;
                this.compare(frame);
            }
        }
        const old=this.frame-MAX_ROLLBACK*4;
        this.local.delete(Math.min(old,this.peerAck-MAX_ROLLBACK));
        this.remote.delete(Math.min(old,this.remoteNext-2));
        this.used.delete(old);
        this.emitted.delete(old);
        this.hashes.delete(this.frame-HASH_INTERVAL*5);
        this.peerHashes.delete(this.frame-HASH_INTERVAL*5);
    }
    private compare(frame:number):void{
        if(frame>this.hashFrame){return;}
        const mine=this.hashes.get(frame),theirs=this.peerHashes.get(frame);
        if(mine===undefined||theirs===undefined){return;}
        this.peerHashes.delete(frame);
        if(mine!==theirs){
            this.stats.desyncs++;
            this.onDesync(frame);
        }
    }
    private transmit():void{
        const from=Math.max(0,this.peerAck+1);
        let count=0;
        while(count<60&&this.local.has(from+count)){count++;}
        const data=new Uint8Array(25+count*2);
        const view=new DataView(data.buffer);
        view.setInt32(0,this.frame,true);
        view.setInt32(4,this.remoteNext-1,true);
        view.setInt32(8,Math.round(this.advantage*100),true);
        view.setInt32(12,this.hashFrame,true);
        view.setUint32(16,this.hashes.get(this.hashFrame)??0,true);
        view.setInt32(20,from,true);
        view.setUint8(24,count);
        for(let a=0;a<count;a++){view.setUint16(25+a*2,this.local.get(from+a)!,true);}
        this.send(data);
    }
}
