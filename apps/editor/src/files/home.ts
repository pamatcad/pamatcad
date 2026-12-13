import type { DocumentStorage } from "./storage";
import { initStoreBrowser, type StoreActions } from "./store-browser";
import "./home.css";

export function initHome(storage:DocumentStorage,actions:StoreActions & {upload():void;openDialog():void;close():void}) {
  const panel=document.createElement("section");panel.id="document-home-panel";panel.hidden=true;panel.setAttribute("aria-label","Home");
  panel.innerHTML = `
    <div class="home-heading">
      <h1>Documents</h1>
      <div class="home-actions">
        <button type="button" data-home="open"></button>
        <button type="button" data-home="new">New document</button>
      </div>
    </div>
    <div class="home-store"></div>
    <button type="button" data-home="close">Back to editor</button>`;
  document.getElementById("viewport")!.append(panel);
  panel.querySelector<HTMLButtonElement>('[data-home="new"]')!.onclick=()=>void actions.create();
  const open=panel.querySelector<HTMLButtonElement>('[data-home="open"]')!;open.textContent=import.meta.env.MODE==="desktop"?"Open...":"Upload...";open.onclick=import.meta.env.MODE==="desktop"?actions.openDialog:actions.upload;
  panel.querySelector<HTMLButtonElement>('[data-home="close"]')!.onclick=actions.close;
  const browser=initStoreBrowser(panel.querySelector<HTMLElement>(".home-store")!,storage,actions,{mode:"home"});
  panel.querySelector(".store-tabs")!.after(panel.querySelector('[data-home="close"]')!);
  return {
    get visible(){return !panel.hidden;},
    async show(){panel.hidden=false;document.getElementById("document-home")!.setAttribute("aria-pressed","true");await browser.refresh();},
    hide(){browser.suspend();panel.hidden=true;document.getElementById("document-home")!.setAttribute("aria-pressed","false");},
    refresh:browser.refresh,
  };
}
