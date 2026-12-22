import { documentName, type DocumentStorage, type RecentDocument, type SaveDocument, type StoredDocument, type StorageFolder, type StorageDirectory, type StorageStatus } from "./storage";
import { chooseBrowserFile, fileBase64 } from "./browser-file";

type Stored = RecentDocument & { file: Blob; listed: boolean };

export class BrowserDocumentStorage implements DocumentStorage {
  private database?: Promise<IDBDatabase>;
  private openDatabase() { return this.database ??= new Promise<IDBDatabase>((resolve,reject) => {
    const request = indexedDB.open("pamatcad-documents", 2);
    let blocked = false;
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains("files")) request.result.createObjectStore("files", {keyPath:"id"});
      if (!request.result.objectStoreNames.contains("folders")) request.result.createObjectStore("folders", {keyPath:"id"});
    };
    request.onsuccess = () => { if(blocked){request.result.close();return;} request.result.onversionchange = () => { request.result.close(); this.database = undefined; }; resolve(request.result); };
    request.onerror = () => { this.database = undefined; reject(request.error); };
    request.onblocked = () => {blocked=true;this.database=undefined;reject(new Error("Close other PamatCAD tabs to update document storage."));};
  }); }
  private async transaction<T>(mode: IDBTransactionMode, action:(store:IDBObjectStore)=>IDBRequest<T>, table="files"):Promise<T> {
    const db = await this.openDatabase();
    return new Promise((resolve,reject) => {
      const tx = db.transaction(table, mode), request = action(tx.objectStore(table));
      tx.oncomplete = () => resolve(request.result);
      tx.onerror = tx.onabort = () => reject(tx.error ?? request.error ?? new Error("Document storage failed."));
    });
  }
  private metadata({file,listed:_,...entry}:Stored):RecentDocument { return {...entry,size:file.size}; }
  async chooseOpen():Promise<StoredDocument|null> {
    const file = await chooseBrowserFile(".pamatcad");
    if (!file) return null;
    // Publish only after the engine has validated the uploaded archive.
    return {entry:{id:crypto.randomUUID(),name:file.name.replace(/\.pamatcad$/i,""),kind:"autosave",size:file.size,modifiedAt:file.lastModified,openedAt:Date.now(),thumbnail:""},base64:await fileBase64(file)};
  }
  async status():Promise<StorageStatus> {
    const manager=navigator.storage;
    const [estimate,persistent]=await Promise.all([
      manager?.estimate?.().catch(()=>undefined),
      manager?.persisted?.().catch(()=>undefined),
    ]);
    const {quota,usage}=estimate??{};
    return {
      total:quota,
      available:quota!==undefined&&usage!==undefined?Math.max(0,quota-usage):undefined,
      persistent,
    };
  }
  get requestPersistence() {
    return navigator.storage?.persist?.bind(navigator.storage);
  }
  async browse(id="root"):Promise<StorageDirectory> {
    const folders = await this.transaction<StorageFolder[]>("readonly",s=>s.getAll(),"folders");
    const byId=new Map(folders.map(f=>[f.id,f]));
    byId.set("root",{id:"root",name:"Local",parent:null});
    const current=byId.get(id);
    if (!current) throw new Error("This folder no longer exists.");
    const names=[current.name];
    for(let parent=current.parent;parent;){
      const ancestor=byId.get(parent);
      if(!ancestor||names.length>=byId.size)throw new Error("Invalid folder path.");
      names.push(ancestor.name);
      parent=ancestor.parent;
    }
    const files = await this.transaction<Stored[]>("readonly",s=>s.getAll());
    return {...current,path:names.reverse().join("/"),folders:folders.filter(f=>f.parent===id),files:files.filter(f=>f.kind==="manual"&&(f.parent??"root")===id).map(f=>this.metadata(f))};
  }
  async createFolder(parent:string,name:string):Promise<void> {
    name=documentName(name,false);
    const directory=await this.browse(parent);
    if(directory.folders.some(f=>f.name===name)) throw new Error("A folder with that name already exists.");
    await this.transaction("readwrite",s=>s.add({id:crypto.randomUUID(),name,parent}),"folders");
  }
  async destination(parent:string,name:string):Promise<{id:string;exists:boolean}> {
    name=documentName(name);
    const directory=await this.browse(parent);
    const existing=directory.files.find(f=>f.name===name);
    return {id:existing?.id ?? `new:${encodeURIComponent(parent)}:${encodeURIComponent(name)}`,exists:!!existing};
  }
  async renameFolder(id:string,name:string):Promise<StorageFolder> {
    name=documentName(name,false);
    if(id==="root")throw new Error("Cannot rename the Local root.");
    const db=await this.openDatabase();
    return new Promise((resolve,reject)=>{
      const tx=db.transaction("folders","readwrite"),folders=tx.objectStore("folders"),request=folders.getAll();
      let renamed:StorageFolder, failure:Error|undefined;
      tx.oncomplete=()=>resolve(renamed);tx.onerror=tx.onabort=()=>reject(failure??tx.error??new Error("Rename failed."));
      request.onsuccess=()=>{
        const all=request.result as StorageFolder[],current=all.find(f=>f.id===id);
        if(!current||all.some(f=>f.id!==id&&f.parent===current.parent&&f.name===name)){
          failure=new Error(current?"A folder with that name already exists.":"The folder no longer exists.");tx.abort();return;
        }
        renamed={...current,name};folders.put(renamed);
      };
    });
  }
  async write({archive,recoveryId,destination}:SaveDocument):Promise<RecentDocument> {
    let previous:Stored|undefined, parent:string|undefined, name=archive.name??"Untitled", id=destination??recoveryId??crypto.randomUUID();
    if(destination?.startsWith("new:")) {
      const parts=destination.split(":"); parent=decodeURIComponent(parts[1]); name=documentName(decodeURIComponent(parts[2]));
      const directory=await this.browse(parent);
      if(directory.files.some(f=>f.name===name)) throw new Error("A file with that name was created. Choose the destination again.");
      id=crypto.randomUUID();
    } else if(destination) {
      previous=await this.transaction<Stored|undefined>("readonly",s=>s.get(destination));
      if(!previous||previous.kind!=="manual") throw new Error("The saved destination no longer exists.");
      parent=previous.parent??"root"; name=previous.name;
    }
    const file=new Blob([Uint8Array.from(atob(archive.file.base64),c=>c.charCodeAt(0))],{type:archive.file.mediaType});
    const now=Date.now();
    const entry:Stored={id,name,kind:destination?"manual":"autosave",parent,modifiedAt:now,openedAt:now,thumbnail:`data:image/png;base64,${archive.thumbnail.base64}`,file,listed:true};
    const db=await this.openDatabase();
    await new Promise<void>((resolve,reject)=>{
      const tx=db.transaction(["files","folders"],"readwrite"), files=tx.objectStore("files");
      let failure:Error|undefined;
      tx.oncomplete=()=>resolve();tx.onerror=tx.onabort=()=>reject(failure??tx.error??new Error("Save failed."));
      const fail=(message:string)=>{failure=new Error(message);tx.abort();};
      const put=()=>{try{files.put(entry);}catch(error){failure=error instanceof Error?error:new Error(String(error));tx.abort();}};
      const write=()=>{
        if(destination?.startsWith("new:")){
          const all=files.getAll();all.onsuccess=()=>{if((all.result as Stored[]).some(f=>f.kind==="manual"&&(f.parent??"root")===parent&&f.name===name)){fail("A file with that name was created. Choose the destination again.");return;}put();};
        }else if(destination){
          const current=files.get(destination);current.onsuccess=()=>{const file=current.result as Stored|undefined;if(!file){fail("The saved destination no longer exists.");return;}entry.name=file.name;entry.parent=file.parent;put();};
        }else put();
      };
      if(parent&&parent!=="root"){const folder=tx.objectStore("folders").get(parent);folder.onsuccess=()=>folder.result?write():fail("The destination folder no longer exists.");}else write();
    });
    return this.metadata(entry);
  }
  async read(id:string):Promise<StoredDocument> {
    const entry=await this.transaction<Stored|undefined>("readonly",s=>s.get(id));
    if(!entry) throw new Error("This document is no longer in browser storage.");
    return {entry:this.metadata(entry),base64:await fileBase64(entry.file)};
  }
  async remember(entry:RecentDocument):Promise<void> {
    const stored=await this.transaction<Stored|undefined>("readonly",s=>s.get(entry.id));
    if(!stored) throw new Error("The document is no longer available.");
    await this.transaction("readwrite",s=>s.put({...stored,...entry,openedAt:Date.now(),listed:true}));
  }
  async list():Promise<RecentDocument[]> {
    const files=await this.transaction<Stored[]>("readonly",s=>s.getAll());
    return files.filter(f=>f.listed||f.kind==="autosave").map(f=>this.metadata(f)).sort((a,b)=>b.openedAt-a.openedAt);
  }
  async forget(id:string):Promise<void> {
    const db=await this.openDatabase();
    await new Promise<void>((resolve,reject)=>{
      const tx=db.transaction("files","readwrite"),files=tx.objectStore("files"),request=files.get(id);
      tx.oncomplete=()=>resolve();tx.onerror=tx.onabort=()=>reject(tx.error??new Error("Could not update Recents."));
      request.onsuccess=()=>{if(request.result)files.put({...request.result,listed:false});};
    });
  }
  async delete(id:string,folder=false,preserve?:string):Promise<void> {
    if(id===preserve)return;
    if(!folder) { await this.transaction("readwrite",s=>s.delete(id)); return; }
    if(id==="root") throw new Error("Cannot delete the Local root.");
    const db=await this.openDatabase();
    await new Promise<void>((resolve,reject)=>{
      const tx=db.transaction(["folders","files"],"readwrite");
      tx.oncomplete=()=>resolve(); tx.onerror=tx.onabort=()=>reject(tx.error??new Error("Deletion failed."));
      const folders=tx.objectStore("folders"), files=tx.objectStore("files"), request=folders.getAll();
      request.onsuccess=()=>{
        const ids=new Set([id]); let count=0;
        while(count!==ids.size){count=ids.size;for(const f of request.result as StorageFolder[])if(f.parent&&ids.has(f.parent))ids.add(f.id);}
        for(const key of ids)folders.delete(key);
        const all=files.getAll();all.onsuccess=()=>{for(const f of all.result as Stored[])if(f.parent&&ids.has(f.parent))files.delete(f.id);};
      };
    });
  }
  async rename(id:string,name:string):Promise<RecentDocument> {
    name=documentName(name);
    const db=await this.openDatabase();
    return new Promise((resolve,reject)=>{
      const tx=db.transaction("files","readwrite"),files=tx.objectStore("files"),request=files.getAll();
      let renamed:Stored, failure:Error|undefined;
      tx.oncomplete=()=>resolve(this.metadata(renamed));tx.onerror=tx.onabort=()=>reject(failure??tx.error??new Error("Rename failed."));
      request.onsuccess=()=>{
        const entries=request.result as Stored[],stored=entries.find(f=>f.id===id);
        if(!stored){failure=new Error("The file no longer exists.");tx.abort();return;}
        if(entries.some(f=>f.id!==id&&f.kind===stored.kind&&(f.parent??"root")===(stored.parent??"root")&&f.name===name)){failure=new Error("A file with that name already exists.");tx.abort();return;}
        renamed={...stored,name};files.put(renamed);
      };
    });
  }
  async download(entry:RecentDocument):Promise<void> {
    const stored=await this.transaction<Stored|undefined>("readonly",s=>s.get(entry.id));
    if(!stored)throw new Error("The file no longer exists.");
    const url=URL.createObjectURL(stored.file),link=document.createElement("a");link.href=url;link.download=entry.name+".pamatcad";link.click();setTimeout(()=>URL.revokeObjectURL(url),60_000);
  }
}
