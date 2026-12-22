import { invoke } from "@tauri-apps/api/core";
import { documentFormat, documentName, type BrowseOptions, type DocumentStorage, type RecentDocument, type SaveDocument, type StoredDocument, type StorageDirectory, type StorageFolder, type StorageStatus } from "./storage";

export class NativeDocumentStorage implements DocumentStorage {
  async chooseOpen():Promise<StoredDocument|null> {
    const path=await invoke<string|null>("document_choose_file",{save:false,name:""});
    return path?this.read("file:"+path):null;
  }
  write({archive,recoveryId,destination}:SaveDocument):Promise<RecentDocument> {
    return invoke("document_storage",{request:{type:"write",base64:archive.file.base64,thumbnail:`data:image/png;base64,${archive.thumbnail.base64}`,name:archive.name??"Untitled",recoveryId,destination:destination?.replace(/^file:/,"")}});
  }
  read(id:string):Promise<StoredDocument> {return invoke("document_storage",{request:{type:"read",id}});}
  remember(entry:RecentDocument):Promise<void> {return invoke("document_storage",{request:{type:"remember",entry}});}
  list():Promise<RecentDocument[]> {return invoke("document_storage",{request:{type:"list"}});}
  forget(id:string):Promise<void> {return invoke("document_storage",{request:{type:"forget",id}});}
  delete(id:string,folder=false,preserve?:string):Promise<void> {return invoke("document_storage",{request:{type:"delete",id,folder,preserve}});}
  browse(id?:string,options:BrowseOptions={}):Promise<StorageDirectory> {return invoke("document_storage",{request:{type:"browse",id,showHidden:options.showHidden??false}});}
  status(id:string):Promise<StorageStatus> {return invoke("document_storage",{request:{type:"status",id}});}
  thumbnail(id:string):Promise<string> {return invoke("document_storage",{request:{type:"thumbnail",id}});}
  renameFolder(id:string,name:string):Promise<StorageFolder> {return invoke("document_storage",{request:{type:"renameFolder",id,name:documentName(name,false)}});}
  createFolder(parent:string,name:string):Promise<void> {return invoke("document_storage",{request:{type:"createFolder",parent,name:documentName(name,false)}});}
  destination(parent:string,name:string):Promise<{id:string;exists:boolean}> {return invoke("document_storage",{request:{type:"destination",parent,name:documentName(name)}});}
  rename(id:string,name:string):Promise<RecentDocument> {return invoke("document_storage",{request:{type:"rename",id,name:documentName(name)}});}
  async download(entry:RecentDocument):Promise<void> {
    const destination=await invoke<string|null>("document_choose_file",{save:true,name:entry.name,filename:documentFormat(entry)?undefined:entry.name});
    if(destination) await invoke("document_storage",{request:{type:"download",id:entry.id,destination}});
  }
}
