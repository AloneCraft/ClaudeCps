//開発用の配信。TypeScriptは型を取り除いて、そのままブラウザへ返す。このPCからだけ接続できる。
import {createServer} from "node:http";
import {readFile} from "node:fs/promises";
import {stripTypeScriptTypes} from "node:module";
import {extname,join,normalize,sep} from "node:path";
import {fileURLToPath} from "node:url";
const root=fileURLToPath(new URL("../src/",import.meta.url));
const port=Number(process.env.PORT??5173);
const types:Record<string,string>={".html":"text/html; charset=utf-8",".ts":"text/javascript; charset=utf-8",".js":"text/javascript; charset=utf-8",".txt":"text/plain; charset=utf-8"};
createServer(async(request,response)=>{
    try{
        //自動確認用。環境変数で指定したときだけ、そのROMをこのPC内へ返す
        if(request.url==="/dev-rom"&&process.env.CPS_ROM){
            response.writeHead(200,{"content-type":"application/zip"});
            response.end(await readFile(process.env.CPS_ROM));
            return;
        }
        let path=decodeURIComponent(new URL(request.url??"/","http://localhost").pathname);
        if(path.endsWith("/")){path+="index.html";}
        const file=normalize(join(root,path));
        if(!file.startsWith(root)&&file+sep!==root){throw new Error("範囲外");}
        const type=types[extname(file)];
        if(!type){throw new Error("対象外");}
        let body=await readFile(file,"utf8");
        if(extname(file)===".ts"){body=stripTypeScriptTypes(body);}
        response.writeHead(200,{"content-type":type,"cache-control":"no-store"});
        response.end(body);
    }catch{
        response.writeHead(404);
        response.end("not found");
    }
}).listen(port,"127.0.0.1",()=>console.log(`http://localhost:${port}/`));
