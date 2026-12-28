import { Vector3 } from "three";
import { FormulaInput } from "../formula-input";
import { GeometrySelector, bodyLabel } from "../geometry-selector";
import { edgeDimension, edgeField } from "./edge-handles";
import type { ToolHandle } from "../tool-handles";
import type { AngleUnit, PlaneFrame, Formula, LengthUnit, SheetEdge, BodyProxy, BodyRef, Core, FlatPattern, Scene, SheetDirection, SheetRelief, SheetRule, SketchProxy } from "@pamatcad/sdk";
import { readUiSetting, writeUiSetting } from "../ui-settings";
import { downloadFile } from "../files/browser-file";
import { selectionOwner, type SelectionItem } from "../selection";

function drawPattern(panel: HTMLElement, flat: FlatPattern) {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  const x = flat.contours.flat().map(p => p[0]);
  const y = flat.contours.flat().map(p => p[1]);
  for (const [cx, cy, r] of flat.circles) {
    x.push(cx - r);
    y.push(cy + r);
  }
  const pad = Math.max(flat.width, flat.height) * 0.05;
  svg.setAttribute("viewBox", [x.reduce((a,b)=>Math.min(a,b),Infinity)-pad,
    -y.reduce((a,b)=>Math.max(a,b),-Infinity)-pad, flat.width+pad*2,flat.height+pad*2].join(" "));
  const outline = document.createElementNS(ns,"path");
  const point = ([u,v]:number[]) => u + " " + -v!;
  const contours = flat.contours.map(loop => "M"+loop.map(point).join("L")+"Z");
  for (const [cx,cy,r] of flat.circles) contours.push(`M${cx-r} ${-cy}a${r} ${r} 0 1 0 ${2*r} 0a${r} ${r} 0 1 0 ${-2*r} 0Z`);
  outline.setAttribute("d",contours.join(" "));
  outline.setAttribute("fill-rule","evenodd");
  svg.append(outline);
  for (const bend of flat.bends) {
    const path = document.createElementNS(ns,"path");
    path.setAttribute("d","M"+point(bend.start)+"L"+point(bend.end));
    path.setAttribute("class",bend.angle>0?"up":"down");
    svg.append(path);
  }
  panel.append(svg);
  const description = document.createElement("p");
  description.textContent = `${+flat.width.toFixed(4)} × ${+flat.height.toFixed(4)} mm, thickness ${flat.thickness} mm`;
  panel.append(description);
  for (const b of flat.bends) {
    const row=document.createElement("div");
    row.textContent=`${b.angle>0?"Up":"Down"} ${Math.abs(b.angle).toFixed(2)}°, R ${b.radius} mm, allowance ${b.allowance.toFixed(4)} mm`;
    panel.append(row);
  }
}

export async function sheetTool(core:Core,scene:Scene,kind:string,title:string,selection:SelectionItem[],
  sketches:Map<string,SketchProxy>,bodies:string[],proxies:Map<string,BodyProxy>,showPreview:(solids?:BodyProxy[],removed?:string[])=>void,root:HTMLElement,
  displayEdges:(items:SelectionItem[], handles:ToolHandle[])=>void,
  setPanel:(pick?: (item:SelectionItem, additive:boolean)=>void)=>void,edit?:string) {
  const formula=(value:unknown,fallback="")=>value==null?fallback:typeof value==="object" && "expression" in value?String(value.expression):String(value);
  const api=core.sheetMetal;
  const content = document.createElement("template");
  content.innerHTML = `<h2 class="extrude-heading" tabindex="0"></h2>
    <form class="tool-fields extrude-fields sheet-tool">
      <section class="extrude-section"></section>
    </form>
    <div class="actions"><p class="field-error" role="alert"></p>
      <button id="cancel" type="button">Cancel</button>
      <button id="apply" type="button">Apply</button>
    </div>`;
  const fields = content.content;
  fields.querySelector("h2")!.textContent = title;
  const panel = fields.querySelector("section")!;
  const form = fields.querySelector("form")!;
  const apply = fields.querySelector<HTMLButtonElement>("#apply")!;
  const cancel = fields.querySelector<HTMLButtonElement>("#cancel")!;
  const error = fields.querySelector<HTMLElement>("[role=alert]")!;
  let pick: ((item:SelectionItem, additive:boolean)=>void) | undefined;
  let open = false;
  let refreshEdges: ((handle?:PlaneFrame) => boolean) | undefined;
  function dimension(label:string, type:"length"|"angle", initial:Formula<LengthUnit | AngleUnit>) {
    const prefix = kind==="bend" ? "bend" : "flange";
    const input = row(label,document.createElement("textarea"));
    input.rows = 1;
    input.id = prefix + "-" + type;
    error.id = prefix + "-error";
    const field = new FormulaInput(input,type,scene,() => update(),{error});
    const canvas = edgeField(prefix + "-canvas-" + type, label, field, () => {});
    field.load(initial);
    return canvas;
  }
  function choose(select:HTMLSelectElement, index:number, additive=false) {
    const option = select.options[index];
    if (!option) return;
    if (select.multiple && additive) option.selected = !option.selected;
    else select.selectedIndex = index;
    update();
  }
  function row<T extends HTMLElement>(name:string, control:T) {
    const label=document.createElement("label");
    control.setAttribute("aria-label",name);
    label.className = "extrude-row";
    const caption = document.createElement("span");
    caption.textContent = name;
    label.append(caption,control);
    (name==="Sheet"?panel:inputs).append(label);
    return control;
  }
  function field(name:string,value:string){
    const input=row(name,document.createElement("input"));
    input.value=value;
    return input;
  }
  function check(name:string,value=false){
    const input=row(name,document.createElement("input"));
    input.type="checkbox";
    input.checked=value;
    return input;
  }
  function options(name:string,labels:string[],selected=0){
    const select=row(name,document.createElement("select"));
    labels.forEach((text,i)=>select.add(new Option(text,String(i))));
    select.selectedIndex=Math.max(0,selected);
    return select;
  }
  const regions=[...sketches.values()].flatMap(s=>s.regions??[]).map(r=>r.region);
  const picks=selection.map(selectionOwner);
  const regionLabels=regions.map((r,i)=>`Sketch ${[...sketches.keys()].indexOf(r.sketchId)+1}, region ${i+1}`);
  const chosen=regions.map(r=>selection.some(s=>s.kind==="region" ? s.ref.id===r.id && s.ref.sketchId===r.sketchId : s.kind==="sketch" && s.id===r.sketchId));
  const requireBody=kind!=="baseFlange" && kind!=="sheetMetalRules";
  const previous=await (edit ? scene.features.get(edit) : undefined);
  const op=previous?.operation;
  const fixed=op?.type==="edgeFlange" || op?.type==="unfold" || op?.type==="refold" || op?.type==="cutout" || op?.type==="bend" ? op.inputs.body.id : undefined;
  const target=fixed??bodies.find(id=>picks.includes(id))??bodies.at(-1);
  if(requireBody && !target) throw new Error("Create a base flange first.");
  const body:BodyRef={sceneId:scene.id,id:target??""};
  if(requireBody && bodies.length > 1) {
    const picker=options("Sheet",bodies.map(id=>bodyLabel(id,proxies)),bodies.indexOf(body.id));
    picker.disabled=!!edit;
    picker.onchange=()=>{
      body.id=bodies[picker.selectedIndex]!;
      pick = undefined;
      if (refreshEdges) displayEdges([], []);
      refreshEdges = undefined;
      inputs.replaceChildren();
      update(true);
    };
  }
  const inputs=document.createElement("div");
  panel.append(inputs);
  let execute:(preview?:boolean, current?:number)=>Promise<unknown>;
  const modeling=["baseFlange","edgeFlange","bend","cutout","unfold","refold"].includes(kind);
  let version = 0;
  let pending = Promise.resolve();
  let previewActive=false;
  let dragging=false;
  let dragTimer:number|undefined;
  const gesture = {
    begin() { dragging=true; },
    finish() {
      dragging=false;
      if (open && dragTimer !== undefined) update();
    },
  };
  async function clear(){
    if(!previewActive)return;
    previewActive=false;
    showPreview();
    await scene.discardPreview();
  }

  let changed=false;
  async function rebuild(){
    inputs.replaceChildren();
    error.textContent="";
    apply.disabled=true;
    const generation=body.id;

    if(kind==="baseFlange" || kind==="sheetMetalRules"){
      const system=await api.rules.list({sceneId:scene.id});
      const custom=readUiSetting<SheetRule[]>("sheetMetal.rules",[]);
      const saved=op?.type==="baseFlange"?op.inputs:undefined;
      const defaultId = readUiSetting<string>("sheetMetal.default", "steel-mm-v1-1");
      const groups = new Map<string, SheetRule[]>();
      const materials: Record<string, string> = {
        steel: "Mild steel", al5052: "5052-H32 aluminum", ss304: "304 stainless steel",
      };
      for (const preset of system) {
        const [material, unit] = preset.id.split("-");
        const label = materials[material!];
        if (!label) continue;
        const group = label + (unit === "in" ? ", inch" : ", metric");
        if (!groups.has(group)) groups.set(group, []);
        groups.get(group)!.push(preset);
      }
      groups.set("SendCutSend, 90°", system.filter(r => r.id.startsWith("scs-")));
      groups.set("Unspecified material", system.filter(r => r.id.startsWith("generic-")));
      groups.set("User library", custom);
      if (saved) groups.set("Document", [saved.rule]);
      const rule = options("Rule", []);
      const all: SheetRule[] = [];
      for (const [label, presets] of groups) {
        if (!presets.length) continue;
        const group = document.createElement("optgroup");
        group.label = label;
        for (const preset of presets) {
          group.append(new Option(preset.name, preset.id));
          all.push(preset);
        }
        rule.append(group);
      }
      rule.value = defaultId;
      if (rule.selectedIndex < 0) rule.value = "steel-mm-v1-1";
      if (rule.selectedIndex < 0) rule.selectedIndex = 0;
      if (saved) rule.selectedIndex = all.length - 1;
      let unit: "mm" | "in" = "mm";
      const note=document.createElement("p");
      inputs.append(note);
      const values={thickness:"Thickness",radius:"Inside radius",kFactor:"K-factor",gap:"Corner gap",reliefWidth:"Relief width",reliefDepth:"Relief depth"};
      const fields=Object.entries(values).map(([key,label])=>[key as keyof typeof values,field(label,"")] as const);
      const factor = kind === "sheetMetalRules" ? field("Corner relief × T","") : undefined;
      const load=()=>{
        const r=all[rule.selectedIndex]!;
        if (factor) {
          factor.placeholder = String(r.cornerExtensionFactor ?? 0.5);
          factor.value = "";
        }
        const [description]=r.source.split("https://");
        unit = r.id.includes("-in-") || r.id.startsWith("scs-") ? "in" : "mm";
        note.textContent = description!.trim() + " Dimensions in " + unit + ". Verify against your shop’s tooling.";
        if(system.includes(r) && r.source.includes("https://")){
          const link=document.createElement("a");
          link.href="https://sendcutsend.com/bending-calculator/";
          link.textContent="Supplier data";
          link.target="_blank";
          link.rel="noopener noreferrer";
          note.append(" ",link);
        }
        for(const [key,control] of fields) {
          const dimension = unit === "in" ? Number((r[key] / 25.4).toFixed(8)) : r[key];
          control.placeholder = key === "kFactor" ? String(r[key]) : dimension + " " + unit;
          control.setAttribute("aria-label",values[key]);
          const value=saved && r===saved.rule ? saved.overrides?.[key] : undefined;
          control.value=typeof value==="object"?value.expression:String(value??"");
          if (control.value && control.closest("details")) control.closest("details")!.open = true;
        }
      };
      rule.onchange=load;
      load();
      if(kind==="sheetMetalRules"){
        const name=field("Save copy as","");
        name.placeholder="Optional preset name";
        execute=async()=>{
          const preset={...all[rule.selectedIndex]!};
          if(!preset.id)throw new Error("Choose a rule.");
          if(name.value.trim()){
            preset.name=name.value.trim();
            preset.id = "user-" + unit + "-" + crypto.randomUUID();
            preset.source="User library";
            preset.cornerExtensionFactor = factor?.value.trim() ? Number(factor.value) : preset.cornerExtensionFactor ?? 0.5;
            if (!Number.isFinite(preset.cornerExtensionFactor) || preset.cornerExtensionFactor < 0)
              throw new Error("Use a nonnegative corner relief factor.");
            for (const [key,control] of fields) {
              if (!control.value.trim()) continue;
              const scale = key !== "kFactor" && unit === "in" ? 25.4 : 1;
              preset[key] = Number(control.value) * scale;
            }
            if(fields.some(([key])=>!Number.isFinite(preset[key]) || preset[key]<(key==="gap"||key==="kFactor"?0:1e-6)) || preset.kFactor>1)
              throw new Error("Use positive dimensions in " + unit + " and a K-factor between 0 and 1.");
            writeUiSetting("sheetMetal.rules",[...custom.filter(r=>r.name!==preset.name),preset]);
          } else if(factor?.value.trim() || fields.some(([,control])=>control.value.trim())) throw new Error("Enter a name to save a copy.");
          writeUiSetting("sheetMetal.default",preset.id);
        };
        apply.textContent="Set default";
      } else {
        const profile=options("Profile",regionLabels,saved?regions.findIndex(r=>r.id===saved.profile.id && r.sketchId===saved.profile.sketchId):chosen.lastIndexOf(true));
        const directions:SheetDirection[]=["positive","negative","symmetric"];
        const direction=options("Direction",["Positive","Negative","Symmetric"],directions.indexOf(saved?.direction??"positive"));
        inputs.prepend(profile.parentElement!, direction.parentElement!);
        const settings = document.createElement("details");
        const summary = document.createElement("summary");
        summary.textContent = "Bend and relief settings";
        settings.append(summary);
        for (const [key, control] of fields) {
          if (key === "thickness") continue;
          settings.append(control.parentElement!);
          if (control.value) settings.open = true;
        }
        inputs.append(settings, note);
        execute=async (preview=false)=>{
          const region=regions[profile.selectedIndex];
          if(!region)throw new Error("Complete a closed sketch first.");
          const overrides = Object.fromEntries(fields.filter(([,f]) => f.value.trim()).map(([key,field]) => {
            const value = field.value.trim();
            const previous = saved?.overrides?.[key];
            if (saved && all[rule.selectedIndex] === saved.rule && previous != null && formula(previous) === value)
              return [key, previous];
            const bare = key !== "kFactor" && Number.isFinite(Number(value));
            return [key, bare ? value + " " + unit : value];
          }));
          return api.baseFlange({profile:region,rule:all[rule.selectedIndex]!,overrides,direction:directions[direction.selectedIndex]}, {editFeature:edit,preview});
        };
      }
    } else if(kind==="convertToSolid"){
      const note=document.createElement("p");
      note.textContent="Continue with solid tools. Sheet features and flat export end here for this body. Undo restores the sheet.";
      inputs.append(note);
      apply.textContent="Convert to Solid";
      execute=()=>api.convertToSolid({body});
    } else if(kind==="cutout"){
      const profiles=options("Profiles",regionLabels);
      profiles.multiple=true;
      pick = (item, additive) => {
        if (item.kind === "region") choose(profiles, regions.findIndex(r => r.id === item.ref.id && r.sketchId === item.ref.sketchId), additive);
      };
      for(const [i,option] of [...profiles.options].entries())option.selected=op?.type==="cutout"?
        op.inputs.profiles.some(r=>r.sketchId===regions[i]?.sketchId && r.id===regions[i]?.id):!!chosen[i];
      execute=(preview=false)=>api.cutout({body,profiles:[...profiles.selectedOptions].map(o=>regions[o.index]!)},{editFeature:edit,preview});
    } else if(kind==="bend"){
      const saved=op?.type==="bend"?op.inputs:undefined;
      const lines=[...sketches.values()].flatMap(s=>s.curves.filter(c=>c.points.length===2));
      const match=(ref:typeof lines[number]["entity"])=>lines.find(c=>
        c.entity.sketchId===ref.sketchId && c.entity.id===ref.id);
      const selected=selection.flatMap(item=>item.kind==="sketchCurve" ? match(item.ref)??[] : []);
      const chosenLines=saved ? [saved.line,...saved.additionalLines??[]].map(ref=>{
        const found=match(ref);
        if(!found) throw new Error("A bend line is missing from the sketch.");
        return found;
      }) : selected;
      let line:typeof lines[number]|undefined=chosenLines[0];
      let frame:PlaneFrame|undefined;
      const group=document.createElement("section");
      group.className="extrude-section";
      inputs.append(group);
      GeometrySelector.populate(group,"bend-line","Bend line");
      const selector=new GeometrySelector(group,"bend-line",()=>refreshEdges?.(),()=>{
        chosenLines.length=0;
        line=undefined;
        frame=undefined;
        update();
      });
      pick=item=>{
        const next=item.kind==="sketchCurve" ? match(item.ref) : undefined;
        if(!next){
          error.textContent="Select a straight sketch line.";
          return;
        }
        const index=chosenLines.indexOf(next);
        if(index<0) chosenLines.push(next);
        else chosenLines.splice(index,1);
        line=chosenLines[0];
        frame=undefined;
        update();
      };
      const sides=[undefined,false,true];
      const stationary=options("Stationary side",["Auto","Left","Right"],sides.indexOf(saved?.stationaryRight));
      const angle=dimension("Angle","angle",saved?.angle??"90 deg");
      const reverse=check("Reverse",saved?.reverse);
      const positions=["start","center","end"] as const;
      const position=options("Line position",["Start","Center","End"],positions.indexOf(saved?.position??"center"));
      const radius=field("Inside radius",formula(saved?.radius));
      const k=field("K-factor",formula(saved?.kFactor));
      k.placeholder="From rule";
      const extents=["full","segment","offsets"] as const;
      const extent=options("Extent",["Full width","Sketch line","Offsets"],extents.indexOf(saved?.extent??"full"));
      const begin=field("Start offset",formula(saved?.startOffset,"0 mm"));
      const finish=field("End offset",formula(saved?.endOffset,"0 mm"));
      const order=options("Fold order",["Automatic","Manual"],saved?.manualOrder?1:0);
      const individual=document.createElement("div");
      inputs.append(individual);
      const overrides=new Map<typeof lines[number],{section:HTMLDetailsElement,read:()=>import("@pamatcad/sdk").BendOverride}>();
      function lineControls(curve:typeof lines[number],index:number){
        let controls=overrides.get(curve);
        if(!controls){
          const prior=saved?.overrides?.[[saved.line,...saved.additionalLines??[]].findIndex(r=>match(r)===curve)];
          const section=document.createElement("details");
          const summary=document.createElement("summary");
          section.append(summary);
          const a=field("Angle override",formula(prior?.angle)),r=field("Radius override",formula(prior?.radius));
          const factor=field("K-factor override",formula(prior?.kFactor));
          for(const input of [a,r,factor])input.placeholder="Inherit";
          const direction=options("Direction",["Inherit","Normal","Reverse"],sides.indexOf(prior?.reverse));
          const fixed=options("Fixed side",["Inherit","Left","Right"],sides.indexOf(prior?.stationaryRight));
          const earlier=document.createElement("button");
          earlier.type="button";
          earlier.textContent="Move earlier";
          earlier.onclick=()=>{
            const i=chosenLines.indexOf(curve);
            if(i<1)return;
            chosenLines.splice(i,1);
            chosenLines.splice(i-1,0,curve);
            line=chosenLines[0];
            frame=undefined;
            update();
          };
          section.append(...[a,r,factor,direction,fixed].map(c=>c.parentElement!),earlier);
          controls={section,read:()=>({angle:a.value||undefined,radius:r.value||undefined,kFactor:factor.value||undefined,
            reverse:sides[direction.selectedIndex],stationaryRight:sides[fixed.selectedIndex]})};
          overrides.set(curve,controls);
        }
        const sketchNumber=[...sketches.keys()].indexOf(curve.entity.sketchId)+1;
        const lineNumber=sketches.get(curve.entity.sketchId)!.curves.indexOf(curve)+1;
        controls.section.querySelector("summary")!.textContent=`Bend ${index+1}, Line ${lineNumber}, Sketch ${sketchNumber}`;
        controls.section.querySelector("button")!.hidden=!index || !order.selectedIndex;
        return controls.section;
      }
      const reliefs=[undefined,"rectangular","round","tear","none"] as const;
      const relief=options("Type",["From rule","Rectangular","Round","Tear","None"],reliefs.indexOf(saved?.relief));
      const width=field("Width",formula(saved?.reliefWidth));
      const depth=field("Depth",formula(saved?.reliefDepth));
      for(const control of [radius,width,depth]) control.placeholder="From rule";
      for(const [title,controls] of [
        ["Bend parameters",[radius,k]],
        ["Bend relief",[relief,width,depth]],
      ] as const){
        const section=document.createElement("details");
        section.className="extrude-section";
        const summary=document.createElement("summary");
        summary.textContent=title;
        section.append(summary,...controls.map(c=>c.parentElement!));
        inputs.append(section);
      }
      refreshEdges=handle=>{
        const items:SelectionItem[]=chosenLines.map(c=>({kind:"sketchCurve",ref:c.entity}));
        begin.parentElement!.hidden=finish.parentElement!.hidden=extent.selectedIndex!==2;
        order.parentElement!.hidden=chosenLines.length<2;
        const sections=chosenLines.map(lineControls);
        if(individual.children.length!==sections.length || sections.some((el,i)=>individual.children[i]!==el))
          individual.replaceChildren(...sections);
        individual.hidden=chosenLines.length<2 && !saved?.overrides;
        selector.update(items,true,sketches,proxies);
        width.parentElement!.hidden=depth.parentElement!.hidden=relief.selectedIndex>=3;
        // A shared handle belongs to a line that still uses the shared angle.
        const active=chosenLines.find(c=>!overrides.get(c)?.read().angle);
        if(handle && chosenLines.length===1) frame=handle;
        if(!active && chosenLines.length>1){
          displayEdges(items,[]);
          return true;
        }
        if(!line || !angle.field.value){
          displayEdges(items,[]);
          return !!line;
        }
        const guide=active??line;
        const [start,end]=guide.points;
        const a=new Vector3(...start), b=new Vector3(...end);
        const normal=new Vector3(...sketches.get(guide.entity.sketchId)!.frame.normal);
        const local=individual.hidden?undefined:overrides.get(guide)?.read();
        const outward=frame ? new Vector3(...frame.u) : normal.clone().cross(b.clone().sub(a)).normalize();
        if(!frame){
          const fixed=local?.stationaryRight??sides[stationary.selectedIndex];
          const center=new Vector3();
          for(const curve of chosenLines)for(const p of curve.points)center.add(new Vector3(...p));
          center.divideScalar(2*chosenLines.length);
          if(fixed??(chosenLines.length>1 && center.sub(a).dot(outward)>1e-6))outward.negate();
        }
        const up=frame ? new Vector3(...frame.v) : normal.multiplyScalar((local?.reverse??reverse.checked)?-1:1);
        const origin=frame ? new Vector3(...frame.origin) : a.lerp(b,0.5);
        displayEdges(items,[{...gesture,...edgeDimension("bend-angle","Bend angle",angle,origin,outward,up,
          {guide:[start,end],hideStation:true})}]);
        return true;
      };
      execute=async (preview=false,current=version)=>{
        if(!line) throw new Error("Select a straight sketch line.");
        await angle.field.evaluate();
        if (!open || current!==version || generation!==body.id) return;
        refreshEdges?.();
        const multiple=chosenLines.length>1;
        return api.bend({body,line:line.entity,kFactor:k.value||undefined,
          additionalLines:multiple?chosenLines.slice(1).map(c=>c.entity):undefined,
          overrides:multiple || saved?.overrides ? chosenLines.map(c=>overrides.get(c)!.read()):undefined,
          manualOrder:multiple && !!order.selectedIndex,
          extent:extents[extent.selectedIndex],startOffset:extent.selectedIndex===2?begin.value:undefined,
          endOffset:extent.selectedIndex===2?finish.value:undefined,angle:angle.field.expression as Formula<AngleUnit>,
          radius:radius.value||undefined,reverse:reverse.checked,stationaryRight:sides[stationary.selectedIndex],
          position:positions[position.selectedIndex],relief:reliefs[relief.selectedIndex],
          reliefWidth:relief.selectedIndex<3 ? width.value||undefined : undefined,
          reliefDepth:relief.selectedIndex<3 ? depth.value||undefined : undefined},{editFeature:edit,preview});
      };
    } else {
      const saved=op?.type==="edgeFlange"?op.inputs:undefined;
      const flat = await api.flatPattern({...body});
      if(generation!==body.id)return;
      if(kind==="unfold"){
        if(flat.unfoldId) throw new Error("Refold this sheet before unfolding again.");
        if(!flat.bends.length)throw new Error("Create a bend first.");
        const saved=op?.type==="unfold"?op.inputs:undefined;
        const panel=options("Stationary panel",["Base",...flat.bends.map((_,i)=>"Panel "+(i+1))],saved?.stationaryPanel??0);
        const proxy=proxies.get(body.id)!;
        const group=document.createElement("div");
        inputs.prepend(group);
        GeometrySelector.populate(group,"stationary","Stationary face");
        let face:SelectionItem|undefined;
        const selector=new GeometrySelector(group,"stationary",()=>refreshEdges?.(),()=>{
          face=undefined;
          panel.selectedIndex=0;
          update();
        });
        panel.onchange=()=>{face=undefined;};
        pick=item=>{
          if(item.kind!=="face" || item.ref.bodyId!==body.id)return;
          const ref=item.ref;
          const target=proxy.faces.find(f=>"faceId" in ref && "faceId" in f.face ? ref.faceId===f.face.faceId :
            "faceKey" in ref && f.faceKeys.includes(ref.faceKey));
          if(!target){error.textContent="Pick the flat skin of a panel.";return;}
          const ids=new Set(proxy.triangles.slice(target.firstTriangle*3,(target.firstTriangle+target.triangleCount)*3));
          const index=flat.panels.findIndex(frame=>{
            const n=new Vector3(...frame.normal),p=new Vector3(...frame.origin);
            const distances=Array.from(ids,id=>new Vector3().fromArray(proxy.positions,id*3).sub(p).dot(n));
            return !!distances.length && Math.abs(Math.abs(distances[0]!)-flat.thickness/2)<1e-4 &&
              distances.every(d=>Math.abs(d-distances[0]!)<1e-4);
          });
          if(index<0){error.textContent="Pick the flat skin of a panel.";return;}
          face=item;
          panel.selectedIndex=index;
          update();
        };
        const all=check("All bends",!saved?.bends);
        const bends=flat.bends.map((b,i)=>check("Bend "+(i+1)+" ("+Number(b.angle.toFixed(2))+"°)",saved?.bends?.includes(i)??true));
        refreshEdges=()=>{
          selector.update(face?[face]:[],true,sketches,proxies);
          for(const b of bends)b.parentElement!.hidden=all.checked;
          return all.checked || bends.some(b=>b.checked);
        };
        const initial=selection.find(s=>s.kind==="face" && s.ref.bodyId===body.id);
        if(initial && !saved)pick(initial,false);
        execute=(preview=false)=>api.unfold({body,stationaryPanel:panel.selectedIndex,
          bends:all.checked?undefined:bends.flatMap((b,i)=>b.checked?[i]:[])},{editFeature:edit,preview});
      } else if(kind==="refold"){
        const unfoldId=flat.unfoldId;
        if(!unfoldId)throw new Error("Select a sheet with an active Unfold.");
        options("Unfold feature",["Unfold ("+unfoldId+")"]);
        execute=(preview=false)=>api.refold({body,unfoldId},{editFeature:edit,preview});
      } else if(kind==="edgeFlange"){
        if (!flat.edges.length) throw new Error("This panel has no free straight edges.");
        const proxy = proxies.get(body.id)!;
        const normal = new Vector3(...flat.normal);
        const selected = new Map<SheetEdge, SelectionItem>();
        const targets = new Map<number, SheetEdge>();
        // Both skin edges refer to the same segment in the sheet midplane.
        const project = (point: Vector3, origin: Vector3) =>
          point.sub(origin).projectOnPlane(normal).lengthSq() < 1e-10;
        const findEdge = (a: Vector3, b: Vector3) => flat.edges.find(edge => {
          const start = new Vector3(...edge.start), end = new Vector3(...edge.end);
          return project(a.clone(), start) && project(b.clone(), end) ||
            project(a.clone(), end) && project(b.clone(), start);
        });
        const savedEdges = new Set(saved?.edges.map(e => findEdge(new Vector3(...e.start), new Vector3(...e.end))));
        for (const segment of proxy.edges) {
          if (segment.closed || segment.pointCount < 2) continue;
          const a = new Vector3().fromArray(proxy.edgePoints, 3 * segment.firstPoint);
          const b = new Vector3().fromArray(proxy.edgePoints, 3 * (segment.firstPoint + segment.pointCount - 1));
          const edge = findEdge(a,b);
          if (!edge) continue;
          const offset = a.sub(new Vector3(...edge.start)).dot(normal);
          if (Math.abs(Math.abs(offset) - flat.thickness / 2) > 1e-4 ||
              Math.abs(b.sub(new Vector3(...edge.start)).dot(normal) - offset) > 1e-4) continue;
          targets.set(segment.edge.edgeId, edge);
          if (savedEdges.has(edge)) selected.set(edge, {kind:"edge",ref:segment.edge});
        }
        if (!saved) for (const item of selection) {
          if (item.kind !== "edge" || item.ref.bodyId !== body.id) continue;
          const edge = targets.get(item.ref.edgeId);
          if (edge) selected.set(edge,item);
        }
        const group = document.createElement("div");
        inputs.append(group);
        GeometrySelector.populate(group, "edges", "Edges");
        const selector = new GeometrySelector(group, "edges", () => refreshEdges?.(), () => {
          selected.clear();
          update();
        });
        pick = item => {
          if (item.kind !== "edge" || item.ref.bodyId !== body.id) return;
          const edge = targets.get(item.ref.edgeId);
          if (!edge) {
            error.textContent = "Select a free straight edge of the base panel.";
            return;
          }
          if (!selected.delete(edge)) selected.set(edge, item);
          update();
        };
        const length = dimension("Length","length",saved?.length ?? "20 mm");
        const angle = dimension("Angle","angle",saved?.angle ?? "90 deg");
        const reverse = check("Reverse",saved?.reverse);
        const placements=["inside","outside","tangent"] as const;
        const references=["outside","inside","tangent"] as const;
        const position=options("Position",["Material inside","Material outside","Bend starts at edge"],placements.indexOf(saved?.placement??"inside"));
        const basis=options("Length reference",["Outside","Inside","Tangent"],references.indexOf(saved?.reference??"outside"));
        const radius=field("Inside radius",formula(saved?.radius)),gap=field("Corner gap",formula(saved?.gap));
        const k=field("K-factor",formula(saved?.kFactor));
        k.placeholder=radius.placeholder=gap.placeholder="From rule";
        const factors=new Map<SheetEdge,HTMLInputElement>();
        const edgeSettings=document.createElement("details");
        const label=document.createElement("summary");
        label.textContent="Individual K-factors";
        edgeSettings.append(label);
        inputs.append(edgeSettings);
        const autoMiter=check("Automatic miter",saved?.autoMiter??true);
        const extension = formula(saved?.cornerExtension);
        const tangent = typeof saved?.cornerExtension === "object"
          ? saved.cornerExtension.computed.value === 0 : extension === "0" || extension === "0 mm";
        const corner = options("Corner relief",["From rule","Round","Tangent"],tangent ? 2 : extension ? 1 : 0);
        const depth = field("Extension",tangent ? "" : extension);
        depth.placeholder = "Beyond tangent";
        const relief=options("End relief",["Rectangular","Round","None"]);
        const reliefs:SheetRelief[]=["rectangular","round","none"];
        const start=field("Start offset",formula(saved?.startOffset,"0 mm")),end=field("End offset",formula(saved?.endOffset,"0 mm"));
        relief.selectedIndex=reliefs.indexOf(saved?.relief??"rectangular");
        for (const [title, controls] of [
          ["Bend parameters",[radius,k]],
          ["Start and end offsets",[start,end]],
          ["Corner and relief settings",[autoMiter,gap,corner,depth,relief]],
        ] as const) {
          const details = document.createElement("details");
          const summary = document.createElement("summary");
          summary.textContent = title;
          details.append(summary,...controls.map(control => control.parentElement!));
          inputs.append(details);
        }
        refreshEdges = () => {
          gap.disabled = corner.disabled = !autoMiter.checked;
          depth.parentElement!.hidden = !autoMiter.checked || corner.selectedIndex !== 1;
          edgeSettings.hidden=selected.size<2 && !saved?.edgeKFactors;
          for(const [edge,c] of factors)c.parentElement!.hidden=!selected.has(edge);
          for(const [i,edge] of [...selected.keys()].entries()){
            let c=factors.get(edge);
            if(!c){
              const index=saved?.edges.findIndex(e=>findEdge(new Vector3(...e.start),new Vector3(...e.end))===edge)??-1;
              c=field("Edge K-factor",formula(saved?.edgeKFactors?.[index]));
              c.placeholder="Inherit";
              factors.set(edge,c);
              edgeSettings.append(c.parentElement!);
            }
            c.parentElement!.querySelector("span")!.textContent="Edge "+(i+1);
          }
          const items = [...selected.values()];
          selector.update(items, true, sketches, proxies);
          const edge = selected.keys().next().value;
          if (!edge || !angle.field.value || !length.field.value) {
            displayEdges(items, []);
            return !!edge;
          }
          const a = new Vector3(...edge.start), b = new Vector3(...edge.end);
          const axis = b.clone().sub(a).normalize();
          const origin = a.lerp(b,0.5);
          const outward = axis.clone().cross(normal);
          const up = normal.clone().multiplyScalar(reverse.checked ? -1 : 1);
          const radians = angle.field.value * Math.PI / 180;
          const direction = outward.clone().multiplyScalar(Math.cos(radians)).addScaledVector(up,Math.sin(radians));
          displayEdges(items, [
            {...gesture,...edgeDimension("flange-length","Flange length",length,origin,direction,axis,{guide:[edge.start,edge.end]})},
            {...gesture,...edgeDimension("flange-angle","Flange angle",angle,origin,outward,up,{hideStation:true})},
          ]);
          return true;
        };
        execute = async (preview=false,current=version) => {
          await Promise.all([length.field.evaluate(),angle.field.evaluate()]);
          if (!open || current!==version || generation!==body.id) return;
          refreshEdges?.();
          if (autoMiter.checked && corner.selectedIndex === 1 && !depth.value.trim())
            throw new Error("Enter the round relief extension beyond the bend tangents.");
          const cornerExtension = !autoMiter.checked || corner.selectedIndex === 0 ? undefined :
            corner.selectedIndex === 2 ? "0 mm" : depth.value;
          return api.edgeFlange({body,cornerExtension,kFactor:k.value||undefined,
            edgeKFactors:edgeSettings.hidden?undefined:[...selected.keys()].map(edge=>factors.get(edge)!.value||null),edges:[...selected.keys()],
            length:length.field.expression as Formula<LengthUnit>, angle:angle.field.expression as Formula<AngleUnit>,
            placement:placements[position.selectedIndex],reference:references[basis.selectedIndex],
            radius:radius.value||undefined,gap:gap.value||undefined,reverse:reverse.checked,autoMiter:autoMiter.checked,relief:reliefs[relief.selectedIndex],
            startOffset:start.value,endOffset:end.value},{editFeature:edit,preview});
        };
      } else {
        drawPattern(inputs,flat);
        if(kind==="flatPattern"){
          apply.textContent="Return to folded";
          cancel.hidden=true;
          execute=async()=>{};
        } else {
          const lines=check("Include bend lines"),inches=check("Export in inches");
          apply.textContent="Export DXF";
          execute=async()=>{
            const request={body,bendLines:lines.checked,inches:inches.checked};
            if(import.meta.env.MODE==="desktop"){
              const {invoke}=await import("@tauri-apps/api/core");
              return invoke<boolean>("export_sheet_dxf",{stem:scene.name||"Sheet",request});
            }
            const file=await api.exportDxf(request);
            const bytes=Uint8Array.from(atob(file.base64),c=>c.charCodeAt(0));
            downloadFile((scene.name||"Sheet")+".dxf",new Blob([bytes],{type:file.mediaType}));
          };
        }
      }
    }

    apply.disabled = modeling;
  }

  function update(reloadSheet = false, flushDrag = false) {
    const current = ++version;
    apply.disabled = true;
    error.textContent = "";
    // FormulaInput and the viewport already update the grip synchronously.
    // Sample a sustained drag at most once per interval, flush on pointer-up.
    if (dragging && !flushDrag && !reloadSheet) {
      dragTimer ??= window.setTimeout(() => update(false,true), 120);
      return;
    }
    window.clearTimeout(dragTimer);
    dragTimer=undefined;
    const active = () => open && current === version;
    pending = pending.then(async () => {
      if (!active()) return;
      if (reloadSheet) {
        await clear();
        if (!active()) return;
        await rebuild();
      }
      if (!active() || !modeling) return;
      if (refreshEdges?.() === false || inputs.querySelector("select[multiple]:not(:has(option:checked))")) {
        await clear();
        return;
      }
      const feature = await execute(true,current);
      if (!feature && !active()) return;
      if (!feature || typeof feature !== "object" || !("revision" in feature)) {
        throw new Error("Expected a sheet metal preview.");
      }
      previewActive = true;
      if (!active()) return;
      const result = feature as import("@pamatcad/sdk").FeaturePreview;
      const meshes = await Promise.allSettled([...result.newSolids, ...result.affectedSolids].map(ref =>
        scene.getProxyFor(ref, {preview:true, revision:result.revision})));
      if (!active()) return;
      const proxies = meshes.map(mesh => {
        if (mesh.status === "rejected") throw mesh.reason;
        return mesh.value;
      });
      showPreview(proxies, result.removedSolids.map(ref => ref.id));
      if(result.bendHandle) refreshEdges?.(result.bendHandle);
      apply.disabled = false;
    }).catch(async cause => {
      if (!active()) return;
      error.textContent = cause instanceof Error ? cause.message : String(cause);
      await clear().catch(reason => { error.textContent = String(reason); });
    });
  }

  await rebuild();
  root.replaceChildren(fields);
  try {
    await new Promise<void>(resolve => {
      cancel.onclick = () => resolve();
      inputs.oninput = event => {
        error.textContent = "";
        if (modeling && event.target instanceof HTMLInputElement) update();
      };
      inputs.onchange = event => {
        if (modeling && event.target instanceof HTMLSelectElement) update();
      };
      form.onsubmit = event => { event.preventDefault(); apply.click(); };
      form.onkeydown = event => {
        if (event.key === "Enter" && !event.defaultPrevented && (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement)) {
          event.preventDefault();
          apply.click();
        }
      };
      apply.onclick = async () => {
        if (apply.disabled) return;
        error.textContent = "";
        apply.disabled = cancel.disabled = true;
        panel.inert = true;
        try {
          const feature = await execute(false);
          if (feature === false) return;
          changed = modeling || kind === "convertToSolid";
          resolve();
        } catch (cause) {
          error.textContent = cause instanceof Error ? cause.message : String(cause);
        } finally {
          panel.inert = false;
          apply.disabled = cancel.disabled = false;
        }
      };
      open = true;
      setPanel((item, additive) => {
        if (!panel.inert) pick?.(item, additive);
      });
      root.querySelector("h2")!.focus({preventScroll:true});
      if (modeling) update();
    });
    return changed;
  } finally {
    open = false;
    window.clearTimeout(dragTimer);
    if (refreshEdges) displayEdges([], []);
    setPanel();
    root.replaceChildren();
    await pending;
    await clear();
  }
}
