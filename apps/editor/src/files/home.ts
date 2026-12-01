import type { DocumentStorage, RecentDocument } from "./storage";
import "./home.css";

export function initHome(storage:DocumentStorage,actions:{open(entry:RecentDocument):Promise<void>;remove(entry:RecentDocument):Promise<void>;create():void;upload():void;close():void}) {
  const panel=document.createElement("section");panel.id="document-home-panel";panel.hidden=true;panel.setAttribute("aria-label","Recent documents");
  panel.innerHTML='<div class="home-heading"><div><h1>Recent documents</h1><p>Continue a saved document or recover your latest work.</p></div><div class="home-actions"><button type="button" data-home="new">New scene</button><button type="button" data-home="open">Open…</button><button type="button" data-home="close" aria-label="Back to editor">Back to editor</button></div></div><p class="home-error" role="status" hidden></p><div class="recent-documents"></div>';
  document.getElementById("viewport")!.append(panel);
  panel.querySelector<HTMLButtonElement>('[data-home="new"]')!.onclick=actions.create;
  panel.querySelector<HTMLButtonElement>('[data-home="open"]')!.onclick=actions.upload;
  panel.querySelector<HTMLButtonElement>('[data-home="close"]')!.onclick=actions.close;
  const list=panel.querySelector<HTMLElement>(".recent-documents")!,error=panel.querySelector<HTMLElement>(".home-error")!;
  const report=(failure:unknown)=>{error.textContent=String(failure);error.hidden=false;};
  let generation=0;
  async function refresh() {
    const current=++generation;error.hidden=true;
    try {
      const entries=await storage.list();if(current!==generation)return;
      list.replaceChildren();
      if(!entries.length){const empty=document.createElement("p");empty.className="recent-empty";empty.textContent="No recent documents yet.";list.append(empty);}
      for(const entry of entries){
        const item=document.createElement("article");item.className="recent-document";item.dataset.fileId=entry.id;item.dataset.kind=entry.kind;
        const open=document.createElement("button");open.type="button";open.className="recent-open";open.setAttribute("aria-label",`Open ${entry.name} (${entry.kind==="autosave"?"Autosave":"Saved"})`);
        const image=document.createElement("img");image.alt="";image.src=entry.thumbnail;image.width=256;image.height=192;
        const name=document.createElement("strong");name.textContent=entry.name;
        const kind=document.createElement("span");kind.className="recent-kind";kind.textContent=entry.kind==="autosave"?"Autosave":"Saved";
        const date=document.createElement("time");date.dateTime=new Date(entry.modifiedAt).toISOString();date.textContent="Modified "+new Date(entry.modifiedAt).toLocaleString();
        open.append(image,name,kind,date);
        open.onclick=async()=>{open.disabled=true;try{await actions.open(entry);}catch(failure){report(failure);}finally{open.disabled=false;}};
        const remove=document.createElement("button");remove.type="button";remove.className="recent-remove";remove.textContent=entry.kind==="autosave"?"Remove":"Remove from recents";
        remove.onclick=async()=>{remove.disabled=true;try{await actions.remove(entry);await refresh();}catch(failure){report(failure);remove.disabled=false;}};
        item.append(open,remove);list.append(item);
      }
    }catch(failure){report(failure);}
  }
  return {
    get visible(){return !panel.hidden;},
    async show(){panel.hidden=false;document.getElementById("document-home")!.setAttribute("aria-pressed","true");await refresh();},
    hide(){panel.hidden=true;document.getElementById("document-home")!.setAttribute("aria-pressed","false");},
    refresh,
  };
}
