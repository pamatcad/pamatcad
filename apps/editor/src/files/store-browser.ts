import { confirmAction } from "../confirmation";
import { readUiSetting, writeUiSetting } from "../ui-settings";
import { documentFormat, documentName, type DocumentStorage, type RecentDocument, type StorageDirectory, type StorageFolder, type StorageStatus } from "./storage";
import folderIcon from "../icons/folder.svg";
import chevronIcon from "../icons/tree-chevron.svg";
import "./store-browser.css";
import "./home.css";

export type StoreBrowserMode = "home" | "open" | "save";
export type SaveChoice = { destination: string; preserve: boolean };
export type StoreActions = {
  open(entry:RecentDocument):Promise<void>;
  delete(entry:RecentDocument):Promise<void>;
  discardAutosaves():Promise<void>;
  saveAs(entry:RecentDocument):Promise<void>;
  create(folder?:string):Promise<void>;
  deleteFolder(id:string):Promise<void>;
  renameFolder(id:string,name:string):Promise<StorageFolder>;
};
type Cloud = { id:string; name:string };
function formatSpace(bytes:number) {
  const units=["B","KB","MB","GB","TB","PB"];
  const index=Math.min(units.length-1,Math.floor(Math.log10(Math.max(1,bytes))/3));
  const value=bytes/1000**index;
  return value.toLocaleString(undefined,{maximumFractionDigits:value<10?2:1})+" "+units[index];
}
export function storeColor(id:string):string {
  return readUiSetting<Record<string,string>>("store-colors",{})[id] ?? ({autosave:"#d66b9c",local:"#50966a",recents:"#798999"}[id] ?? "#8e79b8");
}
export function promptName(title:string, initial="", stripExtension=true, objectName=false):Promise<string|null> {
  return new Promise(resolve=>{
    const dialog=document.createElement("dialog");dialog.className="store-name-dialog";
    const heading=document.createElement("h2");
    const creating=title==="Folder name" && !initial;
    heading.textContent=creating?"New folder":title==="Folder name"?"Rename folder":title;
    dialog.setAttribute("aria-label",heading.textContent);
    const form=document.createElement("form");form.method="dialog";
    const input=document.createElement("input");input.value=initial;input.required=true;input.setAttribute("aria-label",title);
    const cancel=document.createElement("button");cancel.type="button";cancel.textContent="Cancel";cancel.onclick=()=>dialog.close();
    const accept=document.createElement("button");accept.textContent=creating?"Create folder":"Rename";accept.type="submit";
    const label=document.createElement("label");label.append(title==="Folder name"?title:"Name",input);
    const footer=document.createElement("footer");footer.append(cancel,accept);
    form.append(label,footer);dialog.append(heading,form);document.body.append(dialog);
    let value:string|null=null;form.onsubmit=e=>{e.preventDefault();try{value=objectName ? input.value.trim() : documentName(input.value,stripExtension);
      if(!value)throw new Error("Enter a name.");
      dialog.close();}catch(error){input.setCustomValidity(String(error));input.reportValidity();}};
    input.oninput=()=>input.setCustomValidity("");dialog.onclose=()=>{dialog.remove();resolve(value);};dialog.showModal();input.focus();input.select();
  });
}

export function initStoreBrowser(host:HTMLElement, storage:DocumentStorage, actions:StoreActions, options:{mode:StoreBrowserMode;name?:string;saved?:boolean;folder?:string;choose?:(choice:SaveChoice)=>void}) {
  host.classList.add("store-browser");
  const tabs=document.createElement("div");tabs.className="store-tabs";tabs.role="tablist";tabs.setAttribute("aria-label","Stores");
  const error=document.createElement("p");error.className="home-error";error.role="status";error.hidden=true;
  const content=document.createElement("div");content.className="store-content";content.role="tabpanel";
  const footer=document.createElement("form");footer.className="store-save";
  const filename=document.createElement("input");filename.setAttribute("aria-label","Filename");filename.placeholder="Filename";filename.value=options.name??"Untitled";filename.required=true;
  const preserve=document.createElement("input");preserve.type="checkbox";preserve.checked=true;
  const label=document.createElement("label");label.append(preserve," Preserve original file");label.hidden=!options.saved;
  const save=document.createElement("button");save.type="submit";save.textContent="Save";
  footer.append(filename,label,save);footer.hidden=options.mode!=="save";
  const location=document.createElement("small");location.className="store-location";location.hidden=true;
  host.append(tabs,error,content,footer,location);
  let selected=options.mode==="save"?"local":options.mode==="home"?"recents":"autosave", directory:StorageDirectory|undefined, root:StorageFolder|undefined, folder=options.folder;
  const desktop=import.meta.env.MODE==="desktop";
  let showHidden=false, fileMode=readUiSetting<string>("store-file-mode","3d"), filterValue="", sortValue="name";
  let generation=0, thumbnailGeneration=0, disposed=false, working=false;
  const menu=document.createElement("div");menu.className="store-context-menu";menu.role="menu";menu.popover="auto";host.append(menu);
  let menuTrigger:HTMLElement|undefined;
  const closeMenu=()=>{if(menu.matches(":popover-open"))menu.hidePopover();menuTrigger?.setAttribute("aria-expanded","false");};
  menu.addEventListener("toggle",()=>{if(!menu.matches(":popover-open"))menuTrigger?.setAttribute("aria-expanded","false");});
  menu.onkeydown=e=>{
    const scope=(e.target as HTMLElement).closest('[role="menu"]')!;
    const items=[...scope.querySelectorAll<HTMLButtonElement>(":scope > button:not(:disabled), :scope > .store-menu-group > button:not(:disabled)")];
    const focused=document.activeElement as HTMLButtonElement;
    if(e.key==="ArrowRight"&&focused.getAttribute("aria-haspopup")==="menu"){e.preventDefault();focused.click();return;}
    if(e.key==="ArrowLeft"&&scope!==menu){e.preventDefault();(scope as HTMLElement).hidden=true;const parent=scope.previousElementSibling as HTMLButtonElement;parent.setAttribute("aria-expanded","false");parent.focus({preventScroll:true});return;}
    if(["ArrowDown","ArrowUp","Home","End"].includes(e.key)){
      e.preventDefault();const i=items.indexOf(document.activeElement as HTMLButtonElement);
      items[e.key==="Home"?0:e.key==="End"?items.length-1:(i+(e.key==="ArrowUp"?-1:1)+items.length)%items.length]?.focus({preventScroll:true});
    }else if(e.key==="Escape"){e.preventDefault();e.stopPropagation();closeMenu();menuTrigger?.focus({preventScroll:true});}
  };
  type MenuAction={label:string;run?:()=>Promise<void>|void;checked?:boolean;radio?:boolean;children?:MenuAction[]};
  function showMenu(trigger:HTMLElement,items:MenuAction[],x:number,y:number){
    closeMenu();menuTrigger=trigger;trigger.setAttribute("aria-expanded","true");menu.setAttribute("aria-label","Actions");
    const build=(parent:HTMLElement,items:MenuAction[])=>{
      parent.replaceChildren(...items.map(action=>{
        const b=button(action.label,()=>{});b.role=action.checked===undefined?"menuitem":action.radio?"menuitemradio":"menuitemcheckbox";
        if(action.checked!==undefined){b.setAttribute("aria-checked",String(action.checked));if(action.checked){const check=document.createElement("span");check.className="store-menu-check";check.textContent="✓";check.setAttribute("aria-hidden","true");b.prepend(check);}}
        b.onpointerenter=()=>{for(const child of parent.querySelectorAll<HTMLElement>(":scope > .store-menu-group > .store-submenu")){child.hidden=true;child.previousElementSibling?.setAttribute("aria-expanded","false");}};
        if(action.children){
          const group=document.createElement("div");group.className="store-menu-group";
          const submenu=document.createElement("div");submenu.className="store-submenu";submenu.role="menu";submenu.hidden=true;submenu.setAttribute("aria-label",action.label);
          b.setAttribute("aria-haspopup","menu");b.setAttribute("aria-expanded","false");
          const arrow=document.createElement("span");arrow.className="store-menu-arrow";arrow.style.maskImage=`url("${chevronIcon}")`;arrow.setAttribute("aria-hidden","true");b.append(arrow);
          const show=()=>{submenu.hidden=false;b.setAttribute("aria-expanded","true");submenu.style.left="100%";submenu.style.right="auto";submenu.style.top="0";const rect=submenu.getBoundingClientRect();if(rect.right>innerWidth-4){submenu.style.left="auto";submenu.style.right="100%";}if(rect.bottom>innerHeight-4)submenu.style.top=`${innerHeight-4-rect.bottom}px`;};
          b.onclick=()=>{show();submenu.querySelector<HTMLButtonElement>("button")?.focus({preventScroll:true});};
          const enter=b.onpointerenter;b.onpointerenter=e=>{enter?.call(b,e);show();};
          build(submenu,action.children);group.append(b,submenu);return group;
        }
        b.onclick=()=>{closeMenu();trigger.focus({preventScroll:true});void run(async()=>{await action.run?.();});};return b;
      }));
    };
    build(menu,items);
    menu.showPopover();menu.style.left=`${Math.max(4,Math.min(x,innerWidth-menu.offsetWidth-4))}px`;menu.style.top=`${Math.max(4,Math.min(y,innerHeight-menu.offsetHeight-4))}px`;
    menu.querySelector<HTMLButtonElement>("button")?.focus({preventScroll:true});
  }
  function attachMenu(item:HTMLElement,title:string,items:()=>MenuAction[],dots=true){
    if(!dots&&item.tabIndex<0)item.tabIndex=-1;
    const trigger=button("⋮",()=>{});trigger.className="store-more";trigger.setAttribute("aria-label",title);trigger.setAttribute("aria-haspopup","menu");trigger.setAttribute("aria-expanded","false");
    trigger.onclick=e=>{e.stopPropagation();const r=trigger.getBoundingClientRect();showMenu(trigger,items(),r.left,r.bottom);};
    item.oncontextmenu=e=>{e.preventDefault();e.stopPropagation();showMenu(dots?trigger:item,items(),e.clientX,e.clientY);};
    item.addEventListener("keydown",e=>{if(e.key==="ContextMenu"||e.key==="F10"&&e.shiftKey){e.preventDefault();e.stopPropagation();const r=item.getBoundingClientRect();showMenu(dots?trigger:item,items(),r.left,r.bottom);}});
    if(dots)item.append(trigger);
  }
  function folderMenu(node:StorageFolder):MenuAction[]{return [
    {label:"Rename...",run:async()=>{
      const name=await promptName("Folder name",node.name,false);if(!name)return;
      const renamed=await actions.renameFolder(node.id,name);
      const moved=(id:string)=>id===node.id||["/","\\"].some(separator=>id.startsWith(node.id+separator))?renamed.id+id.slice(node.id.length):id;
      if(folder)folder=moved(folder);
      if(root)root=root.id===node.id?renamed:{...root,id:moved(root.id),parent:root.parent?moved(root.parent):null};
      const previous=[...expanded];expanded.clear();for(const id of previous)expanded.add(moved(id));
      await refresh();
    }},
    {label:"Remove",run:async()=>{await actions.deleteFolder(node.id);await refresh();}},
  ];}
  let thumbnailActive=0;
  let thumbnailQueue:{entry:RecentDocument;open:Element;generation:number}[]=[];
  function loadThumbnails(){
    while(thumbnailActive<2&&thumbnailQueue.length&&!disposed){
      const job=thumbnailQueue.shift()!;thumbnailActive++;
      void storage.thumbnail!(job.entry.id).then(thumbnail=>{
        if(job.generation!==thumbnailGeneration||disposed)return;
        job.entry.thumbnail=thumbnail;
        const preview=job.open.querySelector(".recent-preview");
        if(thumbnail&&preview){let image=preview.querySelector("img");if(!image){image=document.createElement("img");image.alt="";image.width=256;image.height=192;preview.append(image);}image.src=thumbnail;}
        else preview?.replaceChildren();
      }).catch(()=>{/* A failed preview leaves its file available. */}).finally(()=>{thumbnailActive--;loadThumbnails();});
    }
  }
  const expanded=new Set<string>();
  const report=(failure:unknown)=>{error.textContent=failure instanceof Error?failure.message:String(failure);error.hidden=false;};
  async function run(action:()=>Promise<void>){if(working)return;working=true;host.setAttribute("aria-busy","true");error.hidden=true;try{await action();}catch(failure){report(failure);}finally{working=false;host.removeAttribute("aria-busy");}}
  function button(text:string,action:()=>Promise<void>|void){const b=document.createElement("button");b.type="button";b.textContent=text;b.onclick=()=>void run(async()=>{await action();});return b;}
  function renderTabs(){
    const clouds=readUiSetting<Cloud[]>("cloud-stores",[]);
    const stores=[...(options.mode==="save"?[]:options.mode==="home"?[{id:"recents",name:"Recents"},{id:"autosave",name:"Autosave"}]:[{id:"autosave",name:"Autosave"},{id:"recents",name:"Recents"}]),{id:"local",name:"Local"},...clouds];
    tabs.replaceChildren();
    for(const store of stores){
      const wrapper=document.createElement("div");wrapper.className="store-tab";
      const tab=button(store.name,async()=>{selected=store.id;renderTabs();await refresh();});tab.role="tab";tab.setAttribute("aria-selected",String(selected===store.id));tab.tabIndex=selected===store.id?0:-1;
      const dot=document.createElement("span");dot.className="store-dot";dot.style.background=storeColor(store.id);dot.setAttribute("aria-hidden","true");tab.prepend(dot);
      const color=document.createElement("input");color.type="color";color.value=storeColor(store.id);color.setAttribute("aria-label",`${store.name} color`);color.title=`${store.name} color`;color.className="store-color";
      color.onchange=()=>{writeUiSetting("store-colors",{...readUiSetting<Record<string,string>>("store-colors",{}),[store.id]:color.value});window.dispatchEvent(new Event("pamatcad:store-colors"));renderTabs();};
      wrapper.append(tab,color);tabs.append(wrapper);
      if(clouds.some(cloud=>cloud.id===store.id))attachMenu(tab,`${store.name} actions`,()=>[{label:"Remove",run:async()=>{writeUiSetting("cloud-stores",readUiSetting<Cloud[]>("cloud-stores",[]).filter(cloud=>cloud.id!==store.id));if(selected===store.id)selected="local";renderTabs();await refresh();}}],false);
    }
    if(options.mode==="home"){const add=button("Add a cloud store",()=>{error.textContent="Cloud storage is not available yet.";error.hidden=false;});add.className="store-action-button";tabs.append(add);}
  }
  tabs.onkeydown=e=>{if(!["ArrowLeft","ArrowRight","Home","End"].includes(e.key)||!(e.target instanceof Element)||e.target.getAttribute("role")!=="tab")return;e.preventDefault();const buttons=[...tabs.querySelectorAll<HTMLButtonElement>('[role="tab"]')],i=buttons.indexOf(e.target as HTMLButtonElement);const next=e.key==="Home"?0:e.key==="End"?buttons.length-1:(i+(e.key==="ArrowLeft"?-1:1)+buttons.length)%buttons.length;buttons[next].click();tabs.querySelectorAll<HTMLButtonElement>('[role="tab"]')[next]?.focus();};
  function card(entry:RecentDocument){
    const item=document.createElement("article");item.className="recent-document";item.dataset.fileId=entry.id;item.dataset.kind=entry.kind;
    const open=button("",async()=>{if(options.mode==="save"){filename.value=entry.name;filename.focus();}else await actions.open(entry);});open.className="recent-open";open.setAttribute("aria-label",`Open ${entry.name} (${entry.kind==="autosave"?"Autosave":"Saved"})`);
    const supported=!!documentFormat(entry);
    if(!supported){open.disabled=true;open.title="This file type cannot be opened in PamatCAD yet.";}
    if(entry.thumbnail||desktop&&supported||options.mode==="home"){
      const preview=document.createElement("div");preview.className="recent-preview";
      if(entry.thumbnail){const image=document.createElement("img");image.src=entry.thumbnail;image.alt="";image.width=256;image.height=192;preview.append(image);}open.append(preview);
    }
    const heading=document.createElement("span");heading.className="recent-heading";
    const name=document.createElement("strong");name.textContent=entry.name;name.title=entry.name;
    heading.append(name);
    if(entry.size!==undefined){
      const size=document.createElement("span");size.className="recent-size";
      size.textContent=formatSpace(entry.size);
      size.title=entry.size.toLocaleString()+(entry.size===1?" byte":" bytes");
      open.setAttribute("aria-description",size.title);
      heading.append(size);
    }
    const kind=document.createElement("span");kind.className="recent-kind";kind.textContent=supported?(entry.kind==="autosave"?"Autosave":"Saved"):"File";
    const date=document.createElement("time");date.dateTime=new Date(entry.modifiedAt).toISOString();date.textContent=new Date(entry.modifiedAt).toLocaleString();open.append(heading,kind,date);item.append(open);
    if(options.mode!=="save"){
      attachMenu(item,`${entry.name} actions`,()=>[
        {label:"Download",run:()=>storage.download(entry)},
        ...(supported?[{label:"Save as...",run:async()=>{await actions.saveAs(entry);await refresh();}}]:[]),
        ...(selected==="recents"?[{label:"Remove from recents",run:async()=>{await storage.forget(entry.id);await refresh();}}]:[]),
        {label:"Delete",run:async()=>{await actions.delete(entry);await refresh();}},
      ]);
    }
    return item;
  }
  async function showStatus(panel:HTMLElement,id:string,current:number){
    const info:StorageStatus=await storage.status(id).catch(()=>({}));
    if(current!==generation||disposed)return;
    const title=document.createElement("strong");
    title.textContent=desktop?"Local disk":"Browser storage";
    const capacity=document.createElement("div");
    const showCapacity=({total,available}:StorageStatus)=>{
      capacity.textContent=total===undefined||available===undefined?"Space information unavailable":
        desktop?`${formatSpace(total)} total, ${formatSpace(available)} free`:
        `${formatSpace(total)} quota, about ${formatSpace(available)} available`;
    };
    showCapacity(info);
    panel.append(title,capacity);
    if(desktop)return;

    const note=document.createElement("div");
    panel.append(note);
    const enabled=()=>{
      note.className="store-persistent";
      note.textContent="✓ Persistent storage enabled";
    };
    if(info.persistent){enabled();return;}
    note.className="store-warning";
    const message=document.createElement("div");
    note.append(message);
    const request=info.persistent===undefined?undefined:storage.requestPersistence;
    if(!request){
      message.textContent="Your browser may delete local files to free up space. Persistent storage is unavailable. Download important files.";
      return;
    }
    message.textContent="Your browser may delete local files to free up space. Enable persistence to protect existing and future saves.";
    const enable=document.createElement("button");
    enable.type="button";
    enable.textContent="Enable persistent storage";
    enable.onclick=async()=>{
      enable.disabled=true;
      const granted=await request().catch(()=>undefined);
      if(current!==generation||disposed)return;
      if(granted){
        enabled();
        const updated=await storage.status(id).catch(()=>undefined);
        if(updated&&current===generation&&!disposed)showCapacity(updated);
        return;
      }
      message.textContent=(granted===false?"Your browser declined persistent storage. ":"Could not enable persistent storage. ")+
        "Your browser may delete local files to free up space. Download important files.";
      enable.textContent="Try again";
      enable.disabled=false;
    };
    note.append(enable);
  }
  async function tree(parent:HTMLElement,node:StorageFolder,depth=0){
    if(disposed)return;
    const current=generation;
    const row=document.createElement("div");row.className="store-tree-row";row.style.paddingLeft=`${depth*14}px`;
    const toggle=button(expanded.has(node.id)?"▾":"▸",async()=>{if(expanded.has(node.id))expanded.delete(node.id);else expanded.add(node.id);await refresh();});toggle.setAttribute("aria-label",`${expanded.has(node.id)?"Collapse":"Expand"} ${node.name}`);toggle.setAttribute("aria-expanded",String(expanded.has(node.id)));
    const select=button(node.name,async()=>{folder=node.id;expanded.add(node.id);await refresh();});select.classList.toggle("selected",directory?.id===node.id);row.append(toggle,select);if(node.parent)attachMenu(row,`${node.name} folder actions`,()=>folderMenu(node),false);parent.append(row);
    if(expanded.has(node.id)){try{const children=await storage.browse(node.id,{showHidden});if(current!==generation)return;for(const child of children.folders.sort((a,b)=>a.name.localeCompare(b.name)))await tree(parent,child,depth+1);}catch(failure){const note=document.createElement("small");note.textContent=String(failure);parent.append(note);}}
  }
  async function refresh(){
    const current=++generation;
    if(disposed)return;
    closeMenu();thumbnailGeneration++;thumbnailQueue=[];
    const treeScroll=content.querySelector(".store-tree")?.scrollTop??0, fileScroll=content.querySelector(".store-folder-browser")?.scrollTop??0;
    error.hidden=true;save.disabled=selected!=="local";location.hidden=selected!=="local";
    if(selected!=="local"&&selected!=="recents"&&selected!=="autosave"){const p=document.createElement("p");p.textContent="Coming soon";content.replaceChildren(p);return;}
    try{
      if(selected!=="local"){
        const entries=(await storage.list()).filter(e=>selected==="autosave"?e.kind==="autosave":e.kind==="manual");
        if(current!==generation||disposed)return;
        const list=document.createElement("div");
        list.className="recent-documents";
        list.append(...entries.map(card));
        if(!entries.length)list.textContent=selected==="autosave"?"No autosaves yet.":"No recent documents yet.";
        if(selected==="autosave"){
          const toolbar=document.createElement("div");
          toolbar.className="store-toolbar";
          const discard=button("Discard all auto saves",async()=>{
            try { await actions.discardAutosaves(); }
            finally { await refresh(); }
          });
          discard.disabled=!entries.length;
          toolbar.append(discard);
          content.replaceChildren(toolbar,list);
        }else content.replaceChildren(list);
        return;
      }
      directory=undefined;save.disabled=true;
      const next=await storage.browse(folder,{showHidden});if(current!==generation||disposed)return;directory=next;save.disabled=false;folder=next.id;if(!root)root=next;
      const toolbar=document.createElement("div");toolbar.className="store-toolbar";
      const more=button("⋮",()=>{});more.className="store-more store-toolbar-menu";more.setAttribute("aria-label","Local browser actions");more.setAttribute("aria-haspopup","menu");more.setAttribute("aria-expanded","false");
      more.onclick=()=>{const rect=more.getBoundingClientRect();showMenu(more,[
        {label:"New folder",run:async()=>{const name=await promptName("Folder name","",false);if(name){await storage.createFolder(next.id,name);expanded.add(next.id);await refresh();}}},
        ...(options.mode!=="save"?[{label:"New file",run:async()=>{await actions.create(next.id);await refresh();}}]:[]),
        ...(desktop?[
          {label:"Show hidden files and folders",checked:showHidden,run:async()=>{showHidden=!showHidden;await refresh();}},
          {label:"Show...",children:[{label:"3D files",checked:fileMode==="3d",radio:true,run:async()=>{fileMode="3d";writeUiSetting("store-file-mode",fileMode);await refresh();}},{label:"All files",checked:fileMode==="all",radio:true,run:async()=>{fileMode="all";writeUiSetting("store-file-mode",fileMode);await refresh();}}]},
        ]:[]),
      ],rect.left,rect.bottom);};
      const up=button("",async()=>{if(directory?.parent){folder=directory.parent;if(directory.id===root?.id)root=undefined;await refresh();}});up.disabled=!next.parent;up.className="store-up";up.setAttribute("aria-label","Up");up.title="Up";
      const upIcon=document.createElement("span");upIcon.className="store-up-icon";upIcon.style.maskImage=`url("${chevronIcon}")`;upIcon.setAttribute("aria-hidden","true");up.append(upIcon);
      location.textContent=next.id.startsWith("file:")?next.id.slice(5):next.path??next.name;location.title=location.textContent;
      toolbar.append(more,up);
      const filter=document.createElement("textarea");filter.rows=1;filter.className="store-filter";filter.placeholder="Filter files and folders";filter.setAttribute("aria-label","Filter files and folders");filter.value=filterValue;
      filter.onkeydown=e=>{if(e.key==="Enter")e.preventDefault();};
      const sort=document.createElement("select");sort.setAttribute("aria-label","Sort files");
      for(const [value,title] of [["name","Name A–Z"],["name-desc","Name Z–A"],["date","Newest first"],["date-asc","Oldest first"],["size","Largest first"],["size-asc","Smallest first"]]){
        const option=document.createElement("option");option.value=value;option.textContent=title;sort.append(option);
      }
      sort.value=sortValue;toolbar.append(filter,sort);
      const split=document.createElement("div");split.className="store-split";
      const sidebar=document.createElement("div");sidebar.className="store-sidebar";
      const folders=document.createElement("nav");folders.className="store-tree";folders.setAttribute("aria-label","Folders");
      const status=document.createElement("div");status.className="store-status";status.role="status";
      sidebar.append(folders,status);
      const list=document.createElement("div");list.className="store-folder-browser";
      const render=()=>{
        const scroll=list.scrollTop;list.replaceChildren();const query=filter.value.replace(/[\r\n]+/g," ").toLocaleLowerCase();filterValue=filter.value;sortValue=sort.value;
        const folderList=document.createElement("div");folderList.className="store-folders";
        for(const f of next.folders.filter(f=>f.name.toLocaleLowerCase().includes(query)).sort((a,b)=>a.name.localeCompare(b.name))){
          const row=document.createElement("div");row.className="store-folder";
          const open=button(f.name,async()=>{folder=f.id;expanded.add(next.id);await refresh();});
          const icon=document.createElement("span");icon.className="store-folder-icon";icon.style.maskImage=`url("${folderIcon}")`;icon.setAttribute("aria-hidden","true");open.prepend(icon);
          row.append(open);attachMenu(row,`${f.name} folder actions`,()=>folderMenu(f));folderList.append(row);
        }
        const entries=next.files.filter(f=>f.name.toLocaleLowerCase().includes(query)).sort((a,b)=>{
          if(sortValue==="date")return b.modifiedAt-a.modifiedAt;
          if(sortValue==="date-asc")return a.modifiedAt-b.modifiedAt;
          if(sortValue==="name-desc")return b.name.localeCompare(a.name);
          if((sortValue==="size"||sortValue==="size-asc")&&a.size!==b.size){
            if(a.size===undefined)return 1;
            if(b.size===undefined)return -1;
            return sortValue==="size"?b.size-a.size:a.size-b.size;
          }
          return a.name.localeCompare(b.name);
        });
        const models=entries.filter(entry=>documentFormat(entry));
        const cards=document.createElement("div");cards.className="recent-documents store-models";cards.append(...models.map(card));if(models.length)list.append(cards);
        if(folderList.childElementCount)list.append(folderList);
        const others=desktop&&fileMode==="all"?entries.filter(entry=>!documentFormat(entry)):[];
        if(others.length){const files=document.createElement("div");files.className="recent-documents store-other-files";files.append(...others.map(card));list.append(files);}
        if(!models.length&&!others.length&&!folderList.childElementCount)list.textContent="This folder is empty.";
        list.scrollTop=scroll;
        const request=++thumbnailGeneration;thumbnailQueue=[];
        if(desktop&&storage.thumbnail){
          const previews=new Map([...cards.querySelectorAll<HTMLElement>("[data-file-id]")].map(item=>[item.dataset.fileId,item.querySelector(".recent-open")!]));
          thumbnailQueue=models.map(entry=>({entry,open:previews.get(entry.id)!,generation:request}));
          loadThumbnails();
        }
      };
      filter.oninput=render;sort.onchange=render;render();
      split.append(sidebar,toolbar,list);content.replaceChildren(split);list.scrollTop=fileScroll;
      void showStatus(status,next.id,current);
      await tree(folders,root);if(current===generation)folders.scrollTop=treeScroll;
    }catch(failure){if(current===generation){report(failure);if(selected==="local")content.append(button("Back to Local",async()=>{folder=undefined;root=undefined;await refresh();}));}}
  }
  footer.onsubmit=e=>{e.preventDefault();void run(async()=>{if(selected!=="local"||!directory)return;const name=documentName(filename.value);const destination=await storage.destination(directory.id,name);if(destination.exists&&!await confirmAction(`Replace "${name}.pamatcad"?`, "Replace", "Replace document"))return;options.choose?.({destination:destination.id,preserve:!!options.saved&&preserve.checked});});};
  const reset=()=>{showHidden=false;fileMode="3d";filterValue="";sortValue="name";selected=options.mode==="save"?"local":options.mode==="home"?"recents":"autosave";renderTabs();void refresh();};window.addEventListener("pamatcad:reset-ui",reset);
  renderTabs();
  return {refresh,suspend(){generation++;thumbnailGeneration++;thumbnailQueue=[];closeMenu();},dispose(){disposed=true;generation++;thumbnailGeneration++;thumbnailQueue=[];closeMenu();menu.remove();window.removeEventListener("pamatcad:reset-ui",reset);},report};
}

export function storeDialog(storage:DocumentStorage,actions:StoreActions,options:{mode:"open"|"save";name?:string;saved?:boolean;folder?:string}):Promise<SaveChoice|null> {
  return new Promise(resolve=>{
    const dialog=document.createElement("dialog");dialog.className="store-dialog";dialog.setAttribute("aria-label",options.mode==="open"?"Open document":"Save document");
    const heading=document.createElement("h2");heading.textContent=options.mode==="open"?"Open document":"Save document";
    const close=document.createElement("button");close.type="button";close.textContent="Cancel";close.className="store-dialog-close";close.onclick=()=>dialog.close();
    const host=document.createElement("div");dialog.append(heading,close,host);document.body.append(dialog);
    let result:SaveChoice|null=null;
    const browser=initStoreBrowser(host,storage,{...actions,open:async entry=>{await actions.open(entry);dialog.close();}},{...options,choose:choice=>{result=choice;dialog.close();}});
    dialog.onclose=()=>{browser.dispose();dialog.remove();resolve(result);};dialog.showModal();void browser.refresh();
  });
}
