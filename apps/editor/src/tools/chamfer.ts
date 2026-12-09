import type {
  AngleUnit, BodyProxy, ChamferEdge, ChamferParameters, FaceRef, Formula, LengthUnit, Parameters, Scene, SketchProxy, Transport,
} from "@pamatcad/sdk";
import { FormulaInput } from "../formula-input";
import { GeometrySelector } from "../geometry-selector";
import { selectionKey, type SelectionFilter, type SelectionItem } from "../selection";

type Request = Parameters<"solid.chamfer">;
type Callbacks = {
  changed(): void;
  preview(bodies?: BodyProxy[], removed?: string[]): void;
  status(text: string): void;
};
const dimensions = {
  equalDistance: ["distance"],
  twoDistances: ["distance1", "distance2"],
  distanceAngle: ["distance", "angle"],
  constantThroat: ["throat"],
  throatWithPenetration: ["offset", "throat"],
} as const;
type Dimension = typeof dimensions[keyof typeof dimensions][number];

export class ChamferTool {
  private edges: ChamferEdge[] = [];
  private selector: GeometrySelector;
  private fields: Record<Dimension, FormulaInput>;
  private mode: HTMLSelectElement;
  private sides: HTMLElement;
  private error: HTMLElement;
  private active = true;
  private disposed = false;
  private version = 0;
  private request?: Request;
  private task?: Promise<void>;
  private running = false;
  editFeature?: string;

  constructor(readonly panel: HTMLElement, private scene: Scene, private transport: Transport,
    private sketches: Map<string, SketchProxy>, private bodies: Map<string, BodyProxy>, private callbacks: Callbacks) {
    this.mode = panel.querySelector("#chamfer-mode")!;
    this.sides = panel.querySelector("#chamfer-sides")!;
    this.error = panel.querySelector("#chamfer-error")!;
    const field = (name: Dimension) => new FormulaInput(panel.querySelector("#chamfer-" + name)!,
      name === "angle" ? "angle" : "length", scene, () => this.change());
    this.fields = {
      distance: field("distance"), distance1: field("distance1"), distance2: field("distance2"),
      angle: field("angle"), throat: field("throat"), offset: field("offset"),
    };
    this.selector = new GeometrySelector(panel, "edges", () => this.change(), () => {
      this.edges = [];
      this.change();
    });
    this.mode.onchange = () => this.change();
    this.updateForm();
  }

  private get type() { return this.mode.value as ChamferParameters["type"]; }
  private get needsSide() { return this.type === "twoDistances" || this.type === "distanceAngle" || this.type === "throatWithPenetration"; }
  private get edgeSelection(): SelectionItem[] { return this.edges.map(({ edge }) => ({ kind: "edge", ref: edge })); }
  private supportFaces({edge, faces}: ChamferEdge) {
    const body = this.bodies.get(edge.bodyId);
    return (faces?.length === 2 ? faces : body?.revision === edge.revision
      ? body.faces.filter(face => face.edgeIds.includes(edge.edgeId)).map(face => face.face) : [])
      .filter(face => "faceKey" in face);
  }
  private referenceFace(selected: ChamferEdge): FaceRef | undefined {
    if (selected.referenceFace) return selected.referenceFace;
    const [first, second] = this.supportFaces(selected);
    if (!first || !second) return;
    // Match the core's default on the original body, including before a successful preview.
    return first.faceKey < second.faceKey ? first : second;
  }
  get selection(): SelectionItem[] {
    const edges = this.edgeSelection;
    if (!this.needsSide) return edges;
    for (const selected of this.edges) {
      const ref = this.referenceFace(selected);
      if (ref) edges.push({ kind: "face", ref, revision: selected.edge.revision });
    }
    return edges;
  }
  get profiles() { return this.selection; }
  get filter(): SelectionFilter { return "chamfer"; }
  get pending() { return this.running; }
  get ready() { return !this.running && !!this.request; }

  async seed(selection: SelectionItem[]) {
    for (const item of selection) this.addEdge(item, false);
    this.change();
  }

  private addEdge(item: SelectionItem, toggle: boolean) {
    if (item.kind !== "edge") return false;
    const index = this.edges.findIndex(({edge}) => edge.bodyId === item.ref.bodyId && edge.edgeId === item.ref.edgeId);
    if (index < 0) this.edges.push({ edge: item.ref });
    else if (toggle) this.edges.splice(index, 1);
    return true;
  }

  async select(item?: SelectionItem) {
    if (!item || this.disposed) return;
    if (this.addEdge(item, true)) this.change();
  }

  async load(feature: Awaited<ReturnType<Scene["features"]["get"]>>) {
    if (feature.operation.type !== "chamfer") throw new Error("Expected a Chamfer feature");
    this.editFeature = feature.id;
    this.edges = feature.operation.inputs.edges.map(edge => ({...edge}));
    const parameters = feature.operation.parameters;
    this.mode.value = parameters.type;
    const values: Partial<Record<Dimension, Formula<LengthUnit | AngleUnit>>> = parameters;
    for (const field of dimensions[parameters.type]) this.fields[field].load(values[field]!);
    this.change();
  }

  private updateForm() {
    const visible = new Set<Dimension>(dimensions[this.type]);
    for (const [name, field] of Object.entries(this.fields)) field.input.parentElement!.hidden = !visible.has(name as Dimension);
    this.selector.update(this.edgeSelection, true, this.sketches, this.bodies);
    this.sides.hidden = !this.needsSide || !this.edges.length;
    this.sides.replaceChildren();
    if (this.sides.hidden) return;
    const note = document.createElement("small");
    note.textContent = this.type === "twoDistances" ? "Distance 1 uses the highlighted face."
      : this.type === "distanceAngle" ? "Distance and angle use the highlighted face."
        : "Offset uses the highlighted face.";
    this.sides.append(note);
    this.edges.forEach(selected => {
      const {edge} = selected;
      const ref = this.referenceFace(selected);
      const faces = this.supportFaces(selected);
      const key = (face: FaceRef) => selectionKey({kind: "face", ref: face, revision: edge.revision});
      const current = ref && faces.length === 2 ? faces.findIndex(face => key(face) === key(ref)) : -1;
      const side = current >= 0 ? faces[1 - current] : undefined;
      const row = document.createElement("div");
      row.className = "extrude-row";
      const label = document.createElement("span");
      const body = [...this.bodies.keys()].indexOf(edge.bodyId);
      label.textContent = this.edges.length > 1 && body >= 0 ? `Body ${body + 1} · Edge ${edge.edgeId}` : `Edge ${edge.edgeId}`;
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = "Flip side";
      button.setAttribute("aria-label", `Flip side for ${label.textContent}`);
      button.disabled = !side;
      button.onclick = () => {
        if (!side) return;
        selected.referenceFace = side;
        this.change();
      };
      row.append(label, button);
      this.sides.append(row);
    });
  }

  private change() {
    this.version++;
    this.request = undefined;
    this.error.textContent = "";
    this.updateForm();
    this.callbacks.changed();
    if (!this.running) this.task = this.preview();
  }

  private async parameters(): Promise<ChamferParameters> {
    const type = this.type;
    await Promise.all(dimensions[type].map(name => this.fields[name].evaluate()));
    const length = (name: Dimension) => this.fields[name].expression as Formula<LengthUnit>;
    switch (type) {
      case "equalDistance": return {type, distance: length("distance")};
      case "twoDistances": return {type, distance1: length("distance1"), distance2: length("distance2")};
      case "distanceAngle": return {type, distance: length("distance"), angle: this.fields.angle.expression as Formula<AngleUnit>};
      case "constantThroat": return {type, throat: length("throat")};
      case "throatWithPenetration": return {type, offset: length("offset"), throat: length("throat")};
    }
  }

  private async preview() {
    if (!this.active || this.disposed) return;
    const version = this.version;
    const current = () => version === this.version && this.active && !this.disposed;
    this.running = true;
    this.callbacks.changed();
    try {
      if (!this.edges.length) {
        this.callbacks.preview();
        await this.scene.discardPreview();
        return;
      }
      const parameters = await this.parameters();
      if (!current()) return;
      const request: Request = {
        edges: this.edges.map(edge => ({...edge})), parameters,
        ...(this.editFeature ? {editFeature: this.editFeature} : {}),
      };
      const result = await this.transport.request("solid.chamfer", {...request, preview: true});
      if (!current()) return;
      if (!("revision" in result) || result.operation.type !== "chamfer") throw new Error("Expected a Chamfer preview");
      const proxies = await Promise.all(result.affectedSolids.map(body => this.scene.getProxyFor(body, {
        preview: true, revision: result.revision,
      })));
      if (!current()) return;
      const draftSides = new Map(request.edges.map(edge => [selectionKey({kind: "edge", ref: edge.edge}), edge.referenceFace]));
      this.edges = result.operation.inputs.edges.map(edge => ({
        ...edge,
        referenceFace: edge.referenceFace ?? draftSides.get(selectionKey({kind: "edge", ref: edge.edge})),
      }));
      this.request = request;
      this.updateForm();
      this.callbacks.preview(proxies);
      this.callbacks.status("Chamfer preview");
    } catch (error) {
      if (current()) {
        this.callbacks.preview();
        const text = error instanceof Error ? error.message : String(error);
        const inline = [...this.panel.querySelectorAll<HTMLElement>(".formula-field .field-error")]
          .some(field => !field.hidden && field.getClientRects().length > 0 && field.textContent === text);
        this.error.textContent = inline ? "" : text;
        this.callbacks.status(text);
        await this.scene.discardPreview().catch(error => this.callbacks.status(String(error)));
      }
    } finally {
      this.running = false;
      this.callbacks.changed();
      if (version !== this.version && this.active && !this.disposed) this.task = this.preview();
    }
  }

  async apply() {
    if (!this.ready || !this.request) throw new Error("Wait for a valid Chamfer preview before applying.");
    return this.transport.request("solid.chamfer", this.request);
  }
  async cancel() {
    this.close(false);
    await this.task;
    await this.scene.discardPreview();
  }
  suspend() { this.active = false; this.version++; }
  resume() { this.active = true; this.change(); }
  close(discard = true) {
    this.disposed = true;
    this.version++;
    for (const field of Object.values(this.fields)) field.invalidate();
    if (discard) void Promise.resolve(this.task).catch(() => {}).then(() => this.scene.discardPreview())
      .catch(error => this.callbacks.status(String(error)));
  }
}
