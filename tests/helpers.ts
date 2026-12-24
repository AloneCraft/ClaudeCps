import {gameInfo} from "../src/core/romset.ts";
import type {RomSet} from "../src/core/romset.ts";
/** 毎画面の割り込みで操作を読み、RAMへ足し込むだけの小さなプログラム。 */
export function testRoms(main:number[]=[0x4e72,0x2000,0x60fa],name="ffight"):RomSet{
    const program=new Uint16Array(0x200000);
    program.set([0x00ff,0x8000,0x0000,0x0100],0);
    program.set([0x0000,0x0200],0x68/2);
    program.set(main,0x100/2);
    program.set([
        0x3039,0x0080,0x0000,
        0xd179,0x00ff,0x0000,
        0xe7f9,0x00ff,0x0000,
        0x5279,0x00ff,0x0002,
        0x4e73
    ],0x200/2);
    const sound=new Uint8Array(0x50000);
    return {info:gameInfo(name),program,opcodes:program,gfx:new Uint8Array(0x400000),stars:null,sound,soundOpcodes:sound,samples:new Uint8Array(0x40000),extraRom:null,timekeeper:null,crc:1};
}
