import type { ToolInput } from "../tool-window";
import type { BodyProxy, MeshSimplify, Scene, SketchProxy, Transport } from "@pamatcad/sdk";
import { FormulaInput } from "../formula-input";
import { GeometrySelector } from "../geometry-selector";
import type { SelectionItem } from "../selection";

type Callbacks = { changed(): void; preview(bodies?: BodyProxy[]): void; status(text: string): void };

export class MeshSimplifyTool {
  private selector: GeometrySelector;
  private body?: BodyProxy;
  private command?: MeshSimplify;
  private active = true;
  private version = 0;
  private task?: Promise<void>;
  private timer?: number;
  private mode: HTMLSelectElement;
  private angle: FormulaInput;
  private featureAngle: MeshSimplify["featureAngle"] = 45;
  private tolerance: FormulaInput;
  private target: HTMLInputElement;
  private slider: HTMLInputElement;
  private error: HTMLElement;
  private input: (name: string) => HTMLInputElement;
  pending = false;
  editFeature?: string;

  constructor(private panel: HTMLElement, private scene: Scene, private transport: Transport,
    private sketches: Map<string, SketchProxy>, private bodies: Map<string, BodyProxy>, private callbacks: Callbacks) {
    this.selector = new GeometrySelector(panel, "mesh", () => callbacks.changed(), () => this.choose());
    this.input = name => panel.querySelector<HTMLInputElement>("#simplify-" + name)!;
    this.mode = panel.querySelector("#simplify-mode")!;
    this.error = panel.querySelector("#simplify-error")!;
    this.target = this.input("target");
    this.slider = this.input("slider");
    this.angle = new FormulaInput(panel.querySelector("#simplify-angle")!, "angle", scene, () => this.change(true));
    this.tolerance = new FormulaInput(panel.querySelector("#simplify-tolerance")!, "length", scene, () => this.change(true));
    this.angle.load(this.featureAngle);
    this.tolerance.load(0.1);
    for (const section of panel.querySelectorAll("details")) {
      section.ontoggle = () => {
        if (section.open && this.active) section.scrollIntoView({ block: "nearest" });
      };
    }
    panel.querySelector(".simplify-fields")!.addEventListener("input", event => {
      if (event.target instanceof HTMLTextAreaElement) return;
      if (event.target === this.slider) this.target.value = this.slider.value;
      if (event.target === this.target) this.slider.value = this.target.value;
      this.change(true);
    });
  }

  get filter() { return "bodies" as const; }
  get selection(): SelectionItem[] { return this.body ? [{ kind: "body", id: this.body.body.id }] : []; }
  get profiles() { return this.selection; }
  get ready() { return !this.pending && !!this.command; }

  async seed(items: SelectionItem[]) {
    const meshes = items.flatMap(item => {
      const body = item.kind === "body" ? this.bodies.get(item.id) : undefined;
      return body?.meshName !== undefined ? [body] : [];
    });
    this.choose(meshes.length === 1 ? meshes[0] : undefined);
  }

  async select(item?: SelectionItem) {
    if (!this.active || item?.kind !== "body") return;
    const body = this.bodies.get(item.id);
    if (body?.meshName !== undefined && body !== this.body) this.choose(body);
  }

  async load(feature: ToolInput) {
    if (feature.operation.type !== "meshSimplify") throw Error("Expected a Simplify Mesh feature");
    this.editFeature = feature.id;
    const input = feature.operation.inputs;
    this.mode.value = input.mode;
    this.input("boundary").checked = input.preserveBoundaries;
    this.input("sharp").checked = input.preserveSharpEdges;
    this.featureAngle = input.featureAngle;
    this.angle.load(this.featureAngle);
    this.input("limit").checked = input.toleranceMm !== undefined;
    this.tolerance.load(input.toleranceMm ?? 0.1);
    this.input("optimize").checked = !!input.optimizePositions;
    this.input("prune").checked = !!input.removeFragments;
    this.choose(this.bodies.get(input.body.id), input.targetPolygons);
  }

  private choose(body?: BodyProxy, saved?: number) {
    this.body = body;
    this.selector.update(this.selection, true, this.sketches, this.bodies);
    const count = body ? body.triangles.length / 3 : 0;
    this.panel.querySelector("#simplify-current")!.textContent = body ? count.toLocaleString() : "—";
    const min = Math.max(100, Math.ceil(count / 100));
    for (const field of [this.target, this.slider]) {
      field.disabled = count <= 100;
      field.min = String(min);
      field.max = String(Math.max(min, count));
      field.value = count <= 100 ? "" : String(saved ?? Math.max(min, Math.round(count / 2)));
    }
    this.change();
  }

  private change(debounce = false) {
    this.version++;
    this.command = undefined;
    this.error.textContent = "";
    this.angle.input.parentElement!.hidden = !this.input("sharp").checked;
    this.tolerance.input.parentElement!.hidden = !this.input("limit").checked;
    for (const cell of this.panel.querySelectorAll("tbody td")) cell.textContent = "—";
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
      if (!this.body) {
        this.callbacks.preview();
        await this.scene.discardPreview();
        return;
      }
      if (this.target.disabled) throw Error("Select a mesh with more than 100 polygons");
      if (!Number.isInteger(this.target.valueAsNumber) || !this.target.validity.valid)
        throw Error(`Enter a whole number between ${this.target.min} and ${this.target.max}`);
      const sharp = this.input("sharp").checked;
      const angle = sharp ? await this.angle.evaluate() : 45;
      if (sharp && !(angle > 0 && angle <= 180)) throw Error("Enter a feature angle between 0 and 180 degrees");
      const limit = this.input("limit").checked;
      const tolerance = limit ? await this.tolerance.evaluate() : undefined;
      if (!current()) return;
      if (tolerance !== undefined && !(tolerance > 0)) throw Error("Enter a positive tolerance");
      if (sharp) this.featureAngle = this.angle.expression as MeshSimplify["featureAngle"];
      const command: MeshSimplify = {
        body: this.body.body, targetPolygons: this.target.valueAsNumber,
        mode: this.mode.value === "uniform" ? "uniform" : "adaptive",
        preserveBoundaries: this.input("boundary").checked, preserveSharpEdges: sharp,
        featureAngle: this.featureAngle,
        toleranceMm: limit ? this.tolerance.expression as MeshSimplify["toleranceMm"] : undefined,
        optimizePositions: this.input("optimize").checked, removeFragments: this.input("prune").checked,
      };
      const result = await this.transport.request("mesh.simplify", { ...command, preview: true, editFeature: this.editFeature });
      if (!current()) return;
      if (!("revision" in result) || result.operation.type !== "meshSimplify") throw Error("Expected a mesh preview");
      const proxy = await this.scene.getProxyFor(command.body, { preview: true, revision: result.revision });
      if (!current()) return;
      const diagnostics = result.operation.diagnostics;
      if (diagnostics) {
        const rows = this.panel.querySelectorAll("tbody tr");
        (["openEdges", "nonManifoldEdges", "components"] as const).forEach((key, index) => {
          const cells = rows[index].querySelectorAll("td");
          diagnostics.forEach((values, i) => { cells[i].textContent = values[key].toLocaleString(); });
        });
      }
      this.callbacks.preview([proxy]);
      this.command = command;
    } catch (error) {
      if (current()) {
        this.callbacks.preview();
        this.error.textContent = error instanceof Error ? error.message : String(error);
        await this.scene.discardPreview().catch(error => this.callbacks.status(String(error)));
      }
    } finally {
      this.pending = false;
      this.callbacks.changed();
      if (this.active && version !== this.version) this.task = this.preview();
    }
  }

  get reviewInputs() { return this.command; }
  async apply() {
    if (!this.ready || !this.command) throw Error("Wait for a valid Simplify Mesh preview");
    return this.transport.request("mesh.simplify", { ...this.command, editFeature: this.editFeature });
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
    if (discard) void Promise.resolve(this.task).then(() => this.scene.discardPreview()).catch(error => this.callbacks.status(String(error)));
  }
}
