//選んだROMをこのブラウザの中だけに覚えておく。どこへも送らない。
function open():Promise<IDBDatabase>{
    return new Promise((resolve,reject)=>{
        const request=indexedDB.open("claudecps1",1);
        request.onupgradeneeded=()=>request.result.createObjectStore("files");
        request.onsuccess=()=>resolve(request.result);
        request.onerror=()=>reject(request.error);
    });
}
export async function saveRom(data:Uint8Array):Promise<void>{
    const database=await open();
    database.transaction("files","readwrite").objectStore("files").put(data,"rom");
}
export async function loadRom():Promise<Uint8Array|undefined>{
    const database=await open();
    return new Promise((resolve,reject)=>{
        const request=database.transaction("files").objectStore("files").get("rom");
        request.onsuccess=()=>resolve(request.result);
        request.onerror=()=>reject(request.error);
    });
}
