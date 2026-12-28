import { Vector3 } from "three";
import { FormulaInput } from "../formula-input";
import { GeometrySelector, bodyLabel } from "../geometry-selector";
import { edgeDimension, edgeField } from "./edge-handles";
import type { ToolHandle } from "../tool-handles";
import type { AngleUnit, Formula, LengthUnit, SheetEdge, BodyProxy, BodyRef, Core, FlatPattern, Scene, SheetDirection, SheetRelief, SheetRule, SketchProxy } from "@pamatcad/sdk";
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
  let refreshEdges: (() => boolean) | undefined;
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
  const fixed=op?.type==="edgeFlange" || op?.type==="cutout" || op?.type==="bend" ? op.inputs.body.id : undefined;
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
  let execute:(preview?:boolean)=>Promise<unknown>;
  const modeling=["baseFlange","edgeFlange","bend","cutout"].includes(kind);
  let version = 0;
  let pending = Promise.resolve();
  let previewActive=false;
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
      const lines=[...sketches.values()].flatMap(s=>s.curves.filter(c=>c.points.length===2).map(c=>c.entity));
      const line=options("Bend line",lines.map(l=>l.sketchId+" / "+l.id),lines.findIndex(l=>selection.some(s=>s.kind==="sketchCurve" && s.ref.id===l.id && s.ref.sketchId===l.sketchId)));
      pick = item => {
        if (item.kind === "sketchCurve") choose(line, lines.findIndex(l => l.id === item.ref.id && l.sketchId === item.ref.sketchId));
      };
      if(saved)line.selectedIndex=lines.findIndex(l=>l.id===saved.line.id && l.sketchId===saved.line.sketchId);
      const angle=field("Angle",formula(saved?.angle,"90 deg")),radius=field("Inside radius",formula(saved?.radius));
      radius.placeholder="From rule";
      const reverse=check("Reverse",saved?.reverse), stationary=check("Keep right side",saved?.stationaryRight);
      execute=async (preview=false)=>{
        if (!lines[line.selectedIndex])throw new Error("Draw a straight bend line in a sketch.");
        return api.bend({body,line:lines[line.selectedIndex]!,angle:angle.value,radius:radius.value||undefined,reverse:reverse.checked,stationaryRight:stationary.checked},{editFeature:edit,preview});
      };
    } else {
      const saved=op?.type==="edgeFlange"?op.inputs:undefined;
      const flat = await api.flatPattern({...body});
      if(generation!==body.id)return;
      if(kind==="edgeFlange"){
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
        function dimension(label:string, type:"length"|"angle", initial:Formula<LengthUnit | AngleUnit>) {
          const input = row(label,document.createElement("textarea"));
          input.rows = 1;
          input.id = "flange-" + type;
          error.id = "flange-error";
          const field = new FormulaInput(input,type,scene,() => update(),{error});
          const canvas = edgeField("flange-canvas-" + type, label, field, () => {});
          field.load(initial);
          return canvas;
        }
        const length = dimension("Length","length",saved?.length ?? "20 mm");
        const angle = dimension("Angle","angle",saved?.angle ?? "90 deg");
        const reverse = check("Reverse",saved?.reverse);
        const placements=["inside","outside","tangent"] as const;
        const references=["outside","inside","tangent"] as const;
        const position=options("Position",["Material inside","Material outside","Bend starts at edge"],placements.indexOf(saved?.placement??"inside"));
        const basis=options("Length reference",["Outside","Inside","Tangent"],references.indexOf(saved?.reference??"outside"));
        const radius=field("Inside radius",formula(saved?.radius)),gap=field("Corner gap",formula(saved?.gap));
        radius.placeholder=gap.placeholder="From rule";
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
          ["Bend parameters",[radius]],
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
            edgeDimension("flange-length","Flange length",length,origin,direction,axis,{guide:[edge.start,edge.end]}),
            edgeDimension("flange-angle","Flange angle",angle,origin,outward,up,{hideStation:true}),
          ]);
          return true;
        };
        execute = async (preview=false) => {
          await Promise.all([length.field.evaluate(),angle.field.evaluate()]);
          if (open && generation === body.id) refreshEdges?.();
          if (autoMiter.checked && corner.selectedIndex === 1 && !depth.value.trim())
            throw new Error("Enter the round relief extension beyond the bend tangents.");
          const cornerExtension = !autoMiter.checked || corner.selectedIndex === 0 ? undefined :
            corner.selectedIndex === 2 ? "0 mm" : depth.value;
          return api.edgeFlange({body,cornerExtension,edges:[...selected.keys()],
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

  function update(reloadSheet = false) {
    const current = ++version;
    apply.disabled = true;
    error.textContent = "";
    const active = () => open && current === version;
    pending = pending.then(async () => {
      if (!active()) return;
      if (reloadSheet) {
        await clear();
        await rebuild();
      }
      if (!active() || !modeling) return;
      if (refreshEdges?.() === false || inputs.querySelector("select[multiple]:not(:has(option:checked))")) {
        await clear();
        return;
      }
      const feature = await execute(true);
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
    if (refreshEdges) displayEdges([], []);
    setPanel();
    root.replaceChildren();
    await pending;
    await clear();
  }
}
