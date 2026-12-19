import { CoreError } from "@pamatcad/sdk";
import type { BodyProxy, BodyRef, CutWithPins, Scene, Transport } from "@pamatcad/sdk";
import { FormulaInput, formatDimension, unitScale } from "../formula-input";
import { GeometrySelector } from "../geometry-selector";
import type { SelectionItem } from "../selection";
import type { ToolInput } from "../tool-window";

type Callbacks = {
  changed(): void;
  samples(points: CutWithPins["points"]): void;
  seam(points?: CutWithPins["points"], failed?: boolean): void;
  preview(pieces?: BodyProxy[]): void;
  status(text: string): void;
};

const dimensions = ["baseSize", "depth", "offset", "taper"] as const;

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
      this.callbacks.preview();
      const n = this.points.length;
      this.selector.show(n ? [String(n)] : [], true, "Points · " + n);
    }, () => { this.points = []; this.update(); });
    for (const key of dimensions) {
      this.fields[key] = new FormulaInput(panel.querySelector("#pin-" + key)!, key === "taper" ? "angle" : "length",
        scene, () => this.update(true), {optional:true});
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
          positions.set(original.positions);
          if (shift.some(d => d !== 0)) {
            for (let i=0; i<original.positions.length; i+=3) {
              positions[i] += shift[0];
              positions[i+1] += shift[1];
              positions[i+2] += shift[2];
            }
          }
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
      this.defaults(result.operation.depth ?? undefined);
      this.request = request;
      this.selector.show([String(this.points.length)], false, "Points · " + this.points.length);
      this.callbacks.preview(pieces);
      const seam=result.pinSeam;
      this.callbacks.seam(seam?.length ? [...seam, seam[0]] : []);
      this.callbacks.status("Cut with Pins preview · " + pieces.length + " bodies");
    } catch (error) {
      if (!current()) return;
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
  suspend() { this.callbacks.seam(); this.active = false; this.version++; clearTimeout(this.timer); }
  resume() { this.active = true; this.update(); }
  close(discard = true) {
    this.suspend();
    this.callbacks.samples([]);
    if (discard) void Promise.resolve(this.task).then(() => this.scene.discardPreview())
      .catch(error => this.callbacks.status(String(error)));
  }
}
