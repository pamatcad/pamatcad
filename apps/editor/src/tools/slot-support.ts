import type { BodyProxy, BodyRef, BranchedSlot, FaceRef, Formula, LengthUnit, MembraneSlot,
  Scene, SupportCutoffPlane, SupportSeparation, Transport } from "@pamatcad/sdk";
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
  private picking: "points" | "walls" | "cutoff" = "points";
  private cutoffPlane?: SupportCutoffPlane;
  private active = true;
  private version = 0;
  private task?: Promise<void>;
  private timer?: number;
  private request?: MembraneSlot | BranchedSlot;
  private pointSelector: GeometrySelector;
  private wallSelector: GeometrySelector;
  private cutoffSelector: GeometrySelector;
  private output: HTMLSelectElement;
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
    this.output = panel.querySelector("#slot-output")!;
    this.output.onchange = () => this.update();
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
      () => { this.picking = "points"; this.display(); },
      () => { this.points = []; this.update(); });
    this.wallSelector = new GeometrySelector(panel, "slot-walls",
      () => { this.picking = "walls"; this.display(); },
      () => { this.faces = []; this.triangles.clear(); this.update(); });
    this.cutoffSelector = new GeometrySelector(panel, "slot-cutoff",
      () => { this.picking = "cutoff"; this.display(); },
      () => { this.cutoffPlane = undefined; this.picking = "points"; this.update(); });
  }

  private get branched() { return this.kind === "branchedSlot"; }
  private get mesh() { return this.body && this.bodies.get(this.body.id)?.meshName !== undefined; }
  get filter() {
    return this.picking === "cutoff" ? "slotCutoff" as const : this.picking === "points" ? "slotSamples" as const : this.mesh ? "paintTriangles" as const : "slotWalls" as const;
  }
  private get cutoffSelection(): SelectionItem | undefined {
    const cutoff = this.cutoffPlane;
    if (cutoff?.type === "plane") return {kind:"plane", id:cutoff.plane.id};
    if (cutoff?.type === "face") return {kind:"face", ref:cutoff.face, revision:this.bodies.get(cutoff.face.bodyId)?.revision ?? ""};
    if (cutoff?.type === "triangle") return {kind:"body", id:cutoff.body.id, triangle:cutoff.triangle};
  }
  get selection(): SelectionItem[] {
    const selection: SelectionItem[] = this.faces.map(ref => ({kind:"face", ref, revision:this.bodies.get(ref.bodyId)?.revision ?? ""}));
    const cutoff = this.cutoffSelection;
    if (cutoff) selection.push(cutoff);
    return selection;
  }
  get profiles() { return this.selection; }
  get ready() { return !!this.request && !this.pending; }
  get reviewInputs() { return this.request; }
  get canUndo() { return this.picking === "points" && this.points.length > 0; }
  undo() { if (this.canUndo) { this.points.pop(); this.update(); } }
  async seed() { this.update(); }

  async load({id, operation}: ToolInput) {
    if (operation.type !== "membraneSlot" && operation.type !== "branchedSlot") throw Error("Expected slot support");
    this.editFeature = id;
    const input = operation.inputs;
    this.body = input.body;
    this.output.value = input.output ?? "mesh";
    this.points = [...input.points];
    this.cutoffPlane = input.cutoffPlane;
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
    if (this.picking === "cutoff") {
      if (item?.kind === "plane") this.cutoffPlane = {type:"plane", plane:{sceneId:this.scene.id,id:item.id}};
      else if (item?.kind === "face") this.cutoffPlane = {type:"face", face:item.ref};
      else if (item?.kind === "body" && item.triangle !== undefined) this.cutoffPlane = {type:"triangle", body:{sceneId:this.scene.id,id:item.id},triangle:item.triangle};
      else return;
      this.picking = "points";
    } else if (this.picking === "walls") {
      if (item?.kind !== "face" || item.ref.bodyId !== this.body?.id || this.mesh) return;
      const index = this.faces.findIndex(ref => selectionKey({kind:"face",ref,revision:""}) === selectionKey(item));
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
    this.pointSelector.show(count ? [String(count)] : [], this.picking === "points", "Points · " + count);
    this.wallSelector.show(contacts ? [String(contacts)] : [], this.picking === "walls", label + " · " + contacts);
    this.panel.querySelector<HTMLButtonElement>("#pick-slot-walls")!.disabled = count < 3;
    const cutoff = this.cutoffPlane;
    const cutoffLabel = cutoff?.type === "plane" ? this.scene.construction.planes.find(p => p.reference.id === cutoff.plane.id)?.name ?? "Plane"
      : cutoff?.type === "face" ? "Planar face" : cutoff?.type === "triangle" ? "Polygon · " + (cutoff.triangle + 1) : "Cutoff plane";
    this.cutoffSelector.show(cutoff ? [cutoffLabel] : [], this.picking === "cutoff", cutoffLabel);
    this.erase.parentElement!.hidden = !(this.picking === "walls" && this.mesh);
    this.panel.querySelector("#selection-hint")!.textContent = this.picking === "cutoff"
      ? "Choose a construction plane, planar face or mesh polygon." : this.picking === "walls"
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
    this.panel.querySelector<HTMLElement>("#slot-warning")!.hidden = true;
    if (!this.points.length) {
      this.body = undefined;
      this.faces = [];
      this.triangles.clear();
      this.erase.checked = false;
    }
    if (this.points.length < 3 && this.picking === "walls") this.picking = "points";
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
    const center = this.points.reduce((v,p) => v.add(new Vector3(...p)), new Vector3()).divideScalar(this.points.length);
    // Either cap has the fitted plane normal. Face order varies between
    // tessellations, so find the direction with least sample error.
    const offsets = this.points.map(p => new Vector3(...p).sub(center));
    const a = new Vector3(), edge = new Vector3(), n = new Vector3(), normal = new Vector3();
    let best = Infinity;
    for (let i=0; i<mesh.triangles.length; i+=3) {
      a.fromArray(mesh.positions, mesh.triangles[i]*3);
      edge.fromArray(mesh.positions, mesh.triangles[i+1]*3).sub(a);
      n.fromArray(mesh.positions, mesh.triangles[i+2]*3).sub(a).cross(edge).normalize();
      if (!n.lengthSq()) continue;
      const error = offsets.reduce((sum,p) => sum + p.dot(n)**2, 0);
      if (error < best) { best = error; normal.copy(n); }
      if (best < 1e-14) break;
    }
    const dominant = normal.toArray().reduce((x,y) => Math.abs(x)>Math.abs(y) ? x : y);
    if (dominant < 0) normal.negate();
    const tangent = new Vector3(Math.abs(normal.x)<0.9 ? 1 : 0, Math.abs(normal.x)<0.9 ? 0 : 1, 0)
      .projectOnPlane(normal).normalize();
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
      const common: MembraneSlot = {output:this.output.value === "solid" ? "solid" : "mesh", body:this.body, points:[...this.points], cutoffPlane:this.cutoffPlane, thickness:length("thickness"), separation};
      const input = this.branched ? {...common, branchSpacing:length("branch-spacing"),
        surfaces: this.mesh ? {triangles:[...this.triangles].sort((a,b) => a-b)} : {faces:[...this.faces]}} : common;
      const result = await this.execute(input,true);
      if (!current()) return;
      const ref = result.newSolids[0] ?? result.newMeshes?.[0];
      if (!("revision" in result) || !ref) throw Error("Missing support preview");
      const proxy = await this.scene.getProxyFor(ref,{preview:true, revision:result.revision});
      if (!current()) return;
      const warning = this.panel.querySelector<HTMLElement>("#slot-warning")!;
      const op = result.operation;
      warning.textContent = op.type === "membraneSlot" || op.type === "branchedSlot" ? op.warning ?? "" : "";
      warning.hidden = !warning.textContent;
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
