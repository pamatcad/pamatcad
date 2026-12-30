import { Box3, Vector3 } from "three";
import type { Formula, FormulaDimension, FormulaUnit, LengthUnit, AngleUnit, Scene, Sketch, SketchEntityRef, SketchPattern, SketchPatternParameters, SketchProxy, SketchState, PatternDirection, AxisRef } from "@pamatcad/sdk";
import { FormulaInput } from "../formula-input";
import type { ToolHandle } from "../tool-handles";
import { edgeField, patternHandles, pathTrack } from "./edge-handles";
import pivot from "../icons/handle-sketch-pivot.svg?raw";
import pathGuide from "../icons/handle-sweep-path.svg?raw";
import { GeometrySelector } from "../geometry-selector";
import type { SketchPick } from "../sketch-display";
import { tangentChain, type SelectionItem } from "../selection";
import type { SketchToolName } from "./sketch-geometry";

export const patternTools = ["gridPattern", "circularPattern", "alongLinePattern"] as const;
export const isPatternTool = (tool: SketchToolName) => (patternTools as readonly string[]).includes(tool);
const toolType = { gridPattern: "grid", circularPattern: "circular", alongLinePattern: "alongLine" } as const;
type Role = "direction0" | "direction1" | "center" | "path";
type Reference = SketchEntityRef | AxisRef;
const isSketch = (ref: Reference): ref is SketchEntityRef => "sketchId" in ref;

export class PatternControls {
  id?: string;
  private type: SketchPatternParameters["type"] = "grid";
  private role?: Role;
  private removedPathIndex = -1;
  private sources: SketchEntityRef[] = [];
  private refs: Record<Role, Reference[]> = { direction0: [], direction1: [], center: [], path: [] };
  private selectors = new Map<Role, GeometrySelector>();
  private formulas = new Map<string, FormulaInput>();
  private canvasFields = new Map<string, ReturnType<typeof edgeField>>();
  private preview?: SketchPatternParameters;
  private pivot = document.createElement("div");
  private guide = document.createElement("div");
  private root: HTMLElement;
  constructor(panel: HTMLElement, private scene: Scene, sketch: () => Sketch | undefined, private changed: () => void, cancel: () => void) {
    this.root = panel.querySelector("#sketch-pattern-controls")!;
    this.pivot.className = "sweep-pivot"; this.pivot.innerHTML = pivot;
    this.guide.className = "sweep-path-guide"; this.guide.innerHTML = pathGuide;
    for (const field of this.root.querySelectorAll<HTMLTextAreaElement>("textarea[data-pattern-dimension]")) {
      this.formulas.set(field.id, new FormulaInput(field, field.dataset.patternDimension as FormulaDimension, scene,
        () => { this.layout(); changed(); }, { sketch, error: panel.querySelector<HTMLElement>("#sketch-error")! }));
    }
    for (const field of this.root.querySelectorAll("select,input")) field.addEventListener("input", () => { this.layout(); changed(); });
    for (const field of this.root.querySelectorAll<HTMLSelectElement>("[data-pattern-choice]")) {
      const group = document.createElement("div");
      group.className = "extrude-sides";
      group.setAttribute("role", "group");
      group.setAttribute("aria-labelledby", field.getAttribute("aria-labelledby")!);
      for (const option of field.options) {
        const button = document.createElement("button");
        button.type = "button";
        button.value = option.value;
        button.textContent = option.label;
        button.onclick = () => {
          if (field.value === option.value) return;
          field.value = option.value;
          field.dispatchEvent(new Event("input", { bubbles: true }));
        };
        group.append(button);
      }
      field.tabIndex = -1;
      field.setAttribute("aria-hidden", "true");
      field.after(group);
    }
    for (const slot of ["direction0", "direction1", "center", "path"] as const) {
      this.selectors.set(slot, new GeometrySelector(panel, "pattern-" + slot,
        () => { this.role = this.role === slot ? undefined : slot; this.layout(); changed(); },
        () => { this.refs[slot] = []; this.role = slot; this.layout(); changed(); }));
    }
    panel.querySelector<HTMLButtonElement>("#sketch-pattern-cancel")!.onclick = cancel;
  }
  private field(id: string) { return this.root.querySelector<HTMLInputElement | HTMLSelectElement>("#" + id)!; }
  private checked(id: string) { return (this.field(id) as HTMLInputElement).checked; }
  private formula<U extends FormulaUnit>(id: string) { return this.formulas.get(id)!.expression as Formula<U>; }
  private load(id: string, formula: Formula<FormulaUnit>) { this.formulas.get(id)!.load(formula); }
  activate(tool: SketchToolName, sources: SketchEntityRef[], pattern?: SketchPattern) {
    this.preview = undefined;
    this.type = toolType[tool as keyof typeof toolType]; this.id = pattern?.id; this.role = undefined;
    this.sources = [...sources]; this.refs = { direction0: [], direction1: [], center: [], path: [] };
    this.root.querySelector("#pattern-result")!.textContent = "";
    if (pattern) {
      const p = pattern.parameters; this.sources = [...p.sources];
      if (p.type === "grid") {
        this.field("pattern-distance-mode").value = p.mode; this.field("pattern-dimensions").value = String(p.directions.length);
        p.directions.forEach((d, i) => {
          this.refs[`direction${i}` as Role] = [d.line ?? d.axis!]; (this.field(`pattern-reverse-${i}`) as HTMLInputElement).checked = !!d.reverse;
          this.field(`pattern-side-${i}`).value = d.mode;
          for (const side of ["positive", "negative"] as const) if (d[side]) {
            this.load(`pattern-count-${i}-${side}`, d[side]!.count); this.load(`pattern-length-${i}-${side}`, d[side]!.length);
          }
        });
      } else {
        this.load("pattern-count", p.count);
        if (p.type === "circular") {
          this.refs.center = [p.center]; this.field("pattern-circular-mode").value = p.mode;
          this.load("pattern-start", p.startAngle ?? 0); this.load("pattern-end", p.endAngle ?? 90);
        } else {
          this.refs.path = [...p.path]; this.field("pattern-distance-mode").value = p.mode;
          this.load("pattern-distance", p.distance); this.field("pattern-orientation").value = p.orientation;
          (this.field("pattern-path-reverse") as HTMLInputElement).checked = !!p.reverse;
        }
      }
    }
    this.layout();
  }
  setSources(sources: SketchEntityRef[]) {
    if (this.sources.length === sources.length && this.sources.every((r, i) => r.id === sources[i].id)) return false;
    this.sources = sources; return true;
  }
  get picking() { return this.role !== undefined; }
  get pickingAxis() { return !!this.role?.startsWith("direction"); }
  get completeSelection() { return this.sources.length > 0 && (this.type === "grid" ? this.refs.direction0.length > 0 && (this.field("pattern-dimensions").value === "1" || this.refs.direction1.length > 0) : this.type === "circular" ? this.refs.center.length > 0 : this.refs.path.length > 0); }
  get hasDraft() { return !!this.id || this.sources.length > 0 || this.references.length > 0; }
  get directions(): Pick<PatternDirection, "line" | "axis" | "reverse">[] {
    return this.type !== "grid" ? [] : [0, 1].slice(0, Number(this.field("pattern-dimensions").value)).flatMap(i => this.refs[`direction${i}` as Role].map(r => ({ ...(isSketch(r) ? {line: r} : {axis: r}), reverse: this.checked(`pattern-reverse-${i}`) })));
  }
  private get references() { return this.type === "grid" ? [...this.refs.direction0, ...(this.field("pattern-dimensions").value === "2" ? this.refs.direction1 : [])] : this.type === "circular" ? this.refs.center : this.refs.path; }
  get inputs() { return [...this.sources, ...this.references.filter(isSketch)].map(r => r.id); }
  pick(picks: SketchPick[], state: SketchState, item?: SelectionItem, chainSource?: SketchProxy, additive = false): boolean {
    if (!this.role) return false;
    let ref: Reference | undefined;
    if (this.pickingAxis && item?.kind === "axis") ref = item.ref;
    else ref = picks.flatMap(p => p.kind === "geometry" ? state.entities.filter(e => e.reference.id === p.id) : [])
      .find(e => this.role === "center" ? e.geometry.type === "point" : this.pickingAxis ? e.geometry.type === "line" : e.geometry.type !== "point")?.reference;
    if (!ref) return false;
    const refs = this.refs[this.role], index = refs.findIndex(r => r.id === ref!.id);
    if (this.role === "path" && chainSource && isSketch(ref)) {
      const chain = tangentChain({kind: "sketchCurve", ref}, chainSource);
      if (!additive) refs.length = 0;
      else if (index < 0 && this.removedPathIndex >= 0) refs.splice(this.removedPathIndex, 0, ref);
      for (const curve of chain) {
        if (curve.kind === "sketchCurve" && !refs.some(r => r.id === curve.ref.id)) refs.push(curve.ref);
      }
    } else if (this.role === "path") {
      this.removedPathIndex = index;
      if (index < 0) refs.push(ref); else refs.splice(index, 1);
    }
    else { this.refs[this.role] = [ref]; this.role = undefined; }
    this.layout(); this.changed(); return true;
  }
  parameters(): SketchPatternParameters {
    const sources = [...this.sources]; if (!sources.length) throw new Error("Select geometry to pattern.");
    const required = (role: Role, label: string) => { if (!this.refs[role].length) throw new Error(`Select ${label}.`); return this.refs[role][0]; };
    const mode = this.field("pattern-distance-mode").value as "spacing" | "total";
    if (this.type === "grid") {
      const directions: PatternDirection[] = Array.from({ length: Number(this.field("pattern-dimensions").value) }, (_, i) => {
        const side = (name: string) => ({ count: this.formula<FormulaUnit>(`pattern-count-${i}-${name}`), length: this.formula<LengthUnit>(`pattern-length-${i}-${name}`) });
        const mode = this.field(`pattern-side-${i}`).value as "oneSided" | "twoSided", ref = required(`direction${i}` as Role, `direction ${i + 1}`);
        return { ...(isSketch(ref) ? {line: ref} : {axis: ref}), reverse: this.checked(`pattern-reverse-${i}`), mode, positive: side("positive"), ...(mode === "twoSided" ? { negative: side("negative") } : {}) };
      });
      return { type: "grid", sources, mode, directions };
    }
    const count = this.formula<FormulaUnit>("pattern-count");
    if (this.type === "circular") {
      const mode = this.field("pattern-circular-mode").value as "full" | "partial";
      return { type: "circular", sources, center: required("center", "a center point") as SketchEntityRef, mode, count,
        ...(mode === "partial" ? { startAngle: this.formula<AngleUnit>("pattern-start"), endAngle: this.formula<AngleUnit>("pattern-end") } : {}) };
    }
    required("path", "a connected path");
    return { type: "alongLine", sources, path: [...this.refs.path] as SketchEntityRef[], reverse: this.checked("pattern-path-reverse"), mode, count, distance: this.formula<LengthUnit>("pattern-distance"), orientation: this.field("pattern-orientation").value as "keep" | "tangent" };
  }
  result(pattern?: SketchPattern) {
    this.preview = pattern?.parameters;
    if (pattern?.parameters.type === "circular" && typeof pattern.parameters.count === "object") (this.root.querySelector("#pattern-end") as HTMLTextAreaElement).disabled = pattern.parameters.count.computed.value <= 1;
    this.root.querySelector("#pattern-result")!.textContent = pattern ? `${pattern.generatedCount} new ${pattern.generatedCount === 1 ? "copy" : "copies"}` : "";
  }
  handles(proxy: SketchProxy, state: SketchState): ToolHandle[] {
    // A short path can reject the initial spacing. Offer a correction at its last valid station.
    const p = this.preview ?? (this.type === "alongLine" && this.completeSelection ? this.parameters() : undefined);
    if (!p) return [];
    const { frame } = proxy, normal = new Vector3(...frame.normal);
    const marker: ToolHandle = {
      id:"pattern-origin", label:"Pattern origin", style:"point", kind:"length", unit:"mm", value:0,
      origin:frame.origin, direction:frame.normal, tangent:frame.u, inputs:[{element:this.pivot,offset:[0,0]}], change() {},
    };
    if (p.type === "alongLine") {
      const curves = p.path.map(curve => ({ type:"sketch" as const, curve }));
      const track = pathTrack({curves, reverse:p.reverse}, this.scene, new Map([[proxy.sketch.id,proxy]]), new Map(), this.guide, {sketch:state});
      return patternHandles(p,marker,this.formulas,this.canvasFields,{track,preview:!!this.preview});
    }

    const ids = new Set(p.sources.map(r => r.id)), bounds = new Box3(), sample = new Vector3();
    for (const point of proxy.points) if (ids.has(point.entity.id)) bounds.expandByPoint(sample.fromArray(point.position));
    for (const curve of proxy.curves) if (ids.has(curve.entity.id)) {
      for (const point of curve.points) bounds.expandByPoint(sample.fromArray(point));
    }
    if (bounds.isEmpty()) return [];
    const origin = bounds.getCenter(new Vector3());
    // A world-aligned bounding box can have its center outside a tilted sketch plane.
    origin.addScaledVector(normal, normal.dot(sample.fromArray(frame.origin).sub(origin)));
    if (p.type === "grid") {
      marker.origin = origin.toArray();
      const directions = p.directions.map(d => {
        const line = d.line && proxy.curves.find(c => c.entity.id === d.line!.id)?.points;
        const axis = d.axis && this.scene.construction.axes.find(a => a.reference.id === d.axis!.id)?.geometry;
        return line ? new Vector3(...line.at(-1)!).sub(new Vector3(...line[0]))
          : axis && new Vector3(...axis.direction).projectOnPlane(normal);
      });
      return patternHandles(p,marker,this.formulas,this.canvasFields,{directions});
    }

    const center = proxy.points.find(point => point.entity.id === p.center.id);
    if (!center) return [];
    marker.origin = center.position;
    const radial = origin.sub(new Vector3(...center.position)), radius = radial.length();
    if (radius < 1e-7) radial.fromArray(frame.u);
    radial.normalize();
    marker.tangent = radial.toArray();
    return patternHandles(p,marker,this.formulas,this.canvasFields,{radius});
  }
  private layout() {
    for (const e of this.root.querySelectorAll<HTMLElement>("[data-pattern-type]")) e.hidden = !e.dataset.patternType!.split(" ").includes(this.type);
    this.root.querySelector<HTMLElement>("#pattern-direction-1")!.hidden = this.field("pattern-dimensions").value !== "2";
    if (this.role === "direction1" && this.field("pattern-dimensions").value !== "2") this.role = undefined;
    for (let i = 0; i < 2; i++) {
      const twoSided = this.field(`pattern-side-${i}`).value === "twoSided";
      this.root.querySelector<HTMLElement>(`#pattern-${i}-negative`)!.hidden = !twoSided;
      this.root.querySelector<HTMLElement>(`#pattern-${i}-positive > span`)!.hidden = !twoSided;
    }
    for (const field of this.root.querySelectorAll<HTMLSelectElement>("[data-pattern-choice]")) {
      for (const button of field.nextElementSibling!.querySelectorAll<HTMLButtonElement>("button")) {
        button.setAttribute("aria-pressed", String(button.value === field.value));
      }
    }
    this.root.querySelector<HTMLElement>("#pattern-angles")!.hidden = this.type !== "circular" || this.field("pattern-circular-mode").value !== "partial";
    const count = this.formula<FormulaUnit>("pattern-count");
    (this.root.querySelector("#pattern-end") as HTMLTextAreaElement).disabled = (typeof count === "object" ? count.computed.value : Number(count)) <= 1;
    for (const e of this.root.querySelectorAll("[data-pattern-length-label]")) e.textContent = this.field("pattern-distance-mode").value === "spacing" ? "Spacing" : "Total length";
    for (const [role, selector] of this.selectors) selector.show(this.refs[role].map(r => isSketch(r) ? r.id : this.scene.construction.axes.find(a => a.reference.id === r.id)?.name ?? r.id), this.role === role);
    this.root.querySelector("#pattern-selection-hint")!.textContent = this.role === "path" ? "Double-click a curve for its tangent chain. Click Path again to return to source selection." : this.role === "center" ? "Select a center point." : this.pickingAxis ? "Select a sketch line or construction axis." : "Select source geometry. Shift-click to add or remove.";
  }
}
