import type { ToolInput } from "../tool-window";
import type { BodyProxy, IntersectSketch, IntersectionSource, Scene, SketchProxy } from "@pamatcad/sdk";
import { GeometrySelector } from "../geometry-selector";
import { changeSelection, selectionOwner, type SelectionItem } from "../selection";

type Slot = "first" | "second";
type Callbacks = { changed(): void; previewSketch(sketch?: SketchProxy): void; status(text: string): void };

export class IntersectSketchTool {
  readonly filter = "planarSketches";
  private inputs: Record<Slot, SelectionItem[]> = { first: [], second: [] };
  private selectors = new Map<Slot, GeometrySelector>();
  private slot: Slot = "first";
  private hide: HTMLInputElement;
  private error: HTMLElement;
  private active = true;
  private version = 0;
  private task?: Promise<void>;
  private request?: IntersectSketch;
  pending = false;
  editFeature?: string;

  constructor(panel: HTMLElement, private scene: Scene, private sketches: Map<string, SketchProxy>,
    private bodies: Map<string, BodyProxy>, private callbacks: Callbacks) {
    this.hide = panel.querySelector("#intersect-hide")!;
    this.error = panel.querySelector("#intersect-error")!;
    for (const slot of ["first", "second"] as const) {
      this.selectors.set(slot, new GeometrySelector(panel, "intersect-" + slot,
        () => { this.slot = slot; this.update(); },
        () => { this.slot = slot; this.inputs[slot] = []; this.change(); },
        item => {
          const id = selectionOwner(item), label = "Sketch " + ([...this.sketches.keys()].indexOf(id) + 1);
          if (item.kind === "sketchCurve") {
            const index = this.sketches.get(id)?.curves.findIndex(c => c.entity.id === item.ref.id) ?? -1;
            return index < 0 ? "Missing curve" : "Curve " + (index + 1) + " · " + label;
          }
          return this.sketches.has(id) ? label : "Missing sketch";
        }));
    }
  }

  get selection() { return [...this.inputs.first, ...this.inputs.second]; }
  get profiles() { return this.selection; }
  get hideSources() { return this.hide.checked; }
  get ready() { return !this.pending && !!this.request; }

  async seed(items: SelectionItem[]) {
    for (const item of items) this.pick(item, true);
    this.change();
  }

  async load(feature: ToolInput) {
    if (feature.operation.type !== "intersectSketch") throw new Error("Expected Intersect Sketch");
    this.editFeature = feature.id;
    this.hide.checked = false;
    for (const slot of ["first","second"] as const) {
      const source = feature.operation.inputs[slot];
      this.inputs[slot] = source.curves?.map(ref => ({kind:"sketchCurve" as const, ref})) ??
        [{kind:"sketch", id:source.sketch.id}];
    }
    this.change();
  }

  private pick(item: SelectionItem, additive: boolean) {
    if (item.kind !== "sketch" && item.kind !== "sketchCurve" && item.kind !== "region") return;
    const id = selectionOwner(item);
    const sketch = this.sketches.get(id);
    if (!sketch || sketch.spatial) return;
    const existing = (["first","second"] as const).find(slot =>
      this.inputs[slot].some(selected => selectionOwner(selected) === id));
    const slot = existing ?? this.slot;
    const selected = this.inputs[slot];
    const append = additive && existing && selected[0]?.kind === "sketchCurve";
    this.inputs[slot] = item.kind === "sketchCurve" ? changeSelection(selected,item,!!append) : [{kind:"sketch",id}];
    if (!this.inputs.first.length) this.slot = "first";
    else if (!this.inputs.second.length) this.slot = "second";
  }

  async select(item: SelectionItem | undefined, additive: boolean) {
    if (!this.active || !item) return;
    this.pick(item, additive);
    this.change();
  }

  private update() {
    for (const [slot,selector] of this.selectors)
      selector.update(this.inputs[slot], this.slot === slot, this.sketches, this.bodies);
    this.callbacks.changed();
  }

  private change() {
    this.version++;
    this.request = undefined;
    this.error.textContent = "";
    this.callbacks.previewSketch();
    this.update();
    if (this.active && !this.pending) this.task = this.preview();
  }

  private source(items: SelectionItem[]): IntersectionSource {
    const sketch = {sceneId:this.scene.id, id:selectionOwner(items[0])};
    const curves = items.filter(item => item.kind === "sketchCurve").map(item => item.ref);
    return curves.length ? {sketch, curves} : {sketch};
  }

  private async preview() {
    const version = this.version;
    this.pending = true;
    this.callbacks.changed();
    try {
      if (!this.inputs.first.length || !this.inputs.second.length) {
        this.callbacks.status("Select two planar sketches or connected curves");
        await this.scene.discardPreview();
        return;
      }
      const input = {first:this.source(this.inputs.first), second:this.source(this.inputs.second)};
      const result = await this.scene.sketches.intersect(input, {preview:true, editFeature:this.editFeature});
      if (!this.active || version !== this.version) return;
      this.request = input;
      this.callbacks.previewSketch(result.sketch);
      this.callbacks.status("Intersect Sketch preview");
    } catch (error) {
      if (!this.active || version !== this.version) return;
      this.error.textContent = error instanceof Error ? error.message : String(error);
      this.callbacks.status(this.error.textContent);
    } finally {
      this.pending = false;
      this.callbacks.changed();
      if (this.active && version !== this.version) this.task = this.preview();
    }
  }

  get reviewInputs() { return this.request; }
  async apply() {
    if (!this.ready || !this.request) throw new Error("Wait for a valid intersection");
    return this.scene.sketches.intersect(this.request, {editFeature:this.editFeature});
  }
  async cancel() {
    this.close(false);
    await this.task;
    await this.scene.discardPreview();
  }
  suspend() { this.active = false; this.version++; }
  resume() { this.active = true; this.change(); }
  close(discard = true) {
    this.suspend();
    if (discard) void Promise.resolve(this.task).then(() => this.scene.discardPreview())
      .catch(error => this.callbacks.status(String(error)));
  }
}
