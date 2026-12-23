import test from "node:test";
import assert from "node:assert/strict";
import {Machine} from "../src/core/machine.ts";
import {applyPatches,queuedEnemies,ENEMY_BASE,ENEMY_SIZE} from "../src/core/patch.ts";
import {testRoms} from "./helpers.ts";
/** 改造が確かめる元の命令を置いた試験用プログラム。 */
function patchableRoms(){
    const roms=testRoms();
    const put=(address:number,words:number[])=>roms.program.set(words,address>>>1);
    put(0x3e6c,[0x642e]);
    put(0x3e92,[0x6408]);
    put(0x386e,[0x536d,0x4f10,0x7000,0x4e75]);
    put(0x987c,[0x43ed,0x06e8,0x45ed,0xb300]);
    put(0x165bc,[0x3b7c,0x0100,0x0090,0x3b7c,0x0100,0x0092,0x4df9,0x0090,0x0000]);
    put(0x165d6,[0x4df9,0x0090,0x4000]);
    return roms;
}
/** 敵1体が出た直後の状態を作る。空き枠はfree個。 */
function spawned(free:number):Machine{
    const machine=new Machine(patchableRoms());
    applyPatches(machine);
    const slot=ENEMY_BASE;
    machine.write8(slot,1);
    machine.write16(slot+6,0x200);
    machine.write16(slot+10,0x40);
    machine.write8(slot+0x13,1);
    machine.write16(0xff8412,0x100);
    //空き枠の一覧
    for(let a=0;a<free;a++){machine.write16(0xffd000+a*2,(ENEMY_BASE+(a+1)*ENEMY_SIZE)&0xffff);}
    machine.write16(0xffcf10,free);
    machine.write16(0xffcf12,0x00ff);
    machine.write16(0xffcf14,0xd000);
    //枠を取った記録
    machine.extra[0]=1;
    machine.extra[1]=slot&0xffff;
    return machine;
}
test("元の命令が違うROMは改造しない",()=>{
    assert.throws(()=>applyPatches(new Machine(testRoms())));
});
test("出てきた敵を1体複製し、数にも加える",()=>{
    const machine=spawned(8);
    machine.afterFrame!(machine);
    const copy=ENEMY_BASE+ENEMY_SIZE;
    assert.equal(machine.read8(copy),1);
    assert.equal(machine.read8(copy+0x12),2);
    assert.equal(machine.read8(copy+0x13),1);
    assert.equal(machine.read16(copy+10),0x40);
    //画面の右側の敵は、さらに右へずらす
    assert.equal(machine.read16(copy+6),0x220);
    assert.equal(machine.read8(0xff1154),1);
    assert.equal(machine.read16(0xffcf10),7);
    assert.equal(queuedEnemies(machine),0);
});
test("空き枠が少ないときは順番待ちにして、空いたら出す",()=>{
    const machine=spawned(4);
    machine.afterFrame!(machine);
    assert.equal(queuedEnemies(machine),1);
    assert.equal(machine.read8(ENEMY_BASE+ENEMY_SIZE),0);
    machine.write16(0xffcf10,5);
    machine.afterFrame!(machine);
    assert.equal(queuedEnemies(machine),0);
    assert.equal(machine.read8(ENEMY_BASE+ENEMY_SIZE),1);
});
test("敵の枠が作り直されたら順番待ちを捨てる",()=>{
    const machine=spawned(4);
    machine.afterFrame!(machine);
    machine.extra[0x80]++;
    machine.afterFrame!(machine);
    assert.equal(queuedEnemies(machine),0);
});
