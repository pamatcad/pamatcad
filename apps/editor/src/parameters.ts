import type { Scene, ParameterDraft, ParameterTable, ParameterChanges, FormulaUnit } from "@pamatcad/sdk";
import { parameterAutocomplete } from "./formula-autocomplete";
import "./parameters.css";

export function initParameters(options: {
  current(): Scene | undefined;
  locked(): boolean;
  apply(changes: Omit<ParameterChanges,"sceneId"|"preview">): Promise<ParameterTable>;
  highlight(features: string[]): void;
}) {
  const dialog = document.createElement("dialog");
  dialog.id = "parameters-dialog";
  dialog.setAttribute("aria-labelledby","parameters-title");
  dialog.innerHTML = `<header><h2 id="parameters-title">Parameters</h2>
    <button type="button" data-action="add" aria-label="Add parameter" data-tooltip="Add parameter">Add parameter</button>
    <button type="button" data-action="close" data-tooltip="Close parameters" aria-label="Close parameters">×</button></header>
    <p class="parameter-help">Use names directly in formulas, for example <code>wall_thickness * 2</code>. Names start with a lowercase letter or underscore and contain only lowercase letters, digits and underscores.</p>
    <p class="parameter-lock" hidden>Finish or cancel the open tool before changing parameters.</p>
    <div class="parameter-table-scroll"><table><thead><tr><th>Name</th><th>Unit</th><th>Formula</th><th>Computed value</th><th>Actions</th></tr></thead><tbody></tbody></table></div>
    <p class="parameter-error" role="alert" hidden></p><p class="parameter-status" role="status"></p>
    <section class="parameter-removals" hidden><h3>Replace parameter references</h3><div></div><label><input type="checkbox" /> Replace these references with their current values</label></section>
    <footer><button type="button" data-action="cancel">Cancel</button><button type="button" data-action="apply">Apply</button></footer>`;
  document.body.append(dialog);
  const body = dialog.querySelector("tbody")!;
  const button = (action:string) => dialog.querySelector<HTMLButtonElement>(`[data-action="${action}"]`)!;
  const error = dialog.querySelector<HTMLElement>(".parameter-error")!;
  const status = dialog.querySelector<HTMLElement>(".parameter-status")!;
  const removals = dialog.querySelector<HTMLElement>(".parameter-removals")!;
  const confirm = removals.querySelector<HTMLInputElement>("input")!;
  let scene: Scene | undefined, table: ParameterTable | undefined;
  let drafts: ParameterDraft[] = [], removed: string[] = [], generation = 0, editing = false, valid = false, pending = false, dirty = false;
  let usageSignature = "";
  let previewParameters: ParameterTable["parameters"] = [];
  const units: FormulaUnit[] = ["mm","cm","m","in","ft","deg","rad","scalar"];
  const source = (formula: ParameterDraft["formula"]) => typeof formula === "object" ? formula.expression : String(formula);
  const showError = (message: string) => { error.textContent = message; error.hidden = !message; };
  const value = (p: {computed: {value:number;unit:FormulaUnit}}) => `${Number(p.computed.value.toPrecision(12))}${p.computed.unit === "scalar" ? "" : " " + p.computed.unit}`;
  function controls() {
    button("apply").disabled = !editing || !valid || pending || !dirty || !removals.hidden && !confirm.checked;
    button("add").disabled = !editing || pending;
    for (const field of dialog.querySelectorAll<HTMLInputElement|HTMLTextAreaElement|HTMLSelectElement>('tbody input, tbody textarea, tbody select')) field.disabled = !editing || pending;
    for (const b of dialog.querySelectorAll<HTMLButtonElement>('tbody button[data-remove]')) b.disabled = !editing || pending;
    for (const action of ["cancel","close"]) button(action).disabled = pending;
  }
  function renderRows() {
    body.replaceChildren();
    for (const [index,draft] of drafts.entries()) {
      const row = document.createElement("tr"); row.dataset.parameter = draft.id ?? `new-${index}`;
      const name = document.createElement("input"); name.value = draft.name; name.setAttribute("aria-label",`Parameter ${index+1} name`); name.dataset.tooltip = "Parameter name";
      name.pattern = "[a-z_][a-z0-9_]*"; name.spellcheck = false; name.autocapitalize = "none";
      const unit = document.createElement("select"); unit.setAttribute("aria-label",`Parameter ${index+1} unit`); unit.dataset.tooltip = "Parameter unit";
      for (const u of units) { const option = document.createElement("option"); option.value=u;option.textContent=u === "scalar" ? "unitless" : u;unit.append(option); } unit.value=draft.unit;
      const unitField = document.createElement("span"); unitField.className = "parameter-unit"; unitField.append(unit);
      const formula = document.createElement("textarea"); formula.value=source(draft.formula);formula.spellcheck=false;formula.setAttribute("aria-label",`Parameter ${index+1} formula`);formula.dataset.tooltip="Parameter formula";
      const computed=document.createElement("output");computed.textContent="—";computed.setAttribute("aria-label",`Parameter ${index+1} computed value`);
      const actions=document.createElement("div");actions.className="parameter-row-actions";
      const highlight=document.createElement("button");highlight.type="button";highlight.textContent="Highlight";highlight.dataset.tooltip="Highlight timeline features that use this parameter";highlight.disabled=!draft.id;
      highlight.onclick=async()=>{if(!scene||!draft.id)return;try{const result=await scene.features.related(draft.id);options.highlight(result.features);status.textContent=`${result.features.length} related timeline features highlighted.`;}catch(e){showError(String(e));}};
      const remove=document.createElement("button");remove.type="button";remove.textContent="Remove";remove.dataset.remove="";remove.dataset.tooltip="Remove parameter";
      remove.onclick=()=>{if(draft.id)removed.push(draft.id);drafts.splice(index,1);dirty=true;renderRows();void preview();};
      actions.append(highlight,remove);
      for(const field of [name,unitField,formula,computed,actions]){const cell=document.createElement("td");cell.append(field);row.append(cell);}body.append(row);
      name.oninput=()=>{draft.name=name.value;dirty=true;void preview();};
      unit.onchange=()=>{draft.unit=unit.value as FormulaUnit;dirty=true;void preview();};
      formula.oninput=()=>{draft.formula=formula.value;dirty=true;void preview();};
      parameterAutocomplete(formula, () => drafts.filter(p => p !== draft).map(p => ({ name: p.name, unit: p.unit, computed: previewParameters.find(value => p.id ? value.id === p.id : value.name === p.name)?.computed })));
    }
    controls();
  }
  async function preview() {
    if(!scene||!table)return;
    const run=++generation;valid=false;controls();
    for(const output of body.querySelectorAll("output"))output.textContent="…";
    try {
      const result=await scene.parameters.preview({expectedRevision:table.revision,parameters:drafts.map(d=>({...d})),remove:[...removed]});
      if(run!==generation||!dialog.open)return;
      previewParameters=result.parameters;
      showError("");valid=true;
      for(const [index,draft] of drafts.entries()){
        const p=result.parameters.find(p=>draft.id ? p.id===draft.id : p.name===draft.name.trim());
        const output=body.rows[index]?.querySelector("output");if(output)output.textContent=p?value(p):"—";
      }
      const used=result.removals.filter(r=>r.parameters.length||r.branches.length||r.workingSketch);
      const signature=JSON.stringify(used);if(signature!==usageSignature){usageSignature=signature;confirm.checked=false;}
      removals.hidden=!used.length;
      const list=removals.querySelector("div")!;list.replaceChildren();
      const branches=used.length?(await scene.timeline.status()).branches:[];
      if(run!==generation||!dialog.open)return;
      for(const use of used){
        const item=document.createElement("p");
        item.textContent=`${use.name} → ${value(use)}. ${use.parameters.length?"Parameters: "+use.parameters.join(", ")+". ":""}${use.branches.map(b=>`${branches.find(n=>n.id===b.branch)?.name??b.branch}: ${b.features.join(", ")}`).join("; ")}${use.workingSketch?`. Working sketch: ${use.workingSketch}`:""}`;
        list.append(item);
      }
    }catch(e){if(run===generation){showError(e instanceof Error?e.message:String(e));valid=false;for(const output of body.querySelectorAll("output"))output.textContent="—";}}
    finally{if(run===generation)controls();}
  }
  confirm.onchange=controls;
  button("add").onclick=()=>{let n=1;while(drafts.some(d=>d.name===`parameter${n}`))n++;drafts.push({id:null,name:`parameter${n}`,unit:scene?.units.length??"mm",formula:"0"});dirty=true;renderRows();void preview();body.rows[body.rows.length-1]?.querySelector("input")?.focus();};
  const close=()=>{if(!pending)dialog.close();};
  button("cancel").onclick=close;button("close").onclick=close;
  dialog.addEventListener("cancel",event=>{if(pending)event.preventDefault();});
  dialog.onclose=()=>{generation++;};
  dialog.addEventListener("keydown",event=>event.stopPropagation());
  button("apply").onclick=async()=>{
    if(!table||!editing||!valid||pending)return;
    pending=true;controls();generation++;
    try{await options.apply({expectedRevision:table.revision,parameters:drafts.map(d=>({...d})),remove:[...removed],replaceUsed:!removals.hidden&&confirm.checked});dialog.close();}
    catch(e){showError(e instanceof Error?e.message:String(e));}
    finally{pending=false;controls();}
  };
  return {async show(){
    scene=options.current();if(!scene)return;
    const run=++generation;editing=!options.locked();pending=true;table=undefined;valid=false;dirty=false;removed=[];drafts=[];previewParameters=[];usageSignature="";confirm.checked=false;removals.hidden=true;status.textContent="";showError("");body.replaceChildren();
    dialog.querySelector<HTMLElement>(".parameter-lock")!.hidden=editing;
    dialog.showModal();controls();
    try{const loaded=await scene.parameters.list();if(run!==generation||!dialog.open)return;table=loaded;pending=false;drafts=loaded.parameters.map(p=>({id:p.id,name:p.name,unit:p.unit,formula:p.formula}));renderRows();await preview();}
    catch(e){pending=false;showError(String(e));controls();}
  }};
}
