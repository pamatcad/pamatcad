import type { AxisGeometry, BodyProxy, ConstructionPlane, FittedPlane, MeshCrossSections, PlaneFrame, Scene, Transport } from "@pamatcad/sdk";
import { Box3, Vector3 } from "three";
import type { Point } from "../viewport";
import type { ToolHandle } from "../tool-handles";
import single from "../icons/section-single.svg?raw";
import parallel from "../icons/section-parallel.svg?raw";
import radial from "../icons/section-radial.svg?raw";
import depthArrow from "../icons/handle-extrude-depth.svg?raw";
import { edgeField } from "./edge-handles";
import { FormulaInput } from "../formula-input";
import { bodyLabel, bodyMetadata, GeometrySelector } from "../geometry-selector";
import type { SelectionItem } from "../selection";
import type { ToolInput } from "../tool-window";

export class MeshCrossSectionsTool {
  private mesh?: BodyProxy;
  private support?: MeshCrossSections["plane"];
  private picking: "mesh" | "plane" | "axis" | "points" | undefined = "mesh";
  private meshPicker: GeometrySelector;
  private planePicker: GeometrySelector;
  private mode: MeshCrossSections["mode"] = "single";
  private source: HTMLSelectElement;
  private symmetric: HTMLInputElement;
  private center: HTMLButtonElement;
  private distribute: HTMLButtonElement;
  private centering = true;
  private distributing = false;
  private startAngle: FormulaInput;
  private startGrip: ReturnType<typeof edgeField>;
  private count: HTMLInputElement;
  private axis?: MeshCrossSections["axis"];
  private axisPicker: GeometrySelector;
  private offset: FormulaInput;
  private spacing: FormulaInput;
  private angle: FormulaInput;
  private offsetGrip: ReturnType<typeof edgeField>;
  private spacingGrip: ReturnType<typeof edgeField>;
  private angleGrip: ReturnType<typeof edgeField>;
  private linearOffset?: MeshCrossSections["offset"];
  private points: Point[] = [];
  private cursor?: Point;
  private repick: HTMLButtonElement;
  private endpoints = [document.createElement("button"),document.createElement("button")];
  private frame?: PlaneFrame;
  private bounds = new Box3();
  private dragging = false;
  private version = 0;
  private active = true;
  private task?: Promise<void>;
  private command?: MeshCrossSections;
  pending = false;
  editFeature?: string;

  constructor(private panel: HTMLElement, private scene: Scene, private transport: Transport,
    private bodies: Map<string, BodyProxy>, private callbacks: {
      sectionPlane(frame?:PlaneFrame):void;
      seam(points:PlaneFrame["origin"][]):void;
      changed(live?:boolean):void; handles(items?:ToolHandle[]):void; planes(planes:FittedPlane[]):void; status(text:string):void; planeLabel(p:ConstructionPlane):string;
    }) {
    const picker = (id:"mesh" | "plane", label:string) => {
      GeometrySelector.populate(panel.querySelector("#section-"+id)!, id, label, "Select "+label.toLowerCase());
      return new GeometrySelector(panel,id,()=>{
        const placing = this.picking === "points";
        this.picking = id;
        if (placing) this.change();
        else this.show(false);
      },()=>{
        if (id==="mesh") this.mesh=undefined;
        else this.support=undefined;
        this.picking=id;
        this.change();
      });
    };
    this.meshPicker=picker("mesh","Mesh body");
    this.planePicker=picker("plane","Plane or planar face");
    this.source=panel.querySelector("#section-source")!;
    this.symmetric=panel.querySelector("#section-symmetric")!;
    this.center=panel.querySelector("#section-center")!;
    this.distribute=panel.querySelector("#section-distribute")!;
    this.symmetric.onchange=()=>this.change();
    this.center.onclick=()=>{
      this.centering=true;
      if (this.mode==="radial" && this.source.value==="interactive") this.points=[];
      this.change();
    };
    this.distribute.onclick=()=>{
      this.distributing=true;
      this.centering=true;
      this.change();
    };
    this.count=panel.querySelector("#section-count")!;
    GeometrySelector.populate(panel.querySelector("#section-axis")!, "axis", "Axis", "Select axis");
    this.axisPicker = new GeometrySelector(panel,"axis",()=>{
      this.picking = "axis";
      this.change();
    },()=>{
      this.axis = undefined;
      this.points = [];
      this.cursor = undefined;
      this.picking = "axis";
      this.change();
    });
    this.repick = panel.querySelector("#section-repick")!;
    this.repick.onclick = () => {
      this.axis = undefined;
      this.points = [];
      this.cursor = undefined;
      this.picking = "points";
      this.change();
    };
    for (const [i, button] of this.endpoints.entries()) {
      button.className = "section-axis-point";
      button.type = "button";
      button.ariaLabel = i ? "Drag axis direction point" : "Drag axis start point";
      button.dataset.tooltip = button.ariaLabel;
    }
    this.source.onchange=()=>{
      this.axis=undefined;
      this.points=[];
      this.cursor=undefined;
      this.picking=this.source.value==="existing"?"axis":this.source.value==="points"?"points":undefined;
      this.change();
    };
    for (const button of panel.querySelectorAll<HTMLButtonElement>("#section-mode button")) {
      const mode=button.value as MeshCrossSections["mode"];
      button.insertAdjacentHTML("afterbegin", {single,parallel,radial}[mode]);
      button.onclick=()=>{
        if (this.mode===mode) return;
        this.mode=mode;
        if (this.picking==="axis" || this.picking==="points") this.picking=undefined;
        this.change();
      };
    }
    this.startAngle=new FormulaInput(panel.querySelector("#section-start")!,"angle",scene,()=>this.change());
    this.startGrip=edgeField("section-canvas-start","Start",this.startAngle,()=>{});
    this.count.oninput=()=>this.change();
    this.offset=new FormulaInput(panel.querySelector("#section-offset")!,"length",scene,()=>this.change());
    this.spacing=new FormulaInput(panel.querySelector("#section-spacing")!,"length",scene,()=>this.change());
    this.angle=new FormulaInput(panel.querySelector("#section-angle")!,"angle",scene,()=>this.change());
    this.offsetGrip = edgeField("section-canvas-offset", "Offset", this.offset, () => {});
    this.spacingGrip = edgeField("section-canvas-spacing", "Spacing", this.spacing, () => {});
    this.angleGrip = edgeField("section-canvas-angle", "Step", this.angle, () => {});
  }

  get ready(){return !!this.command && !this.pending;}
  get filter(){
    if (this.picking === "axis") return "axis" as const;
    if (this.picking === "mesh") return "bodies" as const;
    return this.picking === "plane" ? "support" as const : "none" as const;
  }
  get reviewInputs(){return this.command;}
  get selection():SelectionItem[]{
    const items: SelectionItem[] = [];
    if (this.mesh) items.push({kind:"body",id:this.mesh.body.id});
    if (this.support) items.push("id" in this.support ? {kind:"plane",id:this.support.id} : {kind:"face",ref:this.support,revision:""});
    if (this.mode === "radial" && this.axis) items.push({kind:"axis",ref:this.axis});
    return items;
  }
  get profiles(){return this.selection;}

  async seed(items:SelectionItem[]){
    const meshes=[...this.bodies.values()].filter(b=>b.kind==="mesh");
    if (meshes.length===1) this.mesh=meshes[0];
    for (const item of items) this.take(item);
    this.support ??= this.scene.construction.builtin.planes.xy;
    this.picking = !this.mesh ? "mesh" : !this.support ? "plane" : undefined;
    this.prepare();
  }
  async load({id,operation}:ToolInput){
    if (operation.type!=="meshCrossSections") throw Error("Expected Cross Sections");
    const p=operation.inputs;
    this.editFeature=id;
    this.support=p.plane;
    this.mesh=this.bodies.get(p.body.id);
    this.mode=p.mode;
    this.centering=false;
    this.source.value=p.axis?"existing":"interactive";
    this.symmetric.checked=p.symmetric??false;
    this.startAngle.load(p.startAngle??0);
    this.count.value=String(p.count??3);
    this.axis = p.axis;
    this.points = p.axisPoints?.slice() ?? [];
    this.offset.load(p.offset??0);
    this.spacing.load(p.spacing??5);
    this.angle.load(p.angle??30);
    this.picking = !this.mesh ? "mesh" : !this.support ? "plane" : undefined;
    this.prepare();
  }
  private take(item:SelectionItem){
    if (item.kind==="body" && this.bodies.get(item.id)?.kind==="mesh") this.mesh=this.bodies.get(item.id);
    if (item.kind==="plane") this.support=this.scene.construction.planes.find(p=>p.reference.id===item.id)?.reference;
    if (item.kind==="face") this.support=item.ref;
  }
  select(item?:SelectionItem,_additive?:boolean){
    if (!this.active || !item) return;
    if (this.picking === "axis") {
      if (item.kind !== "axis") return;
      this.axis = item.ref;
      this.points = [];
      this.picking = undefined;
      this.change();
      return;
    }
    if (item.kind==="plane" || item.kind==="face") {
      this.points = [];
      this.cursor = undefined;
    }
    this.centering=true;
    if (item.kind==="body" && this.source.value==="interactive") this.points=[];
    this.take(item);
    this.picking = !this.mesh ? "mesh" : !this.support ? "plane" : undefined;
    this.prepare();
  }
  private prepare() {
    this.bounds.makeEmpty();
    if (this.mesh) {
      const positions = this.mesh.positions;
      const point = new Vector3();
      for (let i=0; i<positions.length; i+=3) this.bounds.expandByPoint(point.fromArray(positions,i));
    }
    const support = this.support;
    this.frame = support && "id" in support
      ? this.scene.construction.planes.find(p => p.reference.id === support.id)?.frame : undefined;
    this.change();
  }

  private show(live=false){
    const ref=this.support;
    const plane=ref && "id" in ref && this.scene.construction.planes.find(p=>p.reference.id===ref.id);
    this.meshPicker.show(this.mesh?[bodyLabel(this.mesh.body.id,this.bodies)]:[],this.picking==="mesh");
    this.planePicker.show(plane?[this.callbacks.planeLabel(plane)]:ref?["Planar face"]:[],this.picking==="plane");
    this.count.parentElement!.hidden=this.mode==="single";
    this.spacing.input.parentElement!.hidden=this.mode!=="parallel";
    const radial = this.mode === "radial";
    for (const button of this.panel.querySelectorAll<HTMLButtonElement>("#section-mode button"))
      button.setAttribute("aria-pressed",String(button.value===this.mode));
    this.symmetric.parentElement!.hidden=this.distribute.hidden=this.mode!=="parallel";
    this.angle.input.parentElement!.hidden=this.startAngle.input.parentElement!.hidden=this.source.parentElement!.hidden=!radial;
    const existing=radial && this.source.value==="existing";
    this.panel.querySelector<HTMLElement>("#section-axis")!.hidden=!existing;
    const axis = this.scene.construction.axes.find(a => a.reference.id === this.axis?.id);
    this.axisPicker.show(this.axis ? [bodyMetadata.get(this.bodies)?.[this.axis.id]?.name ?? axis?.name ?? "Missing axis"] : [],this.picking==="axis");
    this.repick.hidden=!radial || this.source.value!=="points";
    this.repick.textContent=this.picking==="points"?"Restart axis":"Pick points again";
    this.offset.input.parentElement!.hidden=this.center.hidden=existing;
    this.center.disabled=this.distribute.disabled=this.source.disabled=!this.mesh || !this.support;
    this.offset.input.parentElement!.querySelector("span")!.textContent =
      this.mode==="parallel" && this.symmetric.checked ? "Center offset" : "Offset";
    this.callbacks.changed(live);
  }

  private get freehand() { return this.mode === "radial" && (this.picking === "points" || this.points.length === 2); }
  get placingAxis() {
    return this.active && this.freehand && !!this.mesh && !!this.frame && this.picking === "points";
  }

  pickAxis(point: Point | null) {
    if (!this.placingAxis) return;
    if (!point) {
      this.callbacks.status("Rotate the view to see the starting plane.");
      return;
    }
    if (this.points.length && this.samePoint(this.points[0],point)) {
      this.callbacks.status("Choose a different second point.");
      return;
    }
    this.points.push(point);
    if (this.points.length === 2) this.picking = undefined;
    this.cursor = undefined;
    this.change();
  }

  undoAxisPick() {
    if (!this.placingAxis || !this.points.length) return false;
    this.points.pop();
    this.cursor = undefined;
    this.change();
    return true;
  }

  hoverAxis(point: Point | null) {
    if (!this.placingAxis || !this.points.length || this.dragging) return;
    if (!point && !this.cursor || point && this.cursor && this.samePoint(this.cursor,point)) return;
    this.cursor = point ?? undefined;
    this.change();
  }

  private samePoint(a:Point,b:Point) {
    return Math.hypot(a[0]-b[0],a[1]-b[1]) < 1e-8;
  }

  private alignAxis(frame: PlaneFrame) {
    const normal = new Vector3(...frame.normal);
    if (!this.axis) return;
    const axis = this.scene.construction.axes.find(a => a.reference.id === this.axis?.id);
    if (!axis || Math.abs(normal.dot(new Vector3(...axis.geometry.direction))) > 1e-10) throw Error("Pick two points or choose an axis parallel to this plane.");
    const offset = normal.dot(new Vector3(...axis.geometry.origin).sub(new Vector3(...frame.origin)));
    if (Math.abs(offset-this.offset.value) > 1e-7) this.offset.load(offset);
    return axis;
  }

  private guides(frame: PlaneFrame, axis?: AxisGeometry, points?: MeshCrossSections["axisPoints"]) {
    const normal = new Vector3(...frame.normal);
    const center = this.bounds.getCenter(new Vector3());
    const base = center.clone().addScaledVector(normal, normal.dot(new Vector3(...frame.origin).sub(center)));
    const start = base.clone().addScaledVector(normal, this.offset.value);
    const handles: ToolHandle[] = [];
    const grip = (entry: typeof this.offsetGrip, label: string) => {
      const {field, element, input} = entry;
      let saved: Pick<FormulaInput,"expression" | "value">;
      return {
        label, unit:field.unit, value:field.value, cancelOnEscape:true,
        inputs:[{element,offset:[0,0] as [number,number]}],
        change:(next:number)=>field.setFromHandle(next,input),
        begin:() => {
          this.dragging = true;
          saved = {expression:field.expression, value:field.value};
        },
        finish:(cancelled:boolean)=>{
          this.dragging = false;
          if (cancelled && this.active) {
            field.load(saved.expression,saved.value);
            this.change();
          }
        }
      };
    };
    const extent = this.bounds.getSize(new Vector3());
    // Zoom-based snapping alone can jump over a thin mesh in a single step.
    const thickness = extent.dot(new Vector3(Math.abs(normal.x),Math.abs(normal.y),Math.abs(normal.z)));
    const size = extent.length() * .55;
    const display = {minU:-size,maxU:size,minV:-size,maxV:size};
    const planes: FittedPlane[] = [];
    const lengthGrip = (name: string, entry: typeof this.offsetGrip, origin: Vector3, side: number) => {
      const {field} = entry;
      const position = origin.clone().addScaledVector(normal,field.value);
      planes.push({key:side+1,frame:{...frame,origin:position.toArray()},display});
      handles.push({
        ...grip(entry,name), id:"section-"+name.toLowerCase(), kind:"length",
        origin:origin.toArray(), direction:frame.normal, tangent:frame.u, artwork:depthArrow,
        extrude:{side,sign:1,radius:0},
        maxStep:thickness > 0 ? 10 ** Math.floor(Math.log10(thickness/40)) : undefined
      });
    };
    if (this.mode!=="radial" || this.source.value!=="existing") lengthGrip("Offset",this.offsetGrip,base,this.mode==="single"?1:0);
    if (this.mode==="parallel") lengthGrip("Spacing",this.spacingGrip,start,1);
    if (this.freehand) {
      const world = ([u,v]:Point) => new Vector3(...frame.origin).addScaledVector(normal,this.offset.value)
        .addScaledVector(new Vector3(...frame.u),u).addScaledVector(new Vector3(...frame.v),v);
      const positions = (points ?? this.points).map(world);
      this.callbacks.seam(positions.map(p=>p.toArray()));
      if (points) {
        const [first,second] = positions;
        axis = {origin:first.toArray(),direction:second.clone().sub(first).normalize().toArray()};
        const saved = this.points.slice();
        for (const [i,point] of this.points.entries()) {
          handles.push({
            id:"section-point-"+i, kind:"plane", style:"point", label:this.endpoints[i].ariaLabel!,
            origin:positions[i].toArray(), direction:frame.u,tangent:frame.v, unit:this.offset.unit,
            value:point[0], value2:point[1], maxStep:.01, cancelOnEscape:true,
            inputs:[{element:this.endpoints[i],offset:[0,0]}],
            begin:()=>{this.dragging=true;},
            change:(u,v)=>{
              if (v===undefined || this.samePoint([u,v],this.points[1-i])) return;
              this.points[i]=[u,v];
              this.change();
            },
            finish:cancelled=>{
              this.dragging=false;
              if (cancelled && this.active) {this.points=saved;this.change();}
            }
          });
        }
      }
    }
    if (axis) {
      const direction = new Vector3(...axis.direction);
      const pivot = new Vector3(...axis.origin);
      pivot.addScaledVector(direction,direction.dot(start.clone().sub(pivot)));
      const radial = normal.clone().cross(direction).normalize();
      if (radial.dot(start.clone().sub(pivot)) < 0) radial.negate();
      const {field} = this.angleGrip;
      const limit = 180 / Math.max(1,this.count.valueAsNumber-1 || 1) - 1e-6;
      const rotated=radial.clone().applyAxisAngle(direction,this.startAngle.value*Math.PI/180);
      if (!this.placingAxis) handles.push({
        ...grip(this.angleGrip,"Angle step"), id:"section-angle",kind:"angle",
        origin:pivot.toArray(),direction:rotated.toArray(),tangent:direction.clone().cross(rotated).toArray(),
        revolve:{radius:size*.64,side:1,symmetric:false,compact:true},
        min:-limit,max:limit,maxStep:1
      },{
        ...grip(this.startGrip,"Start angle"),id:"section-start",kind:"angle",
        origin:pivot.toArray(),direction:radial.toArray(),tangent:direction.clone().cross(radial).toArray(),
        revolve:{radius:size*.42,side:2,symmetric:false,from:0,compact:true},
        min:-360,max:360,maxStep:1
      });
      planes.length=0;
      for (let i=0;i<2;i++) {
        const angle = (this.startAngle.value+i*field.value)*Math.PI/180;
        const turn = (p: PlaneFrame["u"]) => new Vector3(...p).applyAxisAngle(direction,angle).toArray();
        const origin = start.clone().sub(pivot).applyAxisAngle(direction,angle).add(pivot).toArray();
        planes.push({key:i+1,frame:{origin,u:turn(frame.u),v:turn(frame.v),normal:turn(frame.normal)},display});
      }
    }
    this.callbacks.handles(handles);
    return planes;
  }

  private change(){
    if (this.picking !== "points" && this.points.length < 2) {
      this.points = [];
      this.cursor = undefined;
    }
    if (this.mode === "radial" && this.axis) {
      this.linearOffset ??= this.offset.expression as MeshCrossSections["offset"];
    } else if (this.linearOffset !== undefined) {
      this.offset.load(this.linearOffset);
      this.linearOffset = undefined;
    }
    if (this.mode==="radial" && !this.axis && !this.picking && this.points.length<2) {
      if (this.source.value==="existing") this.picking="axis";
      if (this.source.value==="points") this.picking="points";
    }
    const version=++this.version;
    this.command=undefined;
    if (!this.placingAxis) this.callbacks.sectionPlane();
    if (!this.freehand || !this.mesh || !this.support) this.callbacks.seam([]);
    if (!this.mesh || !this.support) {
      this.callbacks.planes([]);
      this.callbacks.handles();
    }
    const error=this.panel.querySelector<HTMLElement>("#section-error")!;
    const hint=this.panel.querySelector<HTMLElement>("#selection-hint")!;
    error.textContent="";
    error.hidden=true;
    hint.textContent=!this.mesh?"Select a mesh.":!this.support?"Select a plane or planar face.":"";
    this.pending=!!this.mesh && !!this.support;
    this.show(this.dragging || !!this.cursor);
    if (!this.pending) return;
    const mode=this.mode;
    const preview=async()=>{
      if (!this.active || version!==this.version) return;
      let guides: FittedPlane[] = [];
      try {
        const support = this.support!;
        if (!this.frame && !("id" in support)) {
          const face = await this.transport.request("face.properties",support);
          if (!this.active || version!==this.version) return;
          this.frame = face.frame;
        }
        if (!this.frame) throw Error("Select a construction plane or a planar face.");
        const f=this.frame;
        const center=this.bounds.getCenter(new Vector3()).sub(new Vector3(...f.origin));
        const normal=new Vector3(...f.normal);
        const size=this.bounds.getSize(new Vector3());
        if (this.centering) {
          const middle=center.dot(normal);
          const span=size.x*Math.abs(normal.x)+size.y*Math.abs(normal.y)+size.z*Math.abs(normal.z);
          const count=this.count.valueAsNumber;
          const distribute=this.distributing && mode==="parallel" && Number.isInteger(count) && count>=2;
          const gap=span/(distribute?count:3);
          if (distribute || (!this.editFeature && this.mode==="single")) this.spacing.load(gap);
          const offset=distribute && !this.symmetric.checked ? middle-(count-1)*gap/2 : middle;
          if (this.axis && mode==="radial") this.linearOffset=offset;
          else this.offset.load(offset);
          this.centering=this.distributing=false;
        }
        if (mode==="radial" && this.source.value==="interactive" && !this.points.length) {
          const u=center.dot(new Vector3(...f.u)), v=center.dot(new Vector3(...f.v));
          const half=size.length()*.35;
          this.points=[[u-half,v],[u+half,v]];
        }
        if (mode!=="radial" || !this.axis) await this.offset.evaluate();
        if (mode==="parallel") await this.spacing.evaluate();
        if (mode==="radial") await Promise.all([this.startAngle.evaluate(),this.angle.evaluate()]);
        if (!this.active || version!==this.version) return;
        const axis = mode==="radial" ? this.alignAxis(this.frame) : undefined;
        let axisPoints: MeshCrossSections["axisPoints"];
        if (this.freehand) {
          const origin = new Vector3(...f.origin).addScaledVector(new Vector3(...f.normal),this.offset.value);
          this.callbacks.sectionPlane(this.placingAxis ? {...f,origin:origin.toArray()} : undefined);
          const [first,second=this.cursor] = this.points;
          if (first && second && !this.samePoint(first,second)) axisPoints = [first,second];
          if (this.placingAxis) hint.textContent = first
            ? "Click a second point to set the axis direction."
            : "Click the first axis point on the offset plane. You can pick outside the mesh.";
        }
        guides = this.guides(this.frame,axis?.geometry,axisPoints);
        const firstOnly = mode === "radial" && !axis && !axisPoints;
        if (firstOnly && !this.freehand) hint.textContent = "Select an origin or construction axis parallel to the plane.";
        const inputs:MeshCrossSections={
          body:this.mesh!.body,plane:this.support!,mode:firstOnly?"single":mode,offset:this.offset.expression as MeshCrossSections["offset"],
          ...(!firstOnly && mode!=="single"?{count:this.count.valueAsNumber}:{}),
          ...(mode==="parallel"?{symmetric:this.symmetric.checked,spacing:this.spacing.expression as MeshCrossSections["spacing"]}:{}),
          ...(mode==="radial" && !firstOnly?{axis:axis?.reference,axisPoints,
            startAngle:this.startAngle.expression as MeshCrossSections["startAngle"],
            angle:this.angle.expression as MeshCrossSections["angle"]}:{})
        };
        if (inputs.count!==undefined && !Number.isInteger(inputs.count)) throw Error("Enter a whole number of sections.");
        const {operation}=await this.transport.request("mesh.crossSections",{...inputs,editFeature:this.editFeature,preview:true});
        if (!this.active || version!==this.version) return;
        if (operation.type!=="meshCrossSections") throw Error("Missing section preview");
        const planes=operation.resolved;
        const missed=planes.filter(p=>!p.contours?.length);
        for (const p of planes) {
          const delta=this.bounds.getCenter(new Vector3()).sub(new Vector3(...p.frame.origin));
          const u=new Vector3(...p.frame.u), v=new Vector3(...p.frame.v);
          const x=delta.dot(u), y=delta.dot(v);
          const pad=size.length()*.05;
          const w=(size.x*Math.abs(u.x)+size.y*Math.abs(u.y)+size.z*Math.abs(u.z))/2+pad;
          const h=(size.x*Math.abs(v.x)+size.y*Math.abs(v.y)+size.z*Math.abs(v.z))/2+pad;
          p.display={minU:x-w,maxU:x+w,minV:y-h,maxV:y+h};
          p.contours??=[];
        }
        this.callbacks.planes(planes);
        if (firstOnly || this.placingAxis) return;
        if (missed.length) {
          const fix=mode==="radial" ? "Adjust the start angle or move the axis." :
            mode==="parallel" ? "Adjust spacing or distribute across the mesh." : "Adjust offset or center on the mesh.";
          error.hidden=false;
          const message=missed.length===1 ? "Section "+missed[0].key+" misses the mesh." :
            missed.length<=4 ? "Sections "+missed.map(p=>p.key).join(", ")+" miss the mesh." :
            missed.length+" sections miss the mesh.";
          error.textContent=message+" "+fix;
          hint.textContent=planes.length>1 ? (planes.length-missed.length)+" of "+planes.length+" sections cut through the mesh." : "";
          return;
        }
        this.command=inputs;
        hint.textContent=mode==="single"?"Drag the arrow to move the cutting plane.":
          planes.length+" sections intersect the mesh."+(mode==="radial" && !axis?" Drag the axis endpoints to reposition it.":"");
      } catch(e) {
        if (!this.active || version!==this.version) return;
        // An empty cut still needs a plane and a grip to drag it back through the mesh.
        this.callbacks.planes(guides);
        if (!guides.length) {
          this.callbacks.handles();
          this.callbacks.sectionPlane();
          this.callbacks.seam([]);
        }
        error.hidden = false;
        error.textContent = e instanceof Error ? e.message : String(e);
      } finally {
        if (this.active && version===this.version) {this.pending=false;this.callbacks.changed(this.dragging || !!this.cursor);}
      }
    };
    this.task=Promise.resolve(this.task).then(preview);
  }
  async apply(){
    if (!this.command) throw Error("Preview a valid cross section first");
    return this.transport.request("mesh.crossSections",{...this.command,editFeature:this.editFeature});
  }
  suspend(){this.active=false;this.dragging=false;this.version++;this.callbacks.handles();this.callbacks.sectionPlane();this.callbacks.seam([]);}
  resume(){this.active=true;this.change();}
  async cancel(){this.suspend();await this.task;await this.scene.discardPreview();}
  close(discard=true){
    this.suspend();
    this.callbacks.planes([]);
    if(discard) void Promise.resolve(this.task).then(()=>this.scene.discardPreview()).catch(e=>this.callbacks.status(String(e)));
  }
}
