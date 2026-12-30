import {Triangle, Vector3} from "three";
import {CoreError} from "@pamatcad/sdk";
import type {
  AxisGeometry,
  BodyProxy,
  ConstructionCurve,
  ConstructionPath,
  ConstructionPointInput,
  PatchCondition,
  PatchIssue,
  LoftContinuity,
  FaceRef,
  FeaturePreview,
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
  SurfaceExtendTarget,
  SurfaceTrimCutter,
  SurfaceNetInfo,
  SurfaceExtrude,
  PlaneFrame,
  SurfacePoleChange,
  Transport,
} from "@pamatcad/sdk";
import {FormulaInput, unitScale} from "../formula-input";
import {bodyLabel, GeometrySelector, selectGeometry} from "../geometry-selector";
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
  releasedEdges(lines: XYZ[][]): void;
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
  const label = bodyLabel(id, bodies);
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
  if (!segments && !points) return samples;
  for (let i = 0; i < samples.length; i++) {
    points?.push(samples[i]);
    if (segments && i) segments.push(...samples[i - 1], ...samples[i]);
  }
  return samples;
}

// The Extrude panel owns starts, sides, formula controls and handles. Surface
// profiles supply boundary curves and a display frame.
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
    panel.querySelector<HTMLElement>("#pick-profiles .extrude-pick-label")!.textContent = "Select curves, regions or faces…";
    panel.querySelector("#extrude-result-heading")!.parentElement!.hidden = true;
    panel.querySelector<HTMLInputElement>("#extrude-mode")!.value = "newBody";
    this.axis = panel.querySelector("#surface-direction")!;
    this.order = panel.querySelector("#surface-profileDirection")!;
    this.axis.parentElement!.hidden = this.order.parentElement!.hidden = false;
  }
  load(input: SurfaceExtrude) {
    this.order.value = input.profile?.reverse ? "Reverse" : "Forward";
    if (input.direction) {
      const index = basis.findIndex((v) => v.every((n, i) => n === input.direction![i]));
      if (index < 0) {
        this.custom = input.direction;
        this.axis.add(new Option("Saved vector", "custom"));
        this.axis.value = "custom";
      } else this.axis.value = axes[index];
    }
    return (input.profile?.curves ?? []).map((c) => {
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
  build(items: SelectionItem[], points: number[][], segments: number[] | undefined, frame?: PlaneFrame) {
    const direction = this.axis.value === "custom" ? this.custom : basis[axes.findIndex((a) => a === this.axis.value)];
    const curves = items.map((item) => {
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
    return {frame, profile: curves.length ? {curves, reverse: this.order.value === "Reverse" || undefined} : undefined, direction};
  }
}

export class SurfaceTool {
  private pickers = new Map<string, Picker>();
  private fields = new Map<string, FormulaInput>();
  private values = new Map<string, HTMLSelectElement | HTMLInputElement>();
  private slot = "";
  private patchRows?: HTMLElement;
  private patchIssues: PatchIssue[] = [];
  private focusedIssue?: PatchIssue;
  private patchEdge?: string;
  private patchConditions = new Map<string, PatchCondition>();
  private patchPoints = new Map<string, ConstructionPointInput>();
  private patchGuides = new Map<string, boolean>();
  private nextGuide = 0;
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
  private poleCount?: HTMLSpanElement;
  private boxEvents?: AbortController;
  private boxDrag?: AbortController;
  private changes = new Map<string, SurfacePoleChange>();
  private loaded?: Extract<Feature["operation"], {type: SurfaceKind}>;
  private trimCutters = new Map<string, {type: SurfaceTrimCutter["type"]; block: HTMLElement; reverse?: boolean}>();
  private nextCutter = 0;
  private trimPieces: BodyProxy[] = [];
  private trimPicks = new Map<string, XYZ>();
  private savedRegions?: XYZ[];
  private regionSelector?: GeometrySelector;
  private extendInput?: HTMLTextAreaElement;
  private entireLoop?: HTMLInputElement;
  private unstitchResult?: HTMLElement;
  private normalsResult?: HTMLElement;
  private extendEdges?: number[];
  private savedDirection?: RevolveAxis;
  editFeature?: string;

  constructor(
    readonly kind: Exclude<SurfaceKind, "surfaceExtrude" | "surfaceRevolve" | "surfaceLoft" | "surfaceSweep" | "surfaceMoveFaces">,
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
    if (this.slot === "regions") return "trimRegions";
    if (this.slot === "patchSupport") return "faces";
    return this.pickers.get(this.slot)?.filter ?? "none";
  }
  get selection() {
    if (this.extendEdges?.length) {
      const first = this.items("edge")[0];
      const body = first?.kind === "edge" && this.bodies.get(first.ref.bodyId);
      if (body) {
        const ids = new Set(this.extendEdges);
        const selected: SelectionItem[] = body.edges.filter(e => ids.has(e.edge.edgeId))
          .map(e => ({kind: "edge", ref: e.edge}));
        if (selected.length) {
          if (this.error.textContent) return selected;
          const sources = this.items("edge");
          return [...selected, ...this.profiles.filter(item => !sources.includes(item))];
        }
      }
    }
    if (this.slot === "regions") {
      const keep = this.value("result") === "Keep selected";
      return this.trimPieces.filter(piece => keep !== this.trimPicks.has(piece.body.id))
        .map(piece => ({kind: "body" as const, id: piece.body.id}));
    }
    if (this.patchRows) {
      if (this.slot === "boundary" && this.focusedIssue)
        return this.items("boundary").filter((_, i) => this.focusedIssue!.edges.includes(i));
      if (this.patchEdge) return this.items("boundary").filter(item => selectionKey(item) === this.patchEdge);
      return this.items(this.slot);
    }
    return this.profiles;
  }
  get profiles() {
    if (this.kind === "surfaceUnstitch") return this.items(this.slot);
    return [...this.pickers].flatMap(([key, p]) =>
      (key === "direction" && this.value("extension") !== "Straight") ||
      (key === "extendTarget" && this.value("extent") !== "To Object") ? [] : p.items
    );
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
      if (key === "extent" || key === "limitKind") {
        this.callbacks.handles();
        if (key === "limitKind") this.pickers.get("extendTarget")!.items = [];
        this.slot = this.value("extent") === "To Object" && this.items("edge").length ? "extendTarget" : "edge";
      }
      if (key === "mode") {
        this.loaded = undefined;
        this.callbacks.handles();
        this.setup(select.value);
      }
      this.change();
    };
    this.row(this.kind === "surfaceEditControlPoints" ? this.parameters : this.options, label, select);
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
      if (this.kind === "surfaceEditControlPoints" && [...axes, "normal", "weight"].includes(key)) this.savePoles(key);
      this.change();
    });
    field.load(value);
    this.fields.set(key, field);
  }
  private picker(key: string, title: string, filter: SelectionFilter, many = false, items: SelectionItem[] = []) {
    const slot = "surface-" + key;
    const block = document.createElement("div");
    GeometrySelector.populate(block, slot, title, "Select " + title);
    this.selections.append(block);
    const selector = new GeometrySelector(
      block,
      slot,
      () => {
        this.slot = key;
        this.patchEdge = undefined;
        if (key === "face" && this.value("group") === "Box") this.values.get("group")!.value = "Point";
        this.update();
        this.callbacks.changed();
      },
      () => {
        this.slot = key;
        this.patchEdge = undefined;
        this.pickers.get(key)!.items = [];
        if (this.kind === "surfaceTrim") this.resetTrim();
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
    return block;
  }

  private resetTrim() {
    this.trimPieces = [];
    this.trimPicks.clear();
    this.savedRegions = undefined;
    this.callbacks.preview();
  }

  private addTrimCutter(type: SurfaceTrimCutter["type"], items: SelectionItem[] = [], reverse?: boolean) {
    const key = "cutter" + ++this.nextCutter;
    const sketch = type === "sketch";
    const block = this.picker(key, sketch ? "Sketch curves" : "Cutting surface",
      sketch ? "planarSketches" : "bodies", sketch, items);
    this.trimCutters.set(key, {type, block, reverse});
    const remove = document.createElement("button");
    remove.type = "button";
    remove.textContent = "Remove cutter";
    remove.className = "sweep-remove-section";
    remove.onclick = () => {
      this.trimCutters.delete(key);
      this.pickers.delete(key);
      block.remove();
      this.resetTrim();
      this.slot = this.items("body").length ? this.trimCutters.keys().next().value ?? "" : "body";
      this.change();
    };
    block.append(remove);
    return key;
  }

  private updateTrim() {
    const choice = this.values.get("result") as HTMLSelectElement;
    const singleSketch = this.trimCutters.size === 1 && [...this.trimCutters.values()][0].type === "sketch";
    for (const option of [...choice.options].slice(3)) option.disabled = !singleSketch;
    if (!singleSketch && choice.selectedIndex >= 3) choice.selectedIndex = 0;
    let index = 0;
    for (const {block, type} of this.trimCutters.values()) {
      block.querySelector("h3")!.textContent = ++index + ". " + (type === "sketch" ? "Sketch curves" : "Cutting surface");
    }
    const selecting = choice.selectedIndex < 2;
    const button = this.parameters.querySelector<HTMLButtonElement>("#pick-trim-regions")!;
    button.parentElement!.parentElement!.hidden = !selecting;
    button.disabled = !this.trimPieces.length;
    this.regionSelector!.show([...this.trimPicks.keys()].map(id =>
      "Region " + (this.trimPieces.findIndex(piece => piece.body.id === id) + 1)), this.slot === "regions",
      this.trimPicks.size ? this.trimPicks.size + " selected" : "Select regions…");
    this.hint.textContent = this.slot === "regions"
      ? "Click regions to " + (choice.selectedIndex === 0 ? "remove" : "keep") + ". Click again to undo a pick."
      : this.slot === "body" ? "Pick the surface to trim."
      : this.trimCutters.get(this.slot)?.type === "sketch" ? "Pick curves from one planar sketch. Double-click for a tangent chain."
      : "Pick a cutting surface.";
  }

  private addPatchGuide(items: SelectionItem[] = [], reverse = false) {
    const key = "guide" + ++this.nextGuide;
    this.patchGuides.set(key, reverse);
    const block = this.picker(key, "Guide", "curves", true, items);
    const remove = document.createElement("button");
    remove.type = "button";
    remove.textContent = "Remove guide";
    remove.className = "sweep-remove-section";
    remove.onclick = () => {
      this.patchGuides.delete(key);
      this.pickers.delete(key);
      block.remove();
      if (this.slot === key) this.slot = "boundary";
      this.change();
    };
    block.append(remove);
    return key;
  }

  private updatePatchRows() {
    const rows = this.patchRows!;
    const boundary = this.items("boundary");
    const keys = new Set(boundary.map(selectionKey));
    for (const key of this.patchConditions.keys()) if (!keys.has(key)) this.patchConditions.delete(key);
    rows.replaceChildren();
    const bulk = this.values.get("continuity") as HTMLSelectElement;
    const eligible = new Set<LoftContinuity>();
    for (const [i, item] of boundary.entries()) {
      const key = selectionKey(item);
      const condition: PatchCondition = this.patchConditions.get(key) ?? {
        continuity: item.kind === "edge" && bulk.value !== "Mixed" ? bulk.value.toLowerCase() as LoftContinuity : "g0",
      };
      this.patchConditions.set(key, condition);
      const row = document.createElement("div");
      row.className = "loft-profile-row";
      if (this.patchIssues.some(issue => issue.edges.includes(i))) row.classList.add("patch-mismatch");
      if (this.focusedIssue?.edges.includes(i)) row.classList.add("patch-focused");
      const pick = document.createElement("button");
      pick.type = "button";
      pick.textContent = (i + 1) + ". " + (surfaceLabel(item, this.bodies) ??
        (item.kind === "edge" ? "Edge " + (item.ref.edgeId + 1) : "Curve " + (i + 1)));
      pick.setAttribute("aria-pressed", String(this.patchEdge === key));
      pick.onclick = () => {
        this.focusedIssue = undefined;
        this.patchEdge = this.patchEdge === key ? undefined : key;
        this.slot = "boundary";
        this.update();
        this.callbacks.changed();
      };
      const select = document.createElement("select");
      select.setAttribute("aria-label", "Continuity for edge " + (i + 1));
      for (const [value, text] of [["g0","G0 Position"],["g1","G1 Tangent"],["g2","G2 Curvature"]])
        select.add(new Option(text, value));
      select.value = condition.continuity;
      select.disabled = item.kind !== "edge";
      if (select.disabled) select.title = "Tangency and curvature need an adjoining face.";
      else eligible.add(condition.continuity);
      select.onchange = () => {
        condition.continuity = select.value as LoftContinuity;
        this.patchEdge = key;
        this.slot = "boundary";
        this.change();
      };
      row.append(pick, select);
      rows.append(row);
      if (item.kind !== "edge" || condition.continuity === "g0") continue;
      const body = this.bodies.get(item.ref.bodyId);
      const adjacent = body?.faces.filter(f => f.edgeIds.includes(item.ref.edgeId));
      const saved = this.boundCurves.get(key);
      const shared = (saved?.type === "edge" && saved.faces?.length || adjacent?.length || 0) > 1;
      if (!shared && !condition.support) continue;
      const slot = "patch-support-" + i;
      const host = document.createElement("div");
      GeometrySelector.populate(host, slot, "Support for edge " + (i + 1));
      row.append(host.lastElementChild!);
      const activate = () => {
        this.slot = "patchSupport";
        this.patchEdge = key;
        this.update();
        this.callbacks.changed();
      };
      const selector = new GeometrySelector(row, slot, activate, () => {
        condition.support = undefined;
        this.slot = "patchSupport";
        this.patchEdge = key;
        this.change();
      }, item => surfaceLabel(item, this.bodies));
      selector.update(condition.support ? [{kind:"face",ref:condition.support,revision:body?.revision??""}] : [],
        this.slot === "patchSupport" && this.patchEdge === key, this.sketches, this.bodies);
    }
    if (this.patchIssues.length) this.drawPatchIssues(rows, boundary);
    bulk.disabled = !eligible.size;
    if (eligible.size) bulk.value = eligible.size === 1 ? [...eligible][0].toUpperCase() : "Mixed";
    else bulk.value = "G0";
  }
  private drawPatchIssues(rows: HTMLElement, boundary: SelectionItem[]) {
    const panel = document.createElement("div");
    panel.className = "patch-issues";
    panel.setAttribute("role", "status");
    const title = document.createElement("h3");
    const issues = this.patchIssues;
    title.textContent = issues.every(issue => issue.kind === "gap")
      ? issues.length === 1 ? "Open boundary" : issues.length + " possible gaps"
      : "Boundary issues";
    panel.append(title);
    rows.append(panel);

    // Reuse the control-net overlay so labels stay in screen pixels while
    // endpoints and the selected curves track the model through camera moves.
    const layer = document.createElement("div");
    layer.className = "surface-net patch-overlay";
    const ns = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(ns, "svg");
    layer.append(svg);
    const lines: {element: SVGPolylineElement; points: XYZ[]}[] = [];
    const marks: {point: XYZ; element: HTMLElement}[] = [];
    const labels: {point: XYZ; element: HTMLElement}[] = [];
    const line = (points: XYZ[], style: string) => {
      const element = document.createElementNS(ns, "polyline");
      element.setAttribute("class", style);
      lines.push({element, points});
      svg.append(element);
    };
    const focused = this.focusedIssue;
    if (focused) for (const index of new Set(focused.edges)) {
      const points = appendCurveSamples(boundary[index], this.scene, this.sketches, this.bodies);
      if (points) line(points, "patch-curve");
    }
    const unit = this.scene.units.length;
    for (const [index, issue] of issues.entries()) {
      const ids = [...new Set(issue.edges)].map(n => n + 1).sort((a,b) => a-b);
      const edges = (ids.length > 1 ? "Rows " : "Row ") + ids.join(", ");
      const button = document.createElement("button");
      button.type = "button";
      button.setAttribute("aria-pressed", String(focused === issue));
      const name = document.createElement("span");
      name.textContent = edges;
      const value = document.createElement("strong");
      value.textContent = issue.kind === "gap" ? Number((issue.distanceMm / unitScale[unit]).toPrecision(6)) + " " + unit
        : issue.kind === "branch" ? "Branch" : issue.kind === "openEnd" ? "Open end"
        : issue.kind === "separateLoop" ? "Separate loop" : issue.kind === "support" ? "Support face" : "Continuity";
      button.append(name, value);
      button.onclick = () => {
        this.focusedIssue = focused === issue ? undefined : issue;
        this.slot = "boundary";
        this.patchEdge = undefined;
        this.update();
        this.callbacks.changed();
      };
      panel.append(button);
      const dim = focused && focused !== issue ? " muted" : "";
      const points = issue.kind === "gap" ? [issue.from, issue.to] : "at" in issue ? [issue.at] : [];
      for (const point of points) {
        const element = document.createElement("span");
        element.className = "patch-end" + dim;
        layer.append(element);
        marks.push({element, point});
      }
      if (issue.kind === "gap") line(points, "patch-gap" + dim);
      if (points.length) {
        const element = document.createElement("span");
        element.className = "patch-distance" + dim;
        element.textContent = value.textContent;
        if (issue.kind === "gap" && issue.candidate) {
          const badge = document.createElement("b");
          badge.textContent = String(index + 1);
          button.prepend(badge);
          element.prepend(badge.cloneNode(true));
        }
        layer.append(element);
        const point = new Vector3(...points[0]).lerp(new Vector3(...points.at(-1)!), .5).toArray();
        labels.push({element, point});
      }
    }
    this.callbacks.handles([{
      id: "patch-boundary", label: "Boundary issues", kind: "length", style: "point",
      origin: marks[0]?.point ?? [0,0,0], direction: basis[0], tangent: basis[1], value: 0, unit,
      inputs: [{element: layer, offset: [0,0], draw: project => {
        for (const {element, points} of lines)
          element.setAttribute("points", points.map(p => project(p).toArray().join(",")).join(" "));
        for (const {element, point} of marks) {
          const p = project(point);
          element.style.left = p.x + "px";
          element.style.top = p.y + "px";
        }
        const occupied: {x: number; y: number}[] = [];
        for (const {element, point} of labels) {
          const p = project(point);
          p.y -= 26;
          while (occupied.some(q => Math.abs(q.x-p.x) < 112 && Math.abs(q.y-p.y) < 28)) p.y -= 28;
          occupied.push(p);
          element.style.left = p.x + "px";
          element.style.top = p.y + "px";
        }
      }}],
      change() {},
    }]);
  }

  private setup(mode?: string) {
    this.fields.forEach((f) => f.invalidate());
    this.fields.clear();
    this.pickers.clear();
    this.values.clear();
    this.slot = "";
    this.boundCurves.clear();
    this.patchRows = undefined;
    this.patchIssues = [];
    this.focusedIssue = undefined;
    this.patchEdge = undefined;
    this.patchConditions.clear();
    this.patchPoints.clear();
    this.patchGuides.clear();
    this.nextGuide = 0;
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
    const target = () =>
      this.picker("body", "Surface", "bodies", false, op && "body" in op.inputs && op.inputs.body ? [body(op.inputs.body)] : []);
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
          const boundary = input?.boundary?.curves ?? [];
          this.picker("boundary", "Boundary", "curves", true, boundary.map(curveItem));
          this.choice("continuity", "All eligible edges", ["G0", "G1", "G2", "Mixed"]);
          const bulk = this.values.get("continuity") as HTMLSelectElement;
          bulk.options[3].disabled = true;
          bulk.onchange = () => {
            for (const item of this.items("boundary")) if (item.kind === "edge")
              this.patchConditions.get(selectionKey(item))!.continuity = bulk.value.toLowerCase() as LoftContinuity;
            this.patchEdge = undefined;
            this.slot = "boundary";
            this.change();
          };
          for (const [i, curve] of boundary.entries()) {
            const support = curve.type === "edge" ? input?.supports?.find(f =>
              curve.faces?.some(r => selectionKey(face(r)) === selectionKey(face(f)))) : undefined;
            this.patchConditions.set(selectionKey(selectionForCurve(curve)), {
              ...input?.conditions?.[i] ?? {continuity: input?.continuity ?? "g0", support}
            });
          }
          this.patchRows = document.createElement("div");
          this.patchRows.className = "loft-list";
          this.selections.append(this.patchRows);
          const points = (input?.interiorPoints ?? []).map(point => {
            const item: SelectionItem = point.type === "construction" ? {kind:"point",ref:point.point}
              : point.type === "sketch" ? {kind:"sketchPoint",ref:point.point} : {kind:"vertex",ref:point.vertex};
            this.patchPoints.set(selectionKey(item), point);
            return item;
          });
          this.picker("interiorPoints", "Interior points", "points", true, points);
          for (const guide of input?.guides ?? []) this.addPatchGuide(guide.curves.map(curveItem), guide.reverse);
          const add = document.createElement("button");
          add.type = "button";
          add.id = "patch-add-guide";
          add.textContent = "Add guide";
          add.onclick = () => {
            this.slot = this.addPatchGuide();
            this.patchEdge = undefined;
            this.change();
          };
          this.parameters.append(add);
        }
        break;
      }
      case "surfaceTrim": {
        const input = op?.type === "surfaceTrim" ? op.inputs : undefined;
        target();
        this.trimCutters.clear();
        this.nextCutter = 0;
        this.trimPieces = [];
        this.trimPicks.clear();
        this.savedRegions = input?.regions ?? (input?.keep ? [input.keep] : undefined);
        const initial = input?.boundary ? input.inside ? "Inside" : "Outside" :
          input?.mode === "both" ? "Keep both sides" : input?.mode === "keep" || input?.keep ? "Keep selected" : "Remove selected";
        this.choice("result", "Result", ["Remove selected", "Keep selected", "Keep both sides", "Inside", "Outside"], initial);
        const result = this.values.get("result") as HTMLSelectElement;
        result.onchange = () => {
          if (result.selectedIndex >= 3) this.resetTrim();
          this.slot = result.selectedIndex < 2 && this.trimPieces.length ? "regions" :
            this.items("body").length ? this.trimCutters.keys().next().value ?? "" : "body";
          this.change();
        };
        const cutters: SurfaceTrimCutter[] = input?.cutters ?? (input?.boundary ? [{type: "sketch", path: input.boundary}] :
          input?.cutter ? [{type: "surface", body: input.cutter}] : []);
        for (const cutter of cutters) {
          if (cutter.type === "sketch") this.addTrimCutter("sketch", cutter.path.curves.map(curveItem), cutter.path.reverse);
          else this.addTrimCutter("surface", [body(cutter.body)]);
        }
        if (!cutters.length) this.addTrimCutter("sketch");
        const actions = document.createElement("div");
        actions.className = "loft-actions";
        for (const type of ["sketch", "surface"] as const) {
          const add = document.createElement("button");
          add.type = "button";
          add.textContent = type === "sketch" ? "Add sketch" : "Add surface";
          add.onclick = () => {
            for (const [key, cutter] of this.trimCutters) if (!this.items(key).length) {
              cutter.block.remove();
              this.trimCutters.delete(key);
              this.pickers.delete(key);
            }
            this.resetTrim();
            const key = this.addTrimCutter(type);
            this.slot = this.items("body").length ? key : "body";
            this.change();
          };
          actions.append(add);
        }
        const regions = document.createElement("div");
        GeometrySelector.populate(regions, "trim-regions", "Regions");
        this.parameters.append(actions, regions);
        this.regionSelector = new GeometrySelector(regions, "trim-regions", () => {
          this.slot = "regions";
          this.update();
          this.callbacks.changed();
        }, () => {
          this.trimPicks.clear();
          this.slot = "regions";
          this.change();
        });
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
        this.picker("faces", "Faces to delete", "faces", true,
          op?.type === "surfaceDeleteFaces" ? op.inputs.faces.map(face) : []);
        break;
      case "surfaceUnstitch": {
        const input = op?.type === "surfaceUnstitch" ? op.inputs : undefined;
        this.choice("unstitchBy", "Select", ["Faces", "Edges"], input?.edges?.length ? "Edges" : "Faces");
        this.picker("faces", "Faces to detach", "faces", true, input?.faces?.map(face) ?? []);
        this.picker("edges", "Edges to release", "sharedEdges", true, input?.edges?.map(curveItem) ?? []);
        const label = document.createElement("label");
        label.className = "unstitch-group";
        const keep = document.createElement("input");
        keep.id = "surface-keepConnected";
        keep.type = "checkbox";
        keep.checked = input?.keepConnected ?? !input?.faces?.length;
        keep.onchange = () => this.change();
        this.values.set("keepConnected", keep);
        label.append(keep, "Keep connected faces together");
        this.selections.append(label);
        this.unstitchResult = document.createElement("strong");
        this.unstitchResult.id = "unstitch-result";
        this.unstitchResult.setAttribute("role", "status");
        this.parameters.append(this.unstitchResult);
        break;
      }
      case "surfaceReverseNormals": {
        const input = op?.type === "surfaceReverseNormals" ? op.inputs : undefined;
        const sheets = input?.bodies ?? (input?.body ? [input.body] : []);
        this.choice("normalsMode", "Mode", ["Reverse selected", "Make consistent"],
          input?.mode === "consistent" ? "Make consistent" : "Reverse selected");
        this.picker("body", "Surfaces", "bodies", true, sheets.map(body));
        const reference = document.createElement("select");
        reference.id = "surface-reference";
        if (input?.reference) reference.add(new Option(bodyLabel(input.reference.id, this.bodies), input.reference.id));
        reference.onchange = () => this.change();
        this.values.set("reference", reference);
        this.row(this.selections, "Reference", reference);
        const label = document.createElement("label");
        label.className = "normals-group";
        const flip = document.createElement("input");
        flip.id = "surface-flip";
        flip.type = "checkbox";
        flip.checked = input?.flip ?? false;
        flip.onchange = () => this.change();
        this.values.set("flip", flip);
        label.append(flip, "Flip entire group");
        this.selections.append(label);
        this.normalsResult = document.createElement("strong");
        this.normalsResult.id = "normals-result";
        this.normalsResult.setAttribute("role", "status");
        this.parameters.append(this.normalsResult);
        break;
      }
      case "surfaceExtend": {
        const input = op?.type === "surfaceExtend" ? op.inputs : undefined;
        const modes = ["Natural", "Straight", "Tangent"];
        this.choice(
          "extension",
          "Mode",
          modes,
          modes.find((m) => m.toLowerCase() === input?.mode)
        );
        const edges = input?.edges ?? (input?.edge ? [input.edge] : []);
        this.picker("edge", "Free edges", "surfaceEdges", true, edges.map(curveItem));
        const loop = this.entireLoop = document.createElement("input");
        loop.type = "checkbox";
        loop.id = "surface-entire-loop";
        loop.checked = input?.entireLoop ?? false;
        this.row(this.options, "Entire loop", loop);
        loop.onchange = () => {
          if (loop.checked) this.items("edge").splice(1);
          this.slot = "edge";
          this.change();
        };
        const limit = input?.target;
        const byBody = limit && "body" in limit;
        this.choice("extent", "Extent", ["Distance", "To Object"], limit ? "To Object" : "Distance");
        this.choice("limitKind", "Target type", ["Face or plane", "Body"], byBody ? "Body" : "Face or plane");
        const selected = !limit ? [] : "body" in limit ? [body(limit.body)] :
          [support("plane" in limit ? limit.plane : limit.face)];
        this.picker("extendTarget", "Target", "splitCutters", false, selected);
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
        const toggle = (key: string, title: string, checked = false) => {
          const label = document.createElement("label");
          label.className = "surface-pole-toggle";
          const check = document.createElement("input");
          check.type = "checkbox";
          check.checked = checked;
          check.id = "surface-" + key;
          label.append(check, title);
          this.parameters.append(label);
          this.values.set(key, check);
        };
        this.choice("group", "Selection", ["Point", "U row", "V column", "Box"]);
        const summary = document.createElement("div");
        summary.className = "surface-pole-count";
        const clear = document.createElement("button");
        clear.type = "button";
        clear.textContent = "Clear";
        clear.onclick = () => {
          this.selected.clear();
          this.showSelection();
        };
        this.poleCount = document.createElement("span");
        summary.append(this.poleCount, clear);
        this.parameters.append(summary);
        toggle("soft", "Soft selection");
        this.count("radius", "Radius (steps)", 2);
        this.choice("falloff", "Falloff", ["Smooth", "Linear"]);
        this.choice("movement", "Move along", ["XYZ", "Normal"]);
        for (const a of axes) this.field(a, "Move " + a.toUpperCase(), 0);
        this.field("normal", "Distance", 0);
        this.field("weight", "Weight", 1, "scalar");
        toggle("smooth", "Smooth selected points");
        this.count("strength", "Strength (%)", 30, 0, 100);
        this.count("passes", "Passes", 1);
        toggle("preserve", "Preserve outer boundary", true);
        this.values.get("group")!.onchange = () => {
          this.update();
          this.drawNet();
        };
        for (const key of ["soft", "radius", "falloff", "movement", "smooth", "strength", "passes", "preserve"]) {
          const control = this.values.get(key)!;
          const changed = () => {
            this.savePoles(key);
            this.change();
          };
          if (control.type === "number") control.oninput = changed;
          else control.onchange = changed;
        }
        this.listenForBox();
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
    if (this.kind === "surfaceUnstitch") {
      const byEdge = this.value("unstitchBy") === "Edges";
      this.slot = byEdge ? "edges" : "faces";
      this.values.get("keepConnected")!.parentElement!.hidden = byEdge;
      this.parameters.hidden = !this.unstitchResult?.textContent;
    }
    for (const [key, p] of this.pickers) {
      if (this.kind === "surfaceUnstitch") {
        this.selections.querySelector("#pick-surface-" + key)!.parentElement!.parentElement!.hidden = key !== this.slot;
        if (key !== this.slot) continue;
      }
      p.selector.update(
        p.items,
        key === this.slot,
        this.sketches,
        this.bodies,
        undefined,
        key === "direction" ? "Automatic" : undefined
      );
      if (this.kind === "surfaceUnstitch" && p.items.length) {
        const noun = key === "edges" ? "edge" : "face";
        this.selections.querySelector("#pick-surface-" + key + " .extrude-pick-label")!.textContent =
          p.items.length + " " + noun + (p.items.length === 1 ? "" : "s") + " selected";
      }
      if (key === "direction")
        this.selections.querySelector("#pick-surface-direction")!.parentElement!.parentElement!.hidden =
          this.value("extension") !== "Straight";
    }
    if (this.kind === "surfaceUnstitch") {
      this.hint.textContent = this.slot === "edges" ? "Pick shared edges on one body. Only those seams will open."
        : this.checked("keepConnected") ? "Pick faces on one body. Each connected group stays joined."
        : "Each selected face becomes a separate surface.";
      return;
    }
    if (this.kind === "surfaceReverseNormals") {
      const consistent = this.value("normalsMode") === "Make consistent";
      const reference = this.values.get("reference") as HTMLSelectElement;
      const previous = reference.value;
      reference.replaceChildren();
      for (const item of this.items("body")) {
        if (item.kind === "body") reference.add(new Option(bodyLabel(item.id, this.bodies), item.id));
      }
      if ([...reference.options].some(o => o.value === previous)) reference.value = previous;
      const count = reference.options.length;
      reference.disabled = !count;
      reference.parentElement!.hidden = !consistent;
      this.values.get("flip")!.parentElement!.hidden = !consistent;
      if (count > 1) this.selections.querySelector(".extrude-pick-label")!.textContent = count + " surfaces selected";
      this.parameters.hidden = !this.normalsResult?.textContent;
      this.hint.textContent = consistent ? "Select adjoining surfaces. The first pick sets the reference side."
        : "Select one or more surfaces to flip.";
      return;
    }
    if (this.kind === "surfaceTrim") {
      this.updateTrim();
      return;
    }
    if (this.patchRows) {
      this.updatePatchRows();
      let number = 0;
      for (const key of this.patchGuides.keys()) {
        const button = this.selections.querySelector("#pick-surface-" + key)!;
        const title = "Guide " + ++number;
        button.parentElement!.previousElementSibling!.textContent = title;
        button.setAttribute("aria-label", "Select " + title);
      }
      this.hint.textContent = this.slot === "patchSupport" ? "Pick the adjoining face to follow at the highlighted edge."
        : this.slot === "interiorPoints" ? "Pick sketch points, construction points or vertices inside the loop."
        : this.slot === "boundary" && this.focusedIssue?.kind === "gap" ? "Pick the missing curves between the highlighted endpoints."
        : this.slot === "boundary" ? "Pick a closed loop. Double-click for a tangent chain. Select a row to highlight its edge."
        : "Pick connected curves for this guide. Double-click for a tangent chain. Click again to remove a curve.";
      return;
    }
    const field = this.fields.get("knot");
    if (field) field.input.parentElement!.hidden = !this.value("refine").startsWith("Insert");
    if (this.poleCount) {
      const normal = this.value("movement") === "Normal";
      for (const key of axes) this.fields.get(key)!.input.parentElement!.hidden = normal;
      this.fields.get("normal")!.input.parentElement!.hidden = !normal;
      for (const key of ["radius", "falloff"]) this.values.get(key)!.parentElement!.hidden = !this.checked("soft");
      for (const key of ["strength", "passes", "preserve"])
        this.values.get(key)!.parentElement!.hidden = !this.checked("smooth");
      (this.poleCount.nextElementSibling as HTMLButtonElement).disabled = !this.selected.size;
      if (!this.net) this.poleCount.textContent = "0 selected";
      (this.values.get("smooth") as HTMLInputElement).disabled = !this.selected.size;
    }
    for (const key of [...axes, "normal", "weight"]) {
      const field = this.fields.get(key);
      if (field) field.input.disabled = this.selected.size === 0;
    }
    if (this.kind === "surfaceExtend") {
      const toObject = this.value("extent") === "To Object";
      const byBody = this.value("limitKind") === "Body";
      this.options.querySelector("#surface-limitKind")!.parentElement!.hidden = !toObject;
      this.pickers.get("extendTarget")!.filter = byBody ? "bodies" : "splitCutters";
      this.selections.querySelector("#pick-surface-extendTarget")!.parentElement!.parentElement!.hidden = !toObject;
      this.parameters.hidden = toObject;
      this.hint.textContent = this.slot === "direction"
        ? "Pick an axis, straight sketch line or straight edge. Clear to use Automatic."
        : this.slot === "extendTarget"
          ? byBody ? "Pick a surface or solid that spans the extension." : "Pick a face or construction plane that spans the extension."
          : this.entireLoop?.checked ? "Pick one free edge to follow its entire boundary loop."
          : "Pick connected free edges. Click again to remove an edge.";
      return;
    }
    this.hint.textContent =
      this.filter === "curves"
        ? "Pick connected curves. Click again to remove a curve."
        : this.net
          ? this.value("group") === "Box"
            ? "Drag a box to select. Shift adds, Alt subtracts. Escape cancels the box."
            : "Shift-click to select more points. Unstitch to release a locked boundary."
          : "";
  }
  private value(key: string) {
    return this.values.get(key)?.value ?? "";
  }
  items(key = this.slot) {
    return this.pickers.get(key)?.items ?? [];
  }
  private path(key: string): ConstructionPath {
    const items = this.items(key);
    if (!items.length) {
      if (this.patchGuides.has(key)) throw Error("Select curves for guide " + ([...this.patchGuides.keys()].indexOf(key) + 1));
      throw Error("Select " + key);
    }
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
        const input = this.loaded?.type === "surfacePatch" ? this.loaded.inputs : undefined;
        const conditions = this.items("boundary").map(item => {
          const row = this.patchConditions.get(selectionKey(item))!;
          return row.continuity === "g0" ? {continuity: row.continuity} : row;
        });
        const interiorPoints = this.items("interiorPoints").map((item): ConstructionPointInput => {
          const saved = this.patchPoints.get(selectionKey(item));
          if (saved) return saved;
          if (item.kind === "point") return {type:"construction",point:item.ref};
          if (item.kind === "sketchPoint") return {type:"sketch",point:item.ref};
          if (item.kind === "vertex") return {type:"vertex",vertex:item.ref};
          throw Error("Pick an interior point");
        });
        const guides = [...this.patchGuides].map(([key, reverse]) => ({...this.path(key), reverse}));
        return {
          sceneId,
          boundary: {...this.path("boundary"), reverse: input?.boundary?.reverse},
          conditions,
          points: input?.points,
          interiorPoints: interiorPoints.length ? interiorPoints : undefined,
          guides: guides.length ? guides : undefined,
        };
      }
      case "surfaceStitch":
        return {
          sceneId,
          bodies: this.items("bodies").flatMap((b) => (b.kind === "body" ? [{sceneId, id: b.id}] : [])),
          tolerance: val("tolerance"),
        };
      case "surfaceDeleteFaces":
        return {sceneId, faces: faces("faces")};
      case "surfaceUnstitch":
        if (!this.profiles.length) throw Error(this.hint.textContent!);
        if (this.slot === "edges") return {sceneId, edges: this.path("edges").curves};
        return {sceneId, faces: faces("faces"), keepConnected: this.checked("keepConnected")};
      case "surfaceReverseNormals": {
        const bodies = this.items("body").flatMap(b => b.kind === "body" ? [{sceneId, id: b.id}] : []);
        if (this.value("normalsMode") !== "Make consistent") {
          if (!bodies.length) throw Error("Select one or more surfaces to flip.");
          return {sceneId, bodies};
        }
        if (bodies.length < 2) throw Error("Select at least two adjoining surfaces.");
        return {sceneId, bodies, mode: "consistent", reference: {sceneId, id: this.value("reference")}, flip: this.checked("flip")};
      }
      case "surfaceTrim": {
        const target = body("body");
        if (!this.trimCutters.size) throw Error("Select at least one cutter");
        const cutters = [...this.trimCutters].map(([key, c], i): SurfaceTrimCutter => {
          if (!this.items(key).length) throw Error("Select cutter " + (i + 1));
          return c.type === "surface" ? {type: "surface", body: body(key)}
            : {type: "sketch", path: {...this.path(key), reverse: c.reverse}};
        });
        const result = this.value("result");
        if (cutters[0].type === "sketch" && (result === "Inside" || result === "Outside"))
          return {sceneId, body: target, boundary: cutters[0].path, inside: result === "Inside"};
        return {sceneId, body: target, cutters, mode: result === "Keep both sides" ? "both" :
          result === "Keep selected" ? "keep" : "remove"};
      }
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
        const edges = this.path("edge").curves;
        const source = edges.length === 1 ? {edge: edges[0], entireLoop: this.entireLoop?.checked || undefined} : {edges};
        if (this.value("extent") === "Distance")
          return {sceneId, ...source, distance: val("distance"), mode, direction};
        const limit = item("extendTarget");
        let target: SurfaceExtendTarget;
        if (limit?.kind === "face") target = {face: limit.ref};
        else if (limit?.kind === "plane") target = {plane: {sceneId, id: limit.id}};
        else if (limit?.kind === "body") target = {body: body("extendTarget")};
        else throw Error("Select the target for the extension.");
        return {sceneId, ...source, target, mode, direction};
      }
      case "surfaceEditControlPoints": {
        if (!this.inputNet || !faces("face").length) throw Error("Select a face");
        for (const key of ["radius", "passes", "strength"]) {
          const field = this.values.get(key) as HTMLInputElement;
          if (!field.parentElement!.hidden && (!field.value || !field.validity.valid))
            throw Error("Enter " + field.getAttribute("aria-label") + " from " + field.min + " to " + field.max + ".");
        }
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
    if (this.kind === "surfaceUnstitch" && items[0]?.kind === "edge") {
      this.values.get("unstitchBy")!.value = "Edges";
      this.update();
    }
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
  async select(pick?: SelectionItem | SelectionItem[], additive = false, world?: XYZ) {
    let item = Array.isArray(pick) ? pick[0] : pick;
    if (!item || !this.active) return;
    if (this.slot === "patchSupport" && this.patchEdge) {
      if (item.kind !== "face") return;
      this.patchConditions.get(this.patchEdge)!.support = item.ref;
      this.slot = "boundary";
      this.change();
      return;
    }
    if (this.slot === "regions") {
      if (item.kind !== "body" || !world) return;
      const id = item.id;
      if (!this.trimPieces.some(piece => piece.body.id === id)) return;
      if (!this.trimPicks.delete(id)) this.trimPicks.set(id, world);
      this.change();
      return;
    }
    const picker = this.pickers.get(this.slot);
    if (this.patchRows) this.patchEdge = undefined;
    if (!picker) return;
    if (picker.filter === "bodies" && (item.kind === "face" || item.kind === "edge"))
      item = {kind: "body", id: item.ref.bodyId};
    if (this.kind === "surfaceTrim") {
      if (!accepts(picker.filter, item)) return;
      if (item.kind === "body" && this.bodies.get(item.id)?.kind !== "surface") return;
      this.resetTrim();
    }
    if (Array.isArray(pick)) {
      if (!picker.many || pick.some(i => !accepts(picker.filter, i))) return;
      picker.items = selectGeometry(picker.items, pick, additive, true, true);
    } else if ((picker.filter === "curves" || picker.filter === "planarSketches") && item.kind === "sketch") {
      const sketch = this.sketches.get(item.id);
      if (!sketch) return;
      picker.items = sketch.curves.filter((c) => !c.construction).map((c) => ({kind: "sketchCurve", ref: c.entity}));
    } else {
      if (!accepts(picker.filter, item)) return;
      if (picker.filter === "surfaceEdges" && item.kind === "edge" && this.bodies.get(item.ref.bodyId)?.kind !== "surface")
        return;
      if (this.slot === "direction") this.savedDirection = undefined;
      const key = selectionKey(item);
      const idx = picker.items.findIndex((p) => selectionKey(p) === key);
      if (this.slot === "edge" && this.entireLoop?.checked) picker.items = idx >= 0 ? [] : [item];
      else if (!picker.many) picker.items = [item];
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
  private checked(key: string) {
    return (this.values.get(key) as HTMLInputElement).checked;
  }
  private savePoles(key: string) {
    if (!this.net || !this.selected.size) return;
    const softSelection: SurfacePoleChange["softSelection"] = this.checked("soft") ? {
      radius: Number(this.value("radius")),
      falloff: this.value("falloff") === "Smooth" ? "smooth" : "linear",
    } : undefined;
    const normalMode = this.value("movement") === "Normal";
    if (key === "movement") {
      for (const axis of normalMode ? axes : ["normal"]) this.fields.get(axis)!.load(0);
    }
    for (const id of this.selected) {
      const u = Math.floor(id / this.net.net.v), v = id % this.net.net.v;
      const index = [u, v].join();
      const delta: SurfacePoleChange = {...this.changes.get(index), u, v};
      if (this.fields.has(key)) Object.assign(delta, {[key]: this.fields.get(key)!.expression});
      if (key === "movement" || key === "normal" || axes.some(axis => axis === key)) {
        if (normalMode) {
          delete delta.x;
          delete delta.y;
          delete delta.z;
        } else delete delta.normal;
      }
      if (["smooth", "strength", "passes", "preserve"].includes(key)) {
        delta.smoothing = this.checked("smooth") ? {
          strength: Number(this.value("strength")),
          passes: Number(this.value("passes")),
          preserveBoundary: this.checked("preserve"),
        } : undefined;
      }
      const moved = delta.normal !== undefined || axes.some(axis => delta[axis] !== undefined);
      if (key !== "weight" && !["smooth", "strength", "passes", "preserve"].includes(key))
        delta.softSelection = moved ? softSelection : undefined;
      if (moved || delta.weight !== undefined || delta.smoothing) this.changes.set(index, delta);
      else this.changes.delete(index);
    }
  }
  private loadPole(delta?: SurfacePoleChange, weight = 1) {
    for (const axis of axes) this.fields.get(axis)!.load(delta?.[axis] ?? 0);
    this.fields.get("normal")!.load(delta?.normal ?? 0);
    this.fields.get("weight")!.load(delta?.weight ?? weight);
    if (delta) {
      this.values.get("movement")!.value = delta.normal !== undefined ? "Normal" : "XYZ";
      (this.values.get("soft") as HTMLInputElement).checked = !!delta.softSelection;
      if (delta.softSelection) {
        this.values.get("radius")!.value = String(delta.softSelection.radius);
        this.values.get("falloff")!.value = delta.softSelection.falloff === "smooth" ? "Smooth" : "Linear";
      }
    }
    (this.values.get("smooth") as HTMLInputElement).checked = !!delta?.smoothing;
    if (delta?.smoothing) {
      this.values.get("strength")!.value = String(delta.smoothing.strength);
      this.values.get("passes")!.value = String(delta.smoothing.passes);
      (this.values.get("preserve") as HTMLInputElement).checked = delta.smoothing.preserveBoundary ?? true;
    }
  }
  private showSelection(id?: number) {
    if (!this.net) return;
    const {net} = this.net;
    const focus = id !== undefined && this.selected.has(id) ? id : this.selected.values().next().value;
    if (focus === undefined) this.loadPole();
    else this.loadPole(this.changes.get([Math.floor(focus / net.v), focus % net.v].join()), net.weights?.[focus]);
    this.update();
    this.drawNet();
  }
  private listenForBox() {
    this.boxEvents?.abort();
    const canvas = document.getElementById("model-canvas")!;
    this.boxEvents = new AbortController();
    // The existing handle and view-cube capture listeners get first pick.
    canvas.addEventListener("pointerdown", (start) => {
      if (!this.active || !this.net || this.value("group") !== "Box" || start.button || this.boxDrag) return;
      const layer = canvas.parentElement!.querySelector<HTMLElement>(".surface-net");
      if (!layer) return;
      start.preventDefault();
      start.stopImmediatePropagation();
      const drag = this.boxDrag = new AbortController();
      const options = {capture: true, signal: drag.signal};
      const box = document.createElement("div");
      box.className = "surface-selection-box";
      layer.append(box);
      const bounds = layer.getBoundingClientRect();
      canvas.setPointerCapture(start.pointerId);
      const rect = (event: PointerEvent) => new DOMRect(
        Math.min(start.clientX, event.clientX), Math.min(start.clientY, event.clientY),
        Math.abs(event.clientX - start.clientX), Math.abs(event.clientY - start.clientY)
      );
      drag.signal.onabort = () => {
        this.boxDrag = undefined;
        box.remove();
        if (canvas.hasPointerCapture(start.pointerId)) canvas.releasePointerCapture(start.pointerId);
      };
      canvas.addEventListener("pointermove", e => {
        if (e.pointerId !== start.pointerId) return;
        e.stopImmediatePropagation();
        const r = rect(e);
        Object.assign(box.style, {left: r.x - bounds.x + "px", top: r.y - bounds.y + "px",
          width: r.width + "px", height: r.height + "px"});
      }, options);
      window.addEventListener("keydown", e => {
        if (e.key !== "Escape") return;
        e.stopImmediatePropagation();
        e.preventDefault();
        drag.abort();
      }, options);
      for (const type of ["pointerup", "pointercancel", "lostpointercapture"] as const)
        canvas.addEventListener(type, e => {
          if (e.pointerId !== start.pointerId) return;
          e.stopImmediatePropagation();
          drag.abort();
          if (type !== "pointerup" || !layer.isConnected) return;
          const r = rect(e);
          if (!start.shiftKey && !start.altKey) this.selected.clear();
          layer.parentElement!.querySelectorAll<HTMLButtonElement>(".surface-pole").forEach((pin, id) => {
            if (pin.disabled || pin.hidden) return;
            const b = pin.getBoundingClientRect();
            const x = b.left + b.width / 2, y = b.top + b.height / 2;
            if (x < r.left || x > r.right || y < r.top || y > r.bottom) return;
            if (start.altKey) this.selected.delete(id);
            else this.selected.add(id);
          });
          this.showSelection();
        }, options);
    }, {capture: true, signal: this.boxEvents.signal});
  }
  private poleInfluence(net: SurfaceNetInfo["net"], disabled: Set<number>) {
    const influence = new Map<number, number>();
    const radius = Math.min(64, Number(this.value("radius")));
    if (!this.checked("soft") || !Number.isInteger(radius) || radius < 1) return influence;
    let frontier = [...this.selected];
    for (let d = 1; d <= radius && frontier.length; ++d) {
      const t = 1 - d / (radius + 1);
      const factor = this.value("falloff") === "Smooth" ? t * t * (3 - 2 * t) : t;
      const next: number[] = [];
      for (const id of frontier) {
        const u = Math.floor(id / net.v), v = id % net.v;
        for (const [i, j] of [[u-1,v], [u+1,v], [u,v-1], [u,v+1]]) {
          if ((!net.periodicU && (i < 0 || i >= net.u)) || (!net.periodicV && (j < 0 || j >= net.v))) continue;
          const index = ((i + net.u) % net.u) * net.v + (j + net.v) % net.v;
          if (disabled.has(index) || this.selected.has(index) || influence.has(index)) continue;
          influence.set(index, factor);
          next.push(index);
        }
      }
      frontier = next;
    }
    return influence;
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
    this.showSelection(id);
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
  private normalHandles(changed: BodyProxy[]) {
    const handles: ToolHandle[] = [];
    const flipped = new Map(changed.map(p => [p.body.id, p]));
    for (const item of this.items("body")) {
      if (item.kind !== "body") continue;
      const proxy = flipped.get(item.id) ?? this.bodies.get(item.id);
      if (!proxy) continue;
      for (const face of proxy.faces) {
        if (!face.triangleCount) continue;
        const triangle = face.firstTriangle + Math.floor(face.triangleCount / 2);
        let indices = proxy.triangles.slice(triangle * 3, triangle * 3 + 3);
        // A quad's shared diagonal puts the arrow in the middle of the panel.
        if (face.triangleCount === 2) {
          const first = proxy.triangles.slice(face.firstTriangle * 3, triangle * 3);
          const diagonal = indices.filter(id => first.includes(id));
          if (diagonal.length === 2) indices = diagonal;
        }
        const origin = axes.map((_, j) =>
          indices.reduce((v, id) => v + proxy.positions[3 * id + j], 0) / indices.length) as XYZ;
        const tip = axes.map((_, j) =>
          origin[j] + indices.reduce((v, id) => v + proxy.normals[3 * id + j], 0) / indices.length) as XYZ;
        const arrow = document.createElement("span");
        arrow.className = flipped.has(item.id) ? "surface-normal reversed" : "surface-normal";
        handles.push({
          id: "surface-normal-" + item.id + "-" + triangle,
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
    this.boxDrag?.abort();
    const inactive = new Set(this.net.inactive);
    const influence = this.poleInfluence(net, disabled);
    this.poleCount!.textContent = this.selected.size + " selected" +
      (this.checked("soft") ? ", " + influence.size + " nearby" : "");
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
      const factor = influence.get(i);
      if (factor) {
        point.style.setProperty("--influence", (factor * 100).toFixed(2) + "%");
        point.classList.add("surface-influenced");
        point.dataset.tooltip = label + ", " + Math.round(factor * 100) + "% influence";
      }
      point.onclick = (e) => {
        if (e.altKey) {
          this.selected.delete(i);
          this.showSelection();
        } else this.selectPole(i, e.shiftKey);
      };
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
      const normalMode = this.value("movement") === "Normal";
      const direction = new Vector3();
      if (normalMode) {
        const source = this.inputNet?.net.u === net.u && this.inputNet.net.v === net.v ? this.inputNet : this.net;
        for (const id of this.selected) direction.add(new Vector3(...source.normals[id]));
        if (direction.lengthSq() < 1e-12) direction.set(...source.normals[[...this.selected][0]]);
        direction.normalize();
      }
      const keys = normalMode ? ["normal"] : axes;
      keys.forEach((key, j) => {
        if (normalMode && !direction.lengthSq()) return;
        const field = this.fields.get(key)!;
        const other = this.fields.get(axes[(j + 1) % 3])!;
        for (const plane of normalMode ? [false] : [false, true]) {
          const label = normalMode ? "N" : key.toUpperCase() + (plane ? axes[(j + 1) % 3].toUpperCase() : "");
          let old: Input, second: Input, before: Map<string, SurfacePoleChange>;
          handles.push({
            id: "surface-move-" + label,
            origin,
            label: normalMode ? "Move along surface normals" : "Move " + label,
            kind: plane ? "plane" : "length",
            style: "move",
            cancelOnEscape: true,
            axisLabel: plane ? undefined : label,
            unit: field.unit,
            direction: normalMode ? direction.toArray() : basis[j],
            tangent: normalMode
              ? new Vector3(...basis[Math.abs(direction.x) < 0.8 ? 0 : 1]).cross(direction).normalize().toArray()
              : basis[(j + 1) % 3],
            value: field.value,
            value2: other.value,
            begin: () => {
              old = field.expression;
              second = other.expression;
              before = new Map(this.changes);
            },
            change: (v, w) => {
              field.setFromHandle(v);
              if (plane && w !== undefined) other.setFromHandle(w);
            },
            finish: (cancelled) => {
              if (cancelled) {
                this.changes = before;
                field.load(old);
                if (plane) other.load(second);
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
    this.loadPole();
    this.update();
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
        this.loadPole(first, info.net.weights?.[first.u * info.net.v + first.v]);
      }
    }
  }
  private change() {
    if (this.normalsResult) {
      this.normalsResult.textContent = "";
      this.callbacks.handles();
    }
    if (this.unstitchResult) {
      this.unstitchResult.textContent = "";
      this.callbacks.releasedEdges([]);
    }
    this.version++;
    this.request = undefined;
    this.error.textContent = "";
    this.extendEdges = undefined;
    if (this.patchIssues.length) {
      this.patchIssues = [];
      this.focusedIssue = undefined;
      this.callbacks.handles();
    }
    this.update();
    this.callbacks.changed();
    if (this.active && !this.running) this.task = this.preview();
  }
  private async previewTrim(request: Parameters<"surface.trim">, current: () => boolean) {
    // Keep the full split in the viewport even while validating a subset.
    // Preview body ids are transient. Only positions enter the timeline.
    if (!this.trimPieces.length) {
      const split = await this.transport.request("surface.trim", {...request, mode: "both", preview: true});
      if (!current() || !("revision" in split)) return;
      const refs = [...split.affectedSurfaces ?? [], ...split.newSurfaces ?? []];
      const pieces = await Promise.all(refs.map(ref =>
        this.scene.getProxyFor(ref, {preview: true, revision: split.revision})));
      if (!current()) return;
      this.trimPieces = pieces;
      if (this.savedRegions?.length) {
        const triangle = new Triangle(), closest = new Vector3();
        for (const point of this.savedRegions) {
          const picked = new Vector3(...point);
          let distance = Infinity, id = "";
          for (const piece of pieces) {
            const {triangles, positions} = piece;
            for (let i = 0; i < triangles.length; i += 3) {
              triangle.a.fromArray(positions, triangles[i] * 3);
              triangle.b.fromArray(positions, triangles[i+1] * 3);
              triangle.c.fromArray(positions, triangles[i+2] * 3);
              const d = triangle.closestPointToPoint(picked, closest).distanceToSquared(picked);
              if (d < distance) {
                distance = d;
                id = piece.body.id;
              }
            }
          }
          this.trimPicks.set(id, point);
        }
        this.savedRegions = undefined;
      }
      this.callbacks.preview(pieces);
    }
    const count = this.trimPieces.length;
    if (request.mode === "both") {
      this.request = request;
      this.hint.textContent = "Keep all " + count + " regions as separate surfaces.";
    } else {
      this.slot = "regions";
      this.update();
      this.callbacks.changed();
      if (!this.trimPicks.size) return;
      if (this.trimPicks.size === count && request.mode === "remove") {
        this.error.textContent = "Keep at least one trim region";
        return;
      }
      const selected = {...request, regions: [...this.trimPicks.values()]};
      try {
        const response = await this.transport.request("surface.trim", {...selected, preview: true});
        if (!current() || !("revision" in response)) return;
        this.request = selected;
      } catch (error) {
        if (current()) this.error.textContent = error instanceof Error ? error.message : String(error);
        return;
      }
    }
    this.callbacks.status(count + " trim regions");
  }

  private async preview() {
    const version = this.version;
    const current = () => this.active && this.version === version;
    this.running = true;
    this.callbacks.changed(true);
    try {
      if (this.kind === "surfaceEditControlPoints") await this.readNet();
      if (this.kind !== "surfaceExtend" || this.value("extent") === "Distance")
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
        if (this.value("group") !== "Box") {
          this.hint.textContent = this.selected.size
            ? "Drag the handles or enter a displacement or weight."
            : this.inputNet.locked.length === this.inputNet.net.poles.length
              ? "Every active point affects a shared edge. Refine the grid or Unstitch to edit this face."
              : this.inputNet.inactive?.length
                ? "Points outside the trim have no effect. Pick an unlocked point."
                : "Pick a control point or choose a refinement. Unstitch to release a shared boundary.";
        }
        await this.callbacks.discardPreview();
        return;
      }
      const request = {...this.build(), editFeature: this.editFeature};
      if (this.kind === "surfaceTrim" && "cutters" in request && request.cutters) {
        await this.previewTrim(request, current);
        return;
      }
      const response = await this.transport.request(methods[this.kind], {...request, preview: true});
      if (!("revision" in response) || !current()) return;
      await this.displayPreview(response, request, current);
    } catch (error) {
      if (!current()) return;
      // Keep the last valid face and its matching grid together until the draft is valid again.
      const keepGrid = this.kind === "surfaceEditControlPoints" && this.net && this.net !== this.inputNet;
      if (!keepGrid) this.callbacks.preview();
      if (this.inputNet && !this.net) this.displayNet(this.inputNet);
      // Keep the inline editor focused while the user is partway through an expression.
      if (this.kind !== "surfaceEditControlPoints" && document.activeElement !== this.extendInput) this.callbacks.handles();
      const message = error instanceof Error ? error.message : String(error);
      if (this.kind === "surfaceExtend" && error instanceof CoreError) {
        this.extendEdges = error.details?.extendEdges;
        if (this.extendEdges?.length) this.hint.textContent = "Check the highlighted edge or choose another target.";
      }
      const issues = error instanceof CoreError && error.details?.patchIssues;
      if (this.patchRows && issues && issues.length) {
        this.patchIssues = issues;
        this.focusedIssue = undefined;
        this.updatePatchRows();
        if (issues.some(issue => issue.kind === "support" || issue.kind === "continuity")) this.error.textContent = message;
        else this.hint.textContent = "Select a mismatch to highlight its edges. Patch needs one closed loop.";
      } else if (message.startsWith("Select ") || (this.kind === "surfaceStitch" && this.selection.length === 1)) {
        this.hint.textContent = this.kind === "surfaceStitch" ? "Select adjoining surfaces." : message;
      } else if (this.profiles.length || this.value("mode") === "Grid") this.error.textContent = message;
      if (keepGrid) this.hint.textContent = "Showing the last valid preview.";
      else await this.callbacks.discardPreview().catch(() => {});
    } finally {
      this.running = false;
      this.callbacks.changed(true);
      if (this.active && version !== this.version) this.task = this.preview();
    }
  }
  private previewUnstitch(count: number) {
    // Unstitch changes connectivity only. Keep the original display pickable
    // and mark the released seams on it, including coincident sides of a slit.
    const items = this.profiles;
    const first = items[0];
    const lines: XYZ[][] = [];
    if (first?.kind === "face" || first?.kind === "edge") {
      const body = this.bodies.get(first.ref.bodyId);
      const picks = new Set(items.map(selectionKey));
      const uses = new Map<number, number>();
      const selected = new Map<number, number>();
      if (body && first.kind === "face") {
        for (const f of body.faces) {
          const picked = picks.has(selectionKey({kind: "face", ref: f.face, revision: body.revision})) ||
            f.faceKeys.some(key => picks.has("face:" + body.body.sceneId + ":" + key));
          for (const id of new Set(f.edgeIds)) {
            uses.set(id, (uses.get(id) ?? 0) + 1);
            if (picked) selected.set(id, (selected.get(id) ?? 0) + 1);
          }
        }
      }
      for (const e of body?.edges ?? []) {
        const item = {kind: "edge" as const, ref: e.edge};
        const id = e.edge.edgeId;
        if (first.kind === "face") {
          if (uses.get(id) !== 2 || !selected.has(id) || (this.checked("keepConnected") && selected.get(id) === 2)) continue;
        } else if (!picks.has(selectionKey(item))) continue;
        const points = appendCurveSamples(item, this.scene, this.sketches, this.bodies);
        if (points?.length) lines.push(points);
      }
    }
    this.callbacks.releasedEdges(lines);
    this.unstitchResult!.textContent = count + (count === 1 ? " surface" : " surfaces");
    this.parameters.hidden = false;
    const action = lines.length === 1 ? "The orange edge will open." : "The orange edges will open.";
    this.hint.textContent = !lines.length ? "The selected seams will open."
      : this.slot === "edges" ? action
      : action + (this.checked("keepConnected") ? " Adjacent selected faces stay joined." : " Selected faces separate.");
    this.callbacks.status(this.unstitchResult!.textContent + ". " + this.hint.textContent);
  }
  private async displayPreview(response: FeaturePreview, request: Request, current: () => boolean) {
    const output = [
      ...response.newSolids,
      ...response.affectedSolids,
      ...(response.newSurfaces ?? []),
      ...(response.affectedSurfaces ?? []),
    ];
    if (this.kind === "surfaceUnstitch") {
      this.request = request;
      this.previewUnstitch(output.length);
      return;
    }
    const pieces = await Promise.all(
      output.map((body) => this.scene.getProxyFor(body, {preview: true, revision: response.revision}))
    );
    if (!current()) return;
    if (response.controlNet && response.operation.type === "surfaceEditControlPoints") {
      for (const delta of response.operation.inputs.changes) this.changes.set([delta.u, delta.v].join(), delta);
      this.displayNet(response.controlNet);
    }
    if (this.kind === "surfacePatch" && this.value("mode") === "Grid") this.gridHandles();
    if (this.kind === "surfaceReverseNormals") {
      this.normalHandles(pieces);
      this.normalsResult!.textContent = pieces.length + " reversed, " + (this.profiles.length - pieces.length) + " unchanged";
      this.parameters.hidden = false;
      this.hint.textContent = pieces.length ? "Orange arrows show which surfaces will flip."
        : "Already consistent. Flip the entire group to switch sides.";
      this.callbacks.status(this.normalsResult!.textContent + ". " + this.hint.textContent);
      this.request = pieces.length ? request : undefined;
      this.callbacks.preview(pieces);
      return;
    }
    if (this.kind === "surfaceExtend") {
      this.extendEdges = response.extendEdges;
      if (response.extendHandle) this.extendHandle(response.extendHandle);
    }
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
    if (this.patchRows) this.hint.textContent = "Boundary closed, " + this.hint.textContent;
    if (this.entireLoop?.checked && this.extendEdges?.length)
      this.hint.textContent = "Entire loop, " + this.extendEdges.length + (this.extendEdges.length === 1 ? " edge" : " edges");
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
    if (this.value("group") === "Box") this.update();
    this.callbacks.status(this.hint.textContent);
  }

  async apply() {
    if (!this.ready || !this.request) throw Error("Wait for a valid surface preview");
    return this.transport.request(methods[this.kind], this.request);
  }
  suspend() {
    if (this.unstitchResult) this.callbacks.releasedEdges([]);
    this.boxDrag?.abort();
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
    this.boxEvents?.abort();
    this.suspend();
    this.fields.forEach((f) => f.invalidate());
    if (discard)
      void Promise.resolve(this.task)
        .then(() => this.callbacks.discardPreview())
        .catch((e) => this.callbacks.status(String(e)));
  }
}
