import type { Body, Core, Currency, MaterialChange, MaterialCollection, MaterialLibrary, MaterialSection, PhysicalProperties, PhysicalQuery, Scene, SolidMaterial } from "@pamatcad/sdk";
import { currencies } from "./settings";
import { materialPreview } from "./solid-shading";
import { readUiSetting, writeUiSetting } from "./ui-settings";
import "./materials.css";

const sliders = [
  ["metalness","Metalness"], ["roughness","Roughness"], ["anisotropy","Brushing"],
  ["clearcoat","Clearcoat"], ["transmission","Transmission"], ["ior","Refraction index"],
] as const;

function swatch(material: SolidMaterial) {
  const sample=document.createElement("span");
  sample.className="material-chip";
  sample.style.backgroundColor=material.appearance.color;
  sample.classList.toggle("metal",material.appearance.metalness>0.5);
  return sample;
}

function manageMaterials(api: Core["materials"], library: MaterialLibrary, assigned: SolidMaterial, currency: Currency,
  apply: (material:SolidMaterial)=>Promise<void>) {
  const {system}=library;
  let {user, revision}=library;
  const changes: MaterialChange[]=[];
  // A file can contain a snapshot that differs from today's local copy.
  let selected:SolidMaterial|undefined;
  let group:MaterialCollection=system[0];
  let section:MaterialSection|undefined;
  for(const g of [...system,...user]) for(const part of g.sections) {
    const current=part.materials.find(m=>m.id===assigned.id && JSON.stringify(m)===JSON.stringify(assigned));
    if(current) {group=g; selected=current;}
  }
  if(!selected) {
    selected=assigned;
    group={name:"In this document",sections:[{name:"Assigned material",materials:[assigned]}]};
    system.unshift(group);
  }
  function materials(g: MaterialCollection, part?:MaterialSection) {
    return part ? part.materials : g.sections.flatMap(s=>s.materials);
  }
  const dialog=document.createElement("dialog");
  dialog.className="material-manager";
  dialog.setAttribute("aria-label","Materials");
  dialog.innerHTML=`
    <header><h2>Materials</h2><input type="search" aria-label="Search materials" placeholder="Search materials" autofocus></header>
    <div class="material-columns">
      <section><h3>Collections</h3><div class="collections"></div>
        <div class="library-tools"><button class="add-collection">+ Collection</button>
        <button class="add-section">+ Section</button>
        <button class="rename-collection">Rename</button><button class="delete-collection">Delete</button></div>
      </section>
      <section><h3>Materials</h3><div class="material-list"></div>
        <div class="library-tools">
          <button class="copy-material">Copy to collection…</button>
          <button class="delete-material">Delete material</button>
        </div>
      </section>
      <section class="material-detail">
        <canvas aria-label="Material preview" title="Drag to rotate the sample and lighting"></canvas>
        <div class="material-lock"></div>
        <fieldset>
          <label>Name <input name="name" required maxlength="100"></label>
          <label>Density (kg/m³) <input name="density" type="number" step="any" min="0.000001" required></label>
          <label>Cost per kg <span class="material-price"><input name="price" type="number" step="any" min="0" placeholder="Unset"><select name="currency" aria-label="Currency"></select></span></label>
          <h3>Appearance</h3>
          <label>Color <input name="color" type="color"></label>
          ${sliders.map(([key,title])=>`<label>${title}<span><input type="range" name="${key}" min="${key==="ior"?1:0}" max="${key==="ior"?2.333:1}" step="0.001"><output></output></span></label>`).join("")}
        </fieldset>
      </section>
    </div>
    <footer><span role="alert"></span><button class="cancel">Cancel</button><button class="save">Save library</button><button class="apply">Apply</button></footer>`;
  const get=<T extends HTMLElement=HTMLElement>(selector:string)=>dialog.querySelector<T>(selector)!;
  const btn=(name:string)=>get<HTMLButtonElement>("."+name);
  const input=(name:string)=>get<HTMLInputElement>(`[name="${name}"]`);
  const search=get<HTMLInputElement>('[type="search"]');
  const unit=get<HTMLSelectElement>("select");
  for(const code of currencies) unit.add(new Option(code,code));
  const error=get('[role="alert"]');
  const collections=get(".collections"), list=get(".material-list");
  const collapsed=new Set(readUiSetting<string[]>("materials.collapsed",["System collections/Plastics","System collections/Glass"]));
  const searchCollapsed=new Set<string>();
  document.body.append(dialog);
  dialog.showModal();
  const preview=materialPreview(get<HTMLCanvasElement>("canvas"));
  dialog.onclose=()=>{preview.dispose(); dialog.remove();};
  const editable=()=>user.includes(group);
  function validFields() {
    return !editable() || !selected || [input("name"),input("density"),input("price")].every(field=>field.reportValidity());
  }
  function show() {
    const m=selected;
    const locked=!editable();
    btn("apply").disabled=!m;
    btn("save").disabled=!changes.length;
    btn("add-section").hidden=locked;
    for(const action of ["rename","delete"]) {
      btn(action+"-collection").title=(action==="rename"?"Rename ":"Delete ")+(section?"section":"collection");
    }
    btn("delete-material").hidden=locked || !m;
    btn("rename-collection").hidden=btn("delete-collection").hidden=locked;
    btn("copy-material").disabled=!m;
    get("fieldset").hidden=get("canvas").hidden=!m;
    get<HTMLFieldSetElement>("fieldset").disabled=locked;
    get(".material-lock").textContent=!m ? "Copy a material here from another collection." :
      locked ? "Read-only · Copy to customize. Prices are estimates." : "Drag the preview to rotate. Prices are per kilogram.";
    if(!m) return;
    input("name").value=m.name;
    input("density").value=String(m.density);
    input("price").value=m.costPerKg===null?"":String(m.costPerKg);
    unit.value=m.currency;
    input("color").value=m.appearance.color;
    for(const [key] of sliders) {
      input(key).value=String(m.appearance[key]);
      input(key).nextElementSibling!.textContent=input(key).value;
    }
    preview.show(m.appearance);
  }
  function renderLists() {
    const searching=!!search.value.trim();
    const terms=search.value.toLowerCase().trim().split(/\s+/);
    const state=searching ? searchCollapsed : collapsed;
    collections.replaceChildren();
    list.replaceChildren();
    function expander(key:string, label:string, header=false) {
      const button=document.createElement("button");
      button.className=header?"collection-group":"collection-toggle";
      if(header) button.textContent=label;
      else button.setAttribute("aria-label",(state.has(key)?"Expand ":"Collapse ")+label);
      button.dataset.key=key;
      button.setAttribute("aria-expanded",String(!state.has(key)));
      button.onclick=()=>{
        if(state.has(key)) state.delete(key);
        else state.add(key);
        if(!searching) writeUiSetting("materials.collapsed",[...collapsed]);
        renderLists();
        collections.querySelector<HTMLButtonElement>('[data-key="'+CSS.escape(key)+'"]')?.focus();
      };
      return button;
    }
    for(const [label,items] of [["System collections",system],["My collections",user]] as const) {
      collections.append(expander(label,label,true));
      for(const g of items) {
        const key=label+"/"+g.name;
        const sections=g.sections.map(part=>({
          part, results:part.materials.filter(m=>terms.every(t=>(g.name+" "+part.name+" "+m.name).toLowerCase().includes(t)))
        }));
        if(searching && !sections.some(s=>s.results.length)) continue;
        function select(part?:MaterialSection) {
          if(!validFields()) return;
          search.value="";
          group=g; section=part;
          selected=materials(g,part)[0];
          collapsed.delete(key);
          collapsed.delete(label);
          writeUiSetting("materials.collapsed",[...collapsed]);
          render();
        }
        if(!state.has(label)) {
          const row=document.createElement("div");
          row.className="collection-row";
          const button=document.createElement("button");
          button.className="collection-name";
          button.textContent=g.name;
          button.setAttribute("aria-pressed",String(g===group && !section));
          button.onclick=()=>select();
          const toggle=expander(key,g.name);
          toggle.disabled=!g.sections.length;
          row.append(toggle,button);
          collections.append(row);
        }
        for(const {part,results} of sections) {
          if(searching && !results.length) continue;
          if(!state.has(label) && !state.has(key)) {
            const child=document.createElement("button");
            child.className="section-name";
            child.textContent=part.name;
            child.setAttribute("aria-pressed",String(part===section));
            child.onclick=()=>select(part);
            collections.append(child);
          }
          if(!searching && (g!==group || (section && section!==part))) continue;
          if(!results.length) continue;
          const heading=document.createElement("h4");
          heading.textContent=searching?g.name+" / "+part.name:part.name;
          list.append(heading);
          for(const m of results) {
            const entry=document.createElement("button");
            entry.append(swatch(m),m.name);
            entry.title=g.name+" · "+part.name+" · "+m.name;
            entry.setAttribute("aria-pressed",String(m===selected));
            entry.onclick=()=>{
              if(!validFields()) return;
              group=g; selected=m;
              if(searching) section=part;
              render();
            };
            list.append(entry);
          }
        }
      }
    }
    if(!list.children.length) list.textContent=searching?"No matches":section?"Empty section":"Empty collection";
  }
  function render() {
    renderLists(); show();
    for(const panel of [collections,list]) panel.querySelector('[aria-pressed="true"]')?.scrollIntoView({block:"nearest"});
  }
  search.oninput=()=>{searchCollapsed.clear(); renderLists();};
  get("fieldset").oninput=()=>{
    if(!editable() || !selected) return;
    btn("save").disabled=false;
    error.textContent="";
    const m=selected;
    m.name=input("name").value;
    m.density=input("density").valueAsNumber;
    m.costPerKg=input("price").value==="" ? null : input("price").valueAsNumber;
    m.currency=unit.value as Currency;
    m.appearance.color=input("color").value;
    for(const [key] of sliders) {
      m.appearance[key]=input(key).valueAsNumber;
      input(key).nextElementSibling!.textContent=input(key).value;
    }
    // Keep a single update for a continuous edit, including slider drags.
    const last=changes.at(-1);
    if(last?.type!=="updateMaterial" || last.material!==m) changes.push({type:"updateMaterial",material:m});
    preview.show(m.appearance);
    renderLists();
  };
  function editCollection(action:"add"|"section"|"rename"|"copy"|"delete"|"remove") {
    if(!validFields()) return;
    const modal=document.createElement("dialog");
    modal.className="material-action";
    const title=document.createElement("h2");
    const scope=section?"section":"collection";
    title.textContent={add:"New collection",section:"New section",rename:"Rename "+scope,copy:"Copy material",
      delete:"Delete "+scope+"?",remove:"Delete material?"}[action];
    modal.setAttribute("aria-label",title.textContent);
    const form=document.createElement("form");
    function field(label:string) {
      const input=document.createElement("input");
      input.placeholder=label; input.setAttribute("aria-label",label); input.maxLength=80;
      return input;
    }
    const name=field(action==="section" || (action==="rename" && section)?"Section name":"Collection name");
    const sectionName=field("Section name");
    const destination=document.createElement("select"), target=document.createElement("select");
    destination.setAttribute("aria-label","Destination collection");
    target.setAttribute("aria-label","Destination section");
    if(action==="copy") {
      for(const [i,g] of user.entries()) destination.add(new Option(g.name,String(i)));
      destination.add(new Option("+ New collection","new"));
      if(editable()) destination.value=String(user.indexOf(group));
      const syncTarget=()=>{
        sectionName.hidden=target.value!=="new";
        sectionName.value=destination.value==="new"?"General":"";
      };
      const syncDestination=()=>{
        const g=user[Number(destination.value)];
        name.hidden=!!g;
        target.hidden=!g;
        target.replaceChildren();
        for(const [i,s] of (g?.sections??[]).entries()) target.add(new Option(s.name,String(i)));
        target.add(new Option("+ New section","new"));
        if(g===group && section) target.value=String(g.sections.indexOf(section));
        syncTarget();
      };
      destination.onchange=syncDestination;
      target.onchange=syncTarget;
      syncDestination();
      for (const control of [destination,name,target,sectionName]) {
        const label=document.createElement("label");
        label.append(control.getAttribute("aria-label")!,control);
        form.append(label);
      }
    } else if(action==="delete" || action==="remove") {
      const note=document.createElement("small");
      note.textContent="Saved documents keep their material appearance and properties.";
      form.append(action==="delete"?"Delete "+(section??group).name+" and all its materials?":"Remove "+selected!.name+" from "+group.name+"?",note);
    } else {
      if(action==="rename") name.value=(section??group).name;
      form.append(name);
    }
    const problem=document.createElement("div");
    problem.setAttribute("role","alert");
    const actions=document.createElement("footer");
    const cancel=document.createElement("button"), ok=document.createElement("button");
    cancel.type="button"; cancel.textContent="Cancel"; cancel.onclick=()=>modal.close();
    ok.textContent={add:"Create",section:"Create",rename:"Rename",copy:"Copy",delete:"Delete",remove:"Delete"}[action];
    if(action==="delete" || action==="remove") {
      ok.className="destructive";
      cancel.autofocus=true;
    }
    actions.append(cancel,ok); form.append(problem,actions); modal.append(title,form);
    form.onsubmit=async e=>{
      e.preventDefault();
      const label=name.value.trim();
      let collection=group.name, part=section?.name;
      const batch:MaterialChange[]=[];
      if(action==="add") {
        collection=label; part=undefined;
        batch.push({type:"createCollection",name:label},{type:"createSection",collection,name:"General"});
      } else if(action==="section") {
        part=label;
        batch.push({type:"createSection",collection,name:label});
      } else if(action==="rename") {
        if(section) {
          batch.push({type:"renameSection",collection,section:section.name,name:label});
          part=label;
        } else {
          batch.push({type:"renameCollection",collection,name:label});
          collection=label;
        }
      } else if(action==="delete") {
        if(section) batch.push({type:"deleteSection",collection,section:section.name});
        else batch.push({type:"deleteCollection",collection});
        part=undefined;
      } else if(action==="remove") {
        batch.push({type:"deleteMaterial",id:selected!.id});
      } else {
        const g=user[Number(destination.value)];
        collection=g?.name??label;
        part=g?.sections[Number(target.value)]?.name??sectionName.value.trim();
        if(!g) batch.push({type:"createCollection",name:collection});
        if(target.value==="new") batch.push({type:"createSection",collection,name:part});
        batch.push({type:"copyMaterial",collection,section:part,source:selected!,currency});
      }
      ok.disabled=true;
      try {
        const next=await api.edit([...changes,...batch],{preview:true,revision});
        if(!modal.open || !dialog.open) return;
        changes.push(...batch);
        user=next.user;
        group=user.find(g=>g.name===collection)??user[0]??system[0];
        section=group.sections.find(s=>s.name===part);
        const items=materials(group,section);
        selected=action==="copy"?items.at(-1):items.find(m=>m.id===selected?.id)??items[0];
        collapsed.delete("My collections");
        collapsed.delete("My collections/"+group.name);
        writeUiSetting("materials.collapsed",[...collapsed]);
        search.value=""; error.textContent=""; modal.close(); render();
        if(action==="copy") input("name").select();
      } catch(e) {problem.textContent=String(e); ok.disabled=false;}
    };
    document.body.append(modal); modal.onclose=()=>modal.remove(); modal.showModal();
    if(form.contains(name) && !name.hidden) name.select();
  }
  btn("add-section").onclick=()=>editCollection("section");
  btn("add-collection").onclick=()=>editCollection("add");
  btn("rename-collection").onclick=()=>editCollection("rename");
  btn("delete-collection").onclick=()=>editCollection("delete");
  btn("copy-material").onclick=()=>editCollection("copy");
  btn("delete-material").onclick=()=>editCollection("remove");
  btn("cancel").onclick=()=>dialog.close();
  async function save(assign:boolean) {
    if(!validFields()) return;
    dialog.inert=true;
    dialog.oncancel=e=>e.preventDefault();
    btn("apply").disabled=btn("save").disabled=true;
    try {
      if(changes.length) {
        const saved=await api.edit(changes,{revision});
        revision=saved.revision;
        changes.length=0;
      }
      if(assign && selected) await apply(selected);
      dialog.close();
    } catch(e) { error.textContent=String(e); show(); }
    finally {dialog.inert=false; dialog.oncancel=null;}
  }
  btn("save").onclick=()=>void save(false);
  btn("apply").onclick=()=>void save(true);
  render();

}

export async function showProperties(core:Core, scene:Scene, body:Body, label:string, placement:PhysicalQuery["placement"],
  marker:(p?:[number,number,number])=>void, refresh:()=>Promise<void>) {
  const stats=await body.physicalProperties(placement);
  const dialog=document.createElement("dialog");
  dialog.className="solid-properties";
  dialog.setAttribute("aria-label","Properties");
  dialog.innerHTML=`<header><h2></h2></header><section><h3>Material</h3><button class="choose-material" aria-label="Material"></button>
    <div class="property-values"></div><p role="alert"></p></section><footer><button>Close</button></footer>`;
  dialog.querySelector("h2")!.textContent=label+" · Properties";
  const values=dialog.querySelector(".property-values")!;
  const choose=dialog.querySelector<HTMLButtonElement>(".choose-material")!;
  const length=scene.units.length, weight=scene.units.weight;
  const factor={mm:1,cm:10,m:1000,in:25.4,ft:304.8}[length];
  function render(p:PhysicalProperties) {
    const format=(value:number)=>value!==0 && Math.abs(value)<0.0001 ? value.toPrecision(4) :
      value.toLocaleString(undefined,{maximumFractionDigits:4});
    choose.replaceChildren(swatch(p.material),p.material.name);
    values.replaceChildren();
    function heading(text:string) {
      const title=document.createElement("h3"); title.textContent=text; values.append(title);
    }
    function row(name:string,value:string) {
      const line=document.createElement("div"), out=document.createElement("span");
      out.textContent=value; line.append(name,out); values.append(line);
    }
    function xyz(v:number[]) {v.forEach((value,i)=>row("XYZ"[i],format(Math.abs(value)<1e-10 ? 0 : value/factor)+" "+length));}
    heading("Dimensions"); xyz(p.dimensionsMm);
    heading("Physical properties");
    row("Volume",format(p.volumeMm3/factor**3)+" "+length+"³");
    row("Surface area",format(p.areaMm2/factor**2)+" "+length+"²");
    row("Density",format(p.material.density)+" kg/m³");
    row("Weight",format(p.massKg*({g:1000,kg:1,lb:1/0.45359237}[weight]))+" "+weight);
    heading("Center of mass"); xyz(p.centerOfMassMm);
    heading("Material cost");
    const money=new Intl.NumberFormat(undefined,{style:"currency",currency:p.material.currency,currencyDisplay:"code",maximumFractionDigits:4});
    row("Price per kg",p.material.costPerKg===null?"Unset":money.format(p.material.costPerKg));
    row("Estimated cost",p.cost===null?"—":money.format(p.cost));
    stats.material=p.material;
  }
  choose.onclick=async()=>{
    choose.disabled=true;
    try {
      const library=await core.materials.collections();
      if(dialog.open) manageMaterials(core.materials,library,stats.material,scene.units.currency??"EUR",async material=>{
        await body.setMaterial(material);
        await refresh();
        render(await body.physicalProperties(placement));
      });
    } catch(e) {dialog.querySelector("p")!.textContent=String(e);}
    finally {choose.disabled=false;}
  };
  dialog.querySelector<HTMLButtonElement>("footer button")!.onclick=()=>dialog.close();
  dialog.onclose=()=>{marker(); dialog.remove();};
  render(stats);
  document.body.append(dialog); marker(stats.centerOfMassMm); dialog.showModal();
}
