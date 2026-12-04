import type { BodyProxy, FilletEdge, Formula, LengthUnit, Parameters, Scene, SketchProxy, Transport } from "@pamatcad/sdk";
import { FormulaInput } from "../formula-input";
import { GeometrySelector } from "../geometry-selector";
import { selectionKey, type SelectionItem, type SelectionFilter } from "../selection";
import type { ToolHandle } from "../tool-handles";

type Request = Parameters<"solid.fillet">;
type Callbacks = { changed(): void; preview(bodies?: BodyProxy[], removed?: string[]): void; handles(items?: ToolHandle[]): void; status(text: string): void };

export class FilletTool {
  private edges: FilletEdge[] = [];
  private selector: GeometrySelector;
  private radius: FormulaInput;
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
    this.radius = new FormulaInput(panel.querySelector("#fillet-radius")!, "length", scene, () => this.change());
    this.selector = new GeometrySelector(panel, "edges", () => this.callbacks.changed(), () => { this.edges = []; this.change(); });
    this.updateForm();
  }
  get selection(): SelectionItem[] { return this.edges.map(ref => ({kind:"edge", ref})); }
  get profiles() { return this.selection; }
  get filter(): SelectionFilter { return "fillet"; }
  get pending() { return this.previewPending; }
  get ready() { return !this.pending && this.validVersion === this.version && !!this.request; }

  async seed(selection: SelectionItem[]) {
    for (const item of selection) await this.select(item, true, true);
    this.change();
  }
  async select(item?: SelectionItem, _additive = false, seed = false) {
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
      else if (item.kind === "edge" && !seed) this.edges.splice(index, 1);
    }
    if (!seed) this.change();
  }
  async load(feature: Awaited<ReturnType<Scene["features"]["get"]>>) {
    if (feature.operation.type !== "fillet") throw new Error("Expected a Fillet feature");
    this.editFeature = feature.id;
    this.edges = feature.operation.inputs.edges.map(e => ({...e}));
    this.radius.load(feature.operation.parameters.radius);
    this.change();
  }
  private updateForm() {
    this.selector.update(this.selection, true, this.sketches, this.bodies);
  }
  private change() {
    this.version++; this.validVersion = -1; this.failure.textContent = "";
    this.updateForm(); this.callbacks.changed();
    if (!this.pending) this.previewTask = this.preview();
  }
  private async preview() {
    if (this.pending || !this.active || this.disposed) return;
    const version = this.version;
    this.previewPending = true; this.callbacks.changed();
    try {
      if (!this.edges.length) {
        this.callbacks.preview(); await this.scene.discardPreview(); return;
      }
      const radius = await this.radius.evaluate();
      if (radius <= 0) throw new Error("Fillet radius must be positive.");
      if (version !== this.version || !this.active || this.disposed) return;
      const request: Request = {edges:this.edges.map(e => ({...e})), parameters:{radius:this.radius.expression as Formula<LengthUnit>},
        ...(this.editFeature ? {editFeature:this.editFeature} : {})};
      const result = await this.transport.request("solid.fillet", {...request,preview:true});
      if (!("revision" in result)) throw new Error("Expected a Fillet preview");
      if (version !== this.version || !this.active || this.disposed) return;
      const meshes = await Promise.allSettled(result.affectedSolids.map(body => this.scene.getProxyFor(body,{preview:true,revision:result.revision})));
      if (version !== this.version || !this.active || this.disposed) return;
      const proxies = meshes.map(m => { if (m.status === "rejected") throw m.reason; return m.value; });
      this.request = request; this.validVersion = version;
      this.callbacks.preview(proxies); this.callbacks.status("Fillet preview");
    } catch (error) {
      if (version === this.version && this.active && !this.disposed) {
        this.validVersion = -1; this.callbacks.preview();
        this.failure.textContent = error instanceof Error ? error.message : String(error);
        this.callbacks.status(this.failure.textContent); await this.scene.discardPreview();
      }
    } finally {
      if (this.disposed) await this.scene.discardPreview().catch(error => this.callbacks.status(String(error)));
      this.previewPending = false; this.callbacks.changed();
      if (version !== this.version) this.previewTask = this.preview();
    }
  }
  async apply() {
    if (!this.ready || !this.request) throw new Error("Wait for a valid preview before applying.");
    return this.transport.request("solid.fillet", this.request);
  }
  async cancel() { this.close(false); await this.previewTask; await this.scene.discardPreview(); }
  suspend() { this.active = false; this.version++; }
  resume() { this.active = true; this.change(); }
  close(discard = true) {
    this.disposed = true; this.version++; this.radius.invalidate(); this.callbacks.handles();
    if (discard && !this.previewPending) void this.scene.discardPreview().catch(error => this.callbacks.status(String(error)));
  }
}
