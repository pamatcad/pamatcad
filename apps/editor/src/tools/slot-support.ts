import type { BodyProxy, BodyRef, BranchDirection, ConstructionGuide, FaceRef, Formula, LengthUnit, MembraneSlot,
  Scene, SupportCutoffPlane, SupportSeparation, Transport } from "@pamatcad/sdk";
import { CatmullRomCurve3, Vector3 } from "three";
import { GeometrySelector } from "../geometry-selector";
import { FormulaInput } from "../formula-input";
import { selectionKey, type SelectionItem } from "../selection";
import type { ToolInput } from "../tool-window";
import type { ToolHandle } from "../tool-handles";

export const supportKinds = ["membraneSlot","branchedSlot","membraneBottom","branchedBottom","membraneSide","branchedSide"] as const;
export type SupportKind = typeof supportKinds[number];
export function isSupport(kind?: string): kind is SupportKind {
  return supportKinds.some(name => name === kind);
}
type SupportInput = Extract<ToolInput["operation"],{type:SupportKind}>["inputs"];

type Callbacks = {
  seam(points?: MembraneSlot["points"]): void;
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
  private request?: SupportInput;
  private pointSelector: GeometrySelector;
  private wallSelector: GeometrySelector;
  private cutoffSelector: GeometrySelector;
  private output: HTMLSelectElement;
  private separation: HTMLSelectElement;
  private direction: HTMLSelectElement;
  private count: HTMLInputElement;
  private flip: HTMLInputElement;
  private erase: HTMLInputElement;
  private fields: Record<string, FormulaInput> = {};
  private focus = "thickness";
  private previewMesh?: BodyProxy;
  private guide?: ConstructionGuide[];
  pending = false;
  editFeature?: string;

  constructor(private kind: SupportKind, private panel: HTMLElement,
      private scene: Scene, private transport: Transport, private bodies: Map<string, BodyProxy>,
      private callbacks: Callbacks) {
    this.output = panel.querySelector("#slot-output")!;
    this.output.onchange = () => this.update();
    this.separation = panel.querySelector("#slot-separation")!;
    this.direction = panel.querySelector("#slot-direction")!;
    this.count = panel.querySelector("#slot-count")!;
    this.flip = panel.querySelector("#slot-flip")!;
    for (const control of [this.direction,this.count,this.flip]) control.onchange = () => this.update();
    this.direction.parentElement!.hidden = this.count.parentElement!.hidden = !(this.path && this.branched);
    this.flip.parentElement!.hidden = !this.side;
    if (this.path) {
      panel.querySelector("h3")!.textContent = "Contact path";
      panel.querySelector("#pick-slot-cutoff")!.setAttribute("aria-label","Base plane");
      panel.querySelector("#clear-slot-cutoff")!.setAttribute("aria-label","Reset base plane to XY");
      panel.querySelector("#pick-slot-walls")!.setAttribute("aria-label","Select contacts");
      panel.querySelector("#clear-slot-walls")!.setAttribute("aria-label","Clear contacts");
    }
    this.erase = panel.querySelector("#slot-erase")!;
    this.separation.onchange = () => this.update();
    for (const input of panel.querySelectorAll<HTMLTextAreaElement>("textarea")) {
      const field = input.id.slice(5);
      this.fields[field] = new FormulaInput(input, "length", scene, () => this.update(true));
      input.addEventListener("focus", () => { this.focus = field; this.handle(); });
    }
    this.fields["bottom-extension"].input.parentElement!.hidden = !this.kind.endsWith("Bottom");
    this.fields["base-extension"].input.parentElement!.hidden = !this.side;
    this.fields["end-width"].input.parentElement!.hidden = !this.side;
    if (this.branched) this.fields.thickness.load(1.2);
    panel.querySelector<HTMLElement>("#slot-wall-row")!.hidden = !this.needsSurfaces;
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

  private get branched() { return this.kind.startsWith("branched"); }
  private get path() { return !this.kind.endsWith("Slot"); }
  private get side() { return this.kind.endsWith("Side"); }
  private get needsSurfaces() { return this.path || this.branched; }
  private get minimum() { return this.path ? 2 : 3; }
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
    if (!isSupport(operation.type) || operation.type !== this.kind) throw Error("Expected support");
    this.editFeature = id;
    const input = (operation as Extract<ToolInput["operation"],{type:SupportKind}>).inputs;
    this.body = input.body;
    this.output.value = input.output ?? (this.path ? "solid" : "mesh");
    this.points = [...input.points];
    this.cutoffPlane = "basePlane" in input ? input.basePlane : "cutoffPlane" in input ? input.cutoffPlane : undefined;
    if ("bottomExtension" in input) this.fields["bottom-extension"].load(input.bottomExtension ?? 3);
    if ("baseExtension" in input) this.fields["base-extension"].load(input.baseExtension ?? 10);
    if ("endWidth" in input) this.fields["end-width"].load(input.endWidth ?? 5);
    if ("flip" in input) this.flip.checked = !!input.flip;
    if ("branchDirection" in input) this.direction.value = input.branchDirection ?? "perpendicular";
    if ("branchCount" in input) this.count.value = String(input.branchCount ?? 3);
    if ("surfaces" in input) {
      if ("branchSpacing" in input) this.fields["branch-spacing"].load(input.branchSpacing ?? 3);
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
    const label = this.mesh ? "Paint triangles" : this.path ? "Contacts" : "Walls";
    this.pointSelector.show(count ? [String(count)] : [], this.picking === "points", "Points, " + count);
    this.wallSelector.show(contacts ? [String(contacts)] : [], this.picking === "walls", label + ", " + contacts);
    this.panel.querySelector<HTMLButtonElement>("#pick-slot-walls")!.disabled = count < this.minimum;
    const cutoff = this.cutoffPlane;
    const cutoffLabel = cutoff?.type === "plane" ? this.scene.construction.planes.find(p => p.reference.id === cutoff.plane.id)?.name ?? "Plane"
      : cutoff?.type === "face" ? "Planar face" : cutoff?.type === "triangle" ? "Polygon " + (cutoff.triangle + 1) : this.path ? "Base plane, XY" : "Cutoff plane";
    this.cutoffSelector.show(cutoff ? [cutoffLabel] : [], this.picking === "cutoff", cutoffLabel);
    this.erase.parentElement!.hidden = !(this.picking === "walls" && this.mesh);
    this.panel.querySelector("#selection-hint")!.textContent = this.picking === "cutoff"
      ? "Choose a construction plane, planar face or mesh polygon." : this.picking === "walls"
      ? this.mesh ? "Drag over triangles to mark contacts." : "Click faces to include or remove them."
      : this.path ? count < 2 ? "Pick at least two points in order along the contact path."
        : this.mesh ? "Paint the contact triangles or continue picking points." : "Select contact faces or continue picking points."
      : this.needsSurfaces && this.points.length >= this.minimum ? this.mesh ? "Choose Paint triangles to mark the walls." : "Choose Walls to select faces."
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
    if (this.points.length < this.minimum && this.picking === "walls") this.picking = "points";
    if (!debounce) {
      this.callbacks.samples(this.points);
      if (this.path) this.callbacks.seam(this.points.length < 3 ? this.points :
        new CatmullRomCurve3(this.points.map(p=>new Vector3(...p))).getPoints(12*this.points.length).map(p=>p.toArray()));
    }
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
    if (this.path) {
      if (!this.guide?.length) return this.callbacks.handles();
      const foot = ["bottom-extension","base-extension","end-width"].includes(this.focus);
      const index = foot && this.side ? 0 : Math.floor((this.guide.length-1)/2);
      const station = this.guide[index];
      const origin = new Vector3(...station.origin);
      const out = new Vector3(...station.direction), across = new Vector3(...station.radial);
      const along = new Vector3(...this.guide[Math.min(index+1,this.guide.length-1)].origin)
        .sub(new Vector3(...this.guide[Math.max(0,index-1)].origin)).normalize();
      if (foot) {
        const up = this.side ? out.clone().cross(across) : out.clone().negate();
        const vertex = new Vector3();
        let base = Infinity;
        for (let i=0;i<mesh.positions.length;i+=3) base=Math.min(base,vertex.fromArray(mesh.positions,i).dot(up));
        origin.addScaledVector(up,base-origin.dot(up));
        if (this.focus === "bottom-extension") origin.addScaledVector(across,this.fields.thickness.value/2);
        if (this.focus === "end-width") origin.addScaledVector(out,this.fields["base-extension"].value);
      }
      const axial = this.focus === "connection" || this.focus === "base-extension";
      const onPath = this.focus.startsWith("tab-") || (this.focus === "branch-spacing" && this.direction.value === "parallel");
      const direction = axial ? out : onPath ? along : across;
      const symmetric = ["thickness","plane","end-width"].includes(this.focus);
      this.callbacks.handles([{id:"slot-"+this.focus,kind:"length",label:field.input.previousElementSibling!.textContent!,
        origin:origin.toArray(),direction:direction.toArray(),tangent:(axial ? across : out).toArray(),
        factor:symmetric ? 0.5 : 1,unit:field.unit,value:field.value,min:this.focus==="bottom-extension"?0:0.001,
        change:value=>field.setFromHandle(value)}]);
      return;
    }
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
      if (!this.body || this.points.length < this.minimum || (this.needsSurfaces && !this.faces.length && !this.triangles.size)) {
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
      const common: MembraneSlot = {output:this.output.value === "solid" ? "solid" : "mesh",
        body:this.body, points:[...this.points], thickness:length("thickness"), separation};
      const surfaces = this.mesh ? {triangles:[...this.triangles].sort((a,b) => a-b)} : {faces:[...this.faces]};
      const branches = this.branched ? {branchSpacing:length("branch-spacing")} : {};
      let input: SupportInput;
      if (this.path) {
        const branchCount = this.count.valueAsNumber;
        if (this.branched && (!Number.isInteger(branchCount) || branchCount < 2 || branchCount > 32))
          throw Error("Use between 2 and 32 branches");
        const profile = this.side ? {baseExtension:length("base-extension"), endWidth:length("end-width"), flip:this.flip.checked}
          : {bottomExtension:length("bottom-extension")};
        input = {...common, surfaces, basePlane:this.cutoffPlane, ...profile, ...branches,
          ...(this.branched ? {branchDirection:this.direction.value as BranchDirection,branchCount} : {})};
      } else {
        input = {...common, cutoffPlane:this.cutoffPlane, ...(this.branched ? {surfaces,...branches} : {})};
      }
      const result = await this.execute(input,true);
      if (!current()) return;
      const refs = [...result.newSolids, ...result.newMeshes ?? []];
      if (!("revision" in result) || !refs.length) throw Error("Missing support preview");
      const proxies = await Promise.all(refs.map(ref =>
        this.scene.getProxyFor(ref,{preview:true, revision:result.revision})));
      if (!current()) return;
      const warning = this.panel.querySelector<HTMLElement>("#slot-warning")!;
      const op = result.operation;
      if ("guide" in op && Array.isArray(op.guide)) {
        this.guide = op.guide;
        this.callbacks.seam(op.guide.map(s=>s.origin));
      }
      warning.textContent = op.type === "membraneSlot" || op.type === "branchedSlot" ? op.warning ?? "" : "";
      warning.hidden = !warning.textContent;
      this.request = input;
      this.previewMesh = proxies[0];
      this.callbacks.preview(proxies);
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

  private execute(input: SupportInput, preview: boolean) {
    const editFeature = this.editFeature;
    const options = {...input, preview, editFeature};
    if (this.kind === "membraneSlot") return this.transport.request("support.membraneSlot", options);
    if (!("surfaces" in input)) throw Error("Select contact surfaces");
    return this.transport.request(`support.${this.kind}`, {...input, preview, editFeature});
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
    if (this.path) this.callbacks.seam();
    if (discard) void Promise.resolve(this.task).then(() => this.scene.discardPreview())
      .catch(error => this.callbacks.status(String(error)));
  }
}
