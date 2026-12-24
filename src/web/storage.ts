//選んだZIPをこのブラウザの中だけに覚えておく。どこへも送らない。
function open():Promise<IDBDatabase>{
    return new Promise((resolve,reject)=>{
        const request=indexedDB.open("claudecps",1);
        request.onupgradeneeded=()=>request.result.createObjectStore("zips");
        request.onsuccess=()=>resolve(request.result);
        request.onerror=()=>reject(request.error);
    });
}
async function run<T>(mode:IDBTransactionMode,action:(store:IDBObjectStore)=>IDBRequest<T>):Promise<T>{
    const database=await open();
    try{
        return await new Promise((resolve,reject)=>{
            const transaction=database.transaction("zips",mode),request=action(transaction.objectStore("zips"));
            transaction.oncomplete=()=>resolve(request.result);
            transaction.onabort=transaction.onerror=()=>reject(transaction.error);
        });
    }finally{
        database.close();
    }
}
export async function saveZip(name:string,data:Blob):Promise<void>{
    await run("readwrite",store=>store.put(data,name));
}
export async function loadZips():Promise<[string,Blob][]>{
    const names=await run("readonly",store=>store.getAllKeys()),files=await run("readonly",store=>store.getAll());
    return names.map((name,index)=>[String(name),files[index] as Blob]);
}
export async function clearZips():Promise<void>{
    await run("readwrite",store=>store.clear());
}
/** 小さな設定を読む。壊れていたら無いものとして扱う。 */
export function loadSetting<T>(key:string,fallback:T):T{
    try{
        const text=localStorage.getItem("cps:"+key);
        if(text!==null){return JSON.parse(text) as T;}
    }catch{
        //読めない設定は初期値に戻す
    }
    return fallback;
}
export function saveSetting(key:string,value:unknown):void{
    try{
        localStorage.setItem("cps:"+key,JSON.stringify(value));
    }catch{
        //保存できなくても遊べる
    }
}
