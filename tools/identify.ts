//ROMのZIPを1つずつ調べ、動かせる機種と足りないファイルを出す。
//使い方: node tools/identify.ts <ZIPかフォルダー>...
import {readdirSync,readFileSync,statSync} from "node:fs";
import {join,basename} from "node:path";
import {bytesSource,listZip} from "../src/core/zip.ts";
import {identify} from "../src/core/romset.ts";
const paths=process.argv.slice(2).flatMap(path=>{
    if(statSync(path).isDirectory()){return readdirSync(path).filter(name=>/\.zip$/i.test(name)).map(name=>join(path,name));}
    return [path];
});
for(const path of paths){
    const {ready,partial}=await identify(await listZip(bytesSource(new Uint8Array(readFileSync(path)))));
    const near=partial.slice(0,2).map(game=>`${game.name}(不足${game.missing.length}: ${game.missing.slice(0,4).join(" ")})`);
    let line=ready.map(game=>{
        if(game.different.length){return `${game.name}(中身が違う画像${game.different.length})`;}
        return game.name;
    }).join(" ")||"なし 近いもの "+near.join(" ");
    console.log(basename(path).padEnd(16)+line);
}
