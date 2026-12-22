import type { ToolInput } from "../tool-window";
import type { BodyProxy, FaceRef, Formula, LengthUnit, Parameters, Scene, SketchProxy, Transport } from "@pamatcad/sdk";
import { FormulaInput } from "../formula-input";
import { GeometrySelector } from "../geometry-selector";
import { selectionKey, type SelectionItem } from "../selection";
import type { ToolHandle } from "../tool-handles";
import { edgeDimension, edgeField, faceStation, sourceFace } from "./edge-handles";

type Request = Parameters<"solid.offsetFace">;
type Callbacks = { changed(live?: boolean): void; discardPreview(): Promise<void>; preview(bodies?: BodyProxy[], removed?: string[]): void; handles(items?:ToolHandle[]): void; status(text: string): void };

export class OffsetFaceTool {
  private faces: FaceRef[] = [];
  private selector: GeometrySelector;
  private distance: FormulaInput;
  private canvasField: ReturnType<typeof edgeField>;
  private station?: ReturnType<typeof faceStation>;
  private error: HTMLElement;
  private version = 0;
  private active = true;
  private running = false;
  private task?: Promise<void>;
  private request?: Request;
  editFeature?: string;

  constructor(panel: HTMLElement, private scene: Scene, private transport: Transport,
    private sketches: Map<string, SketchProxy>, private bodies: Map<string, BodyProxy>, private callbacks: Callbacks) {
    this.distance = new FormulaInput(panel.querySelector("#offset-distance")!, "length", scene, () => this.change(true));
    this.canvasField=edgeField("offset-canvas-distance","D",this.distance,()=>this.updateHandle());
    this.error = panel.querySelector("#offset-error")!;
    this.selector = new GeometrySelector(panel, "faces", () => this.callbacks.changed(), () => {
      this.faces = []; this.change();
    });
  }
  get selection(): SelectionItem[] {
    return this.faces.map(ref => ({kind:"face", ref, revision:this.bodies.get(ref.bodyId)?.revision ?? ""}));
  }
  get profiles() { return this.selection; }
  get filter() { return "offsetFace" as const; }
  get pending() { return this.running; }
  get ready() { return !this.pending && !!this.request; }

  async seed(items: SelectionItem[]) {
    for (const item of items) if (item.kind === "face" && !this.selection.some(f => selectionKey(f) === selectionKey(item))) this.faces.push(item.ref);
    this.change();
  }
  async select(item?: SelectionItem) {
    if (!this.active || item?.kind !== "face") return;
    const index = this.selection.findIndex(face => selectionKey(face) === selectionKey(item));
    if (index < 0) this.faces.push(item.ref);
    else this.faces.splice(index, 1);
    this.change();
  }
  async load(feature: ToolInput) {
    if (feature.operation.type !== "offsetFace") throw new Error("Expected an Offset Face feature");
    this.editFeature = feature.id;
    this.faces = [...feature.operation.inputs.faces];
    this.distance.load(feature.operation.inputs.distance);
    this.change();
  }
  private change(live = false) {
    this.version++;
    this.request = undefined;
    this.error.textContent = "";
    this.selector.update(this.selection,true,this.sketches,this.bodies);
    if(!live){
      const ref=this.faces[0], body=ref && this.bodies.get(ref.bodyId), face=body && sourceFace(body,ref);
      this.station=body && face ? faceStation(body,face) : undefined;
    }
    this.updateHandle();
    if (!live) this.callbacks.changed();
    if (this.active && !this.running) this.task = this.preview();
  }
  private updateHandle() {
    if(!this.active)return;
    if(!this.station){this.callbacks.handles();return;}
    const {origin,normal,tangent}=this.station;
    this.callbacks.handles([edgeDimension("offset-distance","Face offset",this.canvasField,origin,normal,tangent,{signed:true})]);
  }
  private async preview() {
    const version = this.version;
    const current = () => this.active && this.version === version;
    this.running = true;
    this.callbacks.changed(true);
    try {
      if (!this.faces.length) {
        this.callbacks.preview();
        await this.callbacks.discardPreview();
        return;
      }
      await this.distance.evaluate();
      if (!current()) return;
      const request: Request = {faces:[...this.faces], distance:this.distance.expression as Formula<LengthUnit>, editFeature:this.editFeature};
      const result = await this.transport.request("solid.offsetFace",{...request,preview:true});
      if (!current()) return;
      if (!("revision" in result)) throw new Error("Expected an Offset Face preview");
      const proxies = await Promise.all(result.affectedSolids.map(body => this.scene.getProxyFor(body,{preview:true,revision:result.revision})));
      if (!current()) return;
      this.request = request;
      this.callbacks.preview(proxies);
      this.callbacks.status("Offset Face preview");
    } catch (error) {
      if (current()) {
        this.callbacks.preview();
        this.error.textContent = error instanceof Error ? error.message : String(error);
        this.callbacks.status(this.error.textContent);
        await this.callbacks.discardPreview().catch(error => this.callbacks.status(String(error)));
      }
    } finally {
      this.running = false;
      this.callbacks.changed(true);
      if (this.active && version !== this.version) this.task = this.preview();
    }
  }
  get reviewInputs() { return this.request; }
  async apply() {
    if (!this.ready || !this.request) throw new Error("Wait for a valid Offset Face preview");
    return this.transport.request("solid.offsetFace",this.request);
  }
  async cancel() {
    this.close(false);
    await this.task;
    await this.callbacks.discardPreview();
  }
  suspend() { this.active = false; this.version++; this.callbacks.handles(); }
  resume() { this.active = true; this.change(); }
  close(discard = true) {
    this.suspend();
    this.distance.invalidate();
    if (discard) void Promise.resolve(this.task).then(() => this.callbacks.discardPreview()).catch(error => this.callbacks.status(String(error)));
  }
}
