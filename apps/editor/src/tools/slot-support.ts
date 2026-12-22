import type { BodyProxy, BodyRef, BranchDirection, ConstructionGuide, FaceRef, Formula, LengthUnit, MembraneSlot,
  Scene, SupportCutoffPlane, SupportSeparation, Transport } from "@pamatcad/sdk";
import { CatmullRomCurve3, Line3, Vector3 } from "three";
import { GeometrySelector } from "../geometry-selector";
import { FormulaInput } from "../formula-input";
import { selectionKey, type SelectionItem } from "../selection";
import type { ToolInput } from "../tool-window";
import type { ToolHandle } from "../tool-handles";
import { edgeDimension, edgeField } from "./edge-handles";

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
  private canvasFields: Record<string, ReturnType<typeof edgeField>> = {};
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
      () => { this.picking = "points"; this.callbacks.handles(); this.display(); },
      () => { this.points = []; this.update(); });
    this.wallSelector = new GeometrySelector(panel, "slot-walls",
      () => { this.picking = "walls"; this.callbacks.handles(); this.display(); },
      () => { this.faces = []; this.triangles.clear(); this.update(); });
    this.cutoffSelector = new GeometrySelector(panel, "slot-cutoff",
      () => { this.picking = "cutoff"; this.callbacks.handles(); this.display(); },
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
    if (!mesh) return this.callbacks.handles();
    if (this.fields[this.focus].input.parentElement!.hidden) {
      this.focus = this.separation.value === "tabs" ? "tab-width" : "plane";
    }
    const key = this.focus, field = this.fields[key];
    const label = field.input.previousElementSibling!.textContent!;
    const entry = this.canvasFields[key] ??= edgeField(field.input.id+"-canvas",label,field,()=>{});
    const symmetric = key === "thickness" || key === "plane" || key === "end-width";
    const tabs = this.separation.value === "tabs";
    const thickness = this.fields.thickness.value, reach = this.fields.connection.value;
    const origin = new Vector3(), across = new Vector3(), out = new Vector3(), along = new Vector3();
    const parallel = this.branched && this.path && this.direction.value === "parallel";
    const onPath = key.startsWith("tab-") || (key === "branch-spacing" && parallel);
    if (this.path) {
      const guide = this.guide;
      if (!guide || guide.length < 2) return this.callbacks.handles();
      const foot = key === "bottom-extension" || key === "base-extension" || key === "end-width";
      // Find a contact by distance along the evaluated guide, including two-pick paths.
      const path = guide.map(s => new Vector3(...s.origin));
      const lengths = [0];
      for (let i=1;i<path.length;i++) lengths.push(lengths[i-1]+path[i].distanceTo(path[i-1]));
      const length = lengths[lengths.length-1];
      const pitch = this.branched ? this.fields["branch-spacing"].value : 0;
      const count = this.branched ? this.count.valueAsNumber : 1;
      let at = foot && this.side ? 0 : length/2;
      if (!foot && (tabs || parallel)) {
        // Groups are centred on the path. Tab spacing spans the gap between groups.
        const span = parallel ? pitch*(count-1) : 0;
        const repeat = span+(tabs ? this.fields["tab-spacing"].value : pitch);
        const width = tabs ? this.fields["tab-width"].value : thickness;
        const repeats = Math.max(0,Math.floor((length-span-width)/repeat));
        at -= (repeats*repeat+span)/2;
        if (key === "tab-spacing") at += span;
        if (key === "tab-width") at -= width/2;
      }
      const i = Math.max(1,lengths.findIndex(d => d>=at));
      const t = Math.max(0,(at-lengths[i-1])/(lengths[i]-lengths[i-1]));
      origin.lerpVectors(path[i-1],path[i],t);
      out.fromArray(guide[i-1].direction).lerp(new Vector3(...guide[i].direction),t).normalize();
      across.fromArray(guide[i-1].radial).lerp(new Vector3(...guide[i].radial),t).normalize();
      along.subVectors(path[i],path[i-1]).normalize();
      if (foot) {
        const up = this.side ? out.clone().cross(across) : out.clone().negate();
        const vertex = new Vector3();
        let base = Infinity;
        for (let i=0;i<mesh.positions.length;i+=3) base=Math.min(base,vertex.fromArray(mesh.positions,i).dot(up));
        origin.addScaledVector(up,base-origin.dot(up));
        if (key === "bottom-extension") origin.addScaledVector(across,thickness/2);
        if (key === "end-width") origin.addScaledVector(out,this.fields["base-extension"].value);
      } else if (!parallel && count > 1) {
        // Start on a real branch even when an even count leaves the middle empty.
        origin.addScaledVector(across,-pitch*(count-1)/2);
      }
    } else {
      const center = this.points.reduce((v,p) => v.add(new Vector3(...p)),new Vector3()).divideScalar(this.points.length);
      origin.copy(center);
      // Either cap has the fitted plane normal. Face order varies between
      // tessellations, so find the direction with least sample error.
      const offsets = this.points.map(p => new Vector3(...p).sub(center));
      const a = new Vector3(), edge = new Vector3(), n = new Vector3();
      let best = Infinity;
      for (let i=0;i<mesh.triangles.length;i+=3) {
        a.fromArray(mesh.positions,mesh.triangles[i]*3);
        edge.fromArray(mesh.positions,mesh.triangles[i+1]*3).sub(a);
        n.fromArray(mesh.positions,mesh.triangles[i+2]*3).sub(a).cross(edge).normalize();
        if (!n.lengthSq()) continue;
        const error = offsets.reduce((sum,p) => sum+p.dot(n)**2,0);
        if (error < best) { best = error; across.copy(n); }
        if (best < 1e-14) break;
      }
      const dominant = across.toArray().reduce((x,y) => Math.abs(x)>Math.abs(y) ? x : y);
      if (dominant < 0) across.negate();
      out.copy(offsets[0]).negate().projectOnPlane(across).normalize();
      if (key !== "thickness") {
        // The slot preview has no path guide. Locate a contact face spanning the
        // tip thickness near the first pick, then use its local wall direction.
        const half = (tabs ? thickness : this.fields.plane.value)/2;
        const vertices = [a,edge,n], wall = new Line3(), contact = new Vector3();
        const pick = new Vector3(...this.points[0]);
        best = Infinity;
        for (let i=0;i<mesh.triangles.length;i+=3) {
          for (let j=0;j<3;j++) vertices[j].fromArray(mesh.positions,mesh.triangles[i+j]*3).sub(center);
          const za = a.dot(across), zb = edge.dot(across), zc = n.dot(across);
          if (Math.abs(Math.max(za,zb,zc)-half)>1e-4 || Math.abs(Math.min(za,zb,zc)+half)>1e-4) continue;
          const j = za*zb > 0 ? 0 : zb*zc > 0 ? 1 : 2;
          wall.start.copy(vertices[j]).projectOnPlane(across).add(center);
          wall.end.copy(vertices[(j+1)%3]).projectOnPlane(across).add(center);
          if (wall.distanceSq()<1e-12) continue;
          if (tabs) {
            // Side faces run back into the sheet. Use the short span at the wall.
            if (wall.distance()>this.fields["tab-width"].value+1e-4) continue;
            wall.getCenter(contact);
          } else wall.closestPointToPoint(pick,true,contact);
          const distance = contact.distanceToSquared(pick);
          if (distance >= best) continue;
          best = distance;
          origin.copy(contact);
          wall.delta(along).normalize();
          out.crossVectors(across,along);
          if (out.dot(offsets[0]) > 0) out.negate();
        }
      }
      if (!out.lengthSq()) out.set(Math.abs(across.x)<.9?1:0,Math.abs(across.x)<.9?0:1,0).projectOnPlane(across).normalize();
      along.crossVectors(across,out);
      if (along.dot(offsets[0])>0) along.negate();
      if (key === "tab-width") origin.addScaledVector(along,-field.value/2);
    }
    if (key === "thickness" && this.path) origin.addScaledVector(out,reach);
    if (key.startsWith("tab-")) origin.addScaledVector(out,reach/2);
    const axial = key === "connection" || key === "base-extension";
    const direction = axial ? out : onPath ? along : across;
    const grip = edgeDimension(field.input.id,label,entry,origin,direction,axial ? across : out,
      symmetric ? {} : {extension:onPath ? -48 : 44},symmetric ? .5 : 1);
    // At a whole-part zoom a normal length step can exceed the thin plane itself.
    grip.maxStep = field.unit === "in" ? 25.4/256 : .1;
    const handles = [grip];
    if (symmetric) handles.push({...grip,id:grip.id+"-opposite",direction:direction.clone().negate().toArray(),
      edge:{opposite:true,hideStation:true}});
    if (key === "bottom-extension") {
      grip.min = 0;
      grip.change = value => field.setFromHandle(Math.max(0,value),entry.input);
    }
    this.callbacks.handles(handles);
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
      if (this.picking !== "cutoff") this.handle();
    } catch (error) {
      if (!current()) return;
      this.previewMesh = undefined;
      this.callbacks.preview();
      // Keep an incomplete expression editable through the preview debounce.
      if (this.canvasFields[this.focus]?.input !== document.activeElement) this.callbacks.handles();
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
  suspend() { this.active = false; this.version++; clearTimeout(this.timer); this.callbacks.handles(); }
  resume() { this.active = true; this.update(); }
  close(discard = true) {
    this.suspend();
    this.callbacks.samples([]);
    if (this.path) this.callbacks.seam();
    if (discard) void Promise.resolve(this.task).then(() => this.scene.discardPreview())
      .catch(error => this.callbacks.status(String(error)));
  }
}
