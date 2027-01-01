import type { ToolInput } from "../tool-window";
import type {
  AngleUnit, BodyProxy, ChamferEdge, ChamferEdgeScope, ChamferParameters, FaceRef, Formula, LengthUnit, Parameters, Scene, SketchProxy, Transport,
} from "@pamatcad/sdk";
import { FormulaInput } from "../formula-input";
import { GeometrySelector } from "../geometry-selector";
import { selectionKey, type SelectionFilter, type SelectionItem } from "../selection";
import type { ToolHandle } from "../tool-handles";
import { edgeDimension, edgeField, edgeTrack } from "./edge-handles";

type Request = Parameters<"solid.chamfer">;
type Callbacks = {
  changed(live?: boolean): void;
  discardPreview(): Promise<void>;
  preview(bodies?: BodyProxy[], removed?: string[]): void;
  handles(items?: ToolHandle[]): void;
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
  private removed?: { selected: ChamferEdge; index: number };
  private selector: GeometrySelector;
  private fields: Record<Dimension, FormulaInput>;
  private canvasFields = new Map<Dimension,ReturnType<typeof edgeField>>();
  private mode: HTMLSelectElement;
  private edgeScope: ChamferEdgeScope = "selectedEdges";
  private flip: HTMLButtonElement;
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
    this.flip = panel.querySelector("#chamfer-flip-side")!;
    this.error = panel.querySelector("#chamfer-error")!;
    const field = (name: Dimension) => new FormulaInput(panel.querySelector("#chamfer-" + name)!,
      name === "angle" ? "angle" : "length", scene, () => this.change(true));
    this.fields = {
      distance: field("distance"), distance1: field("distance1"), distance2: field("distance2"),
      angle: field("angle"), throat: field("throat"), offset: field("offset"),
    };
    const prefixes={distance:"D",distance1:"D₁",distance2:"D₂",angle:"∠",throat:"T",offset:"P"};
    for(const name of Object.keys(this.fields) as Dimension[]){
      this.canvasFields.set(name,edgeField("chamfer-canvas-"+name,prefixes[name],this.fields[name],()=>this.updateHandles()));
    }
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
    const first = selection[0];
    const removed = this.removed;
    this.removed = undefined;
    if (first?.kind === "edge" && removed && removed.selected.edge.bodyId === first.ref.bodyId &&
        removed.selected.edge.edgeId === first.ref.edgeId) {
      // Restore the reference face and order lost on the first click.
      this.edges.splice(removed.index, 0, removed.selected);
    }
    if (this.edgeScope === "tangentChain" && first?.kind === "edge") {
      // Older chamfers already expand a single seed per contour in the kernel.
      const rest = new Set(selection.slice(1).map(selectionKey));
      if (this.edgeSelection.some(item => rest.has(selectionKey(item)))) {
        this.edges = this.edges.filter(({edge}) => edge.bodyId !== first.ref.bodyId || edge.edgeId !== first.ref.edgeId);
      } else this.addEdge(first, false);
    } else for (const item of selection) this.addEdge(item, false);
    this.change();
  }

  private addEdge(item: SelectionItem, toggle: boolean) {
    if (item.kind !== "edge") return false;
    const index = this.edges.findIndex(({edge}) => edge.bodyId === item.ref.bodyId && edge.edgeId === item.ref.edgeId);
    if (index < 0) this.edges.push({ edge: item.ref });
    else if (toggle) this.removed = { selected: this.edges.splice(index, 1)[0], index };
    return true;
  }

  async select(item?: SelectionItem) {
    this.removed = undefined;
    if (!item || this.disposed) return;
    if (this.addEdge(item, true)) this.change();
  }

  async load(feature: ToolInput) {
    if (feature.operation.type !== "chamfer") throw new Error("Expected a Chamfer feature");
    this.editFeature = feature.id;
    this.edges = feature.operation.inputs.edges.map(edge => ({...edge}));
    this.edgeScope = feature.operation.inputs.edgeScope ?? "tangentChain";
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
    this.updateHandles();
    this.flip.hidden = !this.needsSide || !this.edges.length;
    if (this.flip.hidden) return;
    const oppositeFaces = this.edges.map(selected => {
      const ref = this.referenceFace(selected);
      if (!ref || !("faceKey" in ref)) return;
      const [first, second] = this.supportFaces(selected);
      if (first?.faceKey === ref.faceKey) return second;
      if (second?.faceKey === ref.faceKey) return first;
    });
    this.flip.disabled = oppositeFaces.some(face => !face);
    this.flip.onclick = () => {
      if (this.flip.disabled) return;
      this.edges.forEach((selected, i) => { selected.referenceFace = oppositeFaces[i]; });
      this.change();
    };
  }

  private updateHandles() {
    if(!this.active || this.disposed)return;
    const selected=this.edges[0];
    if(!selected){this.callbacks.handles();return;}
    const track=edgeTrack(this.bodies.get(selected.edge.bodyId),selected.edge);
    const station=track?.at(.5,this.referenceFace(selected));
    if(!track || !station){this.callbacks.handles();return;}
    const {origin,first,second,along}=station;
    const bisector=first.clone().add(second).normalize();
    const inward=second.clone().projectOnPlane(first).normalize();
    const handles:ToolHandle[]=[];
    const length=(name:Dimension,direction:typeof first)=>{
      const field=this.canvasFields.get(name)!;
      const label=field.field.input.getAttribute("aria-label")??name;
      handles.push(edgeDimension("chamfer-"+name,label,field,origin,direction,along,
        handles.length?{hideStation:true}:{guide:track.samples.map(sample=>sample.point)}));
    };
    switch(this.type){
      case "equalDistance":length("distance",first);break;
      case "twoDistances":length("distance1",first);length("distance2",second);break;
      case "distanceAngle":{
        length("distance",first);
        const foot=origin.clone().addScaledVector(first,this.fields.distance.value);
        handles.push(edgeDimension("chamfer-angle","Chamfer angle",this.canvasFields.get("angle")!,
          foot,first.clone().negate(),inward,{}));
        break;
      }
      case "constantThroat":length("throat",bisector);break;
      case "throatWithPenetration":length("offset",inward);length("throat",bisector);break;
    }
    this.callbacks.handles(handles);
  }

  private change(live = false) {
    this.version++;
    this.request = undefined;
    this.error.textContent = "";
    this.updateForm();
    if (!live) this.callbacks.changed();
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
    this.callbacks.changed(true);
    try {
      if (!this.edges.length) {
        this.callbacks.preview();
        await this.callbacks.discardPreview();
        return;
      }
      const parameters = await this.parameters();
      if (!current()) return;
      const request: Request = {
        edges: this.edges.map(edge => ({...edge})), parameters,
        edgeScope: this.edgeScope,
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
        await this.callbacks.discardPreview().catch(error => this.callbacks.status(String(error)));
      }
    } finally {
      this.running = false;
      this.callbacks.changed(true);
      if (version !== this.version && this.active && !this.disposed) this.task = this.preview();
    }
  }

  get reviewInputs() { return this.request; }
  async apply() {
    if (!this.ready || !this.request) throw new Error("Wait for a valid Chamfer preview before applying.");
    return this.transport.request("solid.chamfer", this.request);
  }
  async cancel() {
    this.close(false);
    await this.task;
    await this.callbacks.discardPreview();
  }
  suspend() { this.active = false; this.version++; this.callbacks.handles(); }
  resume() { this.active = true; this.change(); }
  close(discard = true) {
    this.disposed = true;
    this.callbacks.handles();
    this.version++;
    for (const field of Object.values(this.fields)) field.invalidate();
    if (discard) void Promise.resolve(this.task).catch(() => {}).then(() => this.callbacks.discardPreview())
      .catch(error => this.callbacks.status(String(error)));
  }
}
