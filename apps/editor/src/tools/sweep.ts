import { CoreError, type SurfaceSweepProfile, type SurfaceSweepParameters, type SurfaceSweepSection } from "@pamatcad/sdk";
import type { ToolInput } from "../tool-window";
import type { BodyProxy, Scene, SketchProxy, Transport, Parameters, ConstructionPath, ConstructionCurve, SweepOrientation, SweepSection, ProfileRef, Profiles, RevolveAxis, Formula, AngleUnit, ScalarUnit } from "@pamatcad/sdk";
import { FormulaInput } from "../formula-input";
import { accepts, type SelectionFilter, type SelectionItem } from "../selection";
import { GeometrySelector, selectGeometry } from "../geometry-selector";
import type { ToolHandle } from "../tool-handles";
import { Vector3 } from "three";
import { edgeField, pathTrack, faceStation, sourceFace } from "./edge-handles";
import positionGrip from "../icons/handle-fillet-position.svg?raw";
import pivot from "../icons/handle-sketch-pivot.svg?raw";
import pathGuide from "../icons/handle-sweep-path.svg?raw";
import reverseIcon from "../icons/reverse-direction.svg?raw";

type SurfaceRequest = Parameters<"surface.sweep">;
type Request = Parameters<"solid.sweep"> | SurfaceRequest;
type Callbacks = { changed(live?: boolean): void; discardPreview(): Promise<void>; preview(bodies?: BodyProxy[], removed?: string[]): void; handles(items?: ToolHandle[]): void; status(text: string): void };

export class SweepTool {
  private inputs: Record<string, SelectionItem[]> = {};
  private selectors = new Map<string, GeometrySelector>();
  private formulas = new Map<string, FormulaInput>();
  private canvasFields=new Map<string,ReturnType<typeof edgeField>>();
  private guide=document.createElement("div");
  private pivot=document.createElement("div");
  private savedPaths = new Map<string, ConstructionPath>();
  private savedAxis?: RevolveAxis;
  private stations: string[] = [];
  private nextStation = 0;
  private slot = "profiles";
  private version = 0;
  private previewPending = false;
  private active = true;
  private disposed = false;
  private validVersion = -1;
  private request?: Request;
  private legacy?: {input: SurfaceRequest; endPercent: number|string};
  private previewTask?: Promise<void>;
  private failure: HTMLElement;
  editFeature?: string;

  constructor(readonly panel: HTMLElement, private scene: Scene, private transport: Transport,
    private sketches: Map<string, SketchProxy>, private bodies: Map<string, BodyProxy>, private callbacks: Callbacks, private surface = false) {
    if (surface) this.field("sweep-mode").closest("section")!.hidden = true;
    this.failure=panel.querySelector("#sweep-error")!;
    this.formulas.set("rotation",new FormulaInput(this.field("rotation"),"angle",scene,()=>this.change(true)));
    this.canvasFields.set("rotation",edgeField("sweep-canvas-rotation","∠",this.formulas.get("rotation")!,()=>{}));
    this.guide.className="sweep-path-guide";this.guide.innerHTML=pathGuide;
    this.pivot.className="sweep-pivot";this.pivot.innerHTML=pivot;
    this.formulas.set("end-percent",new FormulaInput(this.field("end-percent"),"scalar",scene,()=>this.change(true)));
    for(const slot of ["profiles","path","guide","axis","frame","support","targets"])this.addSelector(slot);
    for(const select of panel.querySelectorAll("select"))select.onchange=()=>{
      if(select.id==="sweep-section" && select.value==="sections" && !this.stations.length)this.addStation();
      this.change();
    };
    for(const name of ["path","guide"]){const button=this.field<HTMLButtonElement>(name+"-reverse");button.innerHTML=reverseIcon;
      button.onclick=()=>{button.setAttribute("aria-pressed",String(button.getAttribute("aria-pressed")!=="true"));this.change();};}
    this.field<HTMLButtonElement>("add-section").onclick=()=>{this.addStation();this.change();};
    this.updateForm();
  }
  private field<E extends HTMLElement & {value:string}=HTMLTextAreaElement>(id:string){return this.panel.querySelector<E>("#"+id)!;}
  private value(id:string){return this.field(id).value;}
  private addSelector(slot:string){
    this.inputs[slot]=[];
    if (this.surface && (slot === "profiles" || slot.startsWith("section-"))) {
      const group = this.field("pick-"+slot).parentElement!;
      const row = document.createElement("div");
      row.className = "tool-pick-row";
      group.replaceWith(row);
      const reverse = this.field("path-reverse").parentElement!.cloneNode(true) as HTMLElement;
      const button = reverse.querySelector("button")!;
      button.id = slot+"-reverse";
      button.innerHTML = reverseIcon;
      button.dataset.tooltip = "Reverse section";
      button.setAttribute("aria-label", "Reverse section");
      button.setAttribute("aria-pressed", "false");
      button.onclick = () => {
        button.setAttribute("aria-pressed", String(button.getAttribute("aria-pressed") !== "true"));
        this.change();
      };
      row.append(group,reverse);
    }
    this.selectors.set(slot,new GeometrySelector(this.panel,slot,()=>{this.slot=slot;this.updateForm();this.callbacks.changed();},()=>{
      this.inputs[slot]=[];this.savedPaths.delete(slot);if(slot==="axis")this.savedAxis=undefined;this.slot=slot;this.change();
    }));
  }
  private addStation(percentage: Formula<ScalarUnit>=100){
    const slot="section-"+this.nextStation++;this.stations.push(slot);
    const row=document.createElement("div");row.className="sweep-station";row.id=slot+"-row";
    row.innerHTML=`<div class="extrude-pick-group"><button id="pick-${slot}" class="extrude-pick" type="button" data-tooltip="Select section profile" aria-label="Select section profile"><span class="extrude-pick-icon" aria-hidden="true"></span><span class="extrude-pick-label">Select section profile…</span><span class="extrude-pick-change" hidden>Change</span></button><button id="clear-${slot}" class="extrude-clear" type="button" data-tooltip="Clear section profile" aria-label="Clear section profile">×</button></div><label class="extrude-row formula-field"><span>Position (%)</span><textarea id="${slot}-position" rows="1" aria-label="Section position (%)" data-tooltip="Position along the path; the last section must be at 100%">100</textarea></label><button class="sweep-remove-section" type="button" data-tooltip="Remove section">Remove section</button>`;
    this.panel.querySelector("#sweep-sections")!.append(row);this.addSelector(slot);
    const formula=new FormulaInput(this.field(slot+"-position"),"scalar",this.scene,()=>this.change(true));formula.load(percentage);this.formulas.set(slot,formula);
    this.canvasFields.set(slot,edgeField("sweep-canvas-"+slot,"%",formula,()=>{}));
    row.querySelector<HTMLButtonElement>(".sweep-remove-section")!.onclick=()=>{
      this.stations=this.stations.filter(s=>s!==slot);delete this.inputs[slot];this.selectors.delete(slot);this.formulas.delete(slot);this.canvasFields.delete(slot);formula.invalidate();row.remove();
      if(this.slot===slot)this.slot="profiles";this.change();
    };
    return slot;
  }
  get selection(){return this.inputs[this.slot]??[];}
  get profiles(){
    return this.surface && this.value("sweep-section")==="sections"
      ? [...this.inputs.profiles, ...this.stations.flatMap(slot=>this.inputs[slot])] : this.inputs.profiles;
  }
  get pending(){return this.previewPending;}
  get ready(){return !this.pending && this.validVersion===this.version && !!this.request;}
  get filter():SelectionFilter {
    return this.slot==="profiles" || this.slot.startsWith("section-")?(this.surface?"surfaceProfiles":"profiles"):this.slot==="path"||this.slot==="guide"?"curves":this.slot==="axis"?"axis":this.slot==="frame"?"support":this.slot==="support"?"faces":"bodies";
  }
  async seed(selection:SelectionItem[]){
    for(const item of selection){this.slot=this.surface?"profiles":item.kind==="helix"||item.kind==="sketchCurve"||item.kind==="edge"||(item.kind==="sketch" && this.sketches.get(item.id)?.spatial)?"path":"profiles";await this.select(item,true,true);}
    this.slot=this.inputs.profiles.length?"path":"profiles";this.change();
  }
  async select(pick?:SelectionItem | SelectionItem[],additive=false,seed=false){
    const item = Array.isArray(pick) ? pick[0] : pick;
    const sketch = item?.kind === "sketch" ? this.sketches.get(item.id) : undefined;
    const spatialPath = sketch?.spatial && (this.filter === "curves" || this.filter === "surfaceProfiles");
    if (this.disposed || (item && !spatialPath && !accepts(this.filter,item))) return;
    let items: SelectionItem[] = Array.isArray(pick) ? pick : item ? [item] : [];
    if (sketch) {
      if (sketch.spatial && !spatialPath) return;
      items = spatialPath || (this.filter==="surfaceProfiles" && !sketch.regions?.length) ? sketch.curves.map(c => ({kind:"sketchCurve", ref:c.entity}))
        : (sketch.regions ?? []).map(r => ({kind:"region", ref:r.region}));
    }
    const multi=(this.surface && this.slot.startsWith("section-")) || ["profiles","path","guide","support","targets"].includes(this.slot);
    this.inputs[this.slot]=selectGeometry(this.inputs[this.slot]??[],items,additive,multi,seed || Array.isArray(pick));
    this.savedPaths.delete(this.slot);if(this.slot==="axis")this.savedAxis=undefined;
    if(!seed)this.change();
  }
  private profileItems(profile: Profiles|ProfileRef):SelectionItem[]{
    return (Array.isArray(profile)?profile:[profile]).map(p=>"sketchId"in p?{kind:"region",ref:p}:{kind:"face",ref:p,revision:this.bodies.get(p.bodyId)?.revision??""});
  }
  private loadPath(slot:string,path:ConstructionPath){
    this.inputs[slot]=path.curves.map(c=>c.type==="helix"?{kind:"helix",id:c.helix.id}:c.type==="sketch"?{kind:"sketchCurve",ref:c.curve}:{kind:"edge",ref:c.edge});
    this.savedPaths.set(slot,path);this.field(slot+"-reverse").setAttribute("aria-pressed",String(!!path.reverse));
  }
  async load(feature: ToolInput){
    const op=feature.operation;
    if(op.type!=="sweep" && op.type!=="surfaceSweep")throw new Error("Expected a Sweep feature");
    this.editFeature=feature.id;
    let p: SurfaceSweepParameters;
    if(op.type==="surfaceSweep"){
      const input=op.inputs;
      if("curves" in input.profile)this.loadPath("profiles",input.profile);
      else this.inputs.profiles=this.profileItems(input.profile);
      for(const ref of input.additionalProfiles??[])this.inputs.profiles.push(...this.profileItems(ref));
      if(input.parameters)p=input.parameters;
      else {
        const scale=input.scale??1;
        const endPercent=typeof scale==="number"?100*scale: "("+ (typeof scale==="string"?scale:scale.expression)+") * 100";
        this.legacy={input,endPercent};
        p={orientation:input.guide?{type:"guide",path:input.guide}:input.fixed?{type:"fixedFrame"}:{type:"correctedFrenet"},
          placement:{alignment:"preserve"},section:endPercent===100?{type:"constant"}:{type:"scale",endPercent}};
      }
    }else{
      p=op.parameters;
      this.inputs.profiles=this.profileItems(op.inputs.profile);
      this.field("sweep-mode").value=op.parameters.mode??"newBody";
      this.inputs.targets=(op.inputs.targets??[]).map(b=>({kind:"body",id:b.id}));
      this.field("target-scope").value=op.inputs.targets?"selected":"all";
    }
    this.loadPath("path",op.inputs.path);
    const orientation=p.orientation??{type:"correctedFrenet"};this.field("sweep-orientation").value=orientation.type;
    if(orientation.type==="fixedFrame"&&orientation.frame){const f=orientation.frame;this.inputs.frame="bodyId"in f?[{kind:"face",ref:f,revision:this.bodies.get(f.bodyId)?.revision??""}]:[{kind:"plane",id:f.id}];}
    if(orientation.type==="fixedBinormal"){
      const axis=orientation.axis;this.savedAxis=axis;
      this.inputs.axis=axis.type==="construction"?[{kind:"axis",ref:axis.axis}]:axis.type==="global"?[{kind:"axis",ref:this.scene.construction.builtin.axes[axis.axis]}]:axis.type==="sketchLine"?[{kind:"sketchCurve",ref:axis.line}]:[{kind:"edge",ref:axis.edge}];
    }
    if(orientation.type==="supportSurface")this.inputs.support=orientation.faces.map(ref=>({kind:"face",ref,revision:this.bodies.get(ref.bodyId)?.revision??""}));
    if(orientation.type==="guide"){this.loadPath("guide",orientation.path);this.field("guide-contact").value=orientation.contact??"none";this.field("guide-correspondence").value=orientation.correspondence??"length";}
    this.field("sweep-alignment").value=p.placement?.alignment??"normalToPath";this.formulas.get("rotation")!.load(p.placement?.rotation??0);
    const section=p.section??{type:"constant"};this.field("sweep-section").value=section.type;
    if(section.type==="scale")this.formulas.get("end-percent")!.load(section.endPercent);
    if(section.type==="sections")for(const station of section.sections){const slot=this.addStation(station.percentage);if("curves" in station.profile)this.loadPath(slot,station.profile);else this.inputs[slot]=this.profileItems(station.profile);}
    this.field("sweep-transition").value=p.transition??"transformed";
    this.slot="profiles";this.change();
  }
  private updateForm(){
    const orientation=this.value("sweep-orientation"),section=this.value("sweep-section"),mode=this.value("sweep-mode");
    const show=(id:string,visible:boolean)=>{this.panel.querySelector<HTMLElement>("#"+id)!.hidden=!visible;};
    for(const [slot,visible]of [["frame",orientation==="fixedFrame"],["axis",orientation==="fixedBinormal"],["support",orientation==="supportSurface"],["guide",orientation==="guide"],["targets",mode!=="newBody"&&this.value("target-scope")==="selected"]]as const){show(slot+"-selection",visible);if(this.slot===slot&&!visible)this.slot="profiles";}
    show("scale-fields",section==="scale");show("sections-fields",section==="sections");show("targets-section",mode!=="newBody");
    if(this.slot.startsWith("section-")&&section!=="sections")this.slot="profiles";
    const incompatible=orientation==="guide"&&section==="scale"?"Guide orientation controls sizing; choose Constant or Multiple sections.":orientation==="guide"&&this.value("guide-contact")==="border"&&section==="sections"?"Contact on border requires one section.":this.value("sweep-transition")==="round"&&this.value("sweep-alignment")==="preserve"?"Round corners require perpendicular alignment.":"";
    this.panel.querySelector("#sweep-compatibility")!.textContent=incompatible;
    for(const[slot,selector]of this.selectors){
      selector.update(this.inputs[slot],slot===this.slot,this.sketches,this.bodies);
      if(this.surface && (slot==="profiles" || slot.startsWith("section-")))
        this.field<HTMLButtonElement>(slot+"-reverse").disabled=!this.inputs[slot].some(item=>accepts("curves",item));
    }
    this.panel.querySelector("#selection-hint")!.textContent=this.slot==="path"||this.slot==="guide"?"Double-click a curve for its tangent chain. Shift-click adds curves. Reverse changes the start.":this.slot==="support"?"Select faces containing the path. Shift-click adds faces.":this.slot==="frame"?"Select a plane or planar face, or leave empty to use the profile frame.":this.slot==="axis"?"Select an axis, straight sketch line or straight body edge.":this.slot==="targets"?"Select target bodies. Shift-click adds or removes.":this.surface?(section==="sections"?"Choose one chain, region or planar face per section. Double-click for a tangent chain.":"Select curves, regions or planar faces. Double-click for a tangent chain. Shift-click to add or remove profiles."):"Select closed sketch regions or planar faces.";
  }
  private change(live = false) {
    this.version++;
    this.validVersion = -1;
    this.failure.textContent = "";
    this.updateForm();
    if(!live)this.callbacks.handles();
    if (!live) this.callbacks.changed();
    if (!this.pending) this.previewTask = this.preview(live);
  }
  private path(slot:string,items=this.inputs[slot]):ConstructionPath {
    const saved=this.savedPaths.get(slot);
    const curves:ConstructionCurve[]=saved?saved.curves:items.map(i=>{if(i.kind==="helix")return{type:"helix",helix:{sceneId:this.scene.id,id:i.id}};if(i.kind==="sketchCurve")return{type:"sketch",curve:i.ref};if(i.kind==="edge")return{type:"edge",edge:i.ref};throw new Error("Select path curves.");});
    if(!curves.length)throw new Error(`Select the ${slot} path.`);
    return{curves,reverse:this.field(slot+"-reverse").getAttribute("aria-pressed")==="true"};
  }
  private profile(slot:string):Profiles {
    const items=this.inputs[slot];if(!items.length)throw new Error("Select a closed profile.");
    if(items.every(i=>i.kind==="region"))return items.map(i=>i.ref);
    if(items.every(i=>i.kind==="face"))return items.map(i=>i.ref);
    throw new Error("Select either sketch regions or planar faces for a profile.");
  }
  private surfaceProfile(slot:string):SurfaceSweepProfile {
    const items=this.inputs[slot];
    if(!items.length)throw new Error("Select a sweep section.");
    if(items.every(item=>accepts("curves",item)))return this.path(slot);
    if(items.length===1 && (items[0].kind==="region" || items[0].kind==="face"))return items[0].ref;
    throw new Error("Choose one connected curve chain, sketch region or planar face per section.");
  }
  private async build():Promise<Request>{
    if(!this.inputs.profiles.length)throw new Error(this.surface?"Select a sweep section.":"Select a closed profile.");
    const path=this.path("path");
    let orientation:SweepOrientation;const type=this.value("sweep-orientation") as SweepOrientation["type"];
    if(type==="fixedFrame"){const item=this.inputs.frame[0];orientation={type,...(item?.kind==="plane"?{frame:{sceneId:this.scene.id,id:item.id}}:item?.kind==="face"?{frame:item.ref}:{})};}
    else if(type==="fixedBinormal"){
      const item=this.inputs.axis[0];let axis=this.savedAxis;
      if(!axis)axis=item?.kind==="axis"?{type:"construction",axis:item.ref}:item?.kind==="sketchCurve"?{type:"sketchLine",line:item.ref}:item?.kind==="edge"?{type:"edge",edge:item.ref}:undefined;
      if(!axis)throw new Error("Select the binormal direction.");orientation={type,axis};
    }else if(type==="supportSurface")orientation={type,faces:this.inputs.support.filter(i=>i.kind==="face").map(i=>i.ref)};
    else if(type==="guide")orientation={type,path:this.path("guide"),contact:this.value("guide-contact")as"none"|"contact"|"border",correspondence:this.value("guide-correspondence")as"length"|"normalPlane"};
    else orientation={type};
    const sectionType = this.value("sweep-section");
    const fields = sectionType === "scale" ? ["end-percent"] : sectionType === "sections" ? this.stations : [];
    await Promise.all(["rotation", ...fields].map(id => this.formulas.get(id)!.evaluate()));
    const placement={alignment:this.value("sweep-alignment") as "normalToPath"|"preserve",
      rotation:this.formulas.get("rotation")!.expression as Formula<AngleUnit>};
    const transition=this.value("sweep-transition") as "transformed"|"miter"|"round";
    const edit=this.editFeature?{editFeature:this.editFeature}:{};
    if(this.surface){
      const curves=this.inputs.profiles.filter(item=>accepts("curves",item));
      const additionalProfiles=this.inputs.profiles.filter(item=>item.kind==="region" || item.kind==="face").map(item=>item.ref);
      const profile=sectionType==="sections" ? this.surfaceProfile("profiles")
        : curves.length ? this.path("profiles",curves) : additionalProfiles.shift()!;
      if(sectionType==="sections")additionalProfiles.length=0;
      let section:SurfaceSweepSection={type:"constant"};
      if(sectionType==="scale")section={type:"scale",endPercent:this.formulas.get("end-percent")!.expression as Formula<ScalarUnit>};
      if(sectionType==="sections")section={type:"sections",sections:this.stations.map(slot=>({
        profile:this.surfaceProfile(slot),percentage:this.formulas.get(slot)!.expression as Formula<ScalarUnit>
      }))};
      const base={sceneId:this.scene.id,profile,path,...(additionalProfiles.length?{additionalProfiles}:{}),...edit};
      // Keep untouched legacy features on the original placement law.
      const legacy=this.legacy?.input;
      if(legacy && !additionalProfiles.length && "curves" in profile && placement.alignment==="preserve" && placement.rotation===0 &&
          transition==="transformed" && orientation.type===(legacy.guide?"guide":legacy.fixed?"fixedFrame":"correctedFrenet") &&
          (orientation.type!=="fixedFrame" || !orientation.frame) &&
          (orientation.type!=="guide" || (orientation.contact==="none" && orientation.correspondence==="length"))){
        const value=section.type==="scale"?section.endPercent:section.type==="constant"?100:undefined;
        if((typeof value==="object"?value.expression:value)===this.legacy?.endPercent)
          return {...base,scale:legacy.scale,fixed:legacy.fixed,guide:orientation.type==="guide"?orientation.path:undefined};
      }
      return {...base,parameters:{orientation,section,placement,transition}};
    }
    const profile=this.profile("profiles");
    let section:SweepSection={type:"constant"};
    if(sectionType==="scale"){section={type:"scale",endPercent:this.formulas.get("end-percent")!.expression as Formula<ScalarUnit>};}
    if(sectionType==="sections"){
      const sections=[];for(const slot of this.stations){const value=this.profile(slot),p=Array.isArray(value)?value[0]!:value;if(Array.isArray(value)&&value.length!==1)throw new Error("Choose one profile per section.");sections.push({profile:p,percentage:this.formulas.get(slot)!.expression as Formula<ScalarUnit>});}
      section={type:"sections",sections};
    }
    const mode=this.value("sweep-mode") as "auto"|"newBody"|"join"|"cut"|"intersect";
    const targets=mode!=="newBody"&&this.value("target-scope")==="selected"?this.inputs.targets.filter(i=>i.kind==="body").map(i=>({sceneId:this.scene.id,id:i.id})):undefined;
    if(targets&&!targets.length)throw new Error("Select target bodies or choose All bodies.");
    return{profile,path,parameters:{orientation,section,placement,transition,mode},...(targets?{targets}:{}),...edit};
  }
  private updateHandles(request:Request) {
    const track=pathTrack(request.path,this.scene,this.sketches,this.bodies,this.guide);
    if(!track)return this.callbacks.handles();
    const {path,slide}=track;
    const profile=this.inputs.profiles[0];
    const sectionPoints="curves" in request.profile
      ? pathTrack(request.profile,this.scene,this.sketches,this.bodies,this.guide)?.path : undefined;
    let plane:Vector3, normal:Vector3, radial:Vector3, radius=0;
    if(profile.kind==="region" || (profile.kind==="sketchCurve" && !this.sketches.get(profile.ref.sketchId)?.spatial)){
      const proxy=this.sketches.get(profile.ref.sketchId);
      if(!proxy)return this.callbacks.handles();
      plane=new Vector3(...proxy.frame.origin);normal=new Vector3(...proxy.frame.normal);radial=new Vector3(...proxy.frame.u);
    }else if(profile.kind==="face"){
      const body=this.bodies.get(profile.ref.bodyId),face=body && sourceFace(body,profile.ref);
      const station=body && face && faceStation(body,face);
      if(!station)return this.callbacks.handles();
      plane=station.origin;normal=station.normal;radial=station.tangent;
    }else if(this.surface){
      normal=path[1].clone().sub(path[0]).normalize();
      const points=sectionPoints;
      plane=points?.[0]??path[0];
      radial=(points?.at(-1)?.clone().sub(plane)??new Vector3(1,0,0)).projectOnPlane(normal);
      if(radial.lengthSq()<1e-12)radial=new Vector3(0,1,0).projectOnPlane(normal);
      if(radial.lengthSq()<1e-12)radial=new Vector3(0,0,1).projectOnPlane(normal);
      radial.normalize();
    }else return this.callbacks.handles();
    const multiple=request.parameters?.section?.type==="sections";
    const origin=path[0].clone();
    if(!multiple){
      // Single profiles can attach in the middle or at the far end of the spine.
      let closest=Infinity;
      for(let i=1;i<path.length;i++){
        const a=path[i-1].clone().sub(plane).dot(normal),b=path[i].clone().sub(plane).dot(normal);
        const t=a===b?0:Math.min(1,Math.max(0,a/(a-b)));
        const gap=Math.abs(a+(b-a)*t);
        if(gap<closest){origin.copy(path[i-1]).lerp(path[i],t);closest=gap;}
      }
      origin.addScaledVector(normal,plane.clone().sub(origin).dot(normal));
    }
    if(profile.kind==="region"){
      const proxy=this.sketches.get(profile.ref.sketchId)!;
      const region=proxy.regions?.find(r=>r.region.id===profile.ref.id);
      for(const p of region?.boundary??[])radius=Math.max(radius,new Vector3(...p).sub(origin).projectOnPlane(normal).length());
    }
    for(const point of sectionPoints??[])radius=Math.max(radius,point.clone().sub(origin).projectOnPlane(normal).length());
    const angle=this.canvasFields.get("rotation")!,field=angle.field;
    angle.input.setAttribute("aria-label","Profile rotation formula");
    const handles:ToolHandle[]=[{
      id:"sweep-path",kind:"length",style:"point",label:"Sweep path",origin:origin.toArray(),
      direction:normal.toArray(),tangent:radial.toArray(),value:0,unit:"mm",change(){},
      inputs:[{element:this.pivot,offset:[0,0]},track.input],
    },{
      id:"sweep-rotation",kind:"angle",label:"Rotate sweep profile",origin:origin.toArray(),direction:radial.toArray(),
      tangent:normal.clone().cross(radial).toArray(),value:field.value,unit:field.unit,min:-Infinity,max:Infinity,
      revolve:{radius,side:1,symmetric:false},inputs:[{element:angle.element,offset:[0,0]}],
      change:value=>field.setFromHandle(value,angle.input),
    }];
    if(multiple && this.stations.length>1 && track.orient()){
      const positions=this.stations.map(slot=>this.formulas.get(slot)!.value/100);
      this.stations.slice(0,-1).forEach((slot,i)=>{
        const at=positions[i],j=slide.findIndex(sample=>sample.at>=at);
        if(j<1)return;
        const t=(at-slide[j-1].at)/(slide[j].at-slide[j-1].at);
        const point=path[j-1].clone().lerp(path[j],t),entry=this.canvasFields.get(slot)!;
        const min=(positions[i-1]??0)+.001,max=positions[i+1]-.001;
        if(min>max)return;
        entry.input.setAttribute("aria-label","Sweep section "+(i+1)+" position formula");
        handles.push({id:"sweep-"+slot,kind:"length",label:"Sweep section "+(i+1)+" position",origin:point.toArray(),
          direction:path[j].clone().sub(path[j-1]).normalize().toArray(),tangent:radial.toArray(),unit:"scalar",
          value:at,min,max,edge:{slide},artwork:positionGrip,inputs:[{element:entry.element,offset:[0,-49]}],
          change:value=>entry.field.setFromHandle(100*Math.max(min,Math.min(max,value)),entry.input)});
      });
    }
    this.callbacks.handles(handles);
  }
  private async sweepPreview(request:Request,current:()=>boolean) {
    const run=(draft?:true)=>"sceneId" in request
      ? this.transport.request("surface.sweep",{...request,preview:true,draft})
      : this.transport.request("solid.sweep",{...request,preview:true,draft});
    const draft=await run(true);
    if(!current() || !("revision" in draft))return;
    const bodies=[...draft.newSolids,...draft.affectedSolids,...(draft.newSurfaces??[]),...(draft.affectedSurfaces??[])];
    const proxies=await Promise.all(bodies.map(body=>this.scene.getProxyFor(body,{preview:true,revision:draft.revision})));
    if(!current())return;
    this.callbacks.preview(proxies);
    const hint=this.panel.querySelector("#selection-hint")!;
    hint.textContent="Checking the sweep for intersections…";
    // Let the draft paint and coalesce changes before the engine starts the full check.
    await new Promise(resolve=>setTimeout(resolve,65));
    if(!current())return;
    try {
      return await run();
    } catch(error) {
      if(!current())return;
      if(!(error instanceof CoreError))throw error;
      const faults=error.details?.sweepFaces;
      if(!faults?.length)throw error;
      this.callbacks.preview(proxies.map((proxy,index)=>({
        ...proxy,sweepFaults:faults.filter(([body])=>body===index).map(([,face])=>face),
      })));
      this.failure.textContent=error.message+" The affected faces are highlighted.";
      this.callbacks.status(error.message);
      await this.callbacks.discardPreview().catch(()=>{});
      return;
    } finally {
      if(current())this.updateForm();
    }
  }
  private async preview(live = false) {
    if (this.pending || !this.active || this.disposed) return;
    this.previewPending = true;
    this.callbacks.changed(true);
    if (live) await new Promise(requestAnimationFrame);
    const version = this.version;
    try{
      if (!this.active || this.disposed) return;
      const request=await this.build();if(version!==this.version||!this.active||this.disposed)return;
      this.updateHandles(request);
      const current=()=>version===this.version && this.active && !this.disposed;
      const result=await this.sweepPreview(request,current);
      if(!result || !current())return;
      if(!("revision"in result)||result.operation.type!==(this.surface?"surfaceSweep":"sweep"))throw new Error("Expected a Sweep preview");
      if(version!==this.version||!this.active||this.disposed)return;
      const meshes=await Promise.allSettled([...result.newSolids,...result.affectedSolids,...(result.newSurfaces??[]),...(result.affectedSurfaces??[])].map(body=>this.scene.getProxyFor(body,{preview:true,revision:result.revision})));
      if(version!==this.version||!this.active||this.disposed)return;
      const proxies=meshes.map(m=>{if(m.status==="rejected")throw m.reason;return m.value;});
      this.request=request;this.validVersion=version;this.callbacks.preview(proxies,result.removedSolids.map(b=>b.id));this.callbacks.status("Sweep preview");
    }catch(error){if(version===this.version&&this.active&&!this.disposed){this.validVersion=-1;this.callbacks.preview();this.failure.textContent=error instanceof Error?error.message:String(error);this.callbacks.status(this.failure.textContent);await this.callbacks.discardPreview();}}
    finally {
      this.previewPending = false;
      if (this.active && !this.disposed && version !== this.version) this.previewTask = this.preview();
      else this.callbacks.changed(true);
    }
  }
  get reviewInputs() { return this.request; }
  async apply(){if(!this.ready||!this.request)throw new Error("Wait for a valid preview before applying.");return "sceneId" in this.request?this.transport.request("surface.sweep",this.request):this.transport.request("solid.sweep",this.request);}
  async cancel(){this.close(false);await this.previewTask;await this.callbacks.discardPreview();}
  suspend(){this.active=false;this.version++;this.callbacks.handles();}
  resume(){this.active=true;this.updateForm();this.change();}
  close(discard = true) {
    this.disposed = true;
    this.version++;
    for (const field of this.formulas.values()) field.invalidate();
    this.callbacks.handles();
    if (discard) void this.previewTask?.then(() => this.callbacks.discardPreview()).catch(error => this.callbacks.status(String(error)));
  }
}
