import type { ToolInput } from "../tool-window";
import { fileBase64 } from "../files/browser-file";
import type {MeshImport} from "@pamatcad/sdk";
import type {PartOccurrence} from "../parts";
import type {ToolHandle} from "../tool-handles";
import type {PartAction} from "@pamatcad/sdk";
type Place = Extract<PartAction,{type:"place"|"moveSketches"}>;
import {
  commandCapabilities,
  type BodyProxy,
  type ConstructionCurve,
  type Feature,
  type Formula,
  type FormulaDimension,
  type FormulaUnit,
  type RevolveAxis,
  type Scene,
  type SketchProxy,
  type SolidPattern,
  type SolidMove,
  type SolidMirror,
  type SolidPatternLayout,
  type TimelineEntry,
  type Transport,
} from "@pamatcad/sdk";
import { GeometrySelector, selectGeometry } from "../geometry-selector";
import { accepts, type SelectionFilter, type SelectionItem } from "../selection";
import { FormulaInput } from "../formula-input";
export type PlacementToolKind = Exclude<SolidPatternLayout["type"],"transform"> | "move" | "mirror" | "meshImport" | "meshMove";
type Kind = PlacementToolKind;
type Command = MeshImport | SolidPattern | SolidMove | SolidMirror | Place;
export type MoveDisplay = {
  matrix: NonNullable<Extract<Feature["operation"], {type: "move"}>["resolved"]>;
  copy: boolean;
};
type Callbacks = {
  changed(live?: boolean): void;
  discardPreview(): Promise<void>;
  handles(items?:ToolHandle[]): void;
  previewInstances(action?: Place): void;
  preview(bodies?: BodyProxy[], removed?: string[], move?: MoveDisplay): void;
  status(message: string): void;
};
export const patternSources: ReadonlySet<string> = new Set(
  Object.values(commandCapabilities).flatMap((c) => (c.supportsPatterns ? [c.operation] : [])),
);
const labels = { meshMove:"Move",meshImport:"Import Mesh", move:"Move", mirror:"Mirror", rectangular: "Rectangular Pattern", circular: "Circular Pattern", line: "Line Pattern" };
export class SolidPatternTool {
  readonly eligible: Map<string, string>;
  private meshSource?: MeshImport;
  private centered=false;
  private fileVersion=0;
  private get moving(){return this.kind==="move" || this.kind==="meshMove" || this.kind==="meshImport";}
  private readonly fields = new Map<string, FormulaInput>();
  private picks = new Map<string, GeometrySelector>();
  private items: Record<string, SelectionItem[]> = { source: [], axis: [], second: [], path: [], plane: [], pivot: [] };
  private featureIds: string[] = [];
  private savedAxes = new Map<string, RevolveAxis>();
  private savedPivot?: Extract<Place["transform"], {type: "move"}>["pivot"];
  private savedPath?: ConstructionCurve[];
  private slot = "source";
  private version = 0;
  private active = true;
  private closed = false;
  private task?: Promise<void>;
  private command?: Command;
  private selectedParts: string[] = [];
  pending = false;
  editFeature?: string;
  constructor(
    readonly panel: HTMLElement,
    private scene: Scene,
    private transport: Transport,
    readonly kind: Kind,
    entries: TimelineEntry[],
    names: Record<
      string,
      | {
          name?: string | null;
        }
      | undefined
    >,
    private sketches: Map<string, SketchProxy>,
    private bodies: Map<string, BodyProxy>,
    private callbacks: Callbacks,
    private occurrences: PartOccurrence[],
  ) {
    this.eligible = new Map(
      entries
        .filter((e) => patternSources.has(e.type))
        .map((e) => [e.id, names[e.id]?.name ?? `${e.type} · ${e.id}`]),
    );
    const title=panel.querySelector("h2")!;
    title.textContent=labels[kind];
    const icon=document.querySelector<HTMLImageElement>("#pattern-"+kind+" img");
    if(icon) {const copy=icon.cloneNode() as HTMLImageElement;copy.width=24;copy.height=24;title.prepend(copy);}
    const mesh=kind==="meshImport" || kind==="meshMove";
    const spatial = this.moving || kind === "mirror";
    const choices = [["bodies","Bodies"]];
    if (!this.moving) choices.push(["features","Timeline features"]);
    if (kind==="move") choices.push(["sketches","Sketches"]);
    if (spatial && !mesh) choices.push(["instances","Parts"]);
    this.choose("copy", spatial ? "Objects" : "Copy", choices);
    if(mesh) this.input("copy").closest("label")!.hidden=true;
    if(kind==="meshImport") this.importFields();
    else this.pick("source", kind==="meshMove"?"Mesh bodies":"Sources");
    if (kind === "mirror") {
      this.pick("plane", "Mirror plane or planar face");
      this.update();
      return;
    }
    if (this.moving) {
      if(kind!=="meshImport"){
        this.pick("pivot","Pivot (default origin)");
        this.toggle("duplicate","Create copy");
      }
      for (const axis of ["X","Y","Z"]) this.number("translate"+axis,"Translate "+axis,"length",0);
      for (const axis of ["X","Y","Z"]) this.number("rotate"+axis,"Rotate "+axis,"angle",0);
      this.update();
      return;
    }
    if (kind === "line") {
      this.pick("path", "Path");
      this.toggle("reverse", "Reverse path");
      this.choose("orientation", "Orientation", [
        ["keep", "Keep"],
        ["tangent", "Tangent"],
      ]);
    } else {
      this.pick("axis", kind === "circular" ? "Rotation axis" : "Direction 1");
    }
    if (kind === "circular") {
      this.choose("mode", "Extent", [
        ["full", "Full circle"],
        ["partial", "Partial"],
      ]);
      this.number("count", "Copies", "scalar", 3);
      this.number("start", "Start angle", "angle", 0);
      this.number("end", "End angle", "angle", 90);
    } else {
      this.choose("mode", "Distance mode", [
        ["spacing", "Spacing"],
        ["total", "Total"],
      ]);
      if (kind === "rectangular") {
        for (const [index, slot] of ["axis", "second"].entries()) {
          if (index) {
            this.toggle("two", "Second direction");
            this.pick(slot, "Direction 2");
          }
          this.toggle(slot + "Reverse", "Reverse direction " + (index + 1));
          this.number(slot + "Count", "Copies", "scalar", 2);
          this.number(slot + "Length", "Distance", "length", 10);
          this.toggle(slot + "Sides", "Two sides");
          this.number(slot + "BackCount", "Opposite copies", "scalar", 1);
          this.number(slot + "BackLength", "Opposite distance", "length", 10);
        }
      } else {
        this.number("count", "Copies", "scalar", 2);
        this.number("distance", "Distance", "length", 10);
      }
    }
    this.update();
  }
  private importFields() {
    const file=document.createElement("input");
    file.type="file"; file.accept=".stl,.obj,.3mf";file.id="mesh-file";
    this.row("file","Mesh file").append(file);
    const name=document.createElement("span"); name.id="mesh-filename";
    this.panel.querySelector(".tool-fields")!.append(name);
    this.choose("sourceUnit","Source units",[["mm","Millimeters"],["cm","Centimeters"],["m","Meters"],["in","Inches"],["ft","Feet"]]);
    const center=document.createElement("button");center.type="button";center.id="mesh-center";center.textContent="Center";
    center.onclick=()=>{this.centered=true; for(const axis of ["X","Y","Z"]) this.fields.get("translate"+axis)!.load(0);this.change();};
    this.row("center","Placement").append(center);
    file.onchange=async()=>{
      const chosen=file.files?.[0]; if(!chosen)return;
      const version=++this.fileVersion;
      this.meshSource=undefined;this.centered=false;this.change();
      try{
        const format=chosen.name.split(".").pop()?.toLowerCase();
        if(format!=="3mf"&&format!=="stl"&&format!=="obj")throw Error("Choose an STL, OBJ or 3MF file.");
        const base64=await fileBase64(chosen);
        if(version!==this.fileVersion||this.closed)return;
        this.meshSource={sceneId:this.scene.id,filename:chosen.name,format,base64};this.change();
      }catch(error){if(version===this.fileVersion)this.callbacks.status(String(error));}
    };
  }
  private row(id: string, label: string) {
    const row = document.createElement("label");
    row.className = "extrude-row";
    row.dataset.field = id;
    const caption = document.createElement("span");
    caption.textContent = label;
    row.append(caption);
    this.panel.querySelector(".tool-fields")!.append(row);
    return row;
  }
  private choose(id: string, label: string, options: string[][]) {
    const select = document.createElement("select");
    select.id = "pattern-" + id;
    select.setAttribute("aria-label", label);
    for (const [value, name] of options) select.add(new Option(name, value));
    this.row(id, label).append(select);
    select.onchange = () => {
      if (id === "copy") {this.slot = "source";this.items.source=[];this.selectedParts=[];}
      this.change();
    };
  }
  private toggle(id: string, label: string) {
    const box = document.createElement("input");
    box.type = "checkbox";
    box.id = "pattern-" + id;
    this.row(id, label).append(box);
    box.onchange = () => {
      if (id === "two" && !box.checked && this.slot === "second") this.slot = "axis";
      this.change();
    };
  }
  private number(id: string, label: string, dimension: FormulaDimension, initial: number) {
    const field = document.createElement("textarea");
    field.id = "pattern-" + id;
    field.rows = 1;
    field.value = String(initial);
    const row = this.row(id, label);
    row.classList.add("formula-field");
    row.append(field);
    this.fields.set(id, new FormulaInput(field, dimension, this.scene, () => this.change(true)));
  }
  private pick(slot: string, label: string) {
    const section = document.createElement("section");
    section.className = "extrude-section";
    section.dataset.field = slot;
    section.innerHTML =
      '<h3></h3><div class="extrude-pick-group"><button class="extrude-pick" type="button"><span class="extrude-pick-icon"></span><span class="extrude-pick-label"></span><span class="extrude-pick-change" hidden>Change</span></button><button type="button" class="extrude-clear">×</button></div>';
    section.querySelector("h3")!.textContent = label;
    const [pick, clear] = section.querySelectorAll("button");
    pick.id = "pick-" + slot;
    clear.id = "clear-" + slot;
    pick.setAttribute("aria-label", label);
    clear.setAttribute("aria-label", "Clear " + label);
    section.querySelector(".extrude-pick-label")!.textContent = "Select " + label.toLowerCase() + "…";
    this.panel.querySelector(".tool-fields")!.append(section);
    this.picks.set(
      slot,
      new GeometrySelector(
        this.panel,
        slot,
        () => {
          this.slot = slot;
          this.update();
          this.callbacks.changed();
        },
        () => {
          this.items[slot] = [];
          this.savedAxes.delete(slot);
          if (slot === "path") this.savedPath = undefined;
          if (slot === "pivot") this.savedPivot = undefined;
          if (slot === "source") { this.featureIds = []; this.selectedParts = []; }
          this.slot = slot;
          this.change();
        },
      ),
    );
  }
  private input(id: string) {
    return this.panel.querySelector<HTMLInputElement>("#pattern-" + id)!;
  }
  private expr<U extends FormulaUnit>(id: string) {
    return this.fields.get(id)!.expression as Formula<U>;
  }
  private get features() {
    return this.kind !== "move" && this.input("copy").value === "features";
  }
  get pickingFeatures() {
    return this.active && this.features && this.slot === "source";
  }
  get pickedPartPaths() {
    return this.occurrences.filter(part => this.input("copy").value === "instances" && this.selectedParts.includes(part.instance)).map(part => part.path);
  }
  get pickedFeatures() {
    return this.featureIds;
  }
  get selection() {
    return this.items[this.slot];
  }
  get profiles() {
    return this.items.source;
  }
  get filter(): SelectionFilter {
    if(this.kind==="meshImport")return "none";
    if (this.slot === "source" && this.input("copy").value==="sketches") return "regions";
    if (this.slot === "source" && this.input("copy").value === "instances") return "parts";
    if (this.slot === "plane") return "splitCutters";
    if (this.slot === "pivot") return "points";
    return this.slot === "source"
      ? this.features
        ? "none"
        : "bodies"
      : this.slot === "path"
        ? "curves"
        : "axis";
  }
  get ready() {
    return !!this.command && !this.pending;
  }
  pickFeature(id: string) {
    if (!this.pickingFeatures || !this.eligible.has(id)) return;
    this.featureIds = this.featureIds.includes(id)
      ? this.featureIds.filter((i) => i !== id)
      : [...this.featureIds, id];
    this.change();
  }
  pickInstance(id:string, additive=false) {
    if ((this.kind !== "move" && this.kind !== "mirror") || this.slot !== "source" ||
      !this.occurrences.some(part => part.instance === id)) return;
    this.input("copy").value = "instances";
    this.selectedParts = additive ? (this.selectedParts.includes(id) ? this.selectedParts.filter(part => part !== id) :
      [...this.selectedParts, id]) : [id];
    this.change();
  }
  async seed(items: SelectionItem[]) {
    const sketches=this.kind==="move" && !!items.length && items.every(i=>i.kind==="sketch" || i.kind==="region");
    if(sketches) this.input("copy").value="sketches";
    this.items.source = sketches ? items.map(i=>i.kind==="region"?{kind:"sketch",id:i.ref.sketchId}:i) : items.filter((i) => i.kind === "body" && (this.bodies.get(i.id)?.meshName!==undefined)===(this.kind==="meshMove"));
    this.change();
  }
  async select(item?: SelectionItem, additive = false) {
    if(item?.kind==="body" && (this.bodies.get(item.id)?.meshName!==undefined)!==(this.kind==="meshMove"))return;
    if (this.pickingFeatures || !item || !accepts(this.filter, item)) return;
    if(this.slot==="source" && this.input("copy").value==="sketches" && item.kind==="region")
      item={kind:"sketch",id:item.ref.sketchId};
    this.items[this.slot] = selectGeometry(
      this.selection,
      [item],
      additive,
      this.slot === "source" || this.slot === "path",
    );
    this.savedAxes.delete(this.slot);
    if (this.slot === "path") this.savedPath = undefined;
    if (this.slot === "pivot") this.savedPivot = undefined;
    if (["axis","pivot","plane"].includes(this.slot)) this.slot = "source";
    this.change();
  }
  private update() {
    for (const [id, picker] of this.picks) {
      if (id === "source" && this.input("copy").value === "instances") {
        picker.show(this.selectedParts.map(id => this.occurrences.find(p => p.instance === id)?.qualifiedName ?? id), id === this.slot, this.selectedParts.length ? undefined : "Select Parts…");
      } else if(id==="source" && this.input("copy").value==="sketches") picker.show(this.items.source.map(item=>item.kind==="sketch"?"Sketch "+([...this.sketches.keys()].indexOf(item.id)+1):""),id===this.slot,"Select sketches…");
      else if (id === "source" && this.features)
        picker.show(
          this.featureIds.map((f) => this.eligible.get(f) ?? f),
          id === this.slot,
          this.featureIds.length ? undefined : "Select timeline features…",
        );
      else picker.update(this.items[id], id === this.slot, this.sketches, this.bodies);
    }
    for (const row of this.panel.querySelectorAll<HTMLElement>("[data-field]")) {
      const id = row.dataset.field!;
      if(this.kind==="meshImport" || this.kind==="meshMove"){
        row.hidden=id==="copy" || (id==="sourceUnit" && this.meshSource?.format==="3mf");
        if(this.kind==="meshImport") {
          this.panel.querySelector<HTMLButtonElement>("#mesh-center")!.disabled=!this.meshSource;
          this.panel.querySelector<HTMLElement>("#mesh-filename")!.textContent=this.meshSource?.filename??"";
        }
        continue;
      }
      row.hidden = (id.startsWith("second") && !this.input("two").checked) ||
        ((id === "start" || id === "end") && this.input("mode").value !== "partial") ||
        (id.includes("Back") && !this.input(id.split("Back")[0] + "Sides").checked);
    }
  }
  private axisMissing(axis: RevolveAxis): boolean {
    if (axis.type === "sketchLine") return !this.sketches.get(axis.line.sketchId)?.curves.some(curve => curve.entity.id === axis.line.id);
    if (axis.type === "construction") return !this.scene.construction.axes.some(item => item.reference.id === axis.axis.id);
    return false;
  }
  private axis(slot: string): RevolveAxis {
    const saved = this.savedAxes.get(slot);
    if (saved) {
      if (this.axisMissing(saved)) {
        const label = this.kind === "circular" ? "Rotation axis" : slot === "second" ? "Direction 2" : "Direction 1";
        throw Error(label + " is missing. Select a replacement axis.");
      }
      return saved;
    }
    const item = this.items[slot][0];
    if (item?.kind === "axis") return { type: "construction", axis: item.ref };
    if (item?.kind === "sketchCurve") return { type: "sketchLine", line: item.ref };
    if (item?.kind === "edge") return { type: "edge", edge: item.ref };
    throw Error("Select an axis, straight sketch line or straight edge.");
  }
  private build(): Command {
    if(this.kind==="meshImport"){
      if(!this.meshSource)throw Error("Choose an STL, OBJ or 3MF file.");
      return {...this.meshSource,base64:this.meshSource.asset?undefined:this.meshSource.base64,sourceUnit:this.meshSource.format==="3mf"?undefined:this.input("sourceUnit").value as MeshImport["sourceUnit"],center:this.centered,
        translation:[this.expr("translateX"),this.expr("translateY"),this.expr("translateZ")],
        rotation:[this.expr("rotateX"),this.expr("rotateY"),this.expr("rotateZ")]};
    }
    const parts=this.input("copy").value==="instances";
    const instances=[...this.selectedParts];
    if(parts && !instances.length) throw Error("Select Parts in the viewport or navigator.");
    const source = this.features
      ? { kind: "features" as const, features: [...this.featureIds] }
      : {
          kind: "bodies" as const,
          bodies: this.items.source.flatMap((i) =>
            i.kind === "body" ? [{ sceneId: this.scene.id, id: i.id }] : [],
          ),
        };
    if (!parts && (this.features ? !this.featureIds.length : !this.items.source.length))
      throw Error(this.features ? "Select timeline features." : "Select bodies.");
    if (this.moving) {
      const item = this.items.pivot[0];
      const pivot = item?.kind === "point" ? {type:"construction" as const,point:item.ref} :
        item?.kind === "sketchPoint" ? {type:"sketch" as const,point:item.ref} :
        item?.kind === "vertex" ? {type:"vertex" as const,vertex:item.ref} : undefined;
      const copy=this.input("duplicate").checked;
      const transform:Place["transform"]={type:"move",pivot: this.savedPivot ?? pivot,
        translation:[this.expr("translateX"),this.expr("translateY"),this.expr("translateZ")],
        rotation:[this.expr("rotateX"),this.expr("rotateY"),this.expr("rotateZ")]};
      if(parts) return {type:"place",instances,transform,copy};
      if(this.input("copy").value==="sketches") return {type:"moveSketches",sketches:this.items.source.flatMap(i=>i.kind==="sketch"?[i.id]:[]),transform,copy};
      if (source.kind !== "bodies") throw Error("Select bodies to move.");
      const { pivot: movePivot, translation, rotation } = transform;
      return { sceneId: this.scene.id, bodies: source.bodies, pivot: movePivot, translation, rotation, copy };
    }
    if (this.kind === "mirror") {
      const item = this.items.plane[0];
      if (item?.kind !== "plane" && item?.kind !== "face") throw Error("Select a mirror plane or planar face.");
      const transform:Place["transform"]={type:"mirror",plane:item.kind === "face" ? item.ref : {sceneId:this.scene.id,id:item.id}};
      if(parts) return {type:"place",instances,transform,copy:true};
      return { sceneId: this.scene.id, source, plane: transform.plane };
    }
    let layout: SolidPatternLayout;
    const mode = this.input("mode").value as "spacing" | "total";
    if (this.kind === "rectangular") {
      const slots = this.input("two").checked ? ["axis", "second"] : ["axis"];
      layout = {
        type: this.kind,
        mode,
        directions: slots.map((id) => ({
          axis: this.axis(id),
          reverse: this.input(id + "Reverse").checked,
          positive: { count: this.expr(id + "Count"), length: this.expr(id + "Length") },
          ...(this.input(id + "Sides").checked
            ? { negative: { count: this.expr(id + "BackCount"), length: this.expr(id + "BackLength") } }
            : {}),
        })),
      };
    } else if (this.kind === "circular") {
      const mode = this.input("mode").value as "full" | "partial";
      layout = {
        type: this.kind,
        axis: this.axis("axis"),
        mode,
        count: this.expr("count"),
        ...(mode === "partial" ? { startAngle: this.expr("start"), endAngle: this.expr("end") } : {}),
      };
    } else {
      const curves =
        this.savedPath ??
        this.items.path.map((i): ConstructionCurve => {
          if (i.kind === "edge") return { type: "edge", edge: i.ref };
          if (i.kind==="helix")return {type:"helix",helix:{sceneId:this.scene.id,id:i.id}};
          if (i.kind === "sketchCurve") return { type: "sketch", curve: i.ref };
          throw Error("Select a path curve.");
        });
      if (!curves.length) throw Error("Select a path.");
      layout = {
        type: "line",
        mode,
        path: { curves, reverse: this.input("reverse").checked },
        count: this.expr("count"),
        distance: this.expr("distance"),
        orientation: this.input("orientation").value as "keep" | "tangent",
      };
    }
    return { sceneId: this.scene.id, source, layout };
  }
  async load(feature: ToolInput) {
    this.editFeature = feature.id;
    let layout:SolidPatternLayout;
    if(feature.operation.type==="meshImport"){
      const input=feature.operation.inputs;
      this.meshSource=input;this.centered=!!input.center;this.input("sourceUnit").value=input.sourceUnit??"mm";
      ["X","Y","Z"].forEach((a,i)=>{this.fields.get("translate"+a)!.load(input.translation?.[i]??0);this.fields.get("rotate"+a)!.load(input.rotation?.[i]??0);});
      this.change();return;
    }
    if(feature.operation.type==="part" && (feature.operation.inputs.action.type==="place" || feature.operation.inputs.action.type==="moveSketches")) {
      const action=feature.operation.inputs.action;
      if(action.type==="place") {
        this.input("copy").value="instances";
        this.selectedParts = [...action.instances];
      } else {
        this.input("copy").value="sketches";
        this.items.source=action.sketches.map(id=>({kind:"sketch",id}));
      }
      layout={type:"transform",copy:action.copy,transform:action.transform};
    } else if (feature.operation.type === "move" || feature.operation.type==="meshMove") {
      const { bodies, copy, pivot, translation, rotation } = feature.operation.inputs;
      this.input("copy").value = "bodies";
      this.items.source = bodies.map(b => ({ kind: "body", id: b.id }));
      layout = { type: "transform", copy: !!copy, transform: { type: "move", pivot, translation, rotation } };
    } else if (feature.operation.type === "mirror") {
      const { source, plane } = feature.operation.inputs;
      this.input("copy").value = source.kind;
      if (source.kind === "features") this.featureIds = [...source.features];
      else this.items.source = source.bodies.map(b => ({ kind: "body", id: b.id }));
      layout = { type: "transform", copy: true, transform: { type: "mirror", plane } };
    } else if (feature.operation.type==="pattern") {
      const source=feature.operation.parameters.source;
      layout=feature.operation.parameters.layout;
      this.input("copy").value = source.kind;
      if (source.kind === "features") this.featureIds = [...source.features];
      else this.items.source = source.bodies.map((b) => ({ kind: "body", id: b.id }));
    } else throw Error("Expected a placement or pattern");
    const loadAxis = (slot: string, axis: RevolveAxis) => {
      this.savedAxes.set(slot, axis);
      if (this.axisMissing(axis)) {
        this.slot = slot;
        this.items[slot] = [];
        return;
      }
      this.items[slot] = [
        axis.type === "edge"
          ? { kind: "edge", ref: axis.edge }
          : axis.type === "sketchLine"
            ? { kind: "sketchCurve", ref: axis.line }
            : {
                kind: "axis",
                ref: axis.type === "global" ? this.scene.construction.builtin.axes[axis.axis] : axis.axis,
              },
      ];
    };
    if (layout.type === "transform") {
      const transform = layout.transform;
      if (transform.type === "mirror") {
        this.items.plane = ["id" in transform.plane ? {kind:"plane",id:transform.plane.id} : {kind:"face",ref:transform.plane,revision:""}];
      } else {
        this.input("duplicate").checked = layout.copy;
        const pivot = transform.pivot;
        this.savedPivot = pivot;
        this.items.pivot = !pivot ? [] : [pivot.type === "vertex" ? {kind:"vertex",ref:pivot.vertex} :
          pivot.type === "construction" ? {kind:"point",ref:pivot.point} : {kind:"sketchPoint",ref:pivot.point}];
        ["X","Y","Z"].forEach((axis,i)=>{
          this.fields.get("translate"+axis)!.load(transform.translation[i]);
          this.fields.get("rotate"+axis)!.load(transform.rotation[i]);
        });
      }
      this.change();
      return;
    }
    this.input("mode").value = layout.mode;
    if (layout.type === "rectangular") {
      this.input("two").checked = layout.directions.length === 2;
      layout.directions.forEach((dir, i) => {
        const id = i ? "second" : "axis";
        loadAxis(id, dir.axis);
        this.input(id + "Reverse").checked = !!dir.reverse;
        this.fields.get(id + "Count")!.load(dir.positive.count);
        this.fields.get(id + "Length")!.load(dir.positive.length);
        this.input(id + "Sides").checked = !!dir.negative;
        if (dir.negative) {
          this.fields.get(id + "BackCount")!.load(dir.negative.count);
          this.fields.get(id + "BackLength")!.load(dir.negative.length);
        }
      });
    } else {
      this.fields.get("count")!.load(layout.count);
      if (layout.type === "circular") {
        loadAxis("axis", layout.axis);
        if (layout.startAngle != null) this.fields.get("start")!.load(layout.startAngle);
        if (layout.endAngle != null) this.fields.get("end")!.load(layout.endAngle);
      } else {
        this.savedPath = layout.path.curves;
        this.items.path = layout.path.curves.map((c) =>
          c.type==="helix"?{kind:"helix",id:c.helix.id}:c.type === "edge" ? { kind: "edge", ref: c.edge } : { kind: "sketchCurve", ref: c.curve },
        );
        this.input("reverse").checked = !!layout.path.reverse;
        this.input("orientation").value = layout.orientation;
        this.fields.get("distance")!.load(layout.distance);
      }
    }
    this.change();
  }
  private change(live = false) {
    this.version++;
    this.command = undefined;
    this.update();
    if (!this.pending) this.task = this.preview(live);
    this.callbacks.changed(live);
  }
  private execute(command: Command, preview?: boolean) {
    const options = { editFeature: this.editFeature, preview };
    if ("type" in command) return this.transport.request("scene.parts.apply", { sceneId: this.scene.id, action: command, ...options });
    if ("filename" in command) return this.transport.request("mesh.import",{...command,...options});
    if ("bodies" in command) return this.transport.request(this.kind==="meshMove"?"mesh.move":"solid.move", { ...command, ...options });
    if ("plane" in command) return this.transport.request("solid.mirror", { ...command, ...options });
    return this.transport.request("solid.pattern", { ...command, ...options });
  }
  private async preview(live = false) {
    if (!this.active || this.closed) return;
    this.pending = true;
    if (live) await new Promise(requestAnimationFrame);
    const version = this.version;
    const failure = this.panel.querySelector<HTMLElement>("#pattern-error")!;
    try {
      if (!this.active || this.closed) return;
      const command = this.build();
      if (this.moving) {
        // build() has read each expression, including any programmatic edits.
        const unresolved = [...this.fields.values()].filter(field => field.needsEvaluation);
        if (unresolved.length) await Promise.all(unresolved.map(field => field.evaluate()));
      }
      if (!this.active || this.closed || version !== this.version) return;
      const result = await this.execute(command, true);
      if (!this.active || this.closed || version !== this.version) return;
      if (!("revision" in result)) throw Error("Expected a feature preview.");
      const op = result.operation;
      const move = (op.type === "move" || op.type==="meshMove") && op.resolved
        ? { matrix: op.resolved, copy: !!op.inputs.copy } : undefined;
      const sources = op.type === "move" || op.type==="meshMove" ? op.inputs.bodies.map(body => this.bodies.get(body.id)) : [];
      const reuse = move && sources.every(proxy => proxy !== undefined);
      const proxies = reuse ? sources.filter(proxy => proxy !== undefined) : await Promise.all(
        [...result.newSolids, ...result.affectedSolids,...result.newMeshes??[],...result.affectedMeshes??[]].map(body =>
          this.scene.getProxyFor(body, { preview: true, revision: result.revision }),
        ),
      );
      if (this.version === version) {
        if(op.type==="meshImport"){
          this.meshSource={...this.meshSource!,asset:op.inputs.asset};
          this.command={...op.inputs,base64:undefined};
        }else this.command = command;
        this.callbacks.previewInstances(op.type==="part" && (op.inputs.action.type==="place" || op.inputs.action.type==="moveSketches") ? op.inputs.action : undefined);
        if(this.moving) this.showHandles();
        failure.textContent = "";
        this.callbacks.preview(
          proxies,
          result.removedSolids.map((b) => b.id),
          reuse ? move : undefined,
        );
      }
    } catch (error) {
      if (this.version === version) {
        this.callbacks.handles();
        this.callbacks.previewInstances();
        this.callbacks.preview();
        failure.textContent = error instanceof Error ? error.message : String(error);
        if(this.meshSource?.base64) this.meshSource.asset=undefined;
        await this.callbacks.discardPreview();
      }
    } finally {
      this.pending = false;
      if (this.active && !this.closed && this.version !== version) this.task = this.preview();
      else this.callbacks.changed(true);
    }
  }
  private showHandles() {
    const p = this.items.pivot[0];
    let origin: [number,number,number] = this.input("copy").value === "instances"
      ? this.occurrences.find(part => part.instance === this.selectedParts[0])?.origin ?? [0,0,0] : [0,0,0];
    if(p?.kind==="point") origin=this.scene.construction.points.find(item=>item.reference.id===p.ref.id)?.position ?? origin;
    if(p?.kind==="sketchPoint") origin=this.sketches.get(p.ref.sketchId)?.points.find(item=>item.entity.id===p.ref.id)?.position ?? origin;
    if(p?.kind==="vertex") {
      const body=this.bodies.get(p.ref.bodyId);
      origin=body?.meshName!==undefined ? Array.from(body.positions.slice(p.ref.vertexId*3,p.ref.vertexId*3+3)) as [number,number,number]
        : body?.vertices.find(item=>item.vertex.vertexId===p.ref.vertexId)?.position ?? origin;
    }
    origin=["X","Y","Z"].map((axis,i)=>origin[i]+this.fields.get("translate"+axis)!.value) as [number,number,number];
    const directions:[number,number,number][]=[[1,0,0],[0,1,0],[0,0,1]];
    const handles:ToolHandle[]=[];
    for(const [i,axis] of ["X","Y","Z"].entries()) for(const prefix of ["translate","rotate"]) {
      const field=this.fields.get(prefix+axis)!;
      handles.push({id:prefix+axis,label:prefix+" "+axis,kind:prefix==="translate"?"length":"angle",style:"move",
        origin,direction:directions[prefix==="rotate"?(i+1)%3:i],tangent:directions[prefix==="rotate"?(i+2)%3:(i+1)%3],value:field.value,unit:field.unit,
        activate:()=>{field.input.focus({preventScroll:true});field.input.select();},
        change:value=>field.setFromHandle(value)});
    }
    this.callbacks.handles(handles);
  }
  get reviewInputs() {
    return this.command && "type" in this.command ? {sceneId: this.scene.id, action: this.command} : this.command;
  }
  async apply() {
    if (!this.command || !this.ready) throw Error("Wait for a valid pattern preview.");
    return this.execute(this.command);
  }
  async cancel() {
    this.close(false);
    await this.task;
    await this.callbacks.discardPreview();
  }
  suspend() {
    this.active = false;
    this.version++;
  }
  resume() {
    this.active = true;
    this.change();
  }
  close(discard = true) {
    this.closed = true;
    this.version++;
    for (const f of this.fields.values()) f.invalidate();
    if (discard)
      void this.task?.then(() => this.callbacks.discardPreview()).catch((e) => this.callbacks.status(String(e)));
  }
}
