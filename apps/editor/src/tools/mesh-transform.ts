import type { BodyProxy, Formula, MeshScale, MeshScaleGuide, MeshCalibrate, MeshDistance, MeshOrient, FittedPlane, PlaneRef, Scene, Transport } from "@pamatcad/sdk";
import { Vector3 } from "three";
import { edgeDimension, edgeField } from "./edge-handles";
import type { ToolHandle } from "../tool-handles";
import { FormulaInput } from "../formula-input";
import { bodyLabel, GeometrySelector } from "../geometry-selector";
import type { SelectionItem } from "../selection";
import type { ToolInput } from "../tool-window";
import type { MeasureAnnotation, WorldPoint } from "../measure-overlay";

const scaleAxes = ["x","y","z"] as const;
const axes = ["xy","xz","yz"] as const;
const options = ["flipX","flipZ","moveToOrigin","copyConstruction"] as const;
type Transform = MeshScale | MeshCalibrate | MeshOrient;
export type MeshTransformKind = "meshScale" | "meshCalibrate" | "meshOrient";
export function isMeshTransform(kind?: string): kind is MeshTransformKind {
  return kind === "meshScale" || kind === "meshCalibrate" || kind === "meshOrient";
}

type Callbacks = {
  changed(): void;
  handles(items?: ToolHandle[]): void;
  project(point: WorldPoint): WorldPoint;
  pixelLength(): number;
  planeLabel(plane: import("@pamatcad/sdk").ConstructionPlane): string;
  planes(planes: FittedPlane[]): void;
  measurements(items: MeasureAnnotation[]): void;
  samples(points: WorldPoint[]): void;
  preview(bodies?: BodyProxy[]): void;
  status(text: string): void;
};

export class MeshTransformTool {
  private selector: GeometrySelector;
  private body?: BodyProxy;
  private scaleFields = new Map<string, ReturnType<typeof edgeField>>();
  private independent = false;
  private axisValuesSet = false;
  private command?: Transform;
  private references: (PlaneRef | undefined)[] = [undefined,undefined,undefined];
  private planeSelectors: GeometrySelector[] = [];
  private pickingPlane = -1;
  private pickingBody = true;
  private start?: WorldPoint;
  private matrix?: number[][];
  private serial = 0;
  private distances: {
    start: WorldPoint; end: WorldPoint; measured: number; input: FormulaInput;
    row: HTMLElement; inline: HTMLTextAreaElement; ratio: HTMLOutputElement;
  }[] = [];
  private error: HTMLElement;
  private active = true;
  private version = 0;
  private task?: Promise<void>;
  private hasPreview = false;
  pending = false;
  editFeature?: string;

  constructor(readonly kind: MeshTransformKind, private panel: HTMLElement, private scene: Scene,
    private transport: Transport, private bodies: Map<string, BodyProxy>, private callbacks: Callbacks) {
    this.error = panel.querySelector("#mesh-transform-error")!;
    this.selector = new GeometrySelector(panel, "mesh", () => { this.pickingBody = true; this.start = undefined; this.update(); }, () => this.choose());
    panel.querySelector<HTMLElement>("#mesh-scaling")!.hidden = kind !== "meshScale";
    if (kind === "meshOrient") {
      panel.querySelector<HTMLElement>("#mesh-orientation")!.hidden = false;
      this.planeSelectors = axes.map((axis,i)=>new GeometrySelector(panel,"orient-"+axis,()=>{
        this.pickingBody = false;
        this.pickingPlane = i;
        this.update();
      },()=>{
        this.references[i] = undefined;
        this.pickingBody = false;
        this.pickingPlane = i;
        this.change();
      }));
      for (const key of options) this.option(key).onchange = () => this.change();
    }
    if (kind === "meshCalibrate") {
      panel.querySelector<HTMLElement>("#mesh-distances")!.hidden = false;
      panel.querySelector<HTMLButtonElement>("#distance-add")!.onclick = () => {
        this.pickingBody = false;
        this.start = undefined;
        this.change();
      };
    }
    if (kind === "meshScale") {
      for (const axis of ["", ...scaleAxes]) {
        const suffix = axis ? "-" + axis : "";
        const field = new FormulaInput(panel.querySelector("#mesh-factor"+suffix)!, "scalar", scene, () => this.change());
        const entry = edgeField("mesh-scale-value"+suffix, axis ? axis.toUpperCase()+" ×" : "×", field, ()=>{});
        this.scaleFields.set(axis,entry);
        field.load(1);
      }
      const mode = panel.querySelector<HTMLSelectElement>("#mesh-scale-mode")!;
      mode.onchange = () => {
        this.setScaleMode(mode.value === "independent");
        this.change();
      };
      panel.querySelector<HTMLSelectElement>("#mesh-scale-coordinates")!.onchange = () => {
        this.callbacks.handles();
        this.change();
      };
    }
  }

  private setScaleMode(independent: boolean) {
    this.independent = independent;
    this.panel.querySelector<HTMLSelectElement>("#mesh-scale-mode")!.value = independent ? "independent" : "proportional";
    this.panel.querySelector<HTMLElement>("#mesh-factor-row")!.hidden = independent;
    this.panel.querySelector<HTMLElement>("#mesh-independent")!.hidden = !independent;
    if (independent && !this.axisValuesSet) {
      const multiplier = this.scaleFields.get("")!.field.expression;
      for (const axis of scaleAxes) this.scaleFields.get(axis)!.field.load(multiplier);
      this.axisValuesSet = true;
    }
    this.callbacks.handles();
  }

  private scaleHandles({center,axes,halfSize}: MeshScaleGuide) {
    const origin = new Vector3(...center);
    const pixel = this.callbacks.pixelLength();
    const handles = (this.independent ? scaleAxes : [""]).map((axis,i)=>{
      const entry = this.scaleFields.get(axis)!;
      let direction = new Vector3(...axes[i]);
      let reach = halfSize[i];
      if (!axis) {
        // Choose a projected diagonal that stays clear of the center in isometric views.
        const [cx,cy] = this.callbacks.project(center);
        const minimum = Math.max(...halfSize,40*pixel)*0.35;
        const [x,y,z] = halfSize.map(v=>Math.max(v,minimum));
        let best = -Infinity;
        for (const sx of [-1,1]) for (const sy of [-1,1]) for (const sz of [-1,1]) {
          const ray = new Vector3(sx*x,sy*y,sz*z);
          const [px,py] = this.callbacks.project(ray.clone().add(origin).toArray());
          const score = px-cx + cy-py;
          if (score > best) { best = score; direction = ray; }
        }
        reach = direction.length();
        direction.normalize();
      }
      // A thin sheet or an oversized import still needs a reachable grip.
      const factor = Math.min(175*pixel, Math.max(70*pixel,reach));
      const handle = edgeDimension("mesh-scale"+(axis ? "-"+axis : ""),
        axis ? axis.toUpperCase()+" multiplier" : "Multiplier", entry,
        origin,direction,new Vector3(...axes[(i+1)%3]),{},factor);
      handle.maxStep = 0.01;
      return handle;
    });
    this.callbacks.handles(handles);
  }

  private option(key: typeof options[number]) {
    return this.panel.querySelector<HTMLInputElement>("#orient-"+key)!;
  }

  get bodyId() { return this.body?.body.id; }
  get filter() {
    if (!this.pickingBody && this.pickingPlane >= 0) return "planes" as const;
    if (!this.pickingBody && this.kind === "meshCalibrate") return "calibration" as const;
    return "bodies" as const;
  }
  get selection(): SelectionItem[] {
    const items: SelectionItem[] = this.body ? [{kind:"body", id:this.body.body.id}] : [];
    for (const ref of this.references) if (ref) items.push({kind:"plane",id:ref.id});
    return items;
  }
  get profiles() { return this.selection; }
  get ready() { return !!this.command && !this.pending && !this.start; }
  get reviewInputs() { return this.command; }

  async seed(items: SelectionItem[]) {
    const ids = new Set(items.flatMap(item => item.kind === "body" && this.bodies.get(item.id)?.kind === "mesh" ? [item.id] : []));
    this.choose(ids.size === 1 ? this.bodies.get([...ids][0]) : undefined);
  }

  async load({id, operation}: ToolInput) {
    this.editFeature = id;
    if (operation.type === "meshScale") {
      const {multiplier,coordinateSystem} = operation.inputs;
      if (typeof multiplier === "object" && "x" in multiplier) {
        this.setScaleMode(true);
        this.panel.querySelector<HTMLSelectElement>("#mesh-scale-coordinates")!.value = coordinateSystem ?? "world";
        for (const axis of scaleAxes) this.scaleFields.get(axis)!.field.load(multiplier[axis]);
      } else this.scaleFields.get("")!.field.load(multiplier);
    } else if (operation.type === "meshCalibrate") operation.inputs.distances.forEach(d => this.addDistance(d));
    else if (operation.type === "meshOrient") {
      this.references = axes.map(key=>operation.inputs[key]);
      for (const key of options) this.option(key).checked = !!operation.inputs[key];
    } else throw Error("Expected a mesh placement operation");
    this.choose(this.bodies.get(operation.inputs.body.id));
  }

  select(item?: SelectionItem, _additive?: boolean, world?: WorldPoint) {
    if (!this.active) return;
    if (this.filter === "planes") {
      if (item?.kind !== "plane") return;
      const plane = this.scene.construction.planes.find(p=>p.reference.id===item.id);
      if (!plane) return;
      this.references[this.pickingPlane] = plane.reference;
      this.pickingPlane = this.references.findIndex(p=>!p);
      this.pickingBody = !this.body;
      this.change();
      return;
    }
    if (this.filter === "calibration") {
      if (!world) return;
      // Store all measurements on the unscaled mesh even when picking on a live preview.
      const m = this.matrix;
      const point = m ? world.map((v,i)=>(v - m[i][3]) / m[i][i]) as WorldPoint : world;
      if (!this.start) {
        this.start = point;
        this.update();
      } else {
        const [x,y,z] = this.start;
        const length = Math.hypot(point[0]-x,point[1]-y,point[2]-z);
        if (!(length > 1e-10)) {
          this.error.hidden = false;
          this.error.textContent = "Pick a different second point.";
          return;
        }
        this.addDistance({start:this.start, end:point, length});
        this.start = undefined;
        this.change();
      }
      return;
    }
    if (item?.kind !== "body") return;
    const body = this.bodies.get(item.id);
    if (body?.kind === "mesh") this.choose(body);
  }

  private choose(body?: BodyProxy) {
    if (this.kind === "meshScale") this.callbacks.handles();
    if (this.body && this.body !== body) {
      this.distances.forEach(({input,row})=>{ input.invalidate(); row.remove(); });
      this.distances = [];
      this.matrix = undefined;
    }
    this.start = undefined;
    this.pickingBody = !body || this.kind === "meshScale";
    if (this.kind === "meshOrient") this.pickingPlane = this.references.findIndex(p=>!p);
    this.body = body;
    this.change();
  }

  private addDistance({start,end,length}: MeshDistance) {
    const row = document.createElement("div");
    row.innerHTML = '<label></label><span class="formula-field"><textarea rows="1"></textarea></span><output></output><button type="button" class="extrude-clear">×</button>';
    this.panel.querySelector("#distance-list")!.append(row);
    const field = row.querySelector("textarea")!;
    field.id = "mesh-distance-" + ++this.serial;
    row.querySelector("label")!.htmlFor = field.id;
    const inline = document.createElement("textarea");
    inline.rows = 1;
    inline.className = "sketch-dimension-input";
    const input = new FormulaInput(field, "length", this.scene, ()=>this.change());
    input.bind(inline, ()=>{});
    input.load(length);
    const measured = Math.hypot(...start.map((v,i)=>v-end[i]));
    this.distances.push({start,end,measured,input,row,inline,ratio:row.querySelector("output")!});
    row.querySelector("button")!.onclick = () => {
      input.invalidate();
      row.remove();
      this.distances = this.distances.filter(d=>d.row!==row);
      this.change();
    };
  }

  private update() {
    if (this.kind === "meshOrient") {
      this.planeSelectors.forEach((selector,i)=>{
        const plane = this.scene.construction.planes.find(p=>p.reference.id===this.references[i]?.id);
        selector.show(plane ? [this.callbacks.planeLabel(plane)] : [], !this.pickingBody && i===this.pickingPlane);
      });
      this.panel.querySelector("#mesh-transform-warning")!.textContent = this.option("copyConstruction").checked
        ? "The original planes will be hidden. Only their copies move with the mesh."
        : "Existing construction geometry stays in place.";
    }
    this.selector.show(this.body ? [bodyLabel(this.body.body.id, this.bodies)] : [], this.pickingBody);
    if (this.kind === "meshCalibrate") {
      const add = this.panel.querySelector<HTMLButtonElement>("#distance-add")!;
      add.disabled = !this.body;
      add.hidden = !!this.body && !this.start && !this.pickingBody;
      add.textContent = this.start ? "Cancel pair" : "Add distance";
      this.panel.querySelector("#calibration-hint")!.textContent = this.pickingBody ? "Select a mesh to measure."
        : this.start ? "Pick the second point on the mesh." : "Pick two points on the mesh for each known length.";
      const m = this.matrix;
      const placed = (p:WorldPoint) => m ? p.map((v,i)=>v*m[i][i]+m[i][3]) as WorldPoint : p;
      this.callbacks.samples(this.start ? [placed(this.start)] : []);
      this.callbacks.measurements(this.distances.map(({start,end,inline,row},i) => {
        const name = "Distance " + (i+1);
        row.querySelector("label")!.textContent = name;
        row.querySelector("button")!.setAttribute("aria-label","Remove " + name);
        inline.setAttribute("aria-label",name + " in 3D");
        return {kind:"shortest",path:[placed(start),placed(end)],label:"",field:inline};
      }));
    }
    this.callbacks.changed();
  }

  private change() {
    this.version++;
    this.command = undefined;
    this.error.hidden = true;
    if (this.active && !this.pending) this.task = this.preview();
    this.update();
  }

  private execute(command: Transform, preview = false) {
    const execution = {preview, editFeature:this.editFeature};
    if ("xy" in command) return this.transport.request("mesh.orient", {...command, ...execution});
    return "distances" in command
      ? this.transport.request("mesh.calibrate", {...command, ...execution})
      : this.transport.request("mesh.scale", {...command, ...execution});
  }

  private async preview() {
    this.pending = true;
    const version = this.version;
    const current = () => this.active && version === this.version;
    try {
      const mean = this.panel.querySelector<HTMLOutputElement>("#calibration-mean")!;
      mean.value = "";
      if (this.kind === "meshOrient") this.callbacks.planes([]);
      const [xy,xz,yz] = this.references;
      if (!this.body || (this.kind === "meshOrient" && (!xy || !xz || !yz)) ||
          (this.kind === "meshCalibrate" && !this.distances.length)) {
        this.matrix = undefined;
        this.callbacks.preview();
        // Opening an empty tool should not block the first picks on a discard request.
        if (this.hasPreview) {
          await this.scene.discardPreview();
          this.hasPreview = false;
        }
        return;
      }
      const body = this.body.body;
      let command: Transform;
      if (this.kind === "meshOrient") {
        command = {body, xy:xy!, xz:xz!, yz:yz!, flipX:this.option("flipX").checked,
          flipZ:this.option("flipZ").checked, moveToOrigin:this.option("moveToOrigin").checked,
          copyConstruction:this.option("copyConstruction").checked};
      } else if (this.kind === "meshScale") {
        const field = (axis: string) => this.scaleFields.get(axis)!.field;
        const value = (axis: string) => field(axis).expression as Formula<"scalar">;
        await Promise.all((this.independent ? scaleAxes : [""]).map(axis=>field(axis).evaluate()));
        if (!current()) return;
        command = this.independent ? {
          body, multiplier:{x:value("x"), y:value("y"), z:value("z")},
          coordinateSystem:this.panel.querySelector<HTMLSelectElement>("#mesh-scale-coordinates")!.value === "mesh" ? "mesh" : "world",
        } : {body, multiplier:value("")};
      } else {
        const distances: MeshDistance[] = [];
        for (const d of this.distances) {
          d.ratio.value = "";
          const length = await d.input.evaluate();
          if (!current()) return;
          if (!(length > 0)) throw Error("Enter a positive distance.");
          d.ratio.value = "×" + (length / d.measured).toFixed(4);
          distances.push({start:d.start,end:d.end,length:d.input.expression as MeshDistance["length"]});
        }
        command = {body,distances};
      }
      if (!current()) return;
      const preview = await this.execute(command,true);
      this.hasPreview = true;
      if (!current()) return;
      if (!("revision" in preview)) throw Error("Expected a mesh preview");
      const proxy = await this.scene.getProxyFor(body, {preview:true, revision:preview.revision});
      if (!current()) return;
      if (preview.operation.type === "meshScale" && preview.operation.guide) this.scaleHandles(preview.operation.guide);
      if (preview.operation.type === "meshCalibrate" && preview.operation.resolved) {
        this.matrix = preview.operation.resolved;
        mean.value = "The mesh will be rescaled by ×" + this.matrix[0][0].toFixed(4) + ".";
      }
      if (preview.operation.type === "meshOrient") this.callbacks.planes(preview.operation.planes);
      this.command = command;
      this.callbacks.preview([proxy]);
    } catch (error) {
      if (current()) {
        this.matrix = undefined;
        this.callbacks.preview();
        this.error.textContent = error instanceof Error ? error.message : String(error);
        this.error.hidden = false;
        await this.scene.discardPreview().catch(e=>this.callbacks.status(String(e)));
        this.hasPreview = false;
      }
    } finally {
      this.pending = false;
      if (this.active && version !== this.version) this.task = this.preview();
      if (this.active) this.update();
    }
  }

  async apply() {
    if (!this.ready || !this.command) throw Error("Wait for a valid mesh preview");
    return this.execute(this.command);
  }

  suspend() {
    this.active = false;
    if (this.kind === "meshScale") this.callbacks.handles();
    if (this.kind === "meshOrient") this.callbacks.planes([]);
    this.version++;
    if (this.kind === "meshCalibrate") {
      this.callbacks.samples([]);
      this.callbacks.measurements([]);
    }
  }
  resume() { this.active = true; this.change(); }
  async cancel() {
    this.close(false);
    await this.task;
    await this.scene.discardPreview();
  }
  close(discard = true) {
    this.suspend();
    for (const {field} of this.scaleFields.values()) field.invalidate();
    this.distances.forEach(d=>d.input.invalidate());
    if (discard) void Promise.resolve(this.task).then(()=>this.scene.discardPreview()).catch(e=>this.callbacks.status(String(e)));
  }
}
