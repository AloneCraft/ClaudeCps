import {test} from "node:test";
import assert from "node:assert/strict";
import {deflateRawSync} from "node:zlib";
import {bytesSource,crc32,extract,listZip} from "../src/core/zip.ts";
import {identify,loadGame} from "../src/core/romset.ts";
import {FILES,GAMES} from "../src/core/games.ts";
import {decryptCps2} from "../src/core/cps2crypt.ts";
import {Eeprom} from "../src/core/eeprom.ts";
import {Qsound} from "../src/core/qsound.ts";
import {Machine} from "../src/core/machine.ts";
import {enableDemoSound} from "../src/core/demo-sound.ts";
import {testRoms} from "./helpers.ts";
function zip(name:string,data:Uint8Array):Uint8Array{
    const body=deflateRawSync(data),local=Buffer.alloc(30),central=Buffer.alloc(46),end=Buffer.alloc(22),label=Buffer.from(name);
    local.writeUInt32LE(0x04034b50,0);
    local.writeUInt16LE(label.length,26);
    central.writeUInt32LE(0x02014b50,0);
    central.writeUInt16LE(8,10);
    central.writeUInt32LE(crc32(data),16);
    central.writeUInt32LE(body.length,20);
    central.writeUInt32LE(data.length,24);
    central.writeUInt16LE(label.length,28);
    end.writeUInt32LE(0x06054b50,0);
    end.writeUInt16LE(1,10);
    end.writeUInt32LE(46+label.length,12);
    end.writeUInt32LE(30+label.length+body.length,16);
    return Buffer.concat([local,label,body,central,label,end]);
}
test("ZIPの目録を読み、中身を取り出す",async()=>{
    const data=new Uint8Array(1000).map((_,index)=>index*7);
    const [entry]=await listZip(bytesSource(zip("folder/ABC.01",data)));
    assert.equal(entry.name,"abc.01");
    assert.deepEqual(await extract(entry),data);
    await assert.rejects(listZip(bytesSource(data)),/ZIPファイルではありません/);
});
test("ROMが足りないときは、不足を伝えて読み込まない",async()=>{
    const {ready,partial}=await identify([]);
    assert.deepEqual([ready.length,partial.length],[0,0]);
    await assert.rejects(loadGame("ffight",[]),/そろっていません/);
});
test("機種表の番号は、どれも実在するファイルを指す",()=>{
    assert.ok(GAMES.length>500);
    for(const game of GAMES){
        for(const [,size,operations] of game[11]){
            assert.ok(size>0);
            for(const operation of operations){
                if(operation[0]<7){assert.ok(operation[1]<FILES.length,game[0]);}
            }
        }
    }
});
test("CPS2の暗号は、MAMEと一致を確かめた結果から変わらない",()=>{
    const program=new Uint16Array(0x200000).map((_,index)=>Math.imul(index,40503)>>>3);
    const key=new Uint8Array(20).map((_,index)=>index*37+11);
    const bytes=new Uint8Array(decryptCps2(program,key).buffer);
    assert.equal(crc32(bytes).toString(16),"b9921fea");
    //鍵の切れた基板のROMは、そのまま読む
    assert.deepEqual(decryptCps2(program,new Uint8Array(20).fill(0xff)),program);
});
test("設定用の記憶は、許可してから書いた値だけを覚える",()=>{
    const memory=new Eeprom(16);
    const send=(bits:string)=>{
        memory.write(0,0,0);
        memory.write(1,0,0);
        for(const bit of bits){
            memory.write(1,0,Number(bit));
            memory.write(1,1,Number(bit));
        }
        memory.write(1,0,0);
    };
    const read=()=>{
        send("110000101");
        let value=0;
        for(let a=0;a<16;a++){
            memory.write(1,1,0);
            value=value<<1|memory.output;
            memory.write(1,0,0);
        }
        return value;
    };
    send("101000101"+"0001001000110100");
    assert.equal(read(),0xffff);
    send("100110000");
    send("101000101"+"0001001000110100");
    assert.equal(read(),0x1234);
});
test("QSoundは、指定した側から音を出す",()=>{
    const chip=new Qsound(new Uint8Array(0x10000).fill(0x40));
    chip.write(0x80,0x110);
    chip.write(0x78,0x8000);
    chip.write(0x05,0x7000);
    chip.write(0x06,0x4000);
    chip.sample();
    assert.equal(chip.out[0],0x4000);
    assert.equal(chip.out[1],0);
});
test("デモの音は、目印が合う設定だけを、写しも含めて音ありにする",()=>{
    const machine=new Machine(testRoms(undefined,"ssf2j")),data=machine.eeprom.data;
    assert.equal(enableDemoSound(machine),false);
    assert.ok(data.every(value=>value===0xff));
    data.fill(0);
    for(const at of [60,124]){data.set(new TextEncoder().encode("SF2Q"),at);}
    assert.equal(enableDemoSound(machine),true);
    assert.deepEqual([...data.keys()].filter(at=>data[at]===1),[51,115]);
});
