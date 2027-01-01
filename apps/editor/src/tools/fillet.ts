import type { ToolInput } from "../tool-window";
import type { BodyProxy, FilletChain, FilletChaining, FilletEdge, FilletParameters, FilletRadiusType, Formula, LengthUnit, Parameters, Scene, SketchProxy, Transport } from "@pamatcad/sdk";
import { FormulaInput } from "../formula-input";
import { GeometrySelector } from "../geometry-selector";
import { selectionKey, type SelectionItem, type SelectionFilter } from "../selection";
import type { ToolHandle } from "../tool-handles";
import { edgeDimension, edgeField, edgeTrack } from "./edge-handles";
import positionGrip from "../icons/handle-fillet-position.svg?raw";

type Request = Parameters<"solid.fillet">;
type Callbacks = { changed(live?: boolean): void; discardPreview(): Promise<void>; preview(bodies?: BodyProxy[], removed?: string[]): void; handles(items?: ToolHandle[]): void; status(text: string): void };
type RadiusField = { field: FormulaInput; row: HTMLLabelElement; id: string };
type ControlPoint = RadiusField & { position: number; stop: HTMLButtonElement };

export class FilletTool {
  private edges: FilletEdge[] = [];
  private removed?: { edge: FilletEdge; index: number; radius: RadiusField };
  private selector: GeometrySelector;
  private radius: FormulaInput;
  private endRadius: FormulaInput;
  private transition: FormulaInput;
  private edgeFields = new Map<string, RadiusField>();
  private points: ControlPoint[] = [];
  private selectedPoint?: ControlPoint;
  private chains: FilletChain[] = [];
  private reverse = false; // Preserve direction in existing saves/API features.
  private canvasFields = new Map<string, ReturnType<typeof edgeField> & {percent?:HTMLElement}>();
  private serial = 0;
  private updatingHandles = false;
  private failure: HTMLElement;
  private version = 0;
  private validVersion = -1;
  private active = true;
  private disposed = false;
  private previewPending = false;
  private previewTask?: Promise<void>;
  private request?: Request;
  editFeature?: string;

  constructor(readonly panel: HTMLElement, private scene: Scene, private transport: Transport,
    private sketches: Map<string, SketchProxy>, private bodies: Map<string, BodyProxy>, private callbacks: Callbacks) {
    this.failure = panel.querySelector("#fillet-error")!;
    this.radius = new FormulaInput(panel.querySelector("#fillet-radius")!, "length", scene, () => this.change(true));
    this.endRadius = new FormulaInput(panel.querySelector("#fillet-end-radius")!, "length", scene, () => this.change(true));
    this.transition = new FormulaInput(panel.querySelector("#fillet-transition-size")!, "length", scene, () => this.change(true));
    this.selector = new GeometrySelector(panel, "edges", () => this.callbacks.changed(), () => { this.edges = []; this.chains = []; this.change(); });
    for (const id of ["fillet-radius-type", "fillet-connection", "fillet-chaining", "fillet-smoothing"]) {
      panel.querySelector<HTMLInputElement | HTMLSelectElement>("#"+id)!.addEventListener(id === "fillet-smoothing" ? "input" : "change", () => {
        if(id==="fillet-radius-type"||id==="fillet-chaining")this.chains=[];
        this.change();
      });
    }
    this.newPoint(0, "1"); this.newPoint(1, "1"); this.selectedPoint = this.points[0];
    panel.querySelector<HTMLInputElement>("#fillet-point-position")!.oninput = event => {
      if (!this.selectedPoint) return;
      this.selectedPoint.position = Number((event.target as HTMLInputElement).value)/100;
      this.change();
    };
    panel.querySelector<HTMLButtonElement>("#fillet-add-point")!.onclick = () => {
      const sorted = [...this.points].sort((a,b)=>a.position-b.position);
      let a=0,b=1,size=-1;
      for (let i=1;i<sorted.length;i++) if (sorted[i]!.position-sorted[i-1]!.position>size) {
        a=sorted[i-1]!.position; b=sorted[i]!.position; size=b-a;
      }
      this.addPoint((a+b)/2);
    };
    panel.querySelector<HTMLButtonElement>("#fillet-delete-point")!.onclick = () => this.deletePoint();
    panel.querySelector<HTMLElement>("#fillet-profile-track")!.onclick = event => {
      if ((event.target as HTMLElement).closest("button")) return;
      const bounds=(event.currentTarget as HTMLElement).getBoundingClientRect();
      this.addPoint(Math.max(0,Math.min(1,(event.clientX-bounds.left)/bounds.width)));
    };
    this.updateForm();
  }
  get selection(): SelectionItem[] { return this.edges.map(ref => ({kind:"edge", ref})); }
  get profiles() { return this.selection; }
  get filter(): SelectionFilter { return "fillet"; }
  get pending() { return this.previewPending; }
  get ready() { return !this.pending && this.validVersion === this.version && !!this.request; }
  private get type() { return this.panel.querySelector<HTMLSelectElement>("#fillet-radius-type")!.value as FilletRadiusType; }
  private get chaining() { return this.panel.querySelector<HTMLSelectElement>("#fillet-chaining")!.value as FilletChaining; }
  private edgeKey(edge: FilletEdge) { return edge.bodyId+":"+edge.edgeId; }

  async seed(selection: SelectionItem[]) {
    // The first click of a double-click may have toggled off the seed and its formula.
    const removed = this.removed;
    this.removed = undefined;
    if (removed && selection[0]?.kind === "edge" && this.edgeKey(removed.edge) === this.edgeKey(selection[0].ref)) {
      this.edges.splice(removed.index, 0, removed.edge);
      this.edgeFields.set(this.edgeKey(removed.edge), removed.radius);
      const rows = this.panel.querySelector("#fillet-edge-radii")!;
      rows.insertBefore(removed.radius.row, rows.children.item(removed.index));
    }
    for (const item of selection) await this.select(item, true, true);
    this.change();
  }
  async select(item?: SelectionItem, _additive = false, seed = false) {
    this.removed = undefined;
    if (this.disposed || !item || (item.kind !== "edge" && item.kind !== "face")) return;
    let edges: FilletEdge[];
    if (item.kind === "face") {
      const ref = item.ref;
      const body = "faceKey" in ref ? [...this.bodies.values()].find(b => b.faces.some(f => f.faceKeys.includes(ref.faceKey))) : this.bodies.get(ref.bodyId);
      const face = body?.faces.find(f => selectionKey({kind:"face",ref:f.face,revision:body!.revision}) === selectionKey(item) ||
        ("faceKey" in ref && f.faceKeys.includes(ref.faceKey)));
      if (!body || !face) return;
      edges = body.edges.filter(e => face.edgeIds.includes(e.edge.edgeId)).map(e => e.edge);
    } else edges = [item.ref];
    for (const edge of edges) {
      const index = this.edges.findIndex(e => e.bodyId === edge.bodyId && e.edgeId === edge.edgeId);
      if (index < 0) this.edges.push(edge);
      else if (item.kind === "edge" && !seed) {
        this.removed = { edge: this.edges[index], index, radius: this.edgeFields.get(this.edgeKey(edge))! };
        this.edges.splice(index, 1);
      }
    }
    this.chains = [];
    if (!seed) this.change();
  }
  async load(feature: ToolInput) {
    if (feature.operation.type !== "fillet") throw new Error("Expected a Fillet feature");
    this.editFeature = feature.id;
    this.edges = feature.operation.inputs.edges.map(e => ({...e}));
    this.radius.load(feature.operation.parameters.radius);
    const p = feature.operation.parameters;
    this.panel.querySelector<HTMLSelectElement>("#fillet-radius-type")!.value = p.radiusType ?? "constant";
    this.endRadius.load(p.endRadius ?? p.radius);
    this.reverse = p.reverse ?? false;
    this.panel.querySelector<HTMLSelectElement>("#fillet-chaining")!.value = p.chaining ?? "chain";
    this.panel.querySelector<HTMLInputElement>("#fillet-smoothing")!.value = String(p.smoothing ?? .5);
    this.panel.querySelector<HTMLSelectElement>("#fillet-connection")!.value = p.connection?.type ?? "sharp";
    if (p.connection?.type === "smooth") this.transition.load(p.connection.transitionSize);
    this.updateForm();
    this.edges.forEach((edge,i) => this.edgeFields.get(this.edgeKey(edge))!.field.load(p.edgeRadii?.[i] ?? p.radius));
    for (const point of this.points) { point.field.invalidate(); point.row.remove(); point.stop.remove(); }
    this.points = [];
    for (const point of p.controlPoints?.length ? p.controlPoints : [{position:0,radius:p.radius},{position:1,radius:p.radius}]) this.newPoint(point.position,point.radius);
    this.selectedPoint = this.points[0]; this.chains = feature.operation.inputs.chains ?? [];
    this.change();
  }
  private newField(host: HTMLElement, label: string, value: Formula<LengthUnit>): RadiusField {
    const id = "fillet-value-"+(++this.serial), row=document.createElement("label"), text=document.createElement("span"), input=document.createElement("textarea");
    row.className="extrude-row formula-field"; text.textContent=label; input.id=id; input.rows=1; input.setAttribute("aria-label",label);
    row.append(text,input); host.append(row);
    const field=new FormulaInput(input,"length",this.scene,()=>this.change(true)); field.load(value);
    return {field,row,id};
  }
  private newPoint(position: number, radius: Formula<LengthUnit>) {
    const field=this.newField(this.panel.querySelector("#fillet-point-radii")!,"Point radius",radius);
    field.row.classList.add("fillet-point-row");
    const stop=document.createElement("button"); stop.type="button"; stop.className="fillet-stop";
    const point={...field,position,stop}; this.points.push(point);
    this.panel.querySelector("#fillet-profile-stops")!.append(stop);
    stop.onclick=()=>{this.selectedPoint=point;this.updateForm();this.updateHandles();};
    stop.onpointerdown=event=>{
      if(event.button!==0)return;
      event.preventDefault();this.selectedPoint=point;this.updateForm();stop.focus();
      if(point===this.points[0] || point===this.points[this.points.length-1])return;
      stop.setPointerCapture(event.pointerId);
      const move=(e:PointerEvent)=>{
        const bounds=this.panel.querySelector("#fillet-profile-track")!.getBoundingClientRect(), index=this.points.indexOf(point);
        point.position=Math.max(this.points[index-1]!.position+.001,Math.min(this.points[index+1]!.position-.001,(e.clientX-bounds.left)/bounds.width));
        this.change();
      };
      const finish=()=>{stop.removeEventListener("pointermove",move);stop.removeEventListener("lostpointercapture",finish);};
      stop.addEventListener("pointermove",move); stop.addEventListener("lostpointercapture",finish,{once:true});
    };
    stop.onkeydown=event=>{
      this.selectedPoint=point;
      if(event.key==="Delete" || event.key==="Backspace"){event.preventDefault();this.deletePoint();return;}
      const i=this.points.indexOf(point);
      if(i===0 || i===this.points.length-1 || !["ArrowLeft","ArrowRight"].includes(event.key))return;
      event.preventDefault();point.position=Math.max(this.points[i-1]!.position+.001,Math.min(this.points[i+1]!.position-.001,point.position+(event.key==="ArrowLeft"?-.01:.01)));this.change();
    };
    return point;
  }
  private addPoint(position: number) {
    const existing=this.points.find(p=>Math.abs(p.position-position)<.005);
    if(existing)this.selectedPoint=existing;
    else {this.selectedPoint=this.newPoint(position,Math.max(.001,this.radiusAt(position)));this.points.sort((a,b)=>a.position-b.position);}
    this.change();
  }
  private deletePoint() {
    const p=this.selectedPoint,index=p?this.points.indexOf(p):-1;
    if(!p || index<=0 || index===this.points.length-1)return;
    p.field.invalidate();p.row.remove();p.stop.remove();this.points.splice(index,1);this.selectedPoint=this.points[index-1];this.change();
  }
  private radiusAt(position: number) {
    const points=this.points, n=points.length;
    if(n<2)return this.radius.value || 1;
    const x=points.map(p=>p.position),y=points.map(p=>p.field.value || 1),h=x.slice(1).map((v,i)=>v-x[i]!),d=h.map((v,i)=>(y[i+1]!-y[i]!)/v),m=Array<number>(n).fill(0);
    const end=(a:number,b:number,ha:number,hb:number)=>{
      let v=((2*ha+hb)*a-ha*b)/(ha+hb);
      if(!a || Math.sign(v)!==Math.sign(a))v=0;else if(Math.sign(a)!==Math.sign(b) && Math.abs(v)>3*Math.abs(a))v=3*a;
      return v;
    };
    const slope=(a:number,b:number,ha:number,hb:number)=>!a || !b || Math.sign(a)!==Math.sign(b)?0:3*(ha+hb)/((2*hb+ha)/a+(hb+2*ha)/b);
    if(n===2)m[0]=m[1]=d[0]!;
    else {m[0]=end(d[0]!,d[1]!,h[0]!,h[1]!);m[n-1]=end(d[n-2]!,d[n-3]!,h[n-2]!,h[n-3]!);for(let i=1;i<n-1;i++)m[i]=slope(d[i-1]!,d[i]!,h[i-1]!,h[i]!);}
    if(this.chains.length && this.chains.every(c=>c.closed))m[0]=m[n-1]=slope(d[n-2]!,d[0]!,h[n-2]!,h[0]!);
    let i=0;while(i<n-2 && position>x[i+1]!)i++;
    const t=(position-x[i]!)/h[i]!,linear=y[i]!+t*(y[i+1]!-y[i]!);
    const cubic=(2*t**3-3*t*t+1)*y[i]!+(t**3-2*t*t+t)*h[i]!*m[i]!+(-2*t**3+3*t*t)*y[i+1]!+(t**3-t*t)*h[i]!*m[i+1]!;
    const smoothing=Number(this.panel.querySelector<HTMLInputElement>("#fillet-smoothing")!.value);
    return (1-smoothing)*linear+smoothing*cubic;
  }
  private updateForm() {
    this.selector.update(this.selection, true, this.sketches, this.bodies);
    const type=this.type;
    for(const [id,visible] of [["fillet-radius-row",type==="constant"||type==="startEnd"],["fillet-end-row",type==="startEnd"],
      ["fillet-edge-radii",type==="perEdge"],["fillet-connection-fields",type==="perEdge"],["fillet-variable-fields",type==="variable"],
      ["fillet-chaining-row",type==="startEnd"||type==="variable"],["fillet-transition-row",this.panel.querySelector<HTMLSelectElement>("#fillet-connection")!.value==="smooth"]] as const)
      this.panel.querySelector<HTMLElement>("#"+id)!.hidden=!visible;
    this.panel.querySelector("#fillet-radius-label")!.textContent=type==="startEnd"?"Start radius":"Radius";
    const keys=new Set(this.edges.map(e=>this.edgeKey(e)));
    for(const [key,value] of this.edgeFields)if(!keys.has(key)){value.field.invalidate();value.row.remove();this.edgeFields.delete(key);}
    for(const edge of this.edges)if(!this.edgeFields.has(this.edgeKey(edge)))this.edgeFields.set(this.edgeKey(edge),this.newField(this.panel.querySelector("#fillet-edge-radii")!,`Edge ${edge.edgeId} radius`,this.radius.expression as Formula<LengthUnit>));
    const chainingHint=this.panel.querySelector<HTMLElement>("#fillet-chaining-hint")!;
    const edgeCount=this.edges.length, chainCount=this.chains.length;
    chainingHint.hidden=(type!=="startEnd"&&type!=="variable")||edgeCount<2||!chainCount;
    chainingHint.textContent=chainingHint.hidden?"":this.chaining==="everyEdge"?
      "The profile restarts on each selected edge.":chainCount===edgeCount?
      `None of the ${edgeCount} selected edges meet tangentially. Each gets its own profile.`:
      `${edgeCount} selected edges form ${chainCount} tangent chain${chainCount===1?"":"s"}.`;
    const hint=this.panel.querySelector<HTMLElement>("#fillet-connection-hint")!;
    hint.hidden=type!=="perEdge"||this.panel.querySelector<HTMLSelectElement>("#fillet-connection")!.value!=="smooth";
    if(!hint.hidden){
      let junctions=0;
      const radius=(index:number)=>this.edgeFields.get(this.edgeKey(this.edges[index]!))!.field.value;
      for(const chain of this.chains)for(let i=chain.closed?0:1;i<chain.edges.length;i++){
        const a=radius(chain.edges[(i+chain.edges.length-1)%chain.edges.length]!.edge),b=radius(chain.edges[i]!.edge);
        if(Number.isFinite(a)&&Number.isFinite(b)&&a!==b)junctions++;
      }
      hint.textContent=!this.edges.length?"Select tangent-connected edges with different radii.":!this.chains.length?"Checking tangent connections…":
        junctions?`Smooth transitions at ${junctions} tangent junction${junctions===1?"":"s"}.`:
        "No transition: there are no selected tangent junctions with different radii.";
    }
    const point=this.selectedPoint;
    for(const p of this.points){p.row.hidden=p!==point;p.stop.style.left=(p.position*100)+"%";p.stop.setAttribute("aria-label",`Radius point at ${Number((p.position*100).toFixed(2))}%`);p.stop.setAttribute("aria-pressed",String(p===point));}
    const position=this.panel.querySelector<HTMLInputElement>("#fillet-point-position")!,index=point?this.points.indexOf(point):-1;
    const endpoint=index===0||index===this.points.length-1;
    position.disabled=endpoint;if(document.activeElement!==position)position.value=String(Number(((point?.position??0)*100).toFixed(3)));
    this.panel.querySelector<HTMLButtonElement>("#fillet-delete-point")!.disabled=endpoint;
    if(type==="variable"){
      const values=Array.from({length:101},(_,i)=>this.radiusAt(i/100)),max=Math.max(...values,1e-6);
      this.panel.querySelector("#fillet-profile-curve path")!.setAttribute("d",values.every(Number.isFinite)?values.map((r,i)=>(i?"L":"M")+i+","+(38-r/max*34)).join(" "):"");
    }
  }
  private change(live = false) {
    this.version++; this.validVersion = -1; this.failure.textContent = "";
    this.updateForm(); this.scheduleHandles(); if (!live) this.callbacks.changed();
    if (!this.pending) this.previewTask = this.preview();
  }
  private layoutFrame = 0;
  private scheduleHandles() {
    if (this.layoutFrame || !this.active || this.disposed) return;
    this.layoutFrame = requestAnimationFrame(() => {
      this.layoutFrame = 0;
      if (this.active && !this.disposed) this.updateHandles();
    });
  }
  private updateHandles() {
    cancelAnimationFrame(this.layoutFrame);
    this.layoutFrame = 0;
    if(this.updatingHandles || this.disposed)return;
    this.updatingHandles=true;
    try {
      if(!this.active || !this.edges.length){this.callbacks.handles();return;}
      const handles:ToolHandle[]=[];
      const tracks=this.edges.map(ref=>edgeTrack(this.bodies.get(ref.bodyId),ref));
      const add=(id:string,label:string,field:FormulaInput,index:number,at:number,
        path:{point:[number,number,number];at:number}[],showPath:boolean,point?:ControlPoint)=>{
        const station=tracks[index]?.at(at);
        if(!station)return;
        let entry=this.canvasFields.get(id);
        if(!entry || entry.field!==field){
          entry=edgeField("fillet-canvas-"+id,"R",field,()=>this.scheduleHandles());
          entry.input.addEventListener("focus",()=>{if(point){this.selectedPoint=point;this.updateForm();}});
          this.canvasFields.set(id,entry);
        }
        const {origin,first,second,along}=station;
        const half=first.angleTo(second)/2;
        const factor=1/Math.max(.001,Math.tan(half));
        // The radius is normal to the tangent point on each supporting face.
        const center=origin.clone().addScaledVector(first.clone().add(second).normalize(),field.value/Math.max(.001,Math.sin(half)));
        const start=origin.clone().addScaledVector(first,field.value*factor).sub(center);
        const end=origin.clone().addScaledVector(second,field.value*factor).sub(center);
        const normal=start.clone().cross(end).normalize(), sweep=start.angleTo(end);
        const section=Array.from({length:25},(_,i)=>start.clone().applyAxisAngle(normal,sweep*i/24).add(center).toArray());
        const slot=point?this.points.indexOf(point):-1, movable=slot>0 && slot<this.points.length-1;
        const radius=edgeDimension("fillet-"+id,label,entry,origin,first,along,{
          guide:showPath?path.map(p=>p.point):undefined,section,hideStation:movable,
          toward:movable?undefined:path.find(sample=>sample.at===(showPath?1:0))?.point,
        },factor);
        if(point)radius.activate=()=>{this.selectedPoint=point;this.updateForm();};
        handles.push(radius);
        if(!point || !movable)return;
        const percent=entry.percent??=document.createElement("span");
        percent.className="edge-field";percent.textContent=Number((point.position*100).toFixed(2))+"%";
        const min=this.points[slot-1].position+.001,max=this.points[slot+1].position-.001;
        handles.push({id:"fillet-position-"+id,label:"Position along edge",origin:origin.toArray(),
          direction:along.toArray(),tangent:first.toArray(),kind:"length",unit:"scalar",value:point.position,
          artwork:positionGrip,edge:{slide:path},inputs:[{element:percent,offset:[0,-49]}],min,max,
          activate:()=>{
            this.panel.querySelector<HTMLInputElement>("#fillet-point-position")!.blur();
            this.selectedPoint=point;this.updateForm();
          },change:value=>{
            this.selectedPoint=point;
            point.position=Math.max(min,Math.min(max,value));this.change(true);
          }});
      };
      if(this.type==="constant")add("radius","Fillet radius",this.radius,0,.5,tracks[0]?.samples??[],true);
      else if(this.type==="perEdge")this.edges.forEach((edge,i)=>{
        const entry=this.edgeFields.get(this.edgeKey(edge));
        if(entry)add(entry.id,"Edge "+edge.edgeId+" radius",entry.field,i,.5,tracks[i]?.samples??[],true);
      });
      else {
        const chains=this.chains.length?this.chains:this.edges.map((_,i)=>({closed:false,edges:[{edge:i,reversed:false,length:1}]}));
        chains.forEach((chain,i)=>{
          const length=chain.edges.reduce((sum,e)=>sum+e.length,0);
          let offset=0;
          const path=chain.edges.flatMap(e=>{
            const samples=tracks[e.edge]?.samples??[];
            const part=(e.reversed?[...samples].reverse():samples).map(({point,at})=>{
              const t=(offset+e.length*(e.reversed?1-at:at))/length;
              return {point,at:this.reverse?1-t:t};
            });
            offset+=e.length;
            return part;
          });
          const station=(position:number,id:string,label:string,field:FormulaInput,point?:ControlPoint)=>{
            let remaining=(this.reverse?1-position:position)*length;
            for(const [j,e] of chain.edges.entries()){
              if(remaining<=e.length || j===chain.edges.length-1){
                const at=e.length?remaining/e.length:0;
                add(id+"-"+i,label+", chain "+(i+1),field,e.edge,e.reversed?1-at:at,path,position===0,point);
                return;
              }
              remaining-=e.length;
            }
          };
          if(this.type==="startEnd"){
            station(0,"start","Start radius",this.radius);station(1,"end","End radius",this.endRadius);
          }else for(const point of this.points)
            station(point.position,point.id,"Radius at "+Number((point.position*100).toFixed(2))+"%",point.field,point);
        });
      }
      this.callbacks.handles(handles);
    } finally {this.updatingHandles=false;}
  }
  private async parameters(): Promise<FilletParameters> {
    const type=this.type;
    const fields=type==="perEdge"?this.edges.map(e=>this.edgeFields.get(this.edgeKey(e))!.field):type==="variable"?this.points.map(p=>p.field):type==="startEnd"?[this.radius,this.endRadius]:[this.radius];
    const smooth=type==="perEdge" && this.panel.querySelector<HTMLSelectElement>("#fillet-connection")!.value==="smooth";
    if(smooth)fields.push(this.transition);
    const values=await Promise.all(fields.map(f=>f.evaluate()));
    if(values.some(v=>!Number.isFinite(v)||v<=0))throw new Error("Fillet radii and transition sizes must be positive.");
    const result:FilletParameters={radius:this.radius.expression as Formula<LengthUnit>,radiusType:type};
    if(type==="perEdge"){
      result.edgeRadii=this.edges.map(e=>this.edgeFields.get(this.edgeKey(e))!.field.expression as Formula<LengthUnit>);
      result.connection=smooth?{type:"smooth",transitionSize:this.transition.expression as Formula<LengthUnit>}:{type:"sharp"};
    }
    if(type==="startEnd")result.endRadius=this.endRadius.expression as Formula<LengthUnit>;
    if(type==="variable"){
      result.controlPoints=this.points.map(p=>({position:p.position,radius:p.field.expression as Formula<LengthUnit>}));
      result.smoothing=Number(this.panel.querySelector<HTMLInputElement>("#fillet-smoothing")!.value);
      if(!Number.isFinite(result.smoothing)||result.smoothing<0||result.smoothing>1)throw new Error("Smoothing must be between 0 and 1.");
    }
    if(type==="startEnd"||type==="variable"){result.reverse=this.reverse;result.chaining=this.chaining;}
    this.updateForm();this.scheduleHandles();return result;
  }
  private async preview() {
    if (this.pending || !this.active || this.disposed) return;
    const version = this.version;
    this.previewPending = true; this.callbacks.changed(true);
    try {
      if (!this.edges.length) {
        this.callbacks.preview(); await this.callbacks.discardPreview(); return;
      }
      const parameters = await this.parameters();
      if (version !== this.version || !this.active || this.disposed) return;
      const request: Request = {edges:this.edges.map(e => ({...e})), parameters,
        ...(this.editFeature ? {editFeature:this.editFeature} : {})};
      const result = await this.transport.request("solid.fillet", {...request,preview:true});
      if (!("revision" in result)) throw new Error("Expected a Fillet preview");
      if (version !== this.version || !this.active || this.disposed) return;
      if (result.operation.type !== "fillet") throw new Error("Expected a Fillet operation");
      this.chains = result.operation.inputs.chains ?? [];
      this.updateForm(); this.scheduleHandles();
      const meshes = await Promise.allSettled(result.affectedSolids.map(body => this.scene.getProxyFor(body,{preview:true,revision:result.revision})));
      if (version !== this.version || !this.active || this.disposed) return;
      const proxies = meshes.map(m => { if (m.status === "rejected") throw m.reason; return m.value; });
      this.request = request; this.validVersion = version;
      this.callbacks.preview(proxies); this.callbacks.status("Fillet preview");
    } catch (error) {
      if (version === this.version && this.active && !this.disposed) {
        this.validVersion = -1; this.callbacks.preview();
        const message = error instanceof Error ? error.message : String(error);
        const inline = [...this.panel.querySelectorAll<HTMLElement>(".formula-field .field-error")]
          .some(field => !field.hidden && field.getClientRects().length > 0 && field.textContent === message);
        this.failure.textContent = inline ? "" : message;
        this.callbacks.status(message); await this.callbacks.discardPreview();
      }
    } finally {
      this.previewPending = false; this.callbacks.changed(true);
      if (version !== this.version) this.previewTask = this.preview();
    }
  }
  get reviewInputs() { return this.request; }
  async apply() {
    if (!this.ready || !this.request) throw new Error("Wait for a valid preview before applying.");
    return this.transport.request("solid.fillet", this.request);
  }
  async cancel() { this.close(false); await this.previewTask; await this.callbacks.discardPreview(); }
  suspend() {
    cancelAnimationFrame(this.layoutFrame);
    this.layoutFrame = 0;
    this.active = false; this.version++; this.callbacks.handles();
  }
  resume() { this.active = true; this.change(); }
  close(discard = true) {
    cancelAnimationFrame(this.layoutFrame);
    this.layoutFrame = 0;
    this.disposed = true; this.version++;
    for(const field of [this.radius,this.endRadius,this.transition,...[...this.edgeFields.values()].map(e=>e.field),...this.points.map(p=>p.field)])field.invalidate();
    this.callbacks.handles();
    if (discard) void this.previewTask?.then(() => this.callbacks.discardPreview()).catch(error => this.callbacks.status(String(error)));
  }
}
