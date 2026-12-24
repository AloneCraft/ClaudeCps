import {test} from "node:test";
import assert from "node:assert/strict";
import {Machine,Pad} from "../src/core/machine.ts";
import {testRoms} from "./helpers.ts";
test("操作は押した側が0になって読める",()=>{
    const machine=new Machine(testRoms());
    machine.pads=[Pad.right|Pad.button1,Pad.left];
    machine.runFrame(false);
    assert.equal(machine.read16(0x800000),0xfdee);
    machine.pads=[Pad.coin,Pad.start];
    machine.runFrame(false);
    assert.equal(machine.read16(0x800018),0xdeff);
});
test("保存した状態から同じ操作で進めると同じ結果になる",()=>{
    const machine=new Machine(testRoms());
    const run=()=>{
        for(let a=0;a<30;a++){
            machine.pads=[a&0x7f,(a*3)&0x7f];
            machine.runFrame(false);
        }
        return machine.checksum();
    };
    run();
    const state=machine.saveState();
    const first=run();
    machine.loadState(state);
    assert.equal(run(),first);
    //通信で送る形にしても戻る
    machine.loadState(state);
    machine.unpackState(machine.packState());
    assert.equal(run(),first);
});
