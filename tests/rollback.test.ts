import {test} from "node:test";
import assert from "node:assert/strict";
import {Machine} from "../src/core/machine.ts";
import {RollbackSession} from "../src/net/rollback.ts";
import {testRoms} from "./helpers.ts";
function random(seed:number):()=>number{
    return ()=>(seed=(Math.imul(seed,1103515245)+12345)>>>0)/0x100000000;
}
/** 遅れ、欠落、順序の入れ替わりがある回線で2台をつなぐ。 */
function play(latency:number,jitter:number,loss:number,delay:number,corrupt=false,game="ffight"){
    const next=random(1);
    const queue:{at:number,to:number,data:Uint8Array}[]=[];
    let now=0,bad=true;
    const machines=[new Machine(testRoms(undefined,game)),new Machine(testRoms(undefined,game))];
    const sessions:RollbackSession[]=machines.map((machine,player)=>new RollbackSession(machine,player,delay,data=>{
        if(bad&&next()<loss){return;}
        let wait=1;
        if(bad){wait=latency+Math.floor(next()*(jitter+1));}
        queue.push({at:now+wait,to:1-player,data:data.slice()});
    }));
    const pads=[0,0];
    let rollbacks=0;
    const deliver=()=>{
        for(let a=queue.length-1;a>=0;a--){
            if(queue[a].at<=now){
                sessions[queue[a].to].receive(queue[a].data);
                queue.splice(a,1);
            }
        }
    };
    for(;now<900;now++){
        deliver();
        for(let player=0;player<2;player++){
            if(next()<0.15){pads[player]=Math.floor(next()*128);}
            sessions[player].tick(pads[player],false);
            rollbacks+=sessions[player].stats.rolledBack;
        }
        if(corrupt&&now===300){machines[1].ram[0x100]^=1;}
    }
    //回線を良くして、2台を同じ画面まで進める
    bad=false;
    for(let a=0;a<600&&!(a>60&&sessions[0].currentFrame===sessions[1].currentFrame);a++,now++){
        deliver();
        const [first,second]=sessions.map(session=>session.currentFrame);
        if(first<=second){sessions[0].tick(0,false);}else{sessions[0].tick(0,false);sessions[0].stats.rolledBack=0;}
        deliver();
        if(second<=first){sessions[1].tick(0,false);}
    }
    return {machines,sessions,rollbacks};
}
for(const [latency,jitter,loss,delay] of [[1,0,0,1],[4,3,0.2,2],[10,5,0.3,0]]){
    test(`遅れ${latency}+${jitter} 欠落${loss} 入力遅延${delay} でもずれない`,()=>{
        const {sessions,rollbacks}=play(latency,jitter,loss,delay);
        assert.ok(sessions[0].currentFrame>300,"進んでいる: "+sessions[0].currentFrame);
        assert.equal(sessions[0].stats.desyncs+sessions[1].stats.desyncs,0);
        if(latency>delay){assert.ok(rollbacks>0,"巻き戻しが起きている");}
    });
}
test("CPS2でもずれない",()=>{
    const {sessions,rollbacks}=play(4,3,0.2,1,false,"ssf2");
    assert.equal(sessions[0].stats.desyncs+sessions[1].stats.desyncs,0);
    assert.ok(rollbacks>0);
});
test("片方の内容が壊れたら、ずれを検出する",()=>{
    const {sessions}=play(2,1,0,1,true);
    assert.ok(sessions[0].stats.desyncs+sessions[1].stats.desyncs>0);
});
