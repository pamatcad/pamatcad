import type { ToolInput } from "../tool-window";
import type { BodyProxy, FaceRef, Formula, LengthUnit, Parameters, Scene, ShellCorners, ShellDirection, ShellWall, SketchProxy, Transport } from "@pamatcad/sdk";
import { FormulaInput } from "../formula-input";
import { GeometrySelector } from "../geometry-selector";
import { selectionKey, type SelectionItem, type SelectionFilter } from "../selection";
import { Vector3 } from "three";
import type { ToolHandle } from "../tool-handles";
import { edgeDimension, edgeField, edgeTrack, faceStation, sourceFace } from "./edge-handles";

type Request = Parameters<"solid.shell">;
type Callbacks = { changed(live?: boolean): void; discardPreview(): Promise<void>; preview(bodies?: BodyProxy[]): void; handles(items?:ToolHandle[]): void; status(text: string): void };
type Field = "body" | "faces" | "walls";
type Dimensions = { thickness: FormulaInput; outside: FormulaInput };
type Wall = Dimensions & { face: FaceRef; row: HTMLElement };

export class ShellTool {
  private target?: string;
  private faces: FaceRef[] = [];
  private walls: Wall[] = [];
  private picking: Field = "body";
  private selectors: Record<Field,GeometrySelector>;
  private hollow: HTMLInputElement;
  private direction: HTMLSelectElement;
  // Keep the offset join mode when editing older Rounded features.
  private corners: ShellCorners = "sharp";
  private defaults: Dimensions;
  private canvasFields=new WeakMap<FormulaInput,ReturnType<typeof edgeField>>();
  private stations=new Map<Dimensions,NonNullable<ReturnType<typeof faceStation>>>();
  private fillets: { key: "internalFillet" | "externalFillet"; enabled: HTMLInputElement; radius: FormulaInput }[];
  private error: HTMLElement;
  private wallSerial = 0;
  private version = 0;
  private active = true;
  private running = false;
  private task?: Promise<void>;
  private request?: Request;
  editFeature?: string;

  constructor(private panel: HTMLElement, private scene: Scene, private transport: Transport,
    private sketches: Map<string, SketchProxy>, private bodies: Map<string, BodyProxy>, private callbacks: Callbacks) {
    this.hollow = panel.querySelector("#shell-hollow")!;
    this.direction = panel.querySelector("#shell-direction")!;
    this.error = panel.querySelector("#shell-error")!;
    this.defaults = {
      thickness: new FormulaInput(panel.querySelector("#shell-thickness")!, "length", scene, () => this.change(true)),
      outside: new FormulaInput(panel.querySelector("#shell-outside")!, "length", scene, () => this.change(true)),
    };
    this.fillets = (["internal","external"] as const).map(side => {
      const enabled = panel.querySelector<HTMLInputElement>(`#shell-${side}-fillet`)!;
      const radius = new FormulaInput(panel.querySelector(`#shell-${side}-radius`)!, "length", scene, () => this.change(true));
      enabled.onchange = () => {
        if (!enabled.checked) radius.load(radius.expression);
        this.change();
      };
      return {key:side === "internal" ? "internalFillet" : "externalFillet",enabled,radius};
    });
    this.hollow.onchange = () => {
      this.picking = this.target && !this.hollow.checked ? "faces" : "body";
      this.change();
    };
    this.direction.onchange = () => this.change();
    const selector = (field: Field) => new GeometrySelector(panel, "shell-" + field, () => {
      this.picking = field;
      this.updateSelectors();
      callbacks.changed();
    }, () => {
      if (field === "body") this.setBody(undefined);
      else if (field === "faces") this.faces = [];
      else this.clearWalls();
      this.picking = field;
      this.change();
    });
    this.selectors = {body: selector("body"), faces: selector("faces"), walls: selector("walls")};
  }

  private item(ref: FaceRef): SelectionItem {
    return {kind:"face",ref,revision:this.bodies.get(ref.bodyId)?.revision ?? ""};
  }
  get selection(): SelectionItem[] {
    const items: SelectionItem[] = this.target ? [{kind:"body",id:this.target}] : [];
    if (!this.hollow.checked) items.push(...this.faces.map(face => this.item(face)));
    return items.concat(this.walls.map(wall => this.item(wall.face)));
  }
  get profiles() { return this.selection; }
  get filter(): SelectionFilter { return this.picking === "body" ? "bodies" : "shellFaces"; }
  get pending() { return this.running; }
  get ready() { return !this.running && !!this.request; }
  private get both() { return this.direction.value === "both"; }

  private clearWalls() {
    this.walls = [];
    this.panel.querySelector("#shell-wall-list")!.replaceChildren();
  }
  private setBody(id?: string) {
    if (this.target !== id) {
      this.faces = [];
      this.clearWalls();
    }
    this.target = id;
    this.picking = id && !this.hollow.checked ? "faces" : "body";
  }
  private addWall(face: FaceRef, saved?: ShellWall) {
    const template = this.panel.querySelector<HTMLTemplateElement>("#shell-wall")!;
    const row = template.content.firstElementChild!.cloneNode(true) as HTMLElement;
    this.panel.querySelector("#shell-wall-list")!.append(row);
    const fields = row.querySelectorAll("textarea");
    const id = ++this.wallSerial;
    const field = (index: number) => {
      fields[index].id = `shell-wall-${id}-${index}`;
      return new FormulaInput(fields[index],"length",this.scene,() => this.change(true));
    };
    const thickness = field(0), outside = field(1);
    thickness.load(saved?.thickness ?? this.defaults.thickness.expression);
    outside.load(saved?.outsideThickness ?? this.defaults.outside.expression);
    const proxy = this.bodies.get(face.bodyId);
    const number = proxy ? proxy.faces.findIndex(f => selectionKey(this.item(f.face)) === selectionKey(this.item(face)))+1 : 0;
    const heading = row.querySelector("h4")!;
    heading.textContent = number ? "Face " + number : "Wall " + id;
    const remove = document.createElement("button");
    remove.type = "button";
    remove.textContent = "×";
    remove.setAttribute("aria-label", "Remove thickness for " + heading.textContent);
    remove.onclick = () => {
      this.walls = this.walls.filter(wall => wall.row !== row);
      row.remove();
      this.change();
    };
    heading.append(remove);
    this.walls.push({face,row,thickness,outside});
  }

  async seed(items: SelectionItem[]) {
    const body = items.find(item => item.kind === "body");
    const faces = items.filter(item => item.kind === "face");
    const id = body?.id ?? faces[0]?.ref.bodyId;
    if (id && this.bodies.get(id)?.meshName === undefined) {
      this.setBody(id);
      this.faces = faces.filter(item => item.ref.bodyId === id).map(item => item.ref);
    }
    this.change();
  }
  async load(feature: ToolInput) {
    if (feature.operation.type !== "shell") throw new Error("Expected a Shell feature");
    this.editFeature = feature.id;
    const saved = feature.operation.inputs;
    this.hollow.checked = !!saved.hollow;
    this.setBody(saved.body.id);
    this.faces = [...saved.faces ?? []];
    this.direction.value = saved.direction ?? "inside";
    this.corners = saved.corners ?? "sharp";
    for (const {key,enabled,radius} of this.fillets) {
      const value = saved[key];
      enabled.checked = value !== undefined;
      if (value !== undefined) radius.load(value);
    }
    this.defaults.thickness.load(saved.thickness);
    if (saved.outsideThickness !== undefined) this.defaults.outside.load(saved.outsideThickness);
    for (const wall of saved.walls ?? []) this.addWall(wall.face, wall);
    this.panel.querySelector<HTMLDetailsElement>("#shell-walls")!.open = !!this.walls.length;
    this.change();
  }
  async select(item?: SelectionItem) {
    if (!this.active || !item) return;
    if (this.picking === "body" && item.kind === "body") {
      if (this.bodies.get(item.id)?.meshName !== undefined) return this.callbacks.status("Select a solid body");
      this.setBody(item.id);
    } else if (item.kind === "face" && item.ref.bodyId === this.target) {
      const match = (ref: FaceRef) => selectionKey(this.item(ref)) === selectionKey(item);
      const wall = this.walls.findIndex(w => match(w.face));
      const opening = this.faces.findIndex(match);
      if (this.picking === "walls") {
        if (opening >= 0 && !this.hollow.checked) return this.callbacks.status("Choose a retained wall");
        if (wall < 0) this.addWall(item.ref);
        else this.walls.splice(wall,1)[0].row.remove();
      } else if (this.picking === "faces") {
        if (wall >= 0) return this.callbacks.status("Remove the thickness override before removing this face");
        if (opening < 0) this.faces.push(item.ref);
        else this.faces.splice(opening,1);
      } else return;
    } else return;
    this.change();
  }

  private updateSelectors() {
    for (const {enabled,radius} of this.fillets) radius.input.disabled = !enabled.checked;
    this.panel.querySelector<HTMLElement>("#shell-openings")!.hidden = this.hollow.checked;
    this.selectors.body.update(this.target ? [{kind:"body",id:this.target}] : [],this.picking==="body",this.sketches,this.bodies);
    this.selectors.faces.update(this.faces.map(face=>this.item(face)),this.picking==="faces",this.sketches,this.bodies);
    this.selectors.walls.update(this.walls.map(wall=>this.item(wall.face)),this.picking==="walls",this.sketches,this.bodies);
    for (const field of ["faces","walls"]) this.panel.querySelector<HTMLButtonElement>("#pick-shell-"+field)!.disabled = !this.target;
    for (const fields of [this.defaults,...this.walls]) {
      fields.thickness.input.closest("label")!.querySelector("span")!.textContent = this.both ? "Inside" : "Thickness";
      fields.outside.input.closest("label")!.hidden = !this.both;
    }
  }
  private locateWalls() {
    this.stations.clear();
    const body=this.target && this.bodies.get(this.target);
    if(!body || (!this.hollow.checked && !this.faces.length))return;
    const openings=this.hollow.checked?[]:this.faces.map(ref=>sourceFace(body,ref));
    const rimIds=new Set(openings.flatMap(face=>face?.edgeIds??[]));
    const overrides=this.walls.map(wall=>sourceFace(body,wall.face));
    const retained=body.faces.filter(face=>!openings.includes(face) && !overrides.includes(face));
    // At an opening the original rim separates the two independently adjustable thicknesses.
    const primary=retained.find(face=>face.edgeIds.some(id=>rimIds.has(id)))??retained[0];
    [primary,...overrides].forEach((face,i)=>{
      if(!face)return;
      const rim=body.edges.find(edge=>rimIds.has(edge.edge.edgeId) && face.edgeIds.includes(edge.edge.edgeId));
      const samples=rim && edgeTrack(body,rim.edge)?.samples;
      let anchor:Vector3|undefined;
      if(samples){
        const j=samples.findIndex(sample=>sample.at>=.5);
        const a=samples[j-1],b=samples[j];
        anchor=new Vector3(...a.point).lerp(new Vector3(...b.point),(.5-a.at)/(b.at-a.at));
      }
      const station=faceStation(body,face,anchor);
      if(station)this.stations.set(i===0?this.defaults:this.walls[i-1],station);
    });
  }
  private updateHandles() {
    if(!this.active)return;
    const handles:ToolHandle[]=[];
    for(const [group,{origin,normal,tangent}] of this.stations){
      for(const field of this.both?[group.thickness,group.outside]:[group.thickness]){
        const outside=this.both?field===group.outside:this.direction.value==="outside";
        const side=outside?"Outside":"Inside";
        let entry=this.canvasFields.get(field);
        if(!entry){
          entry=edgeField(field.input.id+"-canvas",side,field,()=>{});
          this.canvasFields.set(field,entry);
        }
        entry.element.firstChild!.textContent=side;
        const wall=this.walls.findIndex(w=>w===group);
        const label=side+" thickness"+(wall<0?"":", wall "+(wall+1));
        handles.push(edgeDimension(field.input.id,label,entry,origin,outside?normal:normal.clone().negate(),tangent,
          {hideStation:this.both && outside}));
      }
    }
    this.callbacks.handles(handles);
  }
  private change(live = false) {
    this.version++;
    this.request = undefined;
    this.error.textContent = "";
    this.updateSelectors();
    if(!live)this.locateWalls();
    this.updateHandles();
    if (!live) this.callbacks.changed();
    if (this.active && !this.running) this.task = this.preview();
  }
  private async preview() {
    const version = this.version;
    const current = () => this.active && version === this.version;
    this.running = true;
    this.callbacks.changed(true);
    try {
      if (!this.target || (!this.hollow.checked && !this.faces.length)) {
        this.callbacks.preview();
        await this.callbacks.discardPreview();
        return;
      }
      const fields = [this.defaults,...this.walls];
      const lengths = fields.flatMap(group => this.both ? [group.thickness,group.outside] : [group.thickness]);
      for (const {enabled,radius} of this.fillets) if (enabled.checked) lengths.push(radius);
      await Promise.all(lengths.map(field => field.evaluate()));
      if (!current()) return;
      this.updateHandles();
      const dimensions = (group: Dimensions) => ({
        thickness: group.thickness.expression as Formula<LengthUnit>,
        outsideThickness: this.both ? group.outside.expression as Formula<LengthUnit> : undefined,
      });
      const request: Request = {
        body: {sceneId:this.scene.id,id:this.target}, hollow:this.hollow.checked,
        faces:this.hollow.checked ? [] : [...this.faces], direction:this.direction.value as ShellDirection,
        corners:this.corners, ...dimensions(this.defaults),
        walls:this.walls.map(wall=>({face:wall.face,...dimensions(wall)})), editFeature:this.editFeature,
      };
      for (const {key,enabled,radius} of this.fillets) {
        if (enabled.checked) request[key] = radius.expression as Formula<LengthUnit>;
      }
      const result = await this.transport.request("solid.shell",{...request,preview:true});
      if (!current()) return;
      if (!("revision" in result)) throw new Error("Expected a Shell preview");
      const proxy = await this.scene.getProxyFor(request.body,{preview:true,revision:result.revision});
      if (!current()) return;
      this.request = request;
      this.callbacks.preview([proxy]);
      this.callbacks.status("Shell preview");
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
    if (!this.ready || !this.request) throw new Error("Wait for a valid Shell preview");
    return this.transport.request("solid.shell",this.request);
  }
  async cancel() {
    this.close(false);
    await this.task;
    await this.callbacks.discardPreview();
  }
  suspend() { this.active = false; this.version++; this.callbacks.handles(); }
  resume() { this.active = true; this.change(); }
  close(discard = true) {
    this.suspend();
    for (const {radius} of this.fillets) radius.invalidate();
    for (const fields of [this.defaults,...this.walls]) {
      fields.thickness.invalidate();
      fields.outside.invalidate();
    }
    if (discard) void Promise.resolve(this.task).then(() => this.callbacks.discardPreview())
      .catch(error => this.callbacks.status(String(error)));
  }
}
