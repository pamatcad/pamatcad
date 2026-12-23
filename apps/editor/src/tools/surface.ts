import {Vector3} from "three";
import type {
  AxisGeometry,
  BodyProxy,
  ConstructionCurve,
  ConstructionPath,
  FaceRef,
  Feature,
  Formula,
  FormulaDimension,
  FormulaUnit,
  LengthUnit,
  Parameters,
  Scene,
  SketchProxy,
  RevolveAxis,
  SurfaceExtendMode,
  SurfaceNetInfo,
  SurfaceExtrude,
  PlaneFrame,
  SurfacePoleChange,
  Transport,
} from "@pamatcad/sdk";
import {FormulaInput} from "../formula-input";
import {GeometrySelector} from "../geometry-selector";
import {accepts, selectionKey, type SelectionFilter, type SelectionItem} from "../selection";
import type {ToolInput} from "../tool-window";
import type {ToolHandle} from "../tool-handles";
import depthArrow from "../icons/handle-extrude-depth.svg?raw";
import "./surface.css";

const methods = {
  surfacePatch: "surface.patch",
  surfaceExtrude: "surface.extrude",
  surfaceSweep: "surface.sweep",
  surfaceRevolve: "surface.revolve",
  surfaceLoft: "surface.loft",
  surfaceTrim: "surface.trim",
  surfaceStitch: "surface.stitch",
  surfaceUnstitch: "surface.unstitch",
  surfaceMoveFaces: "surface.moveFaces",
  surfaceDeleteFaces: "surface.deleteFaces",
  surfaceReverseNormals: "surface.reverseNormals",
  surfaceExtend: "surface.extend",
  surfaceCutByPlane: "surface.cutByPlane",
  surfaceEditControlPoints: "surface.editControlPoints",
} as const;
export type SurfaceKind = keyof typeof methods;
export const surfaceKinds = Object.keys(methods) as SurfaceKind[];
export function isSurfaceTool(name?: string): name is SurfaceKind {
  return !!name && Object.hasOwn(methods, name);
}

type Request = Parameters<(typeof methods)[SurfaceKind]>;
type XYZ = [number, number, number];
type Callbacks = {
  changed(live?: boolean): void;
  discardPreview(): Promise<void>;
  preview(bodies?: BodyProxy[], removed?: string[]): void;
  status(text: string): void;
  handles(items?: ToolHandle[]): void;
};
type Picker = {filter: SelectionFilter; many: boolean; selector: GeometrySelector; items: SelectionItem[]};
type Input = Formula<FormulaUnit>;
const axes = ["x", "y", "z"] as const;
const basis: XYZ[] = [
  [1, 0, 0],
  [0, 1, 0],
  [0, 0, 1],
];

export function curveOf(item: SelectionItem, sceneId: string): ConstructionCurve {
  if (item.kind === "sketchCurve") return {type: "sketch", curve: item.ref};
  if (item.kind === "edge") return {type: "edge", edge: item.ref};
  if (item.kind === "helix") return {type: "helix", helix: {sceneId, id: item.id}};
  throw Error("Pick a sketch curve or edge");
}
export function selectionForCurve(c: ConstructionCurve): SelectionItem {
  return c.type === "edge"
    ? {kind: "edge", ref: c.edge}
    : c.type === "sketch"
      ? {kind: "sketchCurve", ref: c.curve}
      : {kind: "helix", id: c.helix.id};
}

export function surfaceLabel(item: SelectionItem, bodies: Map<string, BodyProxy>) {
  if (item.kind !== "body" && item.kind !== "edge" && item.kind !== "face") return;
  const id = item.kind === "body" ? item.id : item.ref.bodyId;
  const proxy = bodies.get(id);
  if (proxy?.kind !== "surface") return;
  const number = proxy.surfaceNumber ?? [...bodies.values()].filter((p) => p.kind === "surface").indexOf(proxy) + 1;
  const label = "Surface " + number;
  if (item.kind === "body") return label;
  if (item.kind === "edge") return label + ", edge " + (item.ref.edgeId + 1);
  const ref = item.ref;
  const face = "faceKey" in ref ? proxy.faces.findIndex((f) => f.faceKeys.includes(ref.faceKey)) + 1 : 0;
  return face ? label + ", face " + face : label;
}

export function appendCurveSamples(
  item: SelectionItem,
  scene: Scene,
  sketches: Map<string, SketchProxy>,
  bodies: Map<string, BodyProxy>,
  segments?: number[],
  points?: number[][]
) {
  let samples: XYZ[] | undefined;
  if (item.kind === "sketchCurve") {
    const sketch = sketches.get(item.ref.sketchId);
    samples = sketch?.curves.find((c) => c.entity.id === item.ref.id)?.points;
  } else if (item.kind === "edge") {
    const proxy = bodies.get(item.ref.bodyId);
    const edge = proxy?.edges.find((e) => e.edge.edgeId === item.ref.edgeId);
    if (proxy && edge) {
      samples = [];
      for (let i = 0; i < edge.pointCount; i++) {
        const offset = (edge.firstPoint + i) * 3,
          p = proxy.edgePoints;
        samples.push([p[offset], p[offset + 1], p[offset + 2]]);
      }
      if (edge.closed && samples.length) samples.push(samples[0]);
    }
  } else if (item.kind === "helix") {
    samples = scene.construction.helices.find((h) => h.reference.id === item.id)?.points;
  }
  if (!samples?.length) {
    // A saved boundary can still resolve in the kernel without a display proxy.
    if (!points) return;
    throw Error("Select an available curve or edge.");
  }
  for (let i = 0; i < samples.length; i++) {
    points?.push(samples[i]);
    if (segments && i) segments.push(...samples[i - 1], ...samples[i]);
  }
}

// The Extrude panel owns starts, sides, formula controls and handles. Surface
// profiles supply curves and a display frame, never solid regions or caps.
export class SurfaceExtrudeProfile {
  private bound = new Map<string, ConstructionCurve>();
  private custom?: XYZ;
  private axis: HTMLSelectElement;
  private order: HTMLSelectElement;
  constructor(
    panel: HTMLElement,
    private scene: Scene,
    private sketches: Map<string, SketchProxy>,
    private bodies: Map<string, BodyProxy>
  ) {
    panel.querySelector<HTMLElement>("#extrude-profiles-heading")!.textContent = "Curves";
    panel.querySelector<HTMLElement>("#pick-profiles .extrude-pick-label")!.textContent = "Select curves…";
    panel.querySelector("#pick-profiles")!.setAttribute("aria-label", "Select curves");
    panel.querySelector("#clear-profiles")!.setAttribute("aria-label", "Clear curves");
    panel.querySelector("#extrude-result-heading")!.parentElement!.hidden = true;
    panel.querySelector<HTMLInputElement>("#extrude-mode")!.value = "newBody";
    this.axis = panel.querySelector("#surface-direction")!;
    this.order = panel.querySelector("#surface-profileDirection")!;
    this.axis.parentElement!.hidden = this.order.parentElement!.hidden = false;
  }
  load(input: SurfaceExtrude) {
    this.order.value = input.profile.reverse ? "Reverse" : "Forward";
    if (input.direction) {
      const index = basis.findIndex((v) => v.every((n, i) => n === input.direction![i]));
      if (index < 0) {
        this.custom = input.direction;
        this.axis.add(new Option("Saved vector", "custom"));
        this.axis.value = "custom";
      } else this.axis.value = axes[index];
    }
    return input.profile.curves.map((c) => {
      const item = selectionForCurve(c);
      this.bound.set(selectionKey(item), c);
      return item;
    });
  }
  label(item: SelectionItem) {
    if (item.kind === "sketchCurve") {
      const index = (this.sketches.get(item.ref.sketchId)?.curves ?? []).findIndex((c) => c.entity.id === item.ref.id);
      return `Curve ${index + 1}, Sketch ${[...this.sketches.keys()].indexOf(item.ref.sketchId) + 1}`;
    }
    return surfaceLabel(item, this.bodies);
  }
  build(items: SelectionItem[], points: number[][], segments?: number[]) {
    const direction = this.axis.value === "custom" ? this.custom : basis[axes.findIndex((a) => a === this.axis.value)];
    let frame: PlaneFrame | undefined;
    const curves = items.map((item) => {
      if (item.kind === "sketchCurve") frame ??= this.sketches.get(item.ref.sketchId)?.frame;
      appendCurveSamples(item, this.scene, this.sketches, this.bodies, segments, points);
      return this.bound.get(selectionKey(item)) ?? curveOf(item, this.scene.id);
    });
    if (direction) {
      const n = new Vector3(...direction).normalize();
      const u = Math.abs(n.x) < 0.8 ? new Vector3(1, 0, 0) : new Vector3(0, 1, 0);
      u.addScaledVector(n, -n.dot(u)).normalize();
      frame = {normal: n.toArray(), u: u.toArray(), v: n.clone().cross(u).toArray(), origin: points[0] as XYZ};
    }
    if (!frame) throw Error("Choose a direction for the selected edges.");
    return {frame, profile: {curves, reverse: this.order.value === "Reverse" || undefined}, direction};
  }
}

export class SurfaceTool {
  private pickers = new Map<string, Picker>();
  private fields = new Map<string, FormulaInput>();
  private values = new Map<string, HTMLSelectElement | HTMLInputElement>();
  private slot = "";
  private boundCurves = new Map<string, ConstructionCurve>();
  private running = false;
  private active = true;
  private version = 0;
  private task?: Promise<void>;
  private request?: Request;
  private options: HTMLElement;
  private selections: HTMLElement;
  private parameters: HTMLElement;
  private error: HTMLElement;
  private hint: HTMLElement;
  private inputNet?: SurfaceNetInfo;
  private net?: SurfaceNetInfo;
  private netKey = "";
  private selected = new Set<number>();
  private changes = new Map<string, SurfacePoleChange>();
  private loaded?: Extract<Feature["operation"], {type: SurfaceKind}>;
  private keep?: XYZ;
  private extendInput?: HTMLTextAreaElement;
  private savedDirection?: RevolveAxis;
  editFeature?: string;

  constructor(
    readonly kind: Exclude<SurfaceKind, "surfaceExtrude" | "surfaceRevolve" | "surfaceLoft" | "surfaceMoveFaces">,
    panel: HTMLElement,
    private scene: Scene,
    private transport: Transport,
    private sketches: Map<string, SketchProxy>,
    private bodies: Map<string, BodyProxy>,
    private callbacks: Callbacks
  ) {
    this.options = panel.querySelector("#surface-options")!;
    this.selections = panel.querySelector("#surface-selections")!;
    this.parameters = panel.querySelector("#surface-parameters")!;
    this.error = panel.querySelector("#surface-error")!;
    this.hint = panel.querySelector("#selection-hint")!;
    this.setup();
  }

  get filter(): SelectionFilter {
    return this.pickers.get(this.slot)?.filter ?? "none";
  }
  get selection() {
    return [...this.pickers].flatMap(([key, p]) =>
      key === "direction" && this.value("extension") !== "Straight" ? [] : p.items
    );
  }
  get profiles() {
    return this.selection;
  }
  get pending() {
    return this.running;
  }
  get ready() {
    return !!this.request && !this.running;
  }
  get reviewInputs() {
    return this.request;
  }

  private row(host: HTMLElement, label: string, control: HTMLElement) {
    const row = document.createElement("label");
    row.className = "extrude-row";
    control.setAttribute("aria-label", label);
    row.append(label, control);
    host.append(row);
  }
  private choice(key: string, label: string, options: string[], initial = options[0]) {
    const select = document.createElement("select");
    select.id = "surface-" + key;
    for (const text of options) select.add(new Option(text, text));
    select.value = initial;
    select.onchange = () => {
      if (key === "extension" && select.value !== "Straight") this.slot = "edge";
      if (key === "mode") {
        const target = this.items("body");
        this.loaded = undefined;
        this.callbacks.handles();
        this.setup(select.value);
        if (this.kind === "surfaceTrim" && target.length) {
          this.pickers.get("body")!.items = target;
          this.slot = select.value === "Sketch" ? "boundary" : "cutter";
        }
      }
      this.change();
    };
    this.row(this.options, label, select);
    this.values.set(key, select);
  }
  private count(key: string, label: string, initial: number, min = 1, max = 64) {
    const input = document.createElement("input");
    input.type = "number";
    input.min = String(min);
    input.max = String(max);
    input.value = String(initial);
    input.id = "surface-" + key;
    input.oninput = () => this.change();
    this.row(this.parameters, label, input);
    this.values.set(key, input);
  }
  private field(key: string, label: string, value: Input, dimension: FormulaDimension = "length") {
    const input = document.createElement("textarea");
    input.rows = 1;
    input.id = "surface-" + key;
    this.row(this.parameters, label, input);
    const field = new FormulaInput(input, dimension, this.scene, () => {
      if (this.kind === "surfaceEditControlPoints" && ["x", "y", "z", "weight"].includes(key)) this.savePoles(key);
      this.change();
    });
    field.load(value);
    this.fields.set(key, field);
  }
  private picker(key: string, title: string, filter: SelectionFilter, many = false, items: SelectionItem[] = []) {
    const slot = "surface-" + key;
    const block = document.createElement("div");
    block.innerHTML =
      '<h3></h3><div class="extrude-pick-group"><button class="extrude-pick" type="button"><span class="extrude-pick-icon" aria-hidden="true"></span><span class="extrude-pick-label"></span><span class="extrude-pick-change" hidden>Change</span></button><button type="button" class="extrude-clear">×</button></div>';
    block.querySelector("h3")!.textContent = title;
    block.querySelector(".extrude-pick-label")!.textContent = "Select " + title.toLowerCase() + "…";
    const [pick, clear] = block.querySelectorAll("button");
    pick.id = "pick-" + slot;
    clear.id = "clear-" + slot;
    pick.setAttribute("aria-label", "Select " + title);
    clear.setAttribute("aria-label", "Clear " + title);
    this.selections.append(block);
    const selector = new GeometrySelector(
      block,
      slot,
      () => {
        this.slot = key;
        this.update();
        this.callbacks.changed();
      },
      () => {
        this.slot = key;
        this.pickers.get(key)!.items = [];
        if (key === "direction") this.savedDirection = undefined;
        this.change();
      },
      (item) =>
        item.kind === "axis"
          ? this.scene.construction.axes.find((a) => a.reference.id === item.ref.id)?.name
          : surfaceLabel(item, this.bodies)
    );
    this.pickers.set(key, {selector, items, filter, many});
    if (!this.slot) this.slot = key;
  }
  private setup(mode?: string) {
    this.fields.forEach((f) => f.invalidate());
    this.fields.clear();
    this.pickers.clear();
    this.values.clear();
    this.slot = "";
    this.boundCurves.clear();
    this.options.replaceChildren();
    this.selections.replaceChildren();
    this.parameters.replaceChildren();
    const op = this.loaded;
    const curveItem = (curve: ConstructionCurve) => {
      const item = selectionForCurve(curve);
      this.boundCurves.set(selectionKey(item), curve);
      return item;
    };
    const face = (ref: FaceRef): SelectionItem => ({
      kind: "face",
      ref,
      revision: this.bodies.get(ref.bodyId)?.revision ?? "",
    });
    const body = (b: {id: string}): SelectionItem => ({kind: "body", id: b.id});
    const support = (s: {id: string} | FaceRef): SelectionItem => ("id" in s ? {kind: "plane", id: s.id} : face(s));
    const profile = (p?: ConstructionPath) => {
      this.picker("profile", "Section", "curves", true, p?.curves.map(curveItem));
      this.choice("profileDirection", "Section order", ["Forward", "Reverse"], p?.reverse ? "Reverse" : "Forward");
    };
    const target = () =>
      this.picker("body", "Surface", "bodies", false, op && "body" in op.inputs ? [body(op.inputs.body)] : []);
    switch (this.kind) {
      case "surfacePatch": {
        const input = op?.type === "surfacePatch" ? op.inputs : undefined;
        const grid = input?.grid;
        mode ??= grid ? "Grid" : input?.net ? "Explicit net" : "Boundary";
        this.choice("mode", "Mode", input?.net ? ["Explicit net", "Boundary", "Grid"] : ["Boundary", "Grid"], mode);
        if (mode === "Grid") {
          this.picker("plane", "Grid plane", "support", false, [
            support(grid?.plane ?? this.scene.construction.builtin.planes.xy),
          ]);
          this.field("width", "Width", grid?.width ?? 40);
          this.field("height", "Height", grid?.height ?? 20);
          this.field("offset", "Offset", grid?.offset ?? 0);
          this.count("u", "U points", grid?.u ?? 4, 2);
          this.count("v", "V points", grid?.v ?? 4, 2);
          this.count("degreeU", "U degree", grid?.degreeU ?? 3, 1, 25);
          this.count("degreeV", "V degree", grid?.degreeV ?? 3, 1, 25);
        } else if (mode === "Boundary") {
          this.picker("boundary", "Boundary", "curves", true, input?.boundary?.curves.map(curveItem));
          this.choice("continuity", "Continuity", ["G0", "G1", "G2"], input?.continuity?.toUpperCase());
          this.picker("supports", "Support faces", "faces", true, input?.supports?.map(face));
        }
        break;
      }
      case "surfaceSweep": {
        const input = op?.type === "surfaceSweep" ? op.inputs : undefined;
        profile(input?.profile);
        this.picker("path", "Path", "curves", true, input?.path.curves.map(curveItem));
        this.picker("guide", "Optional guide", "curves", true, input?.guide?.curves.map(curveItem));
        this.choice("orientation", "Orientation", ["Follow path", "Fixed"], input?.fixed ? "Fixed" : "Follow path");
        this.choice("reverse", "Path direction", ["Forward", "Reverse"], input?.path.reverse ? "Reverse" : "Forward");
        this.field("scale", "End scale", input?.scale ?? 1, "scalar");
        break;
      }
      case "surfaceTrim": {
        const input = op?.type === "surfaceTrim" ? op.inputs : undefined;
        target();
        this.keep = input?.keep;
        mode ??= input?.cutter ? "Surface" : "Sketch";
        this.choice("mode", "Cutter", ["Sketch", "Surface"], mode);
        if (mode === "Sketch") {
          this.picker("boundary", "Cutting boundary", "curves", true, input?.boundary?.curves.map(curveItem));
          this.choice("keep", "Keep", ["Outside", "Inside"], input?.inside ? "Inside" : "Outside");
        } else {
          this.picker("cutter", "Cutting surface", "bodies", false, input?.cutter ? [body(input.cutter)] : []);
          this.picker("keep", "Region to keep", "faces");
        }
        break;
      }
      case "surfaceStitch":
        this.picker("bodies", "Surfaces", "bodies", true, op?.type === "surfaceStitch" ? op.inputs.bodies.map(body) : []);
        this.field(
          "tolerance",
          "Tolerance",
          op?.type === "surfaceStitch" ? (op.inputs.tolerance ?? "0.000001 mm") : "0.000001 mm"
        );
        break;
      case "surfaceDeleteFaces":
      case "surfaceUnstitch":
        this.picker(
          "faces",
          this.kind === "surfaceDeleteFaces" ? "Faces to delete" : "Faces to detach",
          "faces",
          true,
          op?.type === "surfaceUnstitch" || op?.type === "surfaceDeleteFaces" ? op.inputs.faces.map(face) : []
        );
        break;
      case "surfaceReverseNormals":
        target();
        break;
      case "surfaceExtend": {
        const input = op?.type === "surfaceExtend" ? op.inputs : undefined;
        const modes = ["Natural", "Straight", "Tangent"];
        this.choice(
          "extension",
          "Mode",
          modes,
          modes.find((m) => m.toLowerCase() === input?.mode)
        );
        this.picker("edge", "Free edge", "surfaceEdges", false, input ? [curveItem(input.edge)] : []);
        const dir = (this.savedDirection = input?.direction);
        const direction: SelectionItem[] = [];
        if (dir?.type === "global") direction.push({kind: "axis", ref: this.scene.construction.builtin.axes[dir.axis]});
        if (dir?.type === "construction") direction.push({kind: "axis", ref: dir.axis});
        if (dir?.type === "edge") direction.push({kind: "edge", ref: dir.edge});
        if (dir?.type === "sketchLine") direction.push({kind: "sketchCurve", ref: dir.line});
        this.picker("direction", "Direction (optional)", "axis", false, direction);
        this.field("distance", "Distance", input?.distance ?? 10);
        this.extendInput = document.createElement("textarea");
        this.extendInput.id = "surface-canvas-distance";
        this.extendInput.className = "tool-handle-input extrude-field";
        this.extendInput.rows = 1;
        this.extendInput.setAttribute("aria-label", "Extension distance formula");
        this.fields.get("distance")!.bind(this.extendInput, () => {});
        break;
      }
      case "surfaceCutByPlane":
        target();
        this.picker(
          "plane",
          "Cutting plane",
          "splitCutters",
          false,
          op?.type === "surfaceCutByPlane" ? [support(op.inputs.plane)] : []
        );
        break;
      case "surfaceEditControlPoints": {
        const input = op?.type === "surfaceEditControlPoints" ? op.inputs : undefined;
        this.picker("face", "Face", "faces", false, input ? [face(input.face)] : []);
        this.choice("group", "Select", ["Point", "U row", "V column"]);
        for (const a of axes) this.field(a, "Move " + a.toUpperCase(), 0);
        this.field("weight", "Weight", 1, "scalar");
        const multiple =
          input &&
          [input.insertU, input.insertV, input.degreeU, input.degreeV].filter((value) => value !== undefined).length > 1;
        this.choice(
          "refine",
          "Refine",
          [...(multiple ? ["Original"] : []), "None", "Insert U", "Insert V", "Raise U degree", "Raise V degree"],
          multiple
            ? "Original"
            : input?.insertU
              ? "Insert U"
              : input?.insertV
                ? "Insert V"
                : input?.degreeU
                  ? "Raise U degree"
                  : input?.degreeV
                    ? "Raise V degree"
                    : "None"
        );
        this.field("knot", "Knot position", input?.insertU ?? input?.insertV ?? 0.5, "scalar");
        break;
      }
    }
    for (const host of [this.options, this.selections, this.parameters]) host.hidden = !host.children.length;
    this.update();
  }

  private update() {
    for (const [key, p] of this.pickers) {
      p.selector.update(
        p.items,
        key === this.slot,
        this.sketches,
        this.bodies,
        undefined,
        key === "direction" ? "Automatic" : undefined
      );
      if (key === "direction")
        this.selections.querySelector("#pick-surface-direction")!.parentElement!.parentElement!.hidden =
          this.value("extension") !== "Straight";
      if (key === "supports")
        this.selections.querySelector("#pick-surface-supports")!.parentElement!.parentElement!.hidden =
          this.value("continuity") === "G0";
    }
    const field = this.fields.get("knot");
    if (field) field.input.parentElement!.hidden = !this.value("refine").startsWith("Insert");
    for (const key of [...axes, "weight"]) {
      const field = this.fields.get(key);
      if (field) field.input.disabled = this.selected.size === 0;
    }
    if (this.kind === "surfaceExtend") {
      this.hint.textContent =
        this.slot === "direction"
          ? "Pick an axis, straight sketch line or straight edge. Clear to use Automatic."
          : "Pick a free edge and drag the distance handle.";
      return;
    }
    this.hint.textContent =
      this.filter === "curves"
        ? "Pick connected curves. Click again to remove a curve."
        : this.net
          ? "Shift-click to select more points. Unstitch to release a locked boundary."
          : "";
  }
  private value(key: string) {
    return this.values.get(key)?.value ?? "";
  }
  private items(key: string) {
    return this.pickers.get(key)?.items ?? [];
  }
  private path(key: string): ConstructionPath {
    const items = this.items(key);
    if (!items.length) throw Error("Select " + key.replace(/(\d+)/, " $1"));
    return {
      curves: items.map((item) => this.boundCurves.get(selectionKey(item)) ?? curveOf(item, this.scene.id)),
      reverse: this.value(key + "Direction") === "Reverse" || undefined,
    };
  }
  private build(): Request {
    const sceneId = this.scene.id;
    const item = (key: string) => this.items(key)[0];
    const val = (key: string) => this.fields.get(key)!.expression as Formula<LengthUnit>;
    const number = (key: string) => Number(this.value(key));
    const body = (key: string) => {
      const target = item(key);
      if (target?.kind !== "body") throw Error("Select a surface");
      return {id: target.id, sceneId};
    };
    const faces = (key: string) => this.items(key).flatMap((f) => (f.kind === "face" ? [f.ref] : []));
    switch (this.kind) {
      case "surfacePatch": {
        if (this.value("mode") === "Explicit net" && this.loaded?.type === "surfacePatch") return this.loaded.inputs;
        if (this.value("mode") === "Grid") {
          const plane = item("plane");
          if (plane?.kind !== "plane") throw Error("Select a construction plane");
          return {
            sceneId,
            grid: {
              plane: {sceneId, id: plane.id},
              width: val("width"),
              height: val("height"),
              offset: val("offset"),
              u: number("u"),
              v: number("v"),
              degreeU: number("degreeU"),
              degreeV: number("degreeV"),
            },
          };
        }
        const continuity = this.value("continuity").toLowerCase() as "g0" | "g1" | "g2";
        return {
          sceneId,
          boundary: this.path("boundary"),
          continuity,
          supports: continuity === "g0" ? undefined : faces("supports"),
          points: this.loaded?.type === "surfacePatch" ? this.loaded.inputs.points : undefined,
        };
      }
      case "surfaceSweep":
        return {
          sceneId,
          profile: this.path("profile"),
          path: {...this.path("path"), reverse: this.value("reverse") === "Reverse"},
          fixed: this.value("orientation") === "Fixed",
          guide: this.items("guide").length ? this.path("guide") : undefined,
          scale: this.fields.get("scale")!.expression as Formula<"scalar">,
        };
      case "surfaceStitch":
        return {
          sceneId,
          bodies: this.items("bodies").flatMap((b) => (b.kind === "body" ? [{sceneId, id: b.id}] : [])),
          tolerance: val("tolerance"),
        };
      case "surfaceDeleteFaces":
      case "surfaceUnstitch":
        return {sceneId, faces: faces("faces")};
      case "surfaceReverseNormals":
        return {sceneId, body: body("body")};
      case "surfaceTrim":
        return this.value("mode") === "Sketch"
          ? {sceneId, body: body("body"), boundary: this.path("boundary"), inside: this.value("keep") === "Inside"}
          : {sceneId, body: body("body"), cutter: body("cutter"), keep: this.keep};
      case "surfaceCutByPlane": {
        const plane = item("plane");
        if (plane?.kind !== "plane" && plane?.kind !== "face") throw Error("Select a plane or planar face");
        return {sceneId, body: body("body"), plane: plane.kind === "plane" ? {sceneId, id: plane.id} : plane.ref};
      }
      case "surfaceExtend": {
        const mode = this.value("extension").toLowerCase() as SurfaceExtendMode;
        const pick = item("direction");
        let direction: RevolveAxis | undefined;
        if (mode === "straight" && pick) {
          if (this.savedDirection) direction = this.savedDirection;
          else if (pick.kind === "axis") direction = {type: "construction", axis: pick.ref};
          else if (pick.kind === "sketchCurve") direction = {type: "sketchLine", line: pick.ref};
          else if (pick.kind === "edge") direction = {type: "edge", edge: pick.ref};
        }
        return {sceneId, edge: this.path("edge").curves[0], distance: val("distance"), mode, direction};
      }
      case "surfaceEditControlPoints": {
        if (!this.inputNet || !faces("face").length) throw Error("Select a face");
        const mode = this.value("refine"),
          knot = this.fields.get("knot")!.value;
        const loaded = this.loaded?.type === "surfaceEditControlPoints" ? this.loaded.inputs : undefined;
        if (mode === "Original" && loaded)
          return {...loaded, sceneId, face: faces("face")[0], changes: [...this.changes.values()]};
        if (mode === "None" && !this.changes.size) throw Error("Move a point, adjust its weight or refine the grid");
        return {
          sceneId,
          face: faces("face")[0],
          layout: this.inputNet.layout,
          changes: [...this.changes.values()],
          insertU: mode === "Insert U" ? knot : undefined,
          insertV: mode === "Insert V" ? knot : undefined,
          degreeU: mode === "Raise U degree" ? this.inputNet.net.degreeU + 1 : undefined,
          degreeV: mode === "Raise V degree" ? this.inputNet.net.degreeV + 1 : undefined,
        };
      }
    }
  }

  async seed(items: SelectionItem[]) {
    for (const item of items) await this.select(item, true);
    if (!items.length) this.change();
  }
  async load(feature: ToolInput) {
    if (feature.operation.type !== this.kind) throw Error("Wrong Surface operation");
    this.loaded = feature.operation as typeof this.loaded;
    this.editFeature = feature.id;
    this.setup();
    this.change();
  }
  async select(item?: SelectionItem, additive = false, world?: XYZ) {
    if (!item || !this.active) return;
    const picker = this.pickers.get(this.slot);
    if (!picker) return;
    if (picker.filter === "bodies" && (item.kind === "face" || item.kind === "edge"))
      item = {kind: "body", id: item.ref.bodyId};
    if (picker.filter === "curves" && item.kind === "sketch") {
      const sketch = this.sketches.get(item.id);
      if (!sketch) return;
      picker.items = sketch.curves.filter((c) => !c.construction).map((c) => ({kind: "sketchCurve", ref: c.entity}));
    } else {
      if (!accepts(picker.filter, item)) return;
      if (picker.filter === "surfaceEdges" && item.kind === "edge" && this.bodies.get(item.ref.bodyId)?.kind !== "surface")
        return;
      if (this.slot === "direction") this.savedDirection = undefined;
      if (this.kind === "surfaceTrim" && (this.slot === "body" || this.slot === "cutter")) {
        this.keep = undefined;
        const region = this.pickers.get("keep");
        if (region) region.items = [];
      }
      if (this.slot === "keep") {
        const target = this.items("body")[0];
        if (!world || item.kind !== "face" || target?.kind !== "body" || target.id !== item.ref.bodyId) {
          this.error.textContent = "Pick the region to keep on the target surface";
          return;
        }
        this.keep = world;
      }
      const key = selectionKey(item);
      const idx = picker.items.findIndex((p) => selectionKey(p) === key);
      if (!picker.many) picker.items = [item];
      else if (idx >= 0) picker.items.splice(idx, 1);
      else picker.items.push(item);
    }
    if (!picker.many && !additive && this.kind !== "surfaceExtend") {
      const keys = [...this.pickers.keys()],
        next = keys[keys.indexOf(this.slot) + 1];
      if (next) this.slot = next;
    }
    this.change();
  }
  private savePoles(key: string) {
    if (!this.net || !this.selected.size) return;
    for (const id of this.selected) {
      const u = Math.floor(id / this.net.net.v),
        v = id % this.net.net.v;
      const index = [u, v].join();
      const delta = this.changes.get(index) ?? {u, v};
      this.changes.set(index, {...delta, [key]: this.fields.get(key)!.expression});
    }
  }
  private selectPole(id: number, additive: boolean) {
    if (!this.net) return;
    const {locked, net} = this.net;
    const group = this.value("group");
    const disabled = new Set(locked);
    if (!additive) this.selected.clear();
    const remove = this.selected.has(id);
    net.poles.forEach((_, i) => {
      if (disabled.has(i)) return;
      if (
        i === id ||
        (group === "U row" && Math.floor(i / net.v) === Math.floor(id / net.v)) ||
        (group === "V column" && i % net.v === id % net.v)
      ) {
        if (remove) this.selected.delete(i);
        else this.selected.add(i);
      }
    });
    const delta = this.changes.get([Math.floor(id / net.v), id % net.v].join());
    for (const axis of axes) this.fields.get(axis)!.load(delta?.[axis] ?? 0);
    this.fields.get("weight")!.load(delta?.weight ?? net.weights?.[id] ?? 1);
    this.update();
    this.drawNet();
  }
  private extendHandle({origin: tip, direction}: AxisGeometry) {
    const field = this.fields.get("distance")!;
    const input = this.extendInput!;
    const axis = new Vector3(...direction);
    const origin = new Vector3(...tip).addScaledVector(axis, -field.value);
    const tangent = new Vector3(...basis[Math.abs(axis.x) < 0.8 ? 0 : 1]).cross(axis).normalize();
    let old: Input;
    this.callbacks.handles([
      {
        id: "surface-extend-distance",
        label: "Extension distance",
        kind: "length",
        origin: origin.toArray(),
        direction,
        tangent: tangent.toArray(),
        value: field.value,
        min: 0.001,
        unit: field.unit,
        artwork: depthArrow,
        extrude: {side: 1, sign: 1, radius: 0},
        inputs: [{element: input, offset: [0, 0]}],
        begin: () => {
          old = field.expression;
        },
        change: (value) => field.setFromHandle(Math.max(0.001, value), input),
        finish: (cancelled) => {
          if (cancelled) {
            field.load(old);
            this.change();
          }
        },
      },
    ]);
  }
  private gridHandles() {
    const item = this.items("plane")[0];
    const frame =
      item?.kind === "plane" ? this.scene.construction.planes.find((p) => p.reference.id === item.id)?.frame : undefined;
    if (!frame) return;
    const [width, height, offset] = ["width", "height", "offset"].map((key) => this.fields.get(key)!.value);
    const point = (u: number, v: number, z: number): XYZ =>
      axes.map((_, j) => frame.origin[j] + u * frame.u[j] + v * frame.v[j] + z * frame.normal[j]) as XYZ;
    const countU = Number(this.value("u")),
      countV = Number(this.value("v"));
    const lines: number[] = [];
    for (let i = 0; i < countU; i++) {
      const u = (i * width) / (countU - 1);
      lines.push(...point(u, 0, offset), ...point(u, height, offset));
    }
    for (let j = 0; j < countV; j++) {
      const v = (j * height) / (countV - 1);
      lines.push(...point(0, v, offset), ...point(width, v, offset));
    }
    const element = document.createElement("span");
    element.className = "surface-preview-grid";
    const handles: ToolHandle[] = [
      {
        id: "surface-grid",
        label: "Control grid",
        kind: "length",
        style: "point",
        origin: point(0, 0, offset),
        direction: frame.u,
        tangent: frame.v,
        outline: lines,
        value: 0,
        unit: "mm",
        inputs: [{element, offset: [0, 0]}],
        change() {},
      },
    ];
    for (const [key, direction, tangent, origin] of [
      ["width", frame.u, frame.v, point(0, height / 2, offset)],
      ["height", frame.v, frame.u, point(width / 2, 0, offset)],
      ["offset", frame.normal, frame.u, point(width / 2, height / 2, 0)],
    ] as const) {
      const field = this.fields.get(key)!;
      let old: Input;
      handles.push({
        id: "grid-" + key,
        label: field.input.getAttribute("aria-label")!,
        kind: "length",
        origin,
        direction,
        tangent,
        value: field.value,
        unit: field.unit,
        begin: () => {
          old = field.expression;
        },
        change: (value) => field.setFromHandle(value),
        finish: (cancelled) => {
          if (cancelled) {
            field.load(old);
            this.change();
          }
        },
      });
    }
    this.callbacks.handles(handles);
  }
  private normalHandles(proxy: BodyProxy) {
    const handles: ToolHandle[] = [];
    for (const face of proxy.faces) {
      if (!face.triangleCount) continue;
      const triangle = face.firstTriangle + Math.floor(face.triangleCount / 2);
      const indices = Array.from(proxy.triangles.slice(triangle * 3, triangle * 3 + 3));
      const origin = axes.map((_, j) => indices.reduce((v, id) => v + proxy.positions[3 * id + j] / 3, 0)) as XYZ;
      const tip = axes.map((_, j) => origin[j] + proxy.normals[3 * indices[0] + j]) as XYZ;
      const arrow = document.createElement("span");
      arrow.className = "surface-normal";
      handles.push({
        id: "surface-normal-" + triangle,
        kind: "length",
        style: "point",
        label: "Normal",
        origin,
        direction: basis[0],
        tangent: basis[1],
        value: 0,
        unit: "mm",
        change() {},
        inputs: [
          {
            element: arrow,
            offset: [0, 0],
            draw: (project) => {
              const p = project(origin),
                dir = project(tip).sub(p);
              arrow.style.transform = "translate(" + p.x + "px," + p.y + "px) rotate(" + Math.atan2(dir.y, dir.x) + "rad)";
              arrow.hidden = dir.lengthSq() < 1e-8;
            },
          },
        ],
      });
    }
    this.callbacks.handles(handles);
  }
  private displayNet(info: SurfaceNetInfo) {
    // Refine precedes pole edits. The preview owns the new grid and its locks.
    const previous = this.net?.net;
    if (!previous) {
      // A reopened operation may edit a point introduced by its own refinement.
      for (const {u, v} of this.changes.values()) {
        if (u < info.net.u && v < info.net.v) this.selected.add(u * info.net.v + v);
      }
    } else if (previous.u !== info.net.u || previous.v !== info.net.v) {
      const next = new Set<number>();
      for (const id of this.selected) {
        const u = Math.floor(id / previous.v),
          v = id % previous.v;
        const index = u * info.net.v + v;
        if (u < info.net.u && v < info.net.v && !info.locked.includes(index)) next.add(index);
      }
      this.selected = next;
    }
    this.net = info;
    this.update();
    this.drawNet();
  }
  private drawNet() {
    if (!this.net || !this.active) return;
    const {net, locked} = this.net;
    const disabled = new Set(locked);
    const inactive = new Set(this.net.inactive);
    const layer = document.createElement("div");
    layer.className = "surface-net";
    const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("width", "100%");
    svg.setAttribute("height", "100%");
    layer.append(svg);
    const lines = Array.from({length: net.u + net.v}, () => {
      const line = document.createElementNS(svg.namespaceURI, "polyline");
      line.setAttribute("class", "surface-net-line");
      svg.append(line);
      return line;
    });
    const pins = net.poles.map((_, i): ToolHandle => {
      const point = document.createElement("button");
      point.type = "button";
      point.className = "surface-pole";
      const label = "Control point " + (Math.floor(i / net.v) + 1) + ", " + ((i % net.v) + 1);
      point.setAttribute("aria-label", label);
      point.disabled = disabled.has(i);
      point.dataset.tooltip = inactive.has(i)
        ? "This point has no influence inside the trim."
        : point.disabled
          ? "This point affects a shared boundary. Unstitch to move it."
          : label;
      point.setAttribute("aria-pressed", String(this.selected.has(i)));
      point.onclick = (e) => this.selectPole(i, e.shiftKey);
      return {
        id: "surface-pole-" + i,
        kind: "length",
        style: "point",
        label,
        origin: net.poles[i],
        direction: basis[0],
        tangent: basis[1],
        value: 0,
        unit: "mm",
        inputs: [{element: point, offset: [0, 0]}],
        change() {},
      };
    });
    pins[0].inputs!.push({
      element: layer,
      offset: [0, 0],
      draw: (project) => {
        const pos = pins.map((pin) => project(pin.origin).toArray().join(","));
        for (let u = 0; u < net.u; u++) lines[u].setAttribute("points", pos.slice(u * net.v, (u + 1) * net.v).join(" "));
        for (let v = 0; v < net.v; v++)
          lines[net.u + v].setAttribute("points", Array.from({length: net.u}, (_, i) => pos[i * net.v + v]).join(" "));
      },
    });
    const handles = [...pins];
    if (this.selected.size) {
      const origin = axes.map(
        (_, j) => [...this.selected].reduce((sum, i) => sum + pins[i].origin[j], 0) / this.selected.size
      ) as XYZ;
      axes.forEach((key, j) => {
        const field = this.fields.get(key)!;
        const other = this.fields.get(axes[(j + 1) % 3])!;
        for (const plane of [false, true]) {
          const label = key.toUpperCase() + (plane ? axes[(j + 1) % 3].toUpperCase() : "");
          let old: Input, second: Input;
          handles.push({
            id: "surface-move-" + label,
            origin,
            label: "Move " + label,
            kind: plane ? "plane" : "length",
            style: "move",
            axisLabel: plane ? undefined : label,
            unit: field.unit,
            direction: basis[j],
            tangent: basis[(j + 1) % 3],
            value: field.value,
            value2: other.value,
            begin: () => {
              old = field.expression;
              second = other.expression;
            },
            change: (v, w) => {
              field.setFromHandle(v);
              if (plane && w !== undefined) other.setFromHandle(w);
            },
            finish: (cancelled) => {
              if (cancelled) {
                field.load(old);
                this.savePoles(key);
                if (plane) {
                  other.load(second);
                  this.savePoles(axes[(j + 1) % 3]);
                }
                this.change();
              }
            },
          });
        }
      });
    }
    this.callbacks.handles(handles);
  }
  private async readNet() {
    const item = this.items("face")[0];
    const key = item ? selectionKey(item) : "";
    if (key === this.netKey) return;
    this.inputNet = this.net = undefined;
    this.selected.clear();
    this.changes.clear();
    this.callbacks.handles();
    this.netKey = "";
    if (item?.kind !== "face") return;
    const info = await this.transport.request("surface.controlNet", {face: item.ref});
    const current = this.items("face")[0];
    if (!this.active || !current || selectionKey(current) !== key) return;
    this.netKey = key;
    this.inputNet = info;
    const input = this.loaded?.type === "surfaceEditControlPoints" ? this.loaded.inputs : undefined;
    if (input && selectionKey({kind: "face", ref: input.face, revision: ""}) === key) {
      for (const delta of input.changes) {
        this.changes.set([delta.u, delta.v].join(), delta);
      }
      const first = input.changes[0];
      if (first) {
        for (const a of axes) this.fields.get(a)!.load(first[a] ?? 0);
        this.fields.get("weight")!.load(first.weight ?? info.net.weights?.[first.u * info.net.v + first.v] ?? 1);
      }
    }
  }
  private change() {
    this.version++;
    this.request = undefined;
    this.error.textContent = "";
    this.update();
    this.callbacks.changed();
    if (this.active && !this.running) this.task = this.preview();
  }
  private async preview() {
    const version = this.version;
    const current = () => this.active && this.version === version;
    this.running = true;
    this.callbacks.changed(true);
    try {
      if (this.kind === "surfaceEditControlPoints") await this.readNet();
      await Promise.all([...this.fields.values()].map((field) => field.evaluate()));
      if (!current()) return;
      if (
        this.kind === "surfaceEditControlPoints" &&
        this.inputNet &&
        this.value("refine") === "None" &&
        !this.changes.size
      ) {
        this.displayNet(this.inputNet);
        this.callbacks.preview();
        this.hint.textContent = this.selected.size
          ? "Drag the handles or enter a displacement or weight."
          : this.inputNet.locked.length === this.inputNet.net.poles.length
            ? "Every active point affects a shared edge. Refine the grid or Unstitch to edit this face."
            : this.inputNet.inactive?.length
              ? "Points outside the trim have no effect. Pick an unlocked point."
              : "Pick a control point or choose a refinement. Unstitch to release a shared boundary.";
        await this.callbacks.discardPreview();
        return;
      }
      const request = {...this.build(), editFeature: this.editFeature};
      const response = await this.transport.request(methods[this.kind], {...request, preview: true});
      if (!("revision" in response) || !current()) return;
      const output = [
        ...response.newSolids,
        ...response.affectedSolids,
        ...(response.newSurfaces ?? []),
        ...(response.affectedSurfaces ?? []),
      ];
      const pieces = await Promise.all(
        output.map((body) => this.scene.getProxyFor(body, {preview: true, revision: response.revision}))
      );
      if (!current()) return;
      if (response.controlNet && response.operation.type === "surfaceEditControlPoints") {
        for (const delta of response.operation.inputs.changes) this.changes.set([delta.u, delta.v].join(), delta);
        this.displayNet(response.controlNet);
      }
      if (this.kind === "surfacePatch" && this.value("mode") === "Grid") this.gridHandles();
      if (this.kind === "surfaceReverseNormals") this.normalHandles(pieces[0]);
      if (this.kind === "surfaceExtend" && response.extendHandle) this.extendHandle(response.extendHandle);
      this.request = request;
      this.callbacks.preview(
        pieces,
        [...response.removedSolids, ...(response.removedSurfaces ?? [])].map((b) => b.id)
      );
      const sheets = pieces.filter((p) => p.kind === "surface").length;
      const solids = pieces.length - sheets;
      this.hint.textContent =
        this.kind === "surfaceDeleteFaces" && !pieces.length
          ? "Remove all selected faces and their empty bodies"
          : [
              sheets && sheets + (sheets === 1 ? " surface" : " surfaces"),
              solids && solids + (solids === 1 ? " solid" : " solids"),
            ]
              .filter(Boolean)
              .join(", ");
      if (this.inputNet && response.controlNet && this.changes.size) {
        const {poles, v} = this.inputNet.net;
        const origin = new Vector3(...poles[0]);
        const normal = new Vector3(...poles[1])
          .sub(origin)
          .cross(new Vector3(...poles[v]).sub(origin))
          .normalize();
        const inPlane = (p: XYZ) => Math.abs(new Vector3(...p).sub(origin).dot(normal)) < 1e-7;
        if (normal.lengthSq() && poles.every(inPlane) && response.controlNet.net.poles.every(inPlane))
          this.hint.textContent = "The face stays flat. Move a point out of its plane to bend it.";
      }
      this.callbacks.status(this.hint.textContent);
    } catch (error) {
      if (!current()) return;
      // Keep the last valid face and its matching grid together until the draft is valid again.
      const keepGrid = this.kind === "surfaceEditControlPoints" && this.net && this.net !== this.inputNet;
      if (!keepGrid) this.callbacks.preview();
      if (this.inputNet && !this.net) this.displayNet(this.inputNet);
      // Keep the inline editor focused while the user is partway through an expression.
      if (this.kind !== "surfaceEditControlPoints" && document.activeElement !== this.extendInput) this.callbacks.handles();
      const message = error instanceof Error ? error.message : String(error);
      if (message.startsWith("Select ") || (this.kind === "surfaceStitch" && this.selection.length === 1)) {
        this.hint.textContent = this.kind === "surfaceStitch" ? "Select adjoining surfaces." : message;
      } else if (this.selection.length || this.value("mode") === "Grid") this.error.textContent = message;
      if (keepGrid) this.hint.textContent = "Showing the last valid preview.";
      else await this.callbacks.discardPreview().catch(() => {});
    } finally {
      this.running = false;
      this.callbacks.changed(true);
      if (this.active && version !== this.version) this.task = this.preview();
    }
  }
  async apply() {
    if (!this.ready || !this.request) throw Error("Wait for a valid surface preview");
    return this.transport.request(methods[this.kind], this.request);
  }
  suspend() {
    this.active = false;
    this.version++;
    this.callbacks.handles();
  }
  resume() {
    this.active = true;
    this.change();
  }
  async cancel() {
    this.close(false);
    await this.task;
    await this.callbacks.discardPreview();
  }
  close(discard = true) {
    this.suspend();
    this.fields.forEach((f) => f.invalidate());
    if (discard)
      void Promise.resolve(this.task)
        .then(() => this.callbacks.discardPreview())
        .catch((e) => this.callbacks.status(String(e)));
  }
}
