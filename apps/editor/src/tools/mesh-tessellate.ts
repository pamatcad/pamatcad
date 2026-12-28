import type { ToolInput } from "../tool-window";
import type { BodyProxy, Parameters, Scene, SketchProxy, Transport } from "@pamatcad/sdk";
import { GeometrySelector } from "../geometry-selector";
import { selectionOwner, type SelectionItem } from "../selection";
import { MeshPrecision } from "./mesh-precision";

type Request = Parameters<"mesh.tessellate">;
type Callbacks = { changed(): void; preview(bodies?: BodyProxy[], removed?: string[]): void; status(text: string): void };

export class MeshTessellateTool {
  readonly filter = "solidBodies";
  private ids = new Set<string>();
  private selector: GeometrySelector;
  private precision: MeshPrecision;
  private keep: HTMLInputElement;
  private error: HTMLElement;
  private version = 0;
  private active = true;
  private task?: Promise<void>;
  private timer?: number;
  private request?: Request;
  pending = false;
  editFeature?: string;

  constructor(panel: HTMLElement, private scene: Scene, private transport: Transport,
    private sketches: Map<string, SketchProxy>, private bodies: Map<string, BodyProxy>, private callbacks: Callbacks) {
    this.precision = new MeshPrecision(panel, scene, "tessellate", () => this.change(true));
    this.keep = panel.querySelector("#tessellate-keep")!;
    this.keep.onchange = () => this.change();
    this.error = panel.querySelector("#tessellate-error")!;
    this.selector = new GeometrySelector(panel, "tessellate", () => callbacks.changed(), () => {
      this.ids.clear();
      this.change();
    });
  }

  get selection(): SelectionItem[] { return [...this.ids].map(id => ({kind: "body", id})); }
  get profiles() { return this.selection; }
  get ready() { return !this.pending && !!this.request; }

  private isSolid(id: string) {
    const proxy = this.bodies.get(id);
    return proxy && proxy.meshName === undefined;
  }

  async seed(items: SelectionItem[]) {
    this.ids = new Set(items.map(selectionOwner).filter(id => this.isSolid(id)));
    this.change();
  }

  async select(item?: SelectionItem) {
    if (!this.active || item?.kind !== "body") return;
    if (!this.isSolid(item.id)) return this.callbacks.status("Select a solid body to tessellate");
    if (!this.ids.delete(item.id)) this.ids.add(item.id);
    this.change();
  }

  async load(feature: ToolInput) {
    if (feature.operation.type !== "meshTessellate") throw Error("Expected a Tessellate feature");
    this.editFeature = feature.id;
    const {bodies, mesh, keepOriginalBody} = feature.operation.inputs;
    this.ids = new Set(bodies.map(body => body.id));
    this.precision.load(mesh);
    this.keep.checked = keepOriginalBody ?? true;
    this.change();
  }

  private change(debounce = false) {
    this.version++;
    this.request = undefined;
    this.error.textContent = "";
    this.selector.update(this.selection, true, this.sketches, this.bodies);
    clearTimeout(this.timer);
    this.callbacks.changed();
    if (!this.active || this.pending) return;
    if (debounce) this.timer = window.setTimeout(() => { this.task = this.preview(); }, 180);
    else this.task = this.preview();
  }

  private async preview() {
    const version = this.version;
    const current = () => this.active && version === this.version;
    this.pending = true;
    this.callbacks.changed();
    try {
      if (!this.ids.size) {
        this.callbacks.preview();
        await this.scene.discardPreview();
        return;
      }
      if (!this.precision.valid) {
        this.callbacks.preview();
        await this.scene.discardPreview();
        return;
      }
      const request: Request = {
        bodies: [...this.ids].map(id => ({sceneId: this.scene.id, id})),
        mesh: this.precision.value, keepOriginalBody: this.keep.checked, editFeature: this.editFeature,
      };
      const result = await this.transport.request("mesh.tessellate", {...request, preview: true});
      if (!current()) return;
      if (!("revision" in result) || result.newMeshes?.length !== request.bodies.length)
        throw Error("Expected one preview mesh per solid");
      const meshes = await Promise.all(result.newMeshes.map(body =>
        this.scene.getProxyFor(body, {preview: true, revision: result.revision})));
      if (!current()) return;
      this.request = request;
      this.callbacks.preview(meshes, [...this.ids]);
    } catch (error) {
      if (!current()) return;
      this.callbacks.preview();
      this.error.textContent = error instanceof Error ? error.message : String(error);
      await this.scene.discardPreview().catch(error => this.callbacks.status(String(error)));
    } finally {
      this.pending = false;
      this.callbacks.changed();
      if (this.active && version !== this.version) this.task = this.preview();
    }
  }

  get reviewInputs() { return this.request; }
  async apply() {
    if (!this.ready || !this.request) throw Error("Wait for a valid Tessellate preview");
    return this.transport.request("mesh.tessellate", this.request);
  }
  async cancel() {
    this.close(false);
    await this.task;
    await this.scene.discardPreview();
  }
  suspend() { this.active = false; this.version++; clearTimeout(this.timer); }
  resume() { this.active = true; this.change(); }
  close(discard = true) {
    this.suspend();
    if (discard) void Promise.resolve(this.task).then(() => this.scene.discardPreview())
      .catch(error => this.callbacks.status(String(error)));
  }
}
