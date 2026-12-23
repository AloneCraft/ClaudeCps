//静的な配信用に、型を取り除いた .js を dist へ出す。ROMは含まない。
import {mkdir,readdir,readFile,rm,writeFile} from "node:fs/promises";
import {stripTypeScriptTypes} from "node:module";
import {dirname,join,relative} from "node:path";
import {fileURLToPath} from "node:url";
const source=fileURLToPath(new URL("../src/",import.meta.url)),output=fileURLToPath(new URL("../dist/",import.meta.url));
await rm(output,{recursive:true,force:true});
for(const entry of await readdir(source,{recursive:true,withFileTypes:true})){
    if(!entry.isFile()){continue;}
    const file=join(entry.parentPath,entry.name);
    let target=join(output,relative(source,file)),body=await readFile(file,"utf8");
    if(file.endsWith(".ts")){
        target=target.slice(0,-3)+".js";
        body=stripTypeScriptTypes(body);
    }
    body=body.replace(/(\.{1,2}\/[\w\-./]+)\.ts(["'])/g,"$1.js$2");
    await mkdir(dirname(target),{recursive:true});
    await writeFile(target,body);
}
console.log("dist を作りました。");
