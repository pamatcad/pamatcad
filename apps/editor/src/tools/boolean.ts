import type { ToolInput } from "../tool-window";
import type { BodyProxy, Parameters, Scene, SketchProxy, BooleanMode, Transport } from "@pamatcad/sdk";
import { GeometrySelector } from "../geometry-selector";
import { selectionOwner, type SelectionItem } from "../selection";

type Request = Parameters<"solid.boolean">;
type Body = Extract<SelectionItem, {kind: "body"}>;
type Callbacks = { changed(live?: boolean): void; discardPreview(): Promise<void>; preview(bodies?: BodyProxy[], removed?: string[]): void; status(text: string): void };

export class BooleanTool {
  readonly filter = "solidBodies";
  private main?: Body;
  private tools: Body[] = [];
  private picking: "main" | "tools" = "main";
  private mainSelector: GeometrySelector;
  private toolSelector: GeometrySelector;
  private mode: BooleanMode = "join";
  private modes: HTMLButtonElement[];
  private keep: HTMLInputElement;
  private error: HTMLElement;
  private version = 0;
  private active = true;
  private running = false;
  private task?: Promise<void>;
  private request?: Request;
  editFeature?: string;

  constructor(panel: HTMLElement, private scene: Scene, private transport: Transport,
    private sketches: Map<string, SketchProxy>, private bodies: Map<string, BodyProxy>, private callbacks: Callbacks) {
    this.error = panel.querySelector("#boolean-error")!;
    this.keep = panel.querySelector("#boolean-keep")!;
    this.keep.onchange = () => this.change();
    this.modes = Array.from(panel.querySelectorAll<HTMLButtonElement>("[data-boolean-mode]"));
    for (const button of this.modes) button.onclick = () => {
      this.mode = button.dataset.booleanMode as BooleanMode;
      this.change();
    };
    this.mainSelector = new GeometrySelector(panel, "boolean-main", () => this.pick("main"), () => {
      this.main = undefined;
      this.picking = "main";
      this.change();
    });
    this.toolSelector = new GeometrySelector(panel, "boolean-tools", () => this.pick("tools"), () => {
      this.tools = [];
      this.picking = this.main ? "tools" : "main";
      this.change();
    });
  }

  get selection(): Body[] { return this.main ? [this.main, ...this.tools] : this.tools; }
  // Cancel restores ordinary body selections without the tool's preview styling.
  get profiles(): Body[] { return this.selection.map(({id}) => ({kind: "body", id})); }
  get pending() { return this.running; }
  get ready() { return !this.running && !!this.request; }

  private isSolid(id: string) {
    const body = this.bodies.get(id);
    return body && body.meshName === undefined;
  }

  async seed(items: SelectionItem[]) {
    const [main, ...tools] = new Set(items.map(selectionOwner).filter(id => this.isSolid(id)));
    if (main) {
      this.main = {kind: "body", id: main};
      this.tools = tools.map(id => ({kind: "body", id, booleanTool: true}));
      this.picking = "tools";
    }
    this.change();
  }

  async load(feature: ToolInput) {
    if (feature.operation.type !== "boolean") throw new Error("Expected a Boolean feature");
    const {main, tools, mode, keepTools} = feature.operation.inputs;
    this.editFeature = feature.id;
    this.main = {kind: "body", id: main.id};
    this.tools = tools.map(({id}) => ({kind: "body", id, booleanTool: true}));
    this.mode = mode ?? "join";
    this.keep.checked = keepTools ?? false;
    this.picking = "tools";
    this.change();
  }

  async select(item?: SelectionItem) {
    if (!this.active || item?.kind !== "body") return;
    if (!this.isSolid(item.id)) return this.callbacks.status("Boolean requires solid bodies");
    const index = this.tools.findIndex(tool => tool.id === item.id);
    if (this.picking === "main") {
      if (index >= 0) this.tools.splice(index, 1);
      this.main = {kind: "body", id: item.id};
      this.picking = "tools";
    } else {
      if (this.main?.id === item.id) return this.callbacks.status("The main body cannot also be a tool");
      if (index >= 0) this.tools.splice(index, 1);
      else this.tools.push({kind: "body", id: item.id, booleanTool: true});
      if (!this.main) this.picking = "main";
    }
    this.change();
  }

  private pick(field: typeof this.picking) {
    this.picking = field;
    this.updateSelectors();
    this.callbacks.changed();
  }

  private updateSelectors() {
    this.mainSelector.update(this.main ? [this.main] : [], this.picking === "main", this.sketches, this.bodies);
    this.toolSelector.update(this.tools, this.picking === "tools", this.sketches, this.bodies);
  }

  private change() {
    for (const button of this.modes) button.setAttribute("aria-pressed", String(button.dataset.booleanMode === this.mode));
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
      if (!this.main || !this.tools.length) {
        this.callbacks.preview();
        await this.callbacks.discardPreview();
        return;
      }
      const sceneId = this.scene.id;
      const request: Request = {
        main: {sceneId, id: this.main.id}, tools: this.tools.map(({id}) => ({sceneId, id})),
        mode: this.mode, keepTools: this.keep.checked, editFeature: this.editFeature,
      };
      const result = await this.transport.request("solid.boolean", {...request, preview: true});
      if (!current()) return;
      if (!("revision" in result)) throw new Error("Expected a Boolean preview");
      const pieces = await Promise.all([...result.affectedSolids, ...result.newSolids].map(body =>
        this.scene.getProxyFor(body, {preview: true, revision: result.revision})));
      if (!current()) return;
      this.request = request;
      this.callbacks.preview(pieces, result.removedSolids.map(body => body.id));
      this.callbacks.status(`Boolean preview · ${pieces.length} ${pieces.length === 1 ? "body" : "bodies"}`);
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
    if (!this.ready || !this.request) throw new Error("Wait for a valid Boolean preview");
    return this.transport.request("solid.boolean", this.request);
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
