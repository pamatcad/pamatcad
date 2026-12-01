import { invoke } from "@tauri-apps/api/core";
import type { DocumentStorage, RecentDocument, SaveDocument, StoredDocument } from "./storage";

export class NativeDocumentStorage implements DocumentStorage {
  chooseSave(name:string):Promise<string|null> {return invoke("document_choose_file",{save:true,name});}
  async chooseOpen():Promise<StoredDocument|null> {
    const path=await invoke<string|null>("document_choose_file",{save:false,name:""});
    return path?this.read("file:"+path):null;
  }
  write({archive,recoveryId,destination}:SaveDocument):Promise<RecentDocument> {
    return invoke("document_storage",{request:{type:"write",base64:archive.file.base64,thumbnail:`data:image/png;base64,${archive.thumbnail.base64}`,name:archive.name??"Untitled",recoveryId,destination}});
  }
  read(id:string):Promise<StoredDocument> {return invoke("document_storage",{request:{type:"read",id}});}
  remember(entry:RecentDocument):Promise<void> {return invoke("document_storage",{request:{type:"remember",entry}});}
  list():Promise<RecentDocument[]> {return invoke("document_storage",{request:{type:"list"}});}
  remove(entry:RecentDocument):Promise<void> {return invoke("document_storage",{request:{type:"remove",id:entry.id}});}
}
