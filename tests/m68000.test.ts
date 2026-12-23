import {test} from "node:test";
import assert from "node:assert/strict";
import {Machine} from "../src/core/machine.ts";
import {testRoms} from "./helpers.ts";
function execute(code:number[],steps:number):Machine{
    const machine=new Machine(testRoms(code));
    for(let a=0;a<steps;a++){machine.cpu.step();}
    return machine;
}
test("加算の桁あふれで X,Z,C が立つ",()=>{
    //moveq #-1,d0 / addq.l #1,d0
    const {cpu}=execute([0x70ff,0x5280],2);
    assert.equal(cpu.d[0],0);
    assert.deepEqual([cpu.x,cpu.n,cpu.z,cpu.v,cpu.c],[1,0,1,0,1]);
});
test("符号付きのあふれで V と N が立ち、下位バイトだけが変わる",()=>{
    //move.l #$1234567f,d1 / addq.b #1,d1
    const {cpu}=execute([0x223c,0x1234,0x567f,0x5201],2);
    assert.equal(cpu.d[1],0x12345680);
    assert.deepEqual([cpu.n,cpu.v,cpu.c],[1,1,0]);
});
test("MOVEMで積んで戻すと元の値になる",()=>{
    //moveq #5,d0 / moveq #6,d1 / movem.l d0-d1,-(a7) / moveq #0,d0 / moveq #0,d1 / movem.l (a7)+,d0-d1
    const {cpu}=execute([0x7005,0x7206,0x48e7,0xc000,0x7000,0x7200,0x4cdf,0x0003],6);
    assert.deepEqual([cpu.d[0],cpu.d[1],cpu.a[7]>>>0],[5,6,0xff8000]);
});
test("10進の加算",()=>{
    //move.w #$0039,d0 / moveq #$28,d1 / abcd d1,d0
    const {cpu}=execute([0x303c,0x0039,0x7228,0xc101],3);
    assert.equal(cpu.d[0]&0xff,0x67);
    assert.equal(cpu.c,0);
});
test("割り算は余りを上位、商を下位に置く",()=>{
    //move.l #100,d0 / divu #7,d0
    const {cpu}=execute([0x203c,0x0000,0x0064,0x80fc,0x0007],2);
    assert.equal(cpu.d[0],(2<<16)|14);
});
