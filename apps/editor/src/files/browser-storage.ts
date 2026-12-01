import type { DocumentStorage, RecentDocument, SaveDocument, StoredDocument } from "./storage";

type Stored = RecentDocument & { file: Blob; listed: boolean };
type WriteHandle = { createWritable(): Promise<{write(data:Blob):Promise<void>;close():Promise<void>;abort():Promise<void>}> };
type PickerWindow = Window & { showSaveFilePicker?: (options: unknown) => Promise<WriteHandle> };

export class BrowserDocumentStorage implements DocumentStorage {
  private database?: Promise<IDBDatabase>;
  private openDatabase() { return this.database ??= new Promise<IDBDatabase>((resolve,reject) => {
    const request=indexedDB.open("pamatcad-documents",1);
    request.onupgradeneeded=()=>request.result.createObjectStore("files",{keyPath:"id"});
    request.onsuccess=()=>{request.result.onversionchange=()=>request.result.close();resolve(request.result);};
    request.onerror=()=>reject(request.error);
    request.onblocked=()=>reject(new Error("Close other PamatCAD tabs to update document storage."));
  }); }
  private destinations=new Map<string,{name:string;handle?:WriteHandle}>();
  private uploads=new Map<string,Stored>();

  private async transaction<T>(mode: IDBTransactionMode, action:(store:IDBObjectStore)=>IDBRequest<T>):Promise<T> {
    const db=await this.openDatabase();
    return new Promise((resolve,reject)=>{
      const transaction=db.transaction("files",mode), request=action(transaction.objectStore("files"));
      transaction.oncomplete=()=>resolve(request.result);
      transaction.onerror=transaction.onabort=()=>reject(transaction.error??request.error??new Error("Document storage failed."));
    });
  }
  async chooseSave(name:string):Promise<string|null> {
    const filename=(name||"Untitled").replace(/\.pamatcad$/i,"")+".pamatcad";
    // Invoke the picker synchronously in the user's click, before producing the archive.
    let handle:WriteHandle|undefined;
    try {
      const picker=(window as PickerWindow).showSaveFilePicker;
      if(picker) handle=await picker.call(window,{suggestedName:filename,types:[{description:"PamatCAD document",accept:{"application/zip":[".pamatcad"]}}]});
    } catch(error) {if(error instanceof DOMException&&error.name==="AbortError")return null;throw error;}
    const id=crypto.randomUUID();this.destinations.set(id,{name:filename,handle});return id;
  }
  async chooseOpen():Promise<StoredDocument|null> {
    const file=await new Promise<File|null>(resolve=>{
      const input=document.createElement("input");input.type="file";input.accept=".pamatcad";
      input.onchange=()=>resolve(input.files?.[0]??null);input.oncancel=()=>resolve(null);input.click();
    });
    if(!file)return null;
    const entry:Stored={id:crypto.randomUUID(),name:file.name.replace(/\.pamatcad$/i,""),kind:"manual",modifiedAt:file.lastModified,openedAt:Date.now(),thumbnail:"",file,listed:false};
    this.uploads.set(entry.id,entry);
    return {entry,base64:await this.base64(file)};
  }
  private async base64(blob:Blob):Promise<string> {
    return new Promise((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(String(reader.result).split(",")[1]);reader.onerror=()=>reject(reader.error);reader.readAsDataURL(blob);});
  }
  async write({archive,recoveryId,destination}:SaveDocument):Promise<RecentDocument> {
    const picked=destination?this.destinations.get(destination):undefined;
    if(destination&&!picked)throw new Error("Save destination is no longer available.");
    const bytes=Uint8Array.from(atob(archive.file.base64),c=>c.charCodeAt(0));
    const file=new Blob([bytes],{type:archive.file.mediaType});
    if(picked?.handle) {
      const stream=await picked.handle.createWritable();
      try{await stream.write(file);await stream.close();}catch(error){await stream.abort().catch(()=>{});throw error;}
    }
    const now=Date.now();
    const entry:Stored={id:destination??recoveryId??crypto.randomUUID(),name:archive.name??picked?.name.replace(/\.pamatcad$/i,"")??"Untitled",kind:destination?"manual":"autosave",modifiedAt:now,openedAt:now,thumbnail:`data:image/png;base64,${archive.thumbnail.base64}`,file,listed:true};
    await this.transaction("readwrite",store=>store.put(entry));
    if(picked&&!picked.handle) {
      const url=URL.createObjectURL(file),link=document.createElement("a");link.href=url;link.download=picked.name;link.click();setTimeout(()=>URL.revokeObjectURL(url),60_000);
    }
    if(destination)this.destinations.delete(destination);
    return this.metadata(entry);
  }
  private metadata({file:_,listed:__,...entry}:Stored):RecentDocument{return entry;}
  async read(id:string):Promise<StoredDocument> {
    const stored=await this.transaction<Stored|undefined>("readonly",store=>store.get(id));
    if(!stored)throw new Error("This document is no longer in browser storage.");
    return {entry:this.metadata(stored),base64:await this.base64(stored.file)};
  }
  async remember(entry:RecentDocument):Promise<void> {
    const stored=this.uploads.get(entry.id)??await this.transaction<Stored|undefined>("readonly",store=>store.get(entry.id));
    if(!stored)throw new Error("The document is no longer available.");
    await this.transaction("readwrite",store=>store.put({...stored,...entry,openedAt:Date.now(),listed:true}));this.uploads.delete(entry.id);
  }
  async list():Promise<RecentDocument[]> {
    const files=await this.transaction<Stored[]>("readonly",store=>store.getAll());
    return files.filter(file=>file.listed).map(file=>this.metadata(file)).sort((a,b)=>b.openedAt-a.openedAt);
  }
  async remove(entry:RecentDocument):Promise<void> {
    const stored=await this.transaction<Stored|undefined>("readonly",store=>store.get(entry.id));
    if(stored?.kind==="autosave") {await this.transaction("readwrite",store=>store.delete(entry.id));return;}
    if(stored)await this.transaction("readwrite",store=>store.put({...stored,listed:false}));
  }
}
