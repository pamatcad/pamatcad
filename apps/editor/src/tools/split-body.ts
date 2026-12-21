import type { ToolInput } from "../tool-window";
import type { BodyProxy, Parameters, Scene, SketchProxy, SplitBodyTool as CuttingTool, Transport } from "@pamatcad/sdk";
import { GeometrySelector } from "../geometry-selector";
import { selectionKey, type SelectionFilter, type SelectionItem } from "../selection";

type Request = Parameters<"solid.splitBody">;
type CutSelection = Extract<SelectionItem, {kind: "plane" | "face"}>;
type Callbacks = { changed(live?: boolean): void; discardPreview(): Promise<void>; preview(bodies?: BodyProxy[], removed?: string[]): void; status(text: string): void };

export class SplitBodyTool {
  private target?: Extract<SelectionItem, {kind: "body"}>;
  private cutters: CutSelection[] = [];
  private picking: "body" | "cutters" = "body";
  private targetSelector: GeometrySelector;
  private cutterSelector: GeometrySelector;
  private error: HTMLElement;
  private version = 0;
  private active = true;
  private running = false;
  private task?: Promise<void>;
  private request?: Request;
  editFeature?: string;

  constructor(panel: HTMLElement, private scene: Scene, private transport: Transport,
    private sketches: Map<string, SketchProxy>, private bodies: Map<string, BodyProxy>, private callbacks: Callbacks) {
    this.error = panel.querySelector("#split-error")!;
    this.targetSelector = new GeometrySelector(panel, "split-target", () => this.pick("body"), () => {
      this.target = undefined;
      this.picking = "body";
      this.change();
    });
    this.cutterSelector = new GeometrySelector(panel, "split-tools", () => this.pick("cutters"), () => {
      this.cutters = [];
      this.picking = "cutters";
      this.change();
    }, item => item.kind === "plane" ? this.scene.construction.planes.find(plane => plane.reference.id === item.id)?.name : undefined);
  }

  get selection(): SelectionItem[] { return this.target ? [this.target, ...this.cutters] : this.cutters; }
  get profiles() { return this.selection; }
  get filter(): SelectionFilter { return this.picking === "body" ? "bodies" : "splitCutters"; }
  get pending() { return this.running; }
  get ready() { return !this.running && !!this.request; }

  async seed(items: SelectionItem[]) {
    this.target = items.find(item => item.kind === "body");
    const cutters = items.filter(item => item.kind === "plane" || item.kind === "face");
    this.cutters = [...new Map(cutters.map(item => [selectionKey(item), item])).values()];
    if (this.target) this.picking = "cutters";
    this.change();
  }

  async load(feature: ToolInput) {
    if (feature.operation.type !== "splitBody") throw new Error("Expected a Split Body feature");
    const {target, tools} = feature.operation.inputs;
    this.editFeature = feature.id;
    this.target = {kind: "body", id: target.id};
    this.cutters = tools.map(tool => tool.type === "plane" ? {kind: "plane", id: tool.plane.id}
      : {kind: "face", ref: tool.face, revision: this.bodies.get(tool.face.bodyId)?.revision ?? ""});
    this.picking = "cutters";
    this.change();
  }

  async select(item?: SelectionItem) {
    if (!this.active || !item) return;
    if (this.picking === "body" && item.kind === "body") {
      this.target = item;
      this.picking = "cutters";
    } else if (this.picking === "cutters" && (item.kind === "plane" || item.kind === "face")) {
      const key = selectionKey(item);
      const index = this.cutters.findIndex(cutter => selectionKey(cutter) === key);
      if (index >= 0) this.cutters.splice(index, 1);
      else this.cutters.push(item);
    } else return;
    this.change();
  }

  private pick(field: typeof this.picking) {
    this.picking = field;
    this.updateSelectors();
    this.callbacks.changed();
  }

  private updateSelectors() {
    this.targetSelector.update(this.target ? [this.target] : [], this.picking === "body", this.sketches, this.bodies);
    this.cutterSelector.update(this.cutters, this.picking === "cutters", this.sketches, this.bodies);
  }

  private change() {
    this.version++;
    this.request = undefined;
    this.error.textContent = "";
    this.updateSelectors();
    this.callbacks.changed();
    if (this.active && !this.running) this.task = this.preview();
  }

  private async preview() {
    const version = this.version;
    const current = () => this.active && version === this.version;
    this.running = true;
    this.callbacks.changed(true);
    try {
      if (!this.target || !this.cutters.length) {
        this.callbacks.preview();
        await this.callbacks.discardPreview();
        return;
      }
      const sceneId = this.scene.id;
      const tools: CuttingTool[] = this.cutters.map(item => item.kind === "plane"
        ? {type: "plane", plane: {sceneId, id: item.id}}
        : {type: "face", face: item.ref});
      const request: Request = {target: {sceneId, id: this.target.id}, tools, editFeature: this.editFeature};
      const result = await this.transport.request("solid.splitBody", {...request, preview: true});
      if (!current()) return;
      if (!("revision" in result)) throw new Error("Expected a Split Body preview");
      const pieces = await Promise.all([...result.affectedSolids, ...result.newSolids].map(body =>
        this.scene.getProxyFor(body, {preview: true, revision: result.revision})));
      if (!current()) return;
      this.request = request;
      this.callbacks.preview(pieces);
      this.callbacks.status(`Split Body preview · ${pieces.length} bodies`);
    } catch (error) {
      if (!current()) return;
      this.callbacks.preview();
      this.error.textContent = error instanceof Error ? error.message : String(error);
      this.callbacks.status(this.error.textContent);
      await this.callbacks.discardPreview().catch(error => this.callbacks.status(String(error)));
    } finally {
      this.running = false;
      this.callbacks.changed(true);
      if (this.active && version !== this.version) this.task = this.preview();
    }
  }

  get reviewInputs() { return this.request; }
  async apply() {
    if (!this.ready || !this.request) throw new Error("Wait for a valid Split Body preview");
    return this.transport.request("solid.splitBody", this.request);
  }
  async cancel() {
    this.close(false);
    await this.task;
    await this.callbacks.discardPreview();
  }
  suspend() { this.active = false; this.version++; }
  resume() { this.active = true; this.change(); }
  close(discard = true) {
    this.suspend();
    if (discard) void Promise.resolve(this.task).then(() => this.callbacks.discardPreview())
      .catch(error => this.callbacks.status(String(error)));
  }
}
