import type { BodyProxy, BodyRef, BranchedSlot, FaceRef, Formula, LengthUnit, MembraneSlot,
  Scene, SupportSeparation, Transport } from "@pamatcad/sdk";
import { Vector3 } from "three";
import { GeometrySelector } from "../geometry-selector";
import { FormulaInput } from "../formula-input";
import { selectionKey, type SelectionItem } from "../selection";
import type { ToolInput } from "../tool-window";
import type { ToolHandle } from "../tool-handles";

type Callbacks = {
  changed(): void;
  samples(points: MembraneSlot["points"]): void;
  preview(meshes?: BodyProxy[]): void;
  handles(items?: ToolHandle[]): void;
  status(text: string): void;
};

export class SlotSupportTool {
  body?: BodyRef;
  readonly triangles = new Set<number>();
  private faces: FaceRef[] = [];
  private points: MembraneSlot["points"] = [];
  private pickingWalls = false;
  private active = true;
  private version = 0;
  private task?: Promise<void>;
  private timer?: number;
  private request?: MembraneSlot | BranchedSlot;
  private pointSelector: GeometrySelector;
  private wallSelector: GeometrySelector;
  private separation: HTMLSelectElement;
  private erase: HTMLInputElement;
  private fields: Record<string, FormulaInput> = {};
  private focus = "thickness";
  private previewMesh?: BodyProxy;
  pending = false;
  editFeature?: string;

  constructor(private kind: "membraneSlot" | "branchedSlot", private panel: HTMLElement,
      private scene: Scene, private transport: Transport, private bodies: Map<string, BodyProxy>,
      private callbacks: Callbacks) {
    this.separation = panel.querySelector("#slot-separation")!;
    this.erase = panel.querySelector("#slot-erase")!;
    this.separation.onchange = () => this.update();
    for (const input of panel.querySelectorAll<HTMLTextAreaElement>("textarea")) {
      const field = input.id.slice(5);
      this.fields[field] = new FormulaInput(input, "length", scene, () => this.update(true));
      input.addEventListener("focus", () => { this.focus = field; this.handle(); });
    }
    if (this.branched) this.fields.thickness.load(1.2);
    panel.querySelector<HTMLElement>("#slot-wall-row")!.hidden = !this.branched;
    this.pointSelector = new GeometrySelector(panel, "slot-points",
      () => { this.pickingWalls = false; this.display(); },
      () => { this.points = []; this.update(); });
    this.wallSelector = new GeometrySelector(panel, "slot-walls",
      () => { this.pickingWalls = true; this.display(); },
      () => { this.faces = []; this.triangles.clear(); this.update(); });
  }

  private get branched() { return this.kind === "branchedSlot"; }
  private get mesh() { return this.body && this.bodies.get(this.body.id)?.meshName !== undefined; }
  get filter() {
    return !this.pickingWalls ? "slotSamples" as const : this.mesh ? "paintTriangles" as const : "slotWalls" as const;
  }
  get selection(): SelectionItem[] {
    return this.faces.map(ref => ({kind:"face", ref, revision:this.bodies.get(ref.bodyId)?.revision ?? ""}));
  }
  get profiles() { return this.selection; }
  get ready() { return !!this.request && !this.pending; }
  get reviewInputs() { return this.request; }
  get canUndo() { return !this.pickingWalls && this.points.length > 0; }
  undo() { if (this.canUndo) { this.points.pop(); this.update(); } }
  async seed() { this.update(); }

  async load({id, operation}: ToolInput) {
    if (operation.type !== "membraneSlot" && operation.type !== "branchedSlot") throw Error("Expected slot support");
    this.editFeature = id;
    const input = operation.inputs;
    this.body = input.body;
    this.points = [...input.points];
    if ("surfaces" in input) {
      this.fields["branch-spacing"].load(input.branchSpacing ?? 3);
      if ("faces" in input.surfaces) this.faces = [...input.surfaces.faces];
      else for (const index of input.surfaces.triangles) this.triangles.add(index);
    }
    this.fields.thickness.load(input.thickness ?? (this.branched ? 1.2 : 2));
    const s = input.separation;
    this.separation.value = s?.type ?? "thinPlane";
    this.fields.connection.load(s?.connectionWidth ?? 2);
    if (s?.type === "tabs") {
      this.fields["tab-width"].load(s.width ?? 1);
      this.fields["tab-spacing"].load(s.spacing ?? 5);
    } else this.fields.plane.load(s?.thickness ?? 0.4);
    this.update();
  }

  select(item?: SelectionItem, _additive?: boolean, position?: [number,number,number]) {
    if (!this.active) return;
    if (this.pickingWalls) {
      if (item?.kind !== "face" || item.ref.bodyId !== this.body?.id || this.mesh) return;
      const index = this.selection.findIndex(f => selectionKey(f) === selectionKey(item));
      if (index < 0) this.faces.push(item.ref);
      else this.faces.splice(index, 1);
    } else if (item?.kind === "point" && item.ref.sceneId === "preview") {
      this.points.splice(Number(item.ref.id), 1);
    } else if (item?.kind === "body" && position && (!this.body || item.id === this.body.id)) {
      this.body = {sceneId: this.scene.id, id: item.id};
      this.points.push(position);
    } else return;
    this.update();
  }

  paint(index: number) {
    if (!this.active || this.filter !== "paintTriangles" || this.triangles.has(index) !== this.erase.checked) return;
    if (this.erase.checked) this.triangles.delete(index);
    else this.triangles.add(index);
    this.update(true);
  }

  private display() {
    const count = this.points.length;
    const contacts = this.mesh ? this.triangles.size : this.faces.length;
    const label = this.mesh ? "Paint triangles" : "Walls";
    this.pointSelector.show(count ? [String(count)] : [], !this.pickingWalls, "Points · " + count);
    this.wallSelector.show(contacts ? [String(contacts)] : [], this.pickingWalls, label + " · " + contacts);
    this.panel.querySelector<HTMLButtonElement>("#pick-slot-walls")!.disabled = count < 3;
    this.erase.parentElement!.hidden = !(this.pickingWalls && this.mesh);
    this.panel.querySelector("#selection-hint")!.textContent = this.pickingWalls
      ? this.mesh ? "Drag over triangles where the support meets the walls." : "Click wall faces to include or remove them."
      : this.branched && this.points.length >= 3 ? this.mesh ? "Choose Paint triangles to mark the walls." : "Choose Walls to select faces."
      : "Pick at least three points around the opening on one body. Click a marker to remove it.";
    const tabs = this.separation.value === "tabs";
    this.fields.plane.input.parentElement!.hidden = tabs;
    this.fields["tab-width"].input.parentElement!.hidden = !tabs;
    this.fields["tab-spacing"].input.parentElement!.hidden = !tabs;
    this.fields["branch-spacing"].input.parentElement!.hidden = !this.branched;
    this.callbacks.changed();
  }

  private update(debounce = false) {
    this.version++;
    this.request = undefined;
    if (!debounce) {
      this.previewMesh = undefined;
      this.callbacks.handles();
      this.callbacks.preview();
    }
    this.panel.querySelector("#slot-error")!.textContent = "";
    if (!this.points.length) {
      this.body = undefined;
      this.faces = [];
      this.triangles.clear();
      this.erase.checked = false;
    }
    if (this.points.length < 3) this.pickingWalls = false;
    if (!debounce) this.callbacks.samples(this.points);
    this.display();
    clearTimeout(this.timer);
    if (!this.active || this.pending) return;
    if (debounce) this.timer = window.setTimeout(() => { this.task = this.preview(); }, 140);
    else this.task = this.preview();
  }

  private handle() {
    const mesh = this.previewMesh;
    const field = this.fields[this.focus];
    if (!mesh || field.input.parentElement!.hidden) return this.callbacks.handles();
    // The first cap is the positive side of the fitted plane.
    const corners = [0,1,2].map(i => new Vector3().fromArray(mesh.positions, mesh.triangles[i]*3));
    const tangent = corners[1].sub(corners[0]).normalize();
    const normal = tangent.clone().cross(corners[2].sub(corners[0])).normalize();
    const center = this.points.reduce((v,p) => v.add(new Vector3(...p)), new Vector3()).divideScalar(this.points.length);
    const symmetric = this.focus === "thickness" || this.focus === "plane";
    const axial = symmetric || this.focus === "branch-spacing";
    this.callbacks.handles([{id: "slot-"+this.focus, kind:"length", label: field.input.previousElementSibling!.textContent!,
      origin:center.toArray(), direction:(axial ? normal : tangent).toArray(), tangent:(axial ? tangent : normal).toArray(),
      factor:symmetric ? 0.5 : 1, unit:field.unit, value:field.value, min:0.001, change:value => field.setFromHandle(value)}]);
  }

  private async preview() {
    const version = this.version;
    const current = () => this.active && version === this.version;
    this.pending = true;
    this.callbacks.changed();
    try {
      if (!this.body || this.points.length < 3 || (this.branched && !this.faces.length && !this.triangles.size)) {
        this.previewMesh = undefined;
        this.callbacks.handles();
        this.callbacks.preview();
        await this.scene.discardPreview();
        return;
      }
      await Promise.all(Object.values(this.fields).filter(f => !f.input.parentElement!.hidden).map(f => f.evaluate()));
      if (!current()) return;
      const length = (key: string) => this.fields[key].expression as Formula<LengthUnit>;
      const connectionWidth = length("connection");
      const separation: SupportSeparation = this.separation.value === "tabs"
        ? {type:"tabs", width:length("tab-width"), spacing:length("tab-spacing"), connectionWidth}
        : {type:"thinPlane", thickness:length("plane"), connectionWidth};
      const common = {body:this.body, points:[...this.points], thickness:length("thickness"), separation};
      const input = this.branched ? {...common, branchSpacing:length("branch-spacing"),
        surfaces: this.mesh ? {triangles:[...this.triangles].sort((a,b) => a-b)} : {faces:[...this.faces]}} : common;
      const result = await this.execute(input,true);
      if (!current()) return;
      if (!("revision" in result) || !result.newMeshes?.length) throw Error("Missing support preview");
      const proxy = await this.scene.getProxyFor(result.newMeshes[0],{preview:true, revision:result.revision});
      if (!current()) return;
      this.request = input;
      this.previewMesh = proxy;
      this.callbacks.preview([proxy]);
      this.handle();
    } catch (error) {
      if (!current()) return;
      this.previewMesh = undefined;
      this.callbacks.preview();
      this.callbacks.handles();
      this.panel.querySelector("#slot-error")!.textContent = error instanceof Error ? error.message : String(error);
      await this.scene.discardPreview().catch(error => this.callbacks.status(String(error)));
    } finally {
      this.pending = false;
      if (this.active) {
        this.callbacks.changed();
        if (version !== this.version) this.task = this.preview();
      }
    }
  }

  private execute(input: MembraneSlot | BranchedSlot, preview: boolean) {
    const editFeature = this.editFeature;
    return "surfaces" in input
      ? this.transport.request("support.branchedSlot", {...input, preview, editFeature})
      : this.transport.request("support.membraneSlot", {...input, preview, editFeature});
  }
  async apply() {
    if (!this.ready || !this.request) throw Error("Wait for a valid support preview");
    return this.execute(this.request,false);
  }
  async cancel() {
    this.suspend();
    await this.task;
    await this.scene.discardPreview();
  }
  suspend() { this.active = false; this.version++; clearTimeout(this.timer); }
  resume() { this.active = true; this.update(); }
  close(discard = true) {
    this.suspend();
    this.callbacks.samples([]);
    if (discard) void Promise.resolve(this.task).then(() => this.scene.discardPreview())
      .catch(error => this.callbacks.status(String(error)));
  }
}
