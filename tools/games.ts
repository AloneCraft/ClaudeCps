//MAMEのソースから、機種の一覧(ROMの置き方、画像ROMの割り当て、入力、DIP)を src/core/games.ts へ書き出す。
//使い方: node tools/games.ts <cps1.cpp、cps1_v.cpp、cps2.cpp のあるフォルダー>
import {readFileSync,writeFileSync} from "node:fs";
type Call=[string,string[]];
const folder=process.argv[2];
if(!folder){throw new Error("MAMEのソースを置いたフォルダーを指定してください。");}
function source(name:string):string{
    return readFileSync(`${folder}/${name}`,"utf8").replace(/\/\*[\s\S]*?\*\//g," ").replace(/\/\/[^\n]*/g,"").replace(/#ifdef UNUSED_DEFINITION[\s\S]*?#endif/g,"").replace(/#if 0[\s\S]*?#endif/g,"");
}
/** 「名前(引数,…)」の並びを順に取り出す。 */
function calls(text:string):Call[]{
    const found:Call[]=[],pattern=/([A-Z][A-Z0-9_]+)\s*\(/g;
    let match:RegExpExecArray|null;
    while((match=pattern.exec(text))){
        const args:string[]=[];
        let depth=1,at=pattern.lastIndex,from=at,quoted=false;
        for(;depth>0;at++){
            const c=text[at];
            if(c==="\""){quoted=!quoted;}
            if(quoted){continue;}
            if(c==="("||c==="{"){depth++;}
            if(c===")"||c==="}"){depth--;}
            if((c===","&&depth===1)||depth===0){
                args.push(text.slice(from,at).trim());
                from=at+1;
            }
        }
        found.push([match[1],args]);
        pattern.lastIndex=at;
    }
    return found;
}
function number(text:string):number{
    const plain=text.replace(/QSOUND_SIZE/g,"0x50000").replace(/CODE_SIZE/g,"0x400000");
    if(!/^[\s0-9a-fA-Fx+*\/()-]+$/.test(plain)){throw new Error("数値ではありません: "+text);}
    return Number(new Function("return "+plain)());
}
function unquote(text:string):string{
    return text.trim().replace(/^"|"$/g,"");
}
const cps1=source("cps1.cpp"),cps2=source("cps2.cpp"),video=source("cps1_v.cpp");
//---- CPS-Bの設定と、画像ROMの割り当て
const chips:Record<string,number[]>={},mappers:Record<string,{sizes:number[],ranges:number[][]}>={},configs:Record<string,(string|number)[]>={};
for(const [,name,body] of video.matchAll(/^#define\s+((?:CPS|HACK)_B_\w+)\s+(.+)$/gm)){
    const list=body.replace("__not_applicable__","-1,-1,-1,-1,-1,-1,-1").replace(/[{}\s]/g,"").split(",").map(Number);
    if(list.length!==20){throw new Error(name+" の項目数が違います: "+list.length);}
    chips[name]=list;
}
const tables:Record<string,number[][]>={};
for(const [,name,body] of video.matchAll(/gfx_range\s+(\w+)\[\]\s*=\s*\{([\s\S]*?)\n\};/g)){
    const kinds:Record<string,number>={SPRITES:1,SCROLL1:2,SCROLL2:4,SCROLL3:8,STARS:16};
    tables[name]=[...body.matchAll(/\{\s*(GFXTYPE[^,]+),\s*(\w+)\s*,\s*(\w+)\s*,\s*(\d)\s*\}/g)].map(([,types,from,to,bank])=>
        [types.split("|").reduce((sum,type)=>sum|kinds[type.trim().slice(8)],0),Number(from),Number(to),Number(bank)]);
}
for(const [,name,sizes,table] of video.matchAll(/^#define\s+(mapper_\w+)\s+\{([^}]*)\}\s*,\s*(\w+)/gm)){
    if(!tables[table]){throw new Error(table+" がありません。");}
    mappers[name]={sizes:sizes.split(",").map(Number),ranges:tables[table]};
}
const configText=video.slice(video.indexOf("cps1_config_table[]"));
for(const [,name,chip,mapper,rest] of configText.matchAll(/\{\s*"(\w+)"\s*,\s*(\w+)\s*,\s*(\w+)\s*((?:,\s*\w+\s*)*)\}/g)){
    const extra=rest.split(",").slice(1).map(value=>Number(value));
    while(extra.length<4){extra.push(0);}
    if(!chips[chip]||!mappers[mapper]){throw new Error(name+" の設定が読めません。");}
    configs[name]=[chip,mapper,extra[0],extra[1],extra[3]];
}
//---- 入力とDIP
const words:Record<string,string>={
    "Coin_A":"コインA","Coin_B":"コインB","Coinage":"コイン","Difficulty":"難しさ","Demo_Sounds":"デモの音","Flip_Screen":"画面の反転","Lives":"残機","Bonus_Life":"残機追加",
    "Allow_Continue":"続きから遊ぶ","Free_Play":"コイン不要","Service_Mode":"テスト画面","Unused":"未使用","Unknown":"不明","Cabinet":"筐体","Upright":"縦型","Cocktail":"テーブル型",
    "Off":"切","On":"入","No":"なし","Yes":"あり","None":"なし","Easy":"易しい","Easiest":"最も易しい","Normal":"普通","Hard":"難しい","Hardest":"最も難しい","Very_Easy":"とても易しい","Very_Hard":"とても難しい",
    "Medium":"中","Freeze":"一時停止","Sound":"音","Extend":"追加の条件","Very_Difficult":"とても難しい","Difficult":"難しい","Low":"低い","High":"高い","Language":"言語","English":"英語","Japanese":"日本語"
};
/** 決まった形の英語を日本語にする。当てはまらないものは元のまま。 */
function translate(text:string):string{
    const rules:[RegExp,string][]=[
        [/^(\d+) \((Easiest|Easy|Normal|Hard|Hardest)\)$/,"$1($2)"],[/^(\d) Players?$/,"$1人"],[/^(\d), Common$/,"$1(共通)"],[/^(\d), Individual$/,"$1(別々)"],
        [/^2 Coins to Start, 1 to Continue$/,"開始2コイン・続き1コイン"],[/^2 Coins\/1 Credit \(1 to continue\)$/,"2コイン1クレジット・続き1コイン"],[/^Upright (\d) Players?$/,"縦型 $1人"],
        [/^Difficulty Level (\d)$/,"難しさ $1"],[/^Level (\d+)$/,"段階 $1"],[/^(\d+) Frames$/,"$1画面"],[/^Coin [Ss]lots$/,"コイン投入口"],[/^Play Mode$/,"遊ぶ人数"],[/^2 Players Game$/,"2人で遊ぶとき"],
        [/^1 Credit\/No Continue$/,"1クレジット・続きなし"],[/^2 Credits\/Winner Continue$/,"2クレジット・勝者が続ける"],[/^Game Mode$/,"動作"],[/^Game$/,"ゲーム"],[/^Test$/,"テスト"],[/^Easier$/,"より易しい"],[/^Harder$/,"より難しい"],
        [/^Fast$/,"速い"],[/^Very Fast$/,"とても速い"],[/^Slow$/,"遅い"],[/^Very Slow$/,"とても遅い"],[/^Turbo Mode$/,"速さの設定"],[/^Slow Motion$/,"遅く動かす"],[/^Invulnerability$/,"無敵"],[/^Starting Level$/,"開始の段階"],
        [/^Default$/,"標準"],[/^Extra Easy$/,"特に易しい"],[/^Extra Hard$/,"特に難しい"],[/^Don't use$/,"使わない"],[/^Not Used$/,"使わない"],[/^Used$/,"使う"],[/^Damage$/,"受ける傷"],[/^Small$/,"小"],[/^Big$/,"大"],[/^Biggest$/,"最大"],
        [/^Minimum$/,"最小"],[/^Maximum$/,"最大"],[/^Stage Select$/,"面の選択"],[/^Time$/,"時間"],[/^Life Bar$/,"体力"],[/^Credit Mode$/,"クレジットの扱い"],[/^Max Stage$/,"最大の面数"],
        [/^(\d+)[Kk], (\d+)[Kk] and every (\d+)[Kk]$/,"$1K, $2K, 以後$3Kごと"],[/^(\d+)[Kk], (\d+)[Kk] then every (\d+)[Kk]$/,"$1K, $2K, 以後$3Kごと"],[/^(\d+)k and every (\d+)k$/,"$1K, 以後$2Kごと"],[/^(\d+)K & (\d+)K only$/,"$1K, $2Kだけ"]
    ];
    for(const [pattern,result] of rules){
        if(pattern.test(text)){return text.replace(pattern,result).replace(/\((Easiest|Easy|Normal|Hard|Hardest)\)/,(_,word)=>"("+words[word]+")");}
    }
    return text;
}
function label(text:string):string{
    const inner=/^DEF_STR\s*\(\s*(\w+)\s*\)$/.exec(text.trim());
    const key=inner?inner[1]:unquote(text);
    const coin=/^(\d)C_(\d)C$/.exec(key);
    if(coin){return `${coin[1]}コイン${coin[2]}クレジット`;}
    return words[key]??translate(key.replace(/_/g," "));
}
/** 押すと変わるビット。並びは [マスク,何人目,操作の番号]。 */
type Bit=[number,number,number];
type Dip=[number,number,string,[number,string][]];
interface Port{
    idle:number;
    bits:Bit[];
    dips:Dip[];
}
const KEYS:Record<string,number>={JOYSTICK_RIGHT:0,JOYSTICK_LEFT:1,JOYSTICK_DOWN:2,JOYSTICK_UP:3,BUTTON1:4,BUTTON2:5,BUTTON3:6,START:7,COIN:8,BUTTON4:9,BUTTON5:10,BUTTON6:11,SERVICE:12,CREDIT:13};
const ports:Record<string,Record<string,Port>>={};
function readPorts(text:string):void{
    const macros:Record<string,string>={};
    for(const [,name,body] of text.matchAll(/^#define\s+(CPS1_\w+)\(diploc\)((?:.*\\\r?\n)*.*)/gm)){macros[name]=body.replace(/\\/g,"");}
    for(const [,raw] of text.matchAll(/INPUT_PORTS_START\(([\s\S]*?)INPUT_PORTS_END/g)){
        const name=raw.slice(0,raw.indexOf(")")).trim();
        const body=raw.slice(raw.indexOf(")")+1).replace(/(CPS1_(?:COINAGE|DIFFICULTY)_\d)\([^)]*\)/g,(_,macro)=>macros[macro]);
        const set:Record<string,Port>={};
        let port:Port={idle:0,bits:[],dips:[]},dip:Dip|null=null,skip=false;
        let last:{mask:number,low:boolean,type:string,player:number}|null=null;
        const flush=()=>{
            if(!last){return;}
            const {mask,low,type,player}=last;
            port.bits=port.bits.filter(bit=>!(bit[0]&mask));
            port.dips=port.dips.filter(item=>!(item[0]&mask));
            port.idle&=~mask;
            if(low){port.idle|=mask;}
            const numbered=/^(START|COIN|SERVICE)(\d)$/.exec(type);
            if(numbered){
                if(numbered[1]==="SERVICE"){
                    port.bits.push([mask,0,KEYS.CREDIT]);
                }else{
                    port.bits.push([mask,Number(numbered[2])-1,KEYS[numbered[1]]]);
                }
            }else if(KEYS[type]!==undefined){
                port.bits.push([mask,player-1,KEYS[type]]);
            }
            last=null;
        };
        for(const [macro,args] of calls(body)){
            if(macro==="PORT_PLAYER"){
                if(last){last.player=number(args[0]);}
                continue;
            }
            if(macro==="PORT_CONDITION"){
                //開発用基板だけのDIPは使わない
                if(args[0]==="\"HW_TYPE\""&&number(args[3])===1){
                    skip=true;
                    if(dip){
                        port.dips.pop();
                        dip=null;
                    }
                }
                continue;
            }
            if(macro==="PORT_DIPSETTING"||macro==="PORT_CONFSETTING"){
                dip?.[3].push([number(args[0]),label(args[1])]);
                continue;
            }
            if(!/^PORT_(INCLUDE|START|MODIFY|BIT|DIPNAME|CONFNAME|SERVICE|DIPUN)/.test(macro)){continue;}
            flush();
            dip=null;
            if(macro==="PORT_INCLUDE"){
                Object.assign(set,structuredClone(ports[args[0]]));
            }else if(macro==="PORT_START"){
                port={idle:0,bits:[],dips:[]};
                set[unquote(args[0])]=port;
            }else if(macro==="PORT_MODIFY"){
                port=set[unquote(args[0])];
            }else if(macro==="PORT_BIT"){
                let low=args[1]==="IP_ACTIVE_LOW";
                if(!/^IP_/.test(args[1])){low=number(args[1])!==0;}
                last={mask:number(args[0]),low,type:args[2].replace("IPT_",""),player:1};
            }else if(macro==="PORT_SERVICE_NO_TOGGLE"||macro==="PORT_SERVICE"){
                last={mask:number(args[0]),low:args[1]==="IP_ACTIVE_LOW",type:"SERVICE",player:1};
            }else{
                const mask=number(args[0]);
                let value=mask,title="未使用";
                if(macro==="PORT_DIPNAME"||macro==="PORT_CONFNAME"){
                    value=number(args[1]);
                    title=label(args[2]);
                }else if(macro!=="PORT_SERVICE_DIPLOC"){
                    value=number(args[1]);
                }
                port.idle=(port.idle&~mask)|value;
                port.bits=port.bits.filter(bit=>!(bit[0]&mask));
                port.dips=port.dips.filter(item=>!(item[0]&mask));
                if(macro==="PORT_SERVICE_DIPLOC"){
                    port.dips.push([mask,mask,"テスト画面",[[mask,"切"],[0,"入"]]]);
                }else if(title!=="未使用"&&title!=="不明"){
                    dip=[mask,value,title,[]];
                    port.dips.push(dip);
                }
            }
        }
        flush();
        for(const unused of ["EEPROMIN","EEPROMOUT","DIGITALVOL","HW_TYPE"]){delete set[unused];}
        ports[name]=set;
    }
}
readPorts(cps1);
readPorts(cps2);
//---- ROMの置き方
const files:string[]=[],fileIndex=new Map<string,number>();
function fileNumber(name:string,size:number,crc:string):number{
    const key=`${crc}|${size}`;
    let index=fileIndex.get(key);
    if(index===undefined){
        index=files.length;
        fileIndex.set(key,index);
        files.push(`${name}|${crc}|${size.toString(16)}`);
    }
    return index;
}
const KINDS:Record<string,number>={ROM_LOAD:0,ROM_LOAD16_BYTE:1,ROM_LOAD16_WORD:2,ROM_LOAD16_WORD_SWAP:3,ROM_LOAD32_BYTE:4,ROM_LOAD64_BYTE:5,ROM_LOAD64_WORD:6};
const REGIONS=["maincpu","gfx","stars","audiocpu","oki","qsound","key","user1","user2","timekeeper"];
type Region=[string,number,number[][]];
const roms:Record<string,Region[]>={};
function readRoms(text:string):void{
    for(const [,name,body] of text.matchAll(/ROM_START\(\s*(\w+)\s*\)([\s\S]*?)ROM_END/g)){
        const list:Region[]=[];
        let region:Region|null=null,kind=0,sizes:number[][]=[],position=0,file:{name:string,crc:string}|null=null;
        const flush=()=>{
            //ROM_CONTINUEの分も含めた、ファイル全体の大きさで登録する
            if(file&&region){
                const index=fileNumber(file.name,position,file.crc);
                for(const [offset,length,from] of sizes){region[2].push([kind,index,offset,length,from]);}
            }
            file=null;
            sizes=[];
            position=0;
        };
        for(const [macro,args] of calls(body)){
            if(macro==="ROM_REGION"||macro==="ROM_REGION16_BE"){
                flush();
                region=null;
                const tag=unquote(args[1]);
                if(REGIONS.includes(tag)){
                    region=[tag,number(args[0]),[]];
                    list.push(region);
                }
            }else if(macro in KINDS){
                flush();
                if(!region){continue;}
                kind=KINDS[macro];
                const crc=/CRC\((\w+)\)/.exec(args[3]);
                const length=number(args[2]);
                if(!crc){
                    console.warn(`${name}: ${args[0]} は中身が知られていません。`);
                    continue;
                }
                file={name:unquote(args[0]),crc:crc[1]};
                sizes.push([number(args[1]),length,0]);
                position=length;
            }else if(macro==="ROM_CONTINUE"&&region){
                const length=number(args[1]);
                sizes.push([number(args[0]),length,position]);
                position+=length;
            }else if(macro==="ROM_IGNORE"&&region){
                position+=number(args[0]);
            }else if(macro==="ROM_RELOAD"&&region){
                sizes.push([number(args[0]),number(args[1]),0]);
            }else if(macro==="ROM_COPY"&&region){
                flush();
                region[2].push([7,REGIONS.indexOf(unquote(args[0])),number(args[2]),number(args[3]),number(args[1])]);
            }else if(macro==="ROM_FILL"&&region){
                flush();
                region[2].push([8,number(args[2]),number(args[0]),number(args[1]),0]);
            }
        }
        flush();
        roms[name]=list;
    }
}
readRoms(cps1);
readRoms(cps2);
//---- 機種の一覧
const games:string[]=[],used=new Set<string>();
const LEFT_OUT:Record<string,string>={gigaman2:"音の作りが違う海賊版",kenseim:"別のCPUを持つ特別な基板"};
for(const [system,text] of [[1,cps1],[2,cps2]] as [number,string][]){
    for(const [macro,args] of calls(text)){
        if(macro!=="GAME"){continue;}
        const [year,name,parent,machine,input,,init,rotate,maker,title]=args.map(value=>value.trim());
        if(LEFT_OUT[name]||LEFT_OUT[machine]){continue;}
        if(!roms[name]||!ports[input]){throw new Error(name+" の情報がそろいません。");}
        let config:(string|number)[]=configs[name]??configs.cps2;
        if(system===2){config=configs.cps2;}
        used.add(input);
        games.push(JSON.stringify([name,parent==="0"?"":parent,unquote(title),unquote(maker),year,system,machine,init.replace("init_",""),Number(rotate.replace("ROT","")),input,config,roms[name]]));
    }
}
const kept=Object.fromEntries(Object.entries(ports).filter(([name])=>used.has(name)).map(([name,set])=>[name,Object.fromEntries(Object.entries(set).map(([port,value])=>[port,[value.idle,value.bits,value.dips]]))]));
const out=`//このファイルは tools/games.ts で作る。手で書き換えない。
//CPS1とCPS2の機種の一覧。MAME の cps1.cpp、cps1_v.cpp、cps2.cpp から作った表。ROMの中身は含まない。
//license:BSD-3-Clause
//copyright-holders:Paul Leaman, Andreas Naive, Nicola Salmoria
//ライセンスの全文は LICENSES.txt にある。
/** ROMファイル。「名前|CRC32|大きさ」。どれも16進。 */
export const FILES:string[]=${JSON.stringify(files.join("\n"))}.split("\\n");
export const REGIONS=${JSON.stringify(REGIONS)};
/** CPS-Bの設定。並びは 識別番地,識別値,掛け算4つ,不明3つ,重ね順,優先4つ,色,表示5つ。 */
export const CHIPS:Record<string,number[]>=${JSON.stringify(chips)};
/** 画像ROMの割り当て。rangesの並びは 種類,始まり,終わり,区画。 */
export const MAPPERS:Record<string,{sizes:number[],ranges:number[][]}>=${JSON.stringify(mappers)};
/** 入力。並びは [押していないときの値,[[ビット,何人目,操作の番号]],[[ビット,初期値,名前,[[値,名前]]]]]。 */
export type PortTable=[number,[number,number,number][],[number,number,string,[number,string][]][]];
export const PORTS:Record<string,Record<string,PortTable>>=${JSON.stringify(kept)} as unknown as Record<string,Record<string,PortTable>>;
export type RegionTable=[string,number,number[][]];
/** 並びは 名前,親,題名,会社,年,基板,構成,初期化,回転,入力,[CPS-B,割り当て,IN2,IN3,海賊版の補正],ROM。 */
export type GameTable=[string,string,string,string,string,number,string,string,number,string,[string,string,number,number,number],RegionTable[]];
export const GAMES=[
${games.join(",\n")}
] as unknown as GameTable[];
`;
writeFileSync(new URL("../src/core/games.ts",import.meta.url),out);
console.log(`機種 ${games.length}、ROMファイル ${files.length}、${Math.round(out.length/1024)}KB`);
