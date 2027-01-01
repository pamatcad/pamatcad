import { curveOf, selectionForCurve, surfaceLabel } from "./surface";
import { FormulaInput } from "../formula-input";
import type { ToolInput } from "../tool-window";
import type { BodyProxy, Formula, ConstructionCurve, ConstructionPath, Loft, LoftContinuity, LoftEnd, LoftConnection, LoftSection, SurfaceLoftSection, Parameters, Scene, SketchProxy, Transport } from "@pamatcad/sdk";
import { accepts, changeSelection, selectionKey, type SelectionFilter, type SelectionItem } from "../selection";
import { bodyLabel, bodyMetadata, GeometrySelector, selectGeometry } from "../geometry-selector";
import type { ToolHandle } from "../tool-handles";
import loftGuides from "../icons/handle-loft.svg?raw";
import { draggedPairing, profileTrack, type ProjectLoftPoint } from "./loft-drag";
import "./loft.css";

type Request = Parameters<"solid.loft"> | Parameters<"surface.loft">;
type Section = SurfaceLoftSection & {
  offset?: number; points?: [number,number][]; continuity?: LoftContinuity; strength?: Formula<"scalar">;
};
type Callbacks = { project: ProjectLoftPoint; changed(live?: boolean): void; discardPreview(): Promise<void>; preview(bodies?: BodyProxy[], removed?: string[]): void; handles(items?: ToolHandle[]): void; status(text: string): void };

export class LoftTool {
  private sections: Section[] = [];
  private shiftedSection?: { index: number; section: Section };
  private rails: ConstructionPath[] = [];
  private targets: SelectionItem[] = [];
  private index = -1;
  private railIndex = -1;
  private walls = new Map<string, Extract<LoftEnd, {faces: unknown}>>();
  private strength: FormulaInput;
  private strengthRow?: Section;
  private slot: "points" | "profiles" | "curves" | "bodies" | "faces" = "profiles";
  private supportEdge = -1;
  private cancelDrag?: () => void;
  private activeSource?: number;
  private connections: LoftConnection[][] = [];
  private targetSelector: GeometrySelector;
  private version = 0;
  private validVersion = -1;
  private previewPending = false;
  private active = true;
  private disposed = false;
  private previewTask?: Promise<void>;
  private request?: Request;
  private failure: HTMLElement;
  editFeature?: string;

  constructor(readonly panel: HTMLElement, private scene: Scene, private transport: Transport,
    private sketches: Map<string, SketchProxy>, private bodies: Map<string, BodyProxy>, private callbacks: Callbacks, private surface = false) {
    this.button("loft-pick-point").onclick=()=>{this.slot="points";this.index=-1;this.refresh();};
    this.strength=new FormulaInput(this.field("loft-strength") as HTMLTextAreaElement,"scalar",scene,()=>{
      if(!this.strengthRow)return;
      this.strengthRow.strength=this.strength.expression as Formula<"scalar">;
      this.change(true);
    });
    if (surface) {
      this.selectField("loft-mode").value="newBody";
      this.selectField("loft-mode").closest<HTMLElement>("section")!.hidden=true;
      this.button("loft-reverse").onclick=()=>{
        const section=this.sections[this.index];
        if (section && "curves" in section) {
          section.reverse=!section.reverse;
          delete section.points;
          this.change();
        }
      };
    }
    this.failure = this.field("loft-error");
    this.button("loft-pick-profile").onclick = () => { this.slot = "profiles"; if (this.surface) this.index=-1; this.refresh(); };
    this.button("loft-up").onclick = () => this.move(-1);
    this.button("loft-down").onclick = () => this.move(1);
    this.button("loft-remove-profile").onclick = () => {
      this.walls.delete(selectionKey(this.profileItem(this.sections[this.index])));
      this.sections.splice(this.index, 1); this.index = Math.min(this.index, this.sections.length-1); this.change();
    };
    this.button("loft-auto").onclick = () => {
      const section=this.sections[this.index];
      delete section.points; delete section.offset; this.change();
    };
    this.button("loft-use-rails").onclick = () => {
      for (const section of this.sections) { delete section.points; delete section.offset; }
      this.change();
    };
    this.button("loft-add-rail").onclick = () => {
      this.rails.push({curves:[]}); this.railIndex = this.rails.length-1; this.slot = "curves"; this.change();
    };
    this.button("loft-remove-rail").onclick = () => {
      this.rails.splice(this.railIndex,1); this.railIndex = Math.min(this.railIndex,this.rails.length-1);
      if (this.railIndex<0) this.slot="profiles";
      this.change();
    };
    this.targetSelector = new GeometrySelector(panel,"targets",()=>{this.slot="bodies";this.refresh();},()=>{
      this.targets=[];this.slot="bodies";this.change();
    });
    this.selectField("loft-mode").onchange = this.selectField("target-scope").onchange = () => this.change();
    this.updateForm();
  }
  private field(id:string) { return this.panel.querySelector<HTMLElement>("#"+id)!; }
  private button(id:string) { return this.field(id) as HTMLButtonElement; }
  private selectField(id:string) { return this.field(id) as HTMLSelectElement; }
  private profileItem(section:Section):SelectionItem {
    if ("point" in section) {
      const p=section.point;
      return p.type==="construction"?{kind:"point",ref:p.point}:p.type==="sketch"?{kind:"sketchPoint",ref:p.point}:{kind:"vertex",ref:p.vertex};
    }
    if ("curves" in section) return selectionForCurve(section.curves[0]);
    const {profile}=section;
    return "sketchId" in profile ? {kind:"region",ref:profile} : {kind:"face",ref:profile,revision:this.bodies.get(profile.bodyId)?.revision??""};
  }
  get profiles() {return this.sections.flatMap(section=>"curves" in section ? section.curves.map(selectionForCurve) : [this.profileItem(section)]);}
  get selection() {
    if(this.slot==="bodies")return this.targets;
    if(this.slot==="curves")return this.rails[this.railIndex]?.curves.map(selectionForCurve)??[];
    const section=this.sections[this.index];
    if(this.slot==="faces" && section && !this.surface) {
      const wall=this.walls.get(selectionKey(this.profileItem(section)));
      return wall?.faces.map(ref=>({kind:"face" as const,ref,revision:this.bodies.get(ref.bodyId)?.revision??""}))??[];
    }
    if(this.slot==="faces" && section && "curves" in section && section.curves[this.supportEdge])
      return [selectionForCurve(section.curves[this.supportEdge])];
    return !section?[]:"curves" in section?section.curves.map(selectionForCurve):[this.profileItem(section)];
  }
  get filter():SelectionFilter {return this.surface && this.slot==="profiles" ? "surfaceProfiles" : this.slot;}
  get pending(){return this.previewPending;}
  get ready(){return !this.pending && this.validVersion===this.version && !!this.request;}
  async seed(items:SelectionItem[]) {
    for(const item of items){
      if(accepts("points",item))this.slot="points";
      await this.select(item,true,true);
    }
    this.change();
  }
  async load(feature: ToolInput) {
    if (this.surface && feature.operation.type==="surfaceLoft") {
      this.editFeature=feature.id;
      const {sections,rails,smooth}=feature.operation.inputs;
      this.sections=structuredClone(sections);
      this.rails=structuredClone(rails??[]);
      this.sections.forEach((s,i)=>{
        if(!("point" in s))s.continuity??=smooth && i>0 && i<sections.length-1 ? "g1" : "g0";
      });
      this.index=this.sections.length-1;
      this.railIndex=this.rails.length-1;
      this.change();
      return;
    }
    if(feature.operation.type!=="loft" || this.surface)throw new Error("Expected a Loft feature");
    const {inputs} = feature.operation;
    this.editFeature=feature.id;
    this.sections=structuredClone(inputs.sections);this.rails=structuredClone(inputs.rails??[]);
    this.walls.clear();
    this.sections.forEach((section, i) => {
      if ("point" in section || section.continuity) return;
      const end = i === 0 ? inputs.start : i === this.sections.length-1 ? inputs.end : undefined;
      if (end?.type === "tangent" || end?.type === "curvature") {
        this.walls.set(selectionKey(this.profileItem(section)), end);
        section.continuity = end.type === "tangent" ? "g1" : "g2";
      } else if (end?.type === "normal" || (inputs.smooth && i > 0 && i < this.sections.length-1)) {
        section.continuity = "g1";
      }
    });
    this.targets=(inputs.targets??[]).map(b=>({kind:"body",id:b.id}));
    this.selectField("loft-mode").value=inputs.mode??"newBody";
    this.selectField("target-scope").value=inputs.targets?"selected":"all";
    this.index=this.sections.length-1;this.railIndex=this.rails.length-1;this.change();
  }
  async select(item?:SelectionItem | SelectionItem[],additive=false,seed=false) {
    const previous = this.shiftedSection;
    this.shiftedSection = undefined;
    if (Array.isArray(item)) {
      if (this.disposed || !item.length || item.some(i => !accepts(this.filter, i))) return;
      // The first Shift-click may have removed the section or a curve with a support face.
      if (previous && this.slot === "profiles" && "curves" in previous.section) {
        this.index = previous.index;
        this.sections.splice(this.index, previous.section.curves.length === 1 ? 0 : 1, previous.section);
      }
      const section = this.slot === "profiles" ? this.sections[this.index] : undefined;
      const row = this.slot === "curves" ? this.rails[this.railIndex] : section;
      if (!row || !("curves" in row)) return;
      const existing = new Map(row.curves.map((c, i) => [selectionKey(selectionForCurve(c)), i]));
      const next = selectGeometry(row.curves.map(selectionForCurve), item, additive, true, true);
      if (section && "curves" in section) {
        const supports = section.supports;
        if (supports) section.supports = next.map(i => supports[existing.get(selectionKey(i)) ?? -1] ?? null);
        delete section.points;
      }
      row.curves = next.map(i => row.curves[existing.get(selectionKey(i)) ?? -1] ?? curveOf(i, this.scene.id));
      this.change();
      return;
    }
    if(this.disposed || !item || !accepts(this.filter,item))return;
    if(this.slot==="faces") {
      const row=this.sections[this.index];
      if(item.kind!=="face" || !row)return;
      if(!this.surface){
        const wall=this.walls.get(selectionKey(this.profileItem(row)));
        if(!wall)return;
        wall.faces=changeSelection(this.selection,item,true).filter(i=>i.kind==="face").map(i=>i.ref);
        this.change();
        return;
      }
      if(!("curves" in row))return;
      const curve=row.curves[this.supportEdge], picked=item, ref=picked.ref;
      if(curve?.type!=="edge")return;
      const face=this.bodies.get(curve.edge.bodyId)?.faces.find(f=>
        "faceKey" in ref ? f.faceKeys.includes(ref.faceKey) : selectionKey(picked)===selectionKey({kind:"face",ref:f.face,revision:picked.revision}));
      if(!face?.edgeIds.includes(curve.edge.edgeId)) {
        this.callbacks.status("Pick a face adjoining the highlighted edge.");
        return;
      }
      row.supports??=[];
      while(row.supports.length<=this.supportEdge)row.supports.push(null);
      row.supports[this.supportEdge]=ref;
      this.slot="profiles";
    } else if(this.slot==="points") {
      if(item.kind==="point")this.sections.push({point:{type:"construction",point:item.ref}});
      else if(item.kind==="sketchPoint")this.sections.push({point:{type:"sketch",point:item.ref}});
      else if(item.kind==="vertex")this.sections.push({point:{type:"vertex",vertex:item.ref}});
      else return;
      this.index=this.sections.length-1;
      this.slot="profiles";
    } else if(this.slot==="profiles") {
      const region=item.kind==="sketch"?this.sketches.get(item.id)?.regions:undefined;
      if(region?.length===1)item={kind:"region",ref:region[0].region};
      if (item.kind==="region" || item.kind==="face") {
        const key=selectionKey(item);
        this.index=this.sections.findIndex(s=>selectionKey(this.profileItem(s))===key);
        if(this.index<0){this.sections.push({profile:item.ref});this.index=this.sections.length-1;}
      } else if (this.surface) {
        const curves: ConstructionCurve[]=item.kind==="sketch"
          ? (this.sketches.get(item.id)?.curves??[]).filter(c=>!c.construction).map(c=>({type:"sketch",curve:c.entity}))
          : [curveOf(item,this.scene.id)];
        if(!curves.length)return;
        const row=this.sections[this.index];
        if (additive && !seed && row && "curves" in row) {
          for(const curve of curves){
            const key=selectionKey(selectionForCurve(curve));
            const j=row.curves.findIndex(c=>selectionKey(selectionForCurve(c))===key);
            if(j<0)row.curves.push(curve);
            else {
              if (curves.length === 1) this.shiftedSection = {index: this.index, section: {...row, curves: [...row.curves], supports: row.supports?.slice()}};
              row.curves.splice(j,1);row.supports?.splice(j,1);
            }
          }
          delete row.points;
          if (!row.curves.length) {
            this.sections.splice(this.index,1);
            this.index=Math.min(this.index,this.sections.length-1);
          }
        } else {
          const key=selectionKey(selectionForCurve(curves[0]));
          this.index=this.sections.findIndex(s=>"curves" in s && s.curves.some(c=>selectionKey(selectionForCurve(c))===key));
          if(this.index<0){this.sections.push({curves});this.index=this.sections.length-1;}
        }
      } else return;
    } else if(this.slot==="curves"){
      const rail=this.rails[this.railIndex];
      if(!rail || (item.kind!=="helix" && item.kind!=="sketchCurve" && item.kind!=="edge"))return;
      const key=selectionKey(item);
      const i=rail.curves.findIndex(c=>selectionKey(selectionForCurve(c))===key);
      if(i<0)rail.curves.push(curveOf(item,this.scene.id));
      else if(additive)rail.curves.splice(i,1);
    } else this.targets=changeSelection(this.targets,item,additive);
    if(!seed)this.change();
  }
  private move(step:number) {
    const next=this.index+step;
    const [section]=this.sections.splice(this.index,1);
    this.sections.splice(next,0,section);this.index=next;this.change();
  }
  private refresh(){this.updateForm();this.showConnections();this.callbacks.changed();}
  private list(id:string,labels:string[],active:number,select:(i:number)=>void) {
    this.field(id).replaceChildren(...labels.map((text,i)=>{
      const button=document.createElement("button");button.type="button";button.textContent=text;
      button.setAttribute("aria-pressed",String(i===active));button.onclick=()=>select(i);return button;
    }));
  }
  private updateForm(){
    const bodyMode=this.selectField("loft-mode").value!=="newBody";
    const selectedTargets=bodyMode && this.selectField("target-scope").value==="selected";
    if(!selectedTargets && this.slot==="bodies")this.slot="profiles";
    this.field("targets-section").hidden=!bodyMode;this.field("targets-selection").hidden=!selectedTargets;
    this.targetSelector.update(this.targets,this.slot==="bodies",this.sketches,this.bodies);
    const names=bodyMetadata.get(this.bodies);
    const labels=this.sections.map((section,i)=>{
      if("curves" in section) {
        const n=section.curves.length, item=this.profileItem(section);
        const prefix=(i+1)+". ";
        if (item.kind==="sketchCurve" && section.curves.every(c=>c.type==="sketch" && c.curve.sketchId===item.ref.sketchId)) {
          const index=[...this.sketches.keys()].indexOf(item.ref.sketchId)+1;
          const curve=this.sketches.get(item.ref.sketchId)?.curves.findIndex(c=>c.entity.id===item.ref.id) ?? -1;
          return prefix+(names?.[item.ref.sketchId]?.name??"Sketch "+index)+", "+(n===1 ? (curve>=0 ? "curve "+(curve+1) : "1 curve") : n+" curves");
        }
        if (n===1 && item.kind==="edge") {
          return prefix+(surfaceLabel(item,this.bodies) ?? bodyLabel(item.ref.bodyId,this.bodies)+", edge "+(item.ref.edgeId+1));
        }
        return prefix+(n===1 && item.kind==="helix" ? names?.[item.id]?.name ?? "Helix" : n+" curves");
      }
      if("point" in section){
        const p=section.point;
        const name=p.type==="construction"?(names?.[p.point.id]?.name??"Point "+p.point.id):p.type==="vertex"?"Vertex "+p.vertex.vertexId:
          (names?.[p.point.sketchId]?.name??"Sketch "+([...this.sketches.keys()].indexOf(p.point.sketchId)+1))+", point "+((this.sketches.get(p.point.sketchId)?.points.findIndex(q=>q.entity.id===p.point.id)??-1)+1);
        return (i+1)+". "+name;
      }
      const {profile}=section;
      const label=surfaceLabel(this.profileItem(section),this.bodies);
      if (label) return (i+1)+". "+label;
      if("sketchId" in profile) {
        const index=[...this.sketches.keys()].indexOf(profile.sketchId)+1;
        const region=(this.sketches.get(profile.sketchId)?.regions??[]).findIndex(r=>r.region.id===profile.id)+1;
        return (i+1)+". "+(names?.[profile.sketchId]?.name??"Sketch "+index)+", "+(names?.[profile.sketchId+"/"+profile.id]?.name??"Region "+region);
      }
      return (i+1)+". "+bodyLabel(profile.bodyId,this.bodies)+", Face "+("faceId" in profile?profile.faceId:((this.bodies.get(profile.bodyId)?.faces.findIndex(f=>"faceKey" in profile && f.faceKeys.includes(profile.faceKey))??-1)+1));
    });
    let pickingSupport=false;
    this.field("loft-profiles").replaceChildren(...labels.map((label, i) => {
      const row=document.createElement("div");
      row.className="loft-profile-row";
      const button=document.createElement("button");
      button.type="button"; button.textContent=label;
      button.setAttribute("aria-pressed", String(i===this.index));
      button.onclick=()=>{this.index=i;this.slot="profiles";this.refresh();};
      const section=this.sections[i], key=selectionKey(this.profileItem(section));
      if("point" in section){
        const tip=document.createElement("span");
        tip.textContent="Sharp tip";
        row.append(button,tip);
        return row;
      }
      const endpoint=i===0 || i===this.sections.length-1;
      const select=document.createElement("select");
      select.setAttribute("aria-label", "Continuity for profile "+(i+1));
      select.title=endpoint ? "Match a straight extension perpendicular to this profile" : "Continuity between the spans meeting at this profile";
      for(const [text,value] of [["G0 · Position","g0"],["G1 · Tangent","g1"],["G2 · Curvature","g2"]]){
        select.add(new Option(text,value));
      }
      const wall=endpoint ? this.walls.get(key) : undefined;
      if(endpoint && !this.surface){
        select.add(new Option("G1 Tangent to wall","tangent"));
        select.add(new Option("G2 Curvature to wall","curvature"));
        select.title="Match the profile normal or select adjoining walls for tangent or curvature continuity.";
      }
      select.value=wall?.type ?? section.continuity ?? "g0";
      row.append(button,select);
      if(wall){
        const container=document.createElement("div"), slot="loft-walls-"+i;
        GeometrySelector.populate(container,slot,"Walls for profile "+(i+1),"Select walls for profile "+(i+1));
        row.append(container.querySelector(".extrude-pick-group")!);
        const activate=()=>{this.index=i;this.slot="faces";};
        const selector=new GeometrySelector(row,slot,()=>{activate();this.refresh();},()=>{
          wall.faces=[];activate();this.change();
        },item=>surfaceLabel(item,this.bodies));
        const active=this.index===i && this.slot==="faces";
        pickingSupport ||= active;
        selector.update(wall.faces.map(ref=>({kind:"face",ref,revision:this.bodies.get(ref.bodyId)?.revision??""})),
          active,this.sketches,this.bodies,undefined,"Select adjoining walls…");
      }
      let missing=-1;
      if(endpoint && "curves" in section) {
        for(const [j,curve] of section.curves.entries()) {
          if(curve.type!=="edge")continue;
          const {edge}=curve, body=this.bodies.get(edge.bodyId);
          const adjacent=body?.faces.filter(f=>f.edgeIds.includes(edge.edgeId));
          const shared=(adjacent?.length || curve.faces?.length || 0)>1;
          select.title="G1 follows the adjoining face. G2 also matches its curvature.";
          if(!shared)continue;
          const face=section.supports?.[j];
          if(!face && missing<0)missing=j;
          if(select.value==="g0")continue;
          const group=this.field("targets-selection").querySelector<HTMLElement>(".extrude-pick-group")!.cloneNode(true) as HTMLElement;
          const [pick,clear]=group.querySelectorAll("button");
          const slot="loft-support-"+i+"-"+j, title="support for profile "+(i+1)+", edge "+(edge.edgeId+1);
          pick.id="pick-"+slot;clear.id="clear-"+slot;
          pick.setAttribute("aria-label","Select "+title);clear.setAttribute("aria-label","Clear "+title);
          clear.dataset.tooltip="Clear support face";
          pick.querySelector(".extrude-pick-label")!.textContent="Pick face for edge "+(edge.edgeId+1);
          row.append(group);
          const activate=()=>{this.index=i;this.supportEdge=j;this.slot="faces";};
          const selector=new GeometrySelector(row,slot,()=>{activate();this.refresh();},()=>{
            if(section.supports)section.supports[j]=null;
            activate();this.change();
          },item=>surfaceLabel(item,this.bodies));
          const active=this.slot==="faces" && this.index===i && this.supportEdge===j;
          pickingSupport ||= active;
          selector.update(face?[{kind:"face",ref:face,revision:body?.revision??""}]:[],active,this.sketches,this.bodies);
        }
      }
      select.onchange=()=>{
        if(select.value==="tangent" || select.value==="curvature"){
          this.walls.set(key,{type:select.value,faces:wall?.faces??[]});
          section.continuity=select.value==="tangent"?"g1":"g2";
          this.index=i;this.slot="faces";
          this.change();
          return;
        }
        this.walls.delete(key);
        section.continuity=select.value as LoftContinuity;
        if(select.value==="g0")delete section.strength;
        this.slot="profiles";this.index=i;
        if(select.value!=="g0" && missing>=0){this.slot="faces";this.supportEdge=missing;}
        this.change();
      };
      return row;
    }));
    if(this.slot==="faces" && !pickingSupport)this.slot="profiles";
    this.list("loft-rails",this.rails.map((r,i)=>"Rail "+(i+1)+" · "+r.curves.length+" curves"),this.slot==="curves"?this.railIndex:-1,i=>{
      this.railIndex=i;this.slot="curves";this.refresh();
    });
    this.button("loft-up").disabled=this.index<=0;this.button("loft-down").disabled=this.index<0 || this.index===this.sections.length-1;
    this.button("loft-remove-rail").disabled=this.railIndex<0;
    this.button("loft-remove-profile").disabled=this.index<0;
    const section=this.sections[this.index];
    this.button("loft-pick-point").setAttribute("aria-pressed",String(this.slot==="points"));
    const smooth=section?.continuity==="g1" || section?.continuity==="g2";
    this.field("loft-strength-row").hidden=!smooth;
    if(smooth && this.strengthRow!==section)this.strength.load(section.strength??100);
    this.strengthRow=smooth?section:undefined;
    this.button("loft-reverse").hidden=!section || !("curves" in section);
    this.button("loft-reverse").setAttribute("aria-pressed",String(!!section && "curves" in section && !!section.reverse));
    this.button("loft-auto").disabled=!(section?.points?.length || section?.offset!==undefined);
    this.button("loft-pick-profile").setAttribute("aria-pressed",String(this.slot==="profiles"));
    this.field("selection-hint").textContent=this.slot==="points"?"Pick a sketch point, construction point or vertex for a sharp end.":this.slot==="faces" ? (this.surface?"Pick the adjoining face to follow at the highlighted edge.":"Select the walls adjoining the entire profile. Click again to remove a wall.") : this.slot==="profiles"?(this.surface?"Pick curves, regions or faces in order. Double-click for a tangent chain. Shift-click to edit a section.":"Pick closed planar profiles in order."):this.slot==="curves"?"Double-click for a tangent chain. Shift-click a curve to remove it from this rail.":"Pick target bodies. Shift-click to add or remove.";
  }
  private showConnections() {
    if(this.cancelDrag)return;
    const points=this.connections.map(row=>row.filter(point=>point.editable));
    if(this.index<0){this.callbacks.handles();return;}
    const current=points[this.index]?.length ? points[this.index] : points.find(row=>row.length);
    if(!current?.length){this.callbacks.handles();return;}
    // The preview supplies the same ordered sources on each profile, even across a wrapped seam.
    const open=current.at(-1)?.parameter===1;
    const locked=(p:LoftConnection)=>p.guided || (open && (p.parameter===0 || p.parameter===1));
    let active=current.findIndex(p=>p.source===this.activeSource && !locked(p));
    if(active<0)active=current.findIndex(p=>!locked(p));
    const guides=document.createElement("div");
    guides.className="loft-guides";guides.innerHTML=loftGuides;
    const outlines=guides.querySelector("#loft-profiles-outline")!, links=guides.querySelector("#loft-links")!;
    const match=guides.querySelector("#loft-match")!, arrows=guides.querySelector("#loft-arrows")!;
    const paths=current.map(()=>{
      const path=document.createElementNS("http://www.w3.org/2000/svg","polyline");
      links.append(path);return path;
    });
    const profiles=this.connections.map((row,index)=>{
      const outline=document.createElementNS("http://www.w3.org/2000/svg",open?"polyline":"polygon");
      outlines.append(outline);
      const track=profileTrack(row);
      const pins=points[index].map((point,i):ToolHandle=>{
        const button=document.createElement("button");
        button.type="button";button.textContent=String(i+1);
        button.disabled=locked(point);
        // Keep the new reference pins out of the way when picking rails and target bodies.
        button.inert=this.slot!=="profiles" && index!==this.index;
        const label=(point.guided?"Rail intersection ":locked(point)?"Section endpoint ":"Drag connection point ")+(i+1)+" on profile "+(index+1);
        button.setAttribute("aria-label",label);button.dataset.tooltip=label;
        button.onpointerdown=e=>{
          if(e.button!==0 || this.cancelDrag || locked(point))return;
          select(index,i);
          this.startDrag(e,button,track,points[index],point,pins,handles);
        };
        button.onclick=e=>{if(e.detail===0 && !this.cancelDrag)select(index,i);};
        return {id:"loft-connection-"+index+"-"+i,kind:"length",style:"point",label,origin:point.position,
          direction:[1,0,0],tangent:[0,1,0],value:point.parameter,unit:"mm",inputs:[{element:button,offset:[0,0]}],change(){}};
      });
      return {outline,track,pins};
    });
    const handles=profiles.flatMap(profile=>profile.pins);
    const pinCount=handles.length;
    const select=(index:number,i:number)=>{
      const switched=index!==this.index;
      this.index=index;active=i;this.activeSource=points[index][i]?.source;
      if(switched){this.updateForm();this.callbacks.changed();}
      profiles.forEach(({outline,pins},row)=>{
        outline.classList.toggle("selected",row===index);
        pins.forEach((pin,column)=>{
          const button=pin.inputs![0].element;
          button.className=row===index?"loft-pin loft-connection":"loft-pin loft-reference";
          button.setAttribute("aria-pressed",String(row===index && column===active));
        });
      });
      handles.length=pinCount;
      const field=this.strength, section=this.strengthRow;
      if(section && this.slot==="profiles"){
        const original=section.strength??100;
        const percent=typeof original==="number"?original:typeof original==="object"?original.computed.value:field.value;
        for(const [side,[origin,vector]] of (this.connections[index][0].tangents??[]).entries()){
          const length=Math.hypot(...vector);
          if(!(length>0 && percent>0))continue;
          handles.push({
            id:"loft-influence-"+index+"-"+side,kind:"length",unit:"scalar",label:"Tangent influence for profile "+(index+1),
            origin,direction:vector.map(v=>v/length) as ToolHandle["direction"],tangent:[0,1,0],
            value:percent,factor:length/percent,min:1,maxStep:1,cancelOnEscape:true,
            change:value=>field.setFromHandle(value),
            finish:cancelled=>{
              if(cancelled){section.strength=original;field.load(original);this.change();}
            }
          });
        }
      }
      this.callbacks.handles(handles);
    };
    handles[0].inputs!.push({element:guides,offset:[0,0],draw:project=>{
      const positions=profiles.map(({pins})=>pins.map(pin=>project(pin.origin)));
      paths.forEach((path,i)=>{
        const line=positions.map((row,j)=>(row[i]??project(this.connections[j][0].position)).toArray()).join(" ");
        path.setAttribute("points",i===active?"":line);
        if(i===active)match.setAttribute("points",line);
      });
      profiles.forEach(({track,outline,pins},row)=>{
        const boundary=track.samples.map(sample=>project(sample.position));
        outline.setAttribute("points",boundary.map(p=>p.toArray()).join(" "));
        if(row!==this.index || !pins.length || active<0)return;
        // Walk from the moving pin in both directions, measuring grip length in screen pixels.
        const center=positions[row][active], count=boundary.length;
        const next=track.samples.findIndex(sample=>sample.parameter>pins[active].value);
        const start=next<0?0:next;
        const sides=[-1,1].map(direction=>{
          const neighbor=positions[row][(active+direction+pins.length)%pins.length];
          let from=center, remaining=pins.length===1?32:Math.min(32,center.distanceTo(neighbor)-15);
          const side:number[][]=[];
          if(remaining<20)return side;
          for(let step=0;step<count && remaining>0;step++){
            const offset=direction===1?step:-step-1;
            if(open && (start+offset<0 || start+offset>=count))break;
            const to=boundary[(start+offset+count)%count];
            const distance=from.distanceTo(to);
            if(distance>0.001)side.push(from.clone().lerp(to,Math.min(1,remaining/distance)).toArray());
            from=to;remaining-=distance;
          }
          return side;
        });
        const grip=[...sides[0].reverse(),center.toArray(),...sides[1]];
        arrows.setAttribute("d",sides.every(side=>side.length)?"M"+grip.join(" L"):"");
      });
    }});
    select(this.index,points[this.index]?.length?active:-1);
  }
  private startDrag(event:PointerEvent,button:HTMLButtonElement,track:ReturnType<typeof profileTrack>,points:LoftConnection[],
    point:LoftConnection,pins:ToolHandle[],handles:ToolHandle[]) {
    event.preventDefault();event.stopPropagation();
    const index=this.index, section=this.sections[index], before=structuredClone(section);
    const screen=track.samples.map(sample=>this.callbacks.project(sample.position));
    const group=event.shiftKey, pointer=event.pointerId;
    const origin=this.callbacks.project(point.position);
    const dx=origin[0]-event.clientX, dy=origin[1]-event.clientY;
    let last=point.parameter, changed=false;
    const move=(e:PointerEvent)=>{
      if(e.pointerId!==pointer)return;
      const parameter=track.nearest(screen,e.clientX+dx,e.clientY+dy);
      if(Math.abs(parameter-last)<1e-8)return;
      const pairs=draggedPairing(points,point,parameter,group);
      if(!pairs)return;
      last=parameter;changed=true;
      section.points=pairs;delete section.offset;
      pins.forEach((pin,i)=>{pin.value=pairs[i][1];pin.origin=track.position(pin.value);});
      this.callbacks.handles(handles);
      this.change(true);
    };
    const escape=(e:KeyboardEvent)=>{
      if(e.key==="Escape"){e.preventDefault();e.stopImmediatePropagation();finish(true);}
    };
    const finish=(cancelled:boolean)=>{
      this.cancelDrag=undefined;
      button.onpointermove=button.onpointerup=button.onpointercancel=button.onlostpointercapture=null;
      window.removeEventListener("keydown",escape,true);
      if(button.hasPointerCapture(pointer))button.releasePointerCapture(pointer);
      if(cancelled && changed){
        this.sections[index]=before;
        this.change();
      }else if(changed && !this.pending)this.showConnections();
    };
    this.cancelDrag=()=>finish(true);
    button.onpointermove=move;
    button.onpointerup=e=>{if(e.pointerId===pointer){move(e);finish(false);}};
    button.onpointercancel=button.onlostpointercapture=e=>{if(e.pointerId===pointer)finish(true);};
    window.addEventListener("keydown",escape,true);
    button.setPointerCapture(pointer);
  }
  private change(preserveHandles=false){
    this.version++;this.validVersion=-1;
    if(!preserveHandles){this.connections=[];this.callbacks.handles();}
    this.failure.textContent="";this.field("loft-use-rails").hidden=true;this.updateForm();this.callbacks.changed();if(!this.pending)this.previewTask=this.preview();
  }
  private build():Request {
    if(this.sections.length<2)throw new Error("Select at least two sections.");
    if(this.rails.some(r=>!r.curves.length))throw new Error("Select curves for the empty guide rail.");
    if(this.surface) return {
      sceneId:this.scene.id,sections:structuredClone(this.sections),rails:structuredClone(this.rails),editFeature:this.editFeature
    };
    const mode=this.selectField("loft-mode").value as Loft["mode"];
    const targets=mode!=="newBody" && this.selectField("target-scope").value==="selected"
      ?this.targets.filter(i=>i.kind==="body").map(i=>({sceneId:this.scene.id,id:i.id})):undefined;
    if(targets&&!targets.length)throw new Error("Select target bodies.");
    const sections=structuredClone(this.sections) as LoftSection[];
    const conditions: Pick<Loft,"start"|"end">={};
    for (const end of ["start","end"] as const) {
      const section=sections[end==="start"?0:sections.length-1];
      const saved=this.walls.get(selectionKey(this.profileItem(section)));
      if(saved && "profile" in section){
        if(!saved.faces.length)throw Error("Select the adjoining walls for the "+end+" profile.");
        conditions[end]=saved;
        delete section.continuity;
      }
    }
    return {...conditions,sections,rails:structuredClone(this.rails),mode,targets,editFeature:this.editFeature};
  }
  private async preview() {
    if (this.pending || !this.active || this.disposed) return;
    const version = this.version;
    const current = () => version === this.version && this.active && !this.disposed;
    this.previewPending = true;
    this.callbacks.changed(true);
    try {
      const request = this.build();
      const result = "sceneId" in request
        ? await this.transport.request("surface.loft", {...request, preview:true})
        : await this.transport.request("solid.loft", {...request, preview:true});
      if (!current()) return;
      if (!("revision" in result) || (result.operation.type !== "loft" && result.operation.type !== "surfaceLoft")) throw new Error("Expected a Loft preview");
      const meshes = await Promise.allSettled([...result.newSolids,...result.affectedSolids,...(result.newSurfaces??[])].map(body =>
        this.scene.getProxyFor(body,{preview:true,revision:result.revision})));
      if (!current()) return;
      const proxies = meshes.map(mesh => {
        if (mesh.status === "rejected") throw mesh.reason;
        return mesh.value;
      });
      // Keep the editable expression and use the core's evaluated percentage for dragging.
      result.operation.inputs.sections.forEach((resolved,index)=>{
        if(!("strength" in resolved) || resolved.strength===undefined)return;
        const section=this.sections[index];
        section.strength=resolved.strength;
        if(this.strengthRow===section && document.activeElement!==this.strength.input)this.strength.load(section.strength);
      });
      if (result.operation.type==="surfaceLoft") {
        // Reverse section must toggle the direction actually shown by the preview.
        const row=this.sections[1], resolved=result.operation.inputs.sections[1];
        if ("curves" in row && row.reverse===undefined && "curves" in resolved && resolved.reverse) {
          row.reverse=true;
          this.updateForm();
        }
      }
      this.connections = result.operation.connections ?? [];
      this.showConnections();
      this.request = request;
      this.validVersion = version;
      this.callbacks.preview(proxies,result.removedSolids.map(b=>b.id));
      this.callbacks.status("Loft preview");
    } catch (error) {
      if (current()) {
        this.validVersion = -1;
        this.callbacks.preview();
        this.failure.textContent = error instanceof Error ? error.message : String(error);
        this.field("loft-use-rails").hidden = !this.failure.textContent.includes("manual connection");
        this.callbacks.status(this.failure.textContent);
        await this.callbacks.discardPreview();
      }
    } finally {
      this.previewPending = false;
      this.callbacks.changed(true);
      if (version !== this.version && this.active && !this.disposed) this.previewTask = this.preview();
    }
  }
  get reviewInputs() { return this.request; }
  async apply() {
    if (!this.ready || !this.request) throw new Error("Wait for a valid preview before applying.");
    return "sceneId" in this.request ? this.transport.request("surface.loft",this.request) : this.transport.request("solid.loft",this.request);
  }
  async cancel() {
    this.close(false);
    await this.previewTask;
    await this.callbacks.discardPreview();
  }
  suspend() { this.active=false; this.cancelDrag?.(); this.version++; this.callbacks.handles(); }
  resume() { this.active=true; this.change(); }
  close(discard=true) {
    this.disposed=true;
    this.strength.invalidate();
    this.cancelDrag?.();
    this.version++;
    this.callbacks.handles();
    if(discard)void Promise.resolve(this.previewTask).then(()=>this.callbacks.discardPreview()).catch(error=>this.callbacks.status(String(error)));
  }
}
