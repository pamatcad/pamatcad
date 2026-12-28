import { CoreError } from "@pamatcad/sdk";
import type { BodyProxy, BodyRef, ConstructionGuide, CutWithPins, Scene, Transport } from "@pamatcad/sdk";
import { Vector3 } from "three";
import { FormulaInput, formatDimension, unitScale } from "../formula-input";
import { GeometrySelector } from "../geometry-selector";
import type { SelectionItem } from "../selection";
import type { ToolInput } from "../tool-window";
import type { ToolHandle } from "../tool-handles";
import { edgeDimension, edgeField } from "./edge-handles";

type Callbacks = {
  changed(): void;
  samples(points: CutWithPins["points"]): void;
  seam(points?: CutWithPins["points"], failed?: boolean): void;
  preview(pieces?: BodyProxy[]): void;
  handles(items?: ToolHandle[]): void;
  status(text: string): void;
};

const dimensions = ["baseSize", "depth", "offset", "taper"] as const;
type PinDimension = typeof dimensions[number];

export class CutWithPinsTool {
  readonly filter = "slotSamples";
  readonly selection: SelectionItem[] = [];
  readonly profiles = this.selection;
  body?: BodyRef;
  editFeature?: string;
  pending = false;
  private active = true;
  private points: CutWithPins["points"] = [];
  private selector: GeometrySelector;
  private fields: Record<string, FormulaInput> = {};
  private canvasFields: Partial<Record<PinDimension, ReturnType<typeof edgeField>>> = {};
  private focus: PinDimension = "baseSize";
  private resolved?: {guide: ConstructionGuide; values: Record<PinDimension, number>};
  private surface: HTMLSelectElement;
  private style: HTMLSelectElement;
  private reverse: HTMLInputElement;
  private error: HTMLElement;
  private request?: CutWithPins;
  private task?: Promise<void>;
  private timer?: number;
  private version = 0;

  constructor(panel: HTMLElement, private scene: Scene, private transport: Transport,
    private proxies: ReadonlyMap<string, BodyProxy>, private callbacks: Callbacks) {
    this.surface = panel.querySelector("#pin-surface")!;
    this.style = panel.querySelector("#pin-style")!;
    this.reverse = panel.querySelector("#pin-reverse")!;
    this.error = panel.querySelector("#pin-error")!;
    this.style.onchange = this.surface.onchange = this.reverse.onchange = () => this.update();
    this.selector = new GeometrySelector(panel, "pin-points", () => {
      // Restore the unsplit body for additional surface picks.
      this.resolved = undefined;
      this.callbacks.handles();
      this.callbacks.preview();
      const n = this.points.length;
      this.selector.show(n ? [String(n)] : [], true, "Points · " + n);
    }, () => { this.points = []; this.update(); });
    for (const key of dimensions) {
      this.fields[key] = new FormulaInput(panel.querySelector("#pin-" + key)!, key === "taper" ? "angle" : "length",
        scene, () => this.update(true), {optional:true});
      this.fields[key].input.addEventListener("focus", () => { this.focus = key; this.handle(); });
    }
  }

  get ready() { return !!this.request && !this.pending; }
  get reviewInputs() { return this.request; }
  get canUndo() { return this.points.length > 0; }
  undo() { if (this.canUndo) { this.points.pop(); this.update(); } }
  async seed() { this.update(); }

  async load({id, operation}: ToolInput) {
    if (operation.type !== "cutWithPins") throw Error("Expected Cut with Pins");
    const input = operation.inputs;
    this.editFeature = id;
    this.body = input.body;
    this.points = [...input.points];
    this.surface.value = input.surface ?? "exact";
    this.style.value = String(input.pinStyle) === "rectangle" ? "square" : input.pinStyle ?? "round";
    this.reverse.checked = input.reverse ?? false;
    for (const key of dimensions) this.fields[key].load(input[key] ?? "");
    this.update();
  }

  select(item?: SelectionItem, _additive?: boolean, position?: [number,number,number]) {
    if (!this.active) return;
    if (item?.kind === "point" && item.ref.sceneId === "preview") {
      this.points.splice(Number(item.ref.id), 1);
    } else if (item?.kind === "body" && position && (!this.body || this.body.id === item.id)) {
      this.body = {sceneId:this.scene.id, id:item.id};
      this.points.push(position);
    } else return;
    this.update();
  }

  private update(debounce = false) {
    this.version++;
    this.request = undefined;
    this.error.textContent = "";
    const n = this.points.length;
    if (!n) this.body = undefined;
    this.selector.show(n ? [String(n)] : [], true, "Points · " + n);
    if (!debounce) {
      this.resolved = undefined;
      this.callbacks.handles();
      this.callbacks.preview();
      this.callbacks.seam();
      this.callbacks.samples(this.points);
    }
    this.defaults();
    this.callbacks.changed();
    clearTimeout(this.timer);
    if (this.pending || !this.active) return;
    if (debounce) this.timer = window.setTimeout(() => { this.task = this.preview(); }, 150);
    else this.task = this.preview();
  }

  private defaults(depth?: number) {
    const unit = this.scene.units.length;
    const auto = (mm?: number) => mm ? "Auto · " + formatDimension(mm / unitScale[unit]) + " " + unit : "Auto";
    let span = 0;
    for (const [i,p] of this.points.entries()) {
      for (let j=0; j<i; j++) {
        const q = this.points[j];
        span = Math.max(span, Math.hypot(p[0]-q[0],p[1]-q[1],p[2]-q[2]));
      }
    }
    const base = this.fields.baseSize;
    const size = base.input.value.trim() ? base.value : span/2;
    base.input.placeholder = auto(span/2);
    this.fields.offset.input.placeholder = auto(size/10);
    this.fields.depth.input.placeholder = auto(depth ?? span/3);
    return size;
  }

  private handle() {
    if (!this.resolved) return this.callbacks.handles();
    const {guide,values} = this.resolved;
    const key = this.focus, field = this.fields[key];
    const label = field.input.previousElementSibling!.textContent!;
    const entry = this.canvasFields[key] ??= edgeField(field.input.id+"-canvas",label,field,()=>{});
    // A computed placeholder keeps automatic dimensions absent from the command.
    const value = values[key];
    const automatic = !field.input.value.trim();
    entry.input.placeholder = automatic ? "Auto " + formatDimension(value / unitScale[field.unit]) + " " + field.unit : "Auto";
    entry.input.style.minWidth = automatic ? (entry.input.placeholder.length+1)+"ch" : "";
    const base = new Vector3(...guide.origin), axis = new Vector3(...guide.direction);
    const radial = new Vector3(...guide.radial);
    const width = key === "baseSize", taper = key === "taper";
    // The triangular width is the circumdiameter. Clearance and taper start at a flat wall.
    const triangle = this.style.value === "triangle";
    const radius = values.baseSize / (triangle ? 4 : 2);
    if (taper || key === "offset") base.addScaledVector(radial,radius);
    const direction = width || key === "offset" ? radial : axis;
    const tangent = taper ? radial.clone().negate() : key === "depth" ? radial : axis;
    const grip = edgeDimension(field.input.id,label,entry,base,direction,tangent,
      key === "offset" ? {extension:44} : {},width ? .5 : 1);
    if (width && triangle) {
      grip.edge!.guide = Array.from({length:65},(_,i) =>
        radial.clone().applyAxisAngle(axis,i*Math.PI/32).multiplyScalar(value/2).add(base).toArray());
    }
    grip.value = value;
    grip.min = taper || key === "offset" ? 0 : .001;
    grip.max = taper ? 89.9 : Infinity;
    grip.maxStep = taper ? 1 : field.unit === "in" ? 25.4/256 : key === "offset" ? .05 : .1;
    grip.change = v => field.setFromHandle(Math.min(grip.max!,Math.max(grip.min!,v)),entry.input);
    const handles = [grip];
    if (width) handles.push({...grip,id:grip.id+"-opposite",direction:radial.clone().negate().toArray(),
      edge:{opposite:true,hideStation:true}});
    this.callbacks.handles(handles);
  }

  private async preview() {
    const version = this.version;
    const current = () => this.active && version === this.version;
    this.pending = true;
    this.callbacks.changed();
    try {
      if (!this.body || this.points.length < 3) {
        await this.scene.discardPreview();
        return;
      }
      const pinStyle = this.style.value as CutWithPins["pinStyle"];
      const entered = dimensions.filter(key => this.fields[key].input.value.trim());
      await Promise.all(entered.map(key => this.fields[key].evaluate()));
      if (!current()) return;
      const request: CutWithPins = {
        body:this.body, points:[...this.points], reverse:this.reverse.checked, pinStyle,
        surface:this.surface.value === "smoothed" ? "smoothed" : "exact",
        ...Object.fromEntries(entered.map(key => [key,this.fields[key].expression])),
      };
      const result = await this.transport.request("body.cutWithPins", {...request, preview:true, editFeature:this.editFeature});
      if (!current()) return;
      if (!("revision" in result) || result.operation.type !== "cutWithPins") throw Error("Missing Cut with Pins preview");
      const refs = [...result.affectedSolids,...result.newSolids,...result.affectedMeshes ?? [],...result.newMeshes ?? []];
      const original = this.proxies.get(request.body.id);
      // The mesh preview reuses runs of source triangles. Only clipped facets,
      // caps and connectors cross the worker boundary as new coordinates.
      const pieces = original?.meshName !== undefined && result.pinMesh?.length === refs.length
        ? result.pinMesh.map(({runs,shift,corners:encoded}, index): BodyProxy => {
          const binary = atob(encoded);
          const bytes = new Uint8Array(binary.length);
          for (let i=0; i<binary.length; i++) bytes[i] = binary.charCodeAt(i);
          const corners = new Float32Array(bytes.buffer);
          const positions = new Float32Array(original.positions.length + corners.length);
          if (shift.some(d => d !== 0)) {
            for (let i=0; i<original.positions.length; i+=3) {
              positions[i] = original.positions[i] + shift[0];
              positions[i+1] = original.positions[i+1] + shift[1];
              positions[i+2] = original.positions[i+2] + shift[2];
            }
          } else positions.set(original.positions);
          positions.set(corners,original.positions.length);
          let size = corners.length/3;
          for (let i=0; i<runs.length; i+=2) size += 3*(runs[i+1]-runs[i]);
          const triangles = new Uint32Array(size);
          let start = 0;
          for (let i=0; i<runs.length; i+=2) {
            const range = original.triangles.subarray(3*runs[i],3*runs[i+1]);
            triangles.set(range,start);
            start += range.length;
          }
          for (let i=0; i<corners.length/3; i++) triangles[start+i] = original.positions.length/3+i;
          return {...original, body:refs[index], revision:result.revision, positions, triangles, normals:new Float32Array()};
        })
        : await Promise.all(refs.map(body => this.scene.getProxyFor(body,{preview:true,revision:result.revision})));
      if (!current()) return;
      const depth = result.operation.depth;
      const baseSize = this.defaults(depth ?? undefined);
      this.resolved = result.pinGuide && depth != null ? {guide:result.pinGuide, values:{
        baseSize, depth,
        offset:entered.includes("offset") ? this.fields.offset.value : baseSize/10,
        taper:entered.includes("taper") ? this.fields.taper.value : 10,
      }} : undefined;
      this.request = request;
      this.selector.show([String(this.points.length)], false, "Points · " + this.points.length);
      this.callbacks.preview(pieces);
      this.handle();
      const seam=result.pinSeam;
      this.callbacks.seam(seam?.length ? [...seam, seam[0]] : []);
      this.callbacks.status("Cut with Pins preview · " + pieces.length + " bodies");
    } catch (error) {
      if (!current()) return;
      this.resolved = undefined;
      if (this.canvasFields[this.focus]?.input !== document.activeElement) this.callbacks.handles();
      this.callbacks.preview();
      const highlight = error instanceof CoreError ? error.details?.highlight : undefined;
      this.callbacks.seam(highlight, true);
      this.error.textContent = error instanceof Error ? error.message : String(error);
      await this.scene.discardPreview().catch(error => this.callbacks.status(String(error)));
    } finally {
      this.pending = false;
      if (this.active) {
        this.callbacks.changed();
        if (version !== this.version) this.task = this.preview();
      }
    }
  }

  async apply() {
    if (!this.ready || !this.request) throw Error("Wait for a valid Cut with Pins preview");
    return this.transport.request("body.cutWithPins", {...this.request, editFeature:this.editFeature});
  }
  async cancel() {
    this.suspend();
    await this.task;
    await this.scene.discardPreview();
  }
  suspend() { this.callbacks.handles(); this.callbacks.seam(); this.active = false; this.version++; clearTimeout(this.timer); }
  resume() { this.active = true; this.update(); }
  close(discard = true) {
    this.suspend();
    this.callbacks.samples([]);
    if (discard) void Promise.resolve(this.task).then(() => this.scene.discardPreview())
      .catch(error => this.callbacks.status(String(error)));
  }
}
