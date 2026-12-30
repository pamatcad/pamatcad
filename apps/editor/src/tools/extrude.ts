import type { SurfaceExtrudeProfile } from "./surface";
import type { ToolInput } from "../tool-window";
import { Body, type BodyProxy, type ExtrudeParameters, type FaceProperties, type PlaneFrame,
  type FaceRef, type Formula, type FormulaUnit, type LengthUnit, type AngleUnit, type Profiles, type Scene, type SketchProxy, type Transport, type Parameters } from "@pamatcad/sdk";
import { FormulaInput } from "../formula-input";
import { accepts, selectionKey, type SelectionFilter, type SelectionItem } from "../selection";
import { GeometrySelector, selectGeometry } from "../geometry-selector";
import type { ToolHandle } from "../tool-handles";
import originMarker from "../icons/handle-sketch-pivot.svg?raw";
import depthArrow from "../icons/handle-extrude-depth.svg?raw";
import taperArc from "../icons/handle-extrude-taper.svg?raw";

type Slot = "profiles" | "start" | "limit1" | "limit2" | "targets";
type Callbacks = {
  changed(live?: boolean): void;
  discardPreview(): Promise<void>;
  visibleTargets(): Parameters<"solid.extrude">["targets"];
  preview(bodies?: BodyProxy[], removed?: string[]): void;
  handles(items?: ToolHandle[]): void;
  status(text: string): void;
};
type Request = Parameters<"solid.extrude"> | Parameters<"surface.extrude">;
function negate<U extends FormulaUnit>(formula: Formula<U>): Formula<U> {
  return typeof formula === "object" ? { ...formula, expression: `-(${formula.expression})` }
    : typeof formula === "number" ? -formula : `-(${formula})`;
}

export class ExtrudeTool {
  private previewPending = false;
  private selecting = 0;
  private version = 0;
  private interaction = 0;
  private handleInput = false;
  private validVersion = -1;
  private request?: Request;
  private active = true;
  private disposed = false;
  private slot: Slot = "profiles";
  private selectors = new Map<Slot, GeometrySelector>();
  private inputs: Record<Slot, SelectionItem[]> = { profiles: [], start: [], limit1: [], limit2: [], targets: [] };
  private formulas = new Map<string, FormulaInput>();
  private canvasFields = new Map<string, HTMLTextAreaElement>();
  private originMarker = document.createElement("span");
  private outline?: { profiles: SelectionItem[]; segments: number[] };
  private faces = new Map<string, FaceProperties>();
  private frame?: PlaneFrame;
  private center: [number, number, number] = [0, 0, 0];
  private radius = 5;
  private selectionVersion = 0;
  private failure: HTMLElement;
  private previewTask?: Promise<void>;
  private savedFaces = new Map<string, FaceRef>();
  private orientToObject = true;
  editFeature?: string;

  constructor(readonly panel: HTMLElement, private scene: Scene, private transport: Transport,
    private sketches: Map<string, SketchProxy>, private bodies: Map<string, BodyProxy>, private callbacks: Callbacks, private surface?: SurfaceExtrudeProfile) {
    this.failure = panel.querySelector<HTMLElement>("#extrude-error")!;
    this.originMarker.className = "extrude-origin";
    this.originMarker.innerHTML = originMarker;
    this.originMarker.setAttribute("aria-hidden", "true");
    for (const [id, dimension] of [["length", "length"], ["length2", "length"], ["offset", "length"],
      ["taper1", "angle"], ["taper2", "angle"]] as const) {
      this.formulas.set(id, new FormulaInput(this.panel.querySelector<HTMLTextAreaElement>("#" + id)!, dimension, scene, () => this.change(true)));
    }
    for (const id of ["length", "length2", "offset", "taper1", "taper2", "length-side2"]) {
      const field = this.formulas.get(id === "length-side2" ? "length" : id)!;
      const input = document.createElement("textarea");
      input.id = "extrude-canvas-" + id;
      input.className = "tool-handle-input extrude-field";
      input.rows = 1;
      this.canvasFields.set(id, input);
      field.bind(input, () => { if (!this.handleInput && this.frame) this.scheduleHandles(); });
    }
    for (const select of panel.querySelectorAll("select")) select.onchange = () => {
      if (select.id === "extrude-mode" && select.value !== "auto") {
        select.querySelector<HTMLOptionElement>('option[value="auto"]')!.disabled = true;
      }
      if (select.id === "limit-kind1" || select.id === "limit-kind2") {
        this.selectionVersion++;
        this.slot = select.id === "limit-kind1" ? "limit1" : "limit2";
        this.inputs[this.slot] = [];
      }
      this.change();
    };
    for (const button of panel.querySelectorAll<HTMLButtonElement>("[data-extrude-type]")) {
      button.onclick = () => {
        this.field("extrude-type").value = button.dataset.extrudeType!;
        this.change();
      };
    }
    this.field("extrude-reverse").onchange = () => this.change();
    for (const slot of ["profiles", "start", "limit1", "limit2", "targets"] as const) {
      this.selectors.set(slot, new GeometrySelector(panel, slot,
        () => { this.selectionVersion++; this.slot = slot; this.updateForm(); this.callbacks.changed(); },
        () => { this.selectionVersion++; this.inputs[slot] = []; this.slot = slot; this.change(); },
        this.surface ? (item) => this.surface!.label(item) : undefined));
    }
    this.updateForm();
  }

  private field(id: string) { return this.panel.querySelector<HTMLInputElement>("#" + id)!; }
  private value(id: string) { return this.field(id).value; }
  get selection() { return this.inputs[this.slot]; }
  get profiles() { return this.inputs.profiles; }
  get pending() { return this.previewPending || this.selecting > 0; }
  get filter(): SelectionFilter {
    if (this.slot === "profiles") return this.surface ? "surfaceProfiles" : "profiles";
    if (this.slot === "start") return "faces";
    if (this.slot === "limit1" || this.slot === "limit2") return this.value("limit-kind" + this.slot.at(-1)) === "face" ? "faces" : "bodies";
    return "bodies";
  }
  get ready() { return !this.pending && this.validVersion === this.version && !!this.request; }

  async seed(selection: SelectionItem[]) {
    for (const item of selection) await this.select(item, true, true);
    this.change();
  }

  async load(feature: ToolInput) {
    const op = feature.operation;
    this.editFeature = feature.id;
    let p: ExtrudeParameters;
    const face = async (ref: FaceRef, profile = false): Promise<SelectionItem> => {
      const body = new Body(this.transport, {sceneId: this.scene.id, id: ref.bodyId});
      let canonical = "origin" in ref ? await body.faces.query({origin: ref.origin}).only() : ref;
      const proxy = "faceKey" in ref ? [...this.bodies.values()].find(p => p.faces.some(f => f.faceKeys.includes(ref.faceKey))) : this.bodies.get(ref.bodyId);
      if (!proxy) throw new Error("The selected face is unavailable before this feature.");
      if ("faceKey" in ref) canonical = proxy.faces.find(f => f.faceKeys.includes(ref.faceKey))!.face;
      const item: SelectionItem = {kind: "face", ref: canonical, revision: proxy.revision};
      this.savedFaces.set(selectionKey(item), ref);
      if (!this.surface || profile) this.faces.set(selectionKey(item), await body.faces.properties(ref));
      return item;
    };
    if (op.type === "surfaceExtrude" && this.surface) {
      const curves = this.surface.load(op.inputs);
      const regions = (op.inputs.regions ?? []).map(ref => ({kind:"region" as const, ref}));
      const faces = await Promise.all((op.inputs.faces ?? []).map(ref => face(ref, true)));
      this.inputs.profiles = op.inputs.normalFrom === "face" ? [...faces, ...curves, ...regions]
        : op.inputs.normalFrom === "region" ? [...regions, ...curves, ...faces] : [...curves, ...regions, ...faces];
      p = op.inputs.parameters ?? { length1: op.inputs.distance, taperAngle1: op.inputs.taper };
    } else if (op.type === "extrude" && !this.surface) {
      const { inputs } = op;
      p = op.parameters;
      const profiles = Array.isArray(inputs.profile) ? inputs.profile : [inputs.profile];
      this.inputs.profiles = await Promise.all(profiles.map(ref => "sketchId" in ref
        ? {kind: "region" as const, ref} : face(ref)));
      this.inputs.targets = (inputs.targets ?? []).map(ref => ({kind: "body", id: ref.id}));
      const scope = this.panel.querySelector<HTMLSelectElement>("#target-scope")!;
      // An empty saved list must stay empty even if the user has shown bodies since Apply.
      if (inputs.targets?.length === 0) scope.add(new Option("No bodies", "none"));
      scope.value = !inputs.targets ? "all" : inputs.targets.length ? "selected" : "none";
    } else throw Error("Expected an extrusion feature.");
    this.field("extrude-type").value = p.type ?? "oneSide";
    this.field("extrude-mode").value = p.mode ?? "newBody";
    this.field("symmetric-length").value = p.symmetricLength ?? "total";
    this.field("extrude-start").value = p.start?.type ?? "profilePlane";
    this.field("extrude-reverse").checked = p.direction === "negative";
    this.orientToObject = p.orientToObject === true;
    if (p.start?.type === "offset") this.formulas.get("offset")!.load(p.start.offset);
    if (p.start?.type === "object") this.inputs.start = [await face(p.start.face)];
    for (const side of [1,2] as const) {
      const extent = side === 1 ? p.extent1 : p.extent2;
      this.field("extent" + side).value = extent?.type ?? "length";
      if (extent?.type === "toObject") {
        this.field("limit-kind" + side).value = extent.face ? "face" : "body";
        this.inputs[side === 1 ? "limit1" : "limit2"] = extent.face ? [await face(extent.face)] : extent.body ? [{kind: "body", id: extent.body.id}] : [];
        this.field("object-extent" + side).value = extent.extent;
      }
      const length = (side === 1 ? p.length1 : p.length2) ?? 15;
      this.formulas.get(side === 1 ? "length" : "length2")!.load(p.direction === "negative" ? negate(length) : length);
      this.formulas.get("taper" + side)!.load((side === 1 ? p.taperAngle1 : p.taperAngle2) ?? 0);
    }
    this.change();
  }

  async select(pick: SelectionItem | SelectionItem[] | undefined, additive: boolean, seeding = false) {
    const item = Array.isArray(pick) ? pick[0] : pick;
    const curveSelection = this.surface && this.slot === "profiles";
    if (this.disposed || (item && !accepts(this.filter, item) && !(curveSelection && item.kind === "sketch"))) return;
    const slot = this.slot;
    const version = ++this.selectionVersion;
    this.interaction++;
    // Keep Apply and document switching disabled while validating a picked face.
    this.selecting++;
    this.callbacks.changed();
    try {
      let items: SelectionItem[] = Array.isArray(pick) ? pick : item ? [item] : [];
      if (slot === "profiles" && item?.kind === "sketch") {
        const sketch = this.sketches.get(item.id);
        items = this.surface ? (sketch?.curves ?? []).filter(c => !c.construction).map(c => ({kind:"sketchCurve", ref:c.entity}))
          : (sketch?.regions ?? []).map(({ region }) => ({ kind: "region", ref: region }));
      }
      if ((!this.surface || slot === "profiles") && item?.kind === "face") {
        const key = selectionKey(item);
        if (!this.faces.has(key)) this.faces.set(key, await new Body(this.transport, { sceneId: this.scene.id, id: item.ref.bodyId }).faces.properties(item.ref));
        if (slot === "profiles" && !this.faces.get(key)?.frame) throw new Error("Select a planar face for the profile.");
      }
      if (version !== this.selectionVersion || this.disposed || slot !== this.slot) return;
      const next = additive ? this.inputs[slot] : [];
      if (!this.surface && slot === "profiles") {
        const first = next[0];
        for (const candidate of items) {
          if (first && first.kind !== candidate.kind) throw new Error("Select sketch regions or planar faces together.");
          if (first?.kind === "region" && candidate.kind === "region" && first.ref.sketchId !== candidate.ref.sketchId)
            throw new Error("Select regions from one sketch.");
          if (first?.kind === "face" && candidate.kind === "face") {
            const a = this.faces.get(selectionKey(first))!.frame!, b = this.faces.get(selectionKey(candidate))!.frame!;
            const dot = (x: number[], y: number[]) => x.reduce((sum, n, i) => sum + n * y[i], 0);
            if (Math.hypot(dot(a.u, b.normal), dot(a.v, b.normal)) > 1e-10 ||
              Math.abs(dot(b.origin.map((n, i) => n - a.origin[i]), a.normal)) > 1e-7) throw new Error("Select coplanar faces.");
          }
        }
      }
      if ((slot === "limit1" || slot === "limit2") && item && !this.inputs[slot].some(previous => selectionKey(previous) === selectionKey(item))) this.orientToObject = true;
      this.inputs[slot] = selectGeometry(this.inputs[slot], items, additive || !!(curveSelection && item && !Array.isArray(pick)), slot === "profiles" || slot === "targets", seeding || Array.isArray(pick));
      if (!seeding) this.change();
    } catch (error) {
      if (!seeding && !this.disposed && version === this.selectionVersion) {
        this.change();
        this.callbacks.status(error instanceof Error ? error.message : String(error));
      }
    } finally {
      this.selecting--;
      this.callbacks.changed();
      if (!seeding && !this.selecting && !this.disposed && this.active && !this.ready) {
        if (!this.pending) this.previewTask = this.preview();
      }
    }
  }

  private updateForm() {
    const type = this.value("extrude-type"), start = this.value("extrude-start"), mode = this.value("extrude-mode");
    const show = (id: string, visible: boolean) => { this.panel.querySelector<HTMLElement>("#" + id)!.hidden = !visible; };
    if (this.surface) {
      this.field("surface-profileDirection").parentElement!.hidden =
        this.profiles.length > 0 && !this.profiles.some(item => accepts("curves", item));
    }
    show("offset-field", start === "offset");
    show("start-selection", start === "object");
    show("side2", type === "twoSides");
    show("side1-heading", type === "twoSides");
    show("symmetric-field", type === "symmetric");
    for (const button of this.panel.querySelectorAll<HTMLButtonElement>("[data-extrude-type]")) {
      button.setAttribute("aria-pressed", String(button.dataset.extrudeType === type));
    }
    const lengthLabel = type === "symmetric" ? this.value("symmetric-length") === "half" ? "Half-length" : "Total length" : "Length";
    this.panel.querySelector<HTMLElement>("#length1-label")!.textContent = lengthLabel;
    this.field("length").dataset.tooltip = type === "symmetric" ? "Symmetric " + lengthLabel.toLowerCase() : "Side 1: length";
    this.field("length").setAttribute("aria-label", type === "symmetric" ? "Symmetric " + lengthLabel.toLowerCase() : "Side 1 length");
    show("extrude-direction-field", type !== "symmetric" && (this.value("extent1") !== "length" ||
      (type === "twoSides" && this.value("extent2") !== "length")));
    show("targets-section", mode !== "newBody");
    show("target-selection", mode !== "newBody" && this.value("target-scope") === "selected");
    for (const side of [1, 2]) {
      const extent = type === "symmetric" ? "length" : this.value("extent" + side);
      show("extent" + side + "-field", type !== "symmetric");
      show("length" + side + "-field", extent === "length");
      show("limit" + side + "-selection", extent === "toObject");
    }
    if ((this.slot === "start" && start !== "object") || (this.slot === "targets" &&
      (mode === "newBody" || this.value("target-scope") !== "selected")) ||
      (this.slot === "limit1" && (type === "symmetric" || this.value("extent1") !== "toObject")) ||
      (this.slot === "limit2" && (type !== "twoSides" || this.value("extent2") !== "toObject"))) this.slot = "profiles";
    for (const [slot, selector] of this.selectors) {
      const limitKind = slot === "limit1" || slot === "limit2" ? this.value("limit-kind" + slot.at(-1)) : undefined;
      selector.update(this.inputs[slot], slot === this.slot, this.sketches, this.bodies, undefined,
        limitKind ? `Select a ${limitKind}…` : undefined);
      if (limitKind) {
        const pick = this.panel.querySelector<HTMLButtonElement>("#pick-" + slot)!;
        const label = `Side ${slot.at(-1)}: select limiting ${limitKind}`;
        pick.setAttribute("aria-label", label);
        pick.dataset.tooltip = label;
        const clear = this.panel.querySelector<HTMLButtonElement>("#clear-" + slot)!;
        clear.setAttribute("aria-label", `Clear side ${slot.at(-1)} limiting ${limitKind}`);
        clear.dataset.tooltip = `Side ${slot.at(-1)}: clear limiting ${limitKind}`;
      }
    }
    this.panel.querySelector<HTMLElement>("#selection-hint")!.textContent = {
      profiles: this.surface ? "Select curves, regions or planar faces. Double-click for a tangent chain. Click again to remove a selection." : "Select sketch regions or coplanar faces. Shift-click adds or removes.",
      start: "Select a starting face.", limit1: `Select the limiting ${this.value("limit-kind1")} for side 1.`,
      limit2: `Select the limiting ${this.value("limit-kind2")} for side 2.`, targets: "Select target bodies. Shift-click adds or removes.",
    }[this.slot];
  }

  visibilityChanged() {
    if (this.value("target-scope") === "visible" && this.value("extrude-mode") !== "newBody") this.change();
  }

  private change(live = false) {
    this.version++;
    // Completed handle steps may be displayed while the next step is pending.
    // Typed edits and changes to geometry or options start a new interaction.
    if (!this.handleInput) this.interaction++;
    this.validVersion = -1;
    this.failure.textContent = "";
    this.updateForm();
    if (!this.inputs.profiles.length || (this.value("extrude-start") === "object" && !this.inputs.start.length)) this.callbacks.handles();
    if (!live) this.callbacks.changed();
    if (!this.pending) this.previewTask = this.preview(live);
  }

  private async build(): Promise<Request> {
    const selected = this.inputs.profiles;
    if (!selected.length) throw new Error("Select an extrusion profile.");
    let profile: Profiles | undefined;
    let sheet: ReturnType<SurfaceExtrudeProfile["build"]> | undefined;
    const points: number[][] = [];
    // Reuse the same boundary while dragging. Only the start plane moves.
    const segments = this.outline?.profiles === selected ? undefined : [] as number[];
    const regions = selected.filter(item => item.kind === "region").map(item => item.ref);
    const faces = selected.filter(item => item.kind === "face");
    const refs = faces.map(item => this.savedFaces.get(selectionKey(item)) ?? item.ref);
    const curves = selected.filter(item => accepts("curves", item));
    let frame: PlaneFrame | undefined;
    for (const item of selected) {
      if (item.kind === "sketchCurve" || item.kind === "region") frame = this.sketches.get(item.ref.sketchId)?.frame;
      if (item.kind === "face") frame = this.faces.get(selectionKey(item))?.frame;
      if (frame) break;
    }
    for (const region of regions) {
      const proxy = this.sketches.get(region.sketchId)!;
      const selected = [...(proxy.regions ?? []), ...(proxy.retainedRegions ?? [])].find(r => r.region.id === region.id);
      if (!selected) throw new Error("The selected sketch profile is unavailable; select a replacement.");
      points.push(...selected.boundary);
      if (segments) for (const loop of [selected.boundary, ...selected.holes]) {
        for (let i=0; i<loop.length; i++) segments.push(...loop[i], ...loop[(i+1)%loop.length]);
      }
    }
    for (const item of faces) {
      const proxy = this.bodies.get(item.ref.bodyId)!;
      const range = proxy.faces.find((f) => selectionKey({ kind: "face", ref: f.face, revision: proxy.revision }) === selectionKey(item))!;
      if (segments) {
        const edges = new Set(range.edgeIds);
        for (const edge of proxy.edges) if (edges.has(edge.edge.edgeId)) {
          for (let i=0; i<edge.pointCount-(edge.closed ? 0 : 1); i++) {
            const a = (edge.firstPoint+i)*3, b = (edge.firstPoint+(i+1)%edge.pointCount)*3;
            const p = proxy.edgePoints;
            segments.push(p[a],p[a+1],p[a+2],p[b],p[b+1],p[b+2]);
          }
        }
      }
      for (let i = range.firstTriangle * 3; i < (range.firstTriangle + range.triangleCount) * 3; i++) {
        const index = proxy.triangles[i] * 3;
        points.push(Array.from(proxy.positions.subarray(index, index + 3)));
      }
    }
    if (this.surface) {
      sheet = this.surface.build(curves, points, segments, frame);
      this.frame = sheet.frame;
    } else {
      if (!frame) throw new Error("Select an available planar profile.");
      this.frame = frame;
      profile = regions.length ? regions : refs;
    }
    if (segments) this.outline = {profiles:selected,segments};
    const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
    for (const point of points) for (let i = 0; i < 3; i++) {
      min[i] = Math.min(min[i], point[i]); max[i] = Math.max(max[i], point[i]);
    }
    this.center = min.map((n, i) => (n + max[i]) / 2) as [number, number, number];
    const distance = this.frame.normal.reduce((sum, n, i) => sum + (this.center[i] - this.frame!.origin[i]) * n, 0);
    this.center = this.center.map((n, i) => n - distance * this.frame!.normal[i]) as [number, number, number];
    this.radius = points.reduce((radius, p) => Math.max(radius, Math.hypot(...p.map((n, i) => n - this.center[i]))), 1);
    const type = this.value("extrude-type") as NonNullable<ExtrudeParameters["type"]>;
    const parameters: ExtrudeParameters = { type };
    if (!this.surface) parameters.mode = this.value("extrude-mode") as NonNullable<ExtrudeParameters["mode"]>;
    const reverse = type !== "symmetric" && this.field("extrude-reverse").checked &&
      (this.value("extent1") !== "length" || (type === "twoSides" && this.value("extent2") !== "length"));
    if (reverse) parameters.direction = "negative";
    const fields: string[] = [];
    if (this.value("extrude-start") === "offset") { parameters.start = { type: "offset", offset: this.formulas.get("offset")!.expression as Formula<LengthUnit> }; fields.push("offset"); }
    else if (this.value("extrude-start") === "object") {
      const face = this.inputs.start[0];
      if (face?.kind !== "face") throw new Error("Select a starting face.");
      parameters.start = { type: "object", face: this.savedFaces.get(selectionKey(face)) ?? face.ref };
    } else parameters.start = { type: "profilePlane" };
    for (const side of (type === "twoSides" ? [1, 2] : [1]) as (1 | 2)[]) {
      const extent = type === "symmetric" ? "length" : this.value("extent" + side);
      if (extent === "length") {
        const id = side === 1 ? "length" : "length2";
        // The API direction reverses both sides. Compensate length extents so the
        // editor's Reverse checkbox affects only extents without a signed length.
        const formula = this.formulas.get(id)!.expression as Formula<LengthUnit>;
        parameters[side === 1 ? "length1" : "length2"] = reverse ? negate(formula) : formula;
        parameters[side === 1 ? "extent1" : "extent2"] = { type: "length" };
        fields.push(id);
      } else if (extent === "throughAll") parameters[side === 1 ? "extent1" : "extent2"] = { type: "throughAll" };
      else {
        if (this.orientToObject) parameters.orientToObject = true;
        const limit = this.inputs[side === 1 ? "limit1" : "limit2"][0];
        if (limit?.kind !== "body" && limit?.kind !== "face") throw new Error(`Select the limiting ${this.value("limit-kind" + side)} for side ${side}.`);
        parameters[side === 1 ? "extent1" : "extent2"] = { type: "toObject",
          ...(limit.kind === "face" ? { face: this.savedFaces.get(selectionKey(limit)) ?? limit.ref } : { body: { sceneId: this.scene.id, id: limit.id } }),
          extent: this.value("object-extent" + side) as "closest" | "touch" | "intersect" | "farthest" };
      }
      parameters[side === 1 ? "taperAngle1" : "taperAngle2"] = this.formulas.get("taper" + side)!.expression as Formula<AngleUnit>;
      fields.push("taper" + side);
    }
    if (type === "symmetric") parameters.symmetricLength = this.value("symmetric-length") as "total" | "half";
    const results = await Promise.allSettled(fields.map((id) => this.formulas.get(id)!.evaluate()));
    const invalid = results.find((r) => r.status === "rejected");
    if (invalid?.status === "rejected") throw invalid.reason;
    const first = selected.find(item => item.kind === "face" || item.kind === "region" || item.kind === "sketchCurve");
    if (sheet) return {
      sceneId: this.scene.id, profile: sheet.profile, direction: sheet.direction, parameters,
      normalFrom: first?.kind === "face" ? "face" : first?.kind === "region" ? "region" : undefined,
      regions: regions.length ? regions : undefined, faces: refs.length ? refs : undefined,
      ...(this.editFeature ? {editFeature: this.editFeature} : {})
    };
    if (!profile) throw Error("Select an extrusion profile.");
    let targets: Parameters<"solid.extrude">["targets"];
    if (parameters.mode !== "newBody") {
      const scope = this.value("target-scope");
      if (scope === "visible") targets = this.callbacks.visibleTargets();
      if (scope === "none") targets = [];
      if (scope === "selected") {
        targets = this.inputs.targets.filter((item) => item.kind === "body").map((item) => ({ sceneId: this.scene.id, id: item.id }));
        if (!targets.length) throw new Error("Select at least one target body, or choose All bodies.");
      }
    }
    return { profile, parameters, ...(targets ? { targets } : {}), ...(this.editFeature ? {editFeature: this.editFeature} : {}) };
  }

  private layoutFrame = 0;
  private scheduleHandles() {
    if (this.layoutFrame || !this.active || this.disposed) return;
    this.layoutFrame = requestAnimationFrame(() => {
      this.layoutFrame = 0;
      if (this.active && !this.disposed) this.updateHandles();
    });
  }
  private updateHandles() {
    cancelAnimationFrame(this.layoutFrame);
    this.layoutFrame = 0;
    if (!this.frame || !this.inputs.profiles.length || (this.value("extrude-start") === "object" && !this.inputs.start.length)) { this.callbacks.handles(); return; }
    const { normal, u } = this.frame;
    let offset = this.value("extrude-start") === "offset" ? this.formulas.get("offset")!.value : 0;
    if (this.value("extrude-start") === "object") {
      const face = this.inputs.start[0];
      if (face?.kind === "face") {
        const proxy = this.bodies.get(face.ref.bodyId)!;
        const range = proxy.faces.find((f) => selectionKey({ kind: "face", ref: f.face, revision: proxy.revision }) === selectionKey(face));
        if (range) {
          const values: number[] = [];
          for (let i = range.firstTriangle * 3; i < (range.firstTriangle + range.triangleCount) * 3; i++) {
            const vertex = proxy.triangles[i] * 3;
            values.push(normal.reduce((sum, n, j) => sum + (proxy.positions[vertex + j] - this.frame!.origin[j]) * n, 0));
          }
          const min = Math.min(...values), max = Math.max(...values);
          offset = min > 0 ? min : max < 0 ? max : 0;
        }
      }
    }
    const origin = this.center.map((n, i) => n + normal[i] * offset) as [number, number, number];
    const handles: ToolHandle[] = [{
      id:"extrude-origin", label:"Extrusion start", style:"point", kind:"plane", origin,
      outline:this.outline?.segments, guideFrom:this.center,
      direction:normal, tangent:u, value:0, unit:this.scene.units.length,
      inputs:[{element:this.originMarker,offset:[0,0]}], change:() => {},
    }];
    const add = (id: string, label: string, at: [number, number, number], direction: [number, number, number], side: number, factor = 1, handleId = id) => {
      const field = this.formulas.get(id)!;
      const taper = field.dimension === "angle";
      const input = this.canvasFields.get(handleId === "length-side2" ? handleId : id)!;
      input.setAttribute("aria-label", label + " formula");
      input.dataset.tooltip = label;
      handles.push({ id: handleId, label, origin: at, direction, tangent: u, kind: taper ? "angle" : "length", value: field.value, unit: field.unit, factor,
        artwork:taper ? taperArc : depthArrow,
        extrude:{side, radius:this.radius, sign:direction.reduce((sum,n,i) => sum+n*normal[i],0) < 0 ? -1 : 1},
        inputs: [{ element: input, offset: [0,0] }],
        change: (value) => {
          this.handleInput = true;
          try { field.setFromHandle(value, input); }
          finally { this.handleInput = false; }
        } });
    };
    if (this.value("extrude-start") === "offset") add("offset", "Start offset", this.center, normal, 0);
    const type = this.value("extrude-type");
    for (const side of (type === "oneSide" ? [1] : [1, 2])) {
      const extent = type === "symmetric" ? "length" : this.value("extent" + side);
      const direction = normal.map((n) => n * (side === 1 ? 1 : -1)) as [number, number, number];
      const id = type === "symmetric" || side === 1 ? "length" : "length2";
      const factor = type === "symmetric" && this.value("symmetric-length") === "total" ? 0.5 : 1;
      if (extent === "length") {
        add(id, type === "symmetric" ? "Symmetric " + (this.value("symmetric-length") === "total" ? "total length" : "half-length") : "Length " + side,
          origin, direction, side, factor, type === "symmetric" ? id + "-side" + side : id);
      }
      if (type !== "symmetric" || side === 1) {
        const reverse = extent === "length" ? this.formulas.get(id)!.value < 0 : this.field("extrude-reverse").checked;
        let toward = 1;
        const limit = this.inputs[side === 1 ? "limit1" : "limit2"][0];
        if (extent === "toObject" && this.orientToObject && (limit?.kind === "body" || limit?.kind === "face")) {
          const proxy = this.bodies.get(limit.kind === "body" ? limit.id : limit.ref.bodyId);
          const face = proxy && limit.kind === "face" ? proxy.faces.find(f =>
            selectionKey({kind:"face", ref:f.face, revision:proxy.revision}) === selectionKey(limit)) : undefined;
          if (proxy && (limit.kind === "body" || face)) {
            let min = Infinity, max = -Infinity;
            const first = face ? face.firstTriangle * 3 : 0;
            const end = face ? first + face.triangleCount * 3 : proxy.positions.length / 3;
            for (let i = first; i < end; i++) {
              const vertex = (face ? proxy.triangles[i] : i) * 3;
              const height = direction.reduce((sum, axis, j) => sum + axis * (proxy.positions[vertex + j] - origin[j]), 0);
              min = Math.min(min, height);
              max = Math.max(max, height);
            }
            if (max <= 1e-7 && min < -1e-7) toward = -1;
          }
        }
        const taperDirection = direction.map((n) => n * toward * (reverse ? -1 : 1)) as [number, number, number];
        add("taper" + side, "Taper " + side, origin, taperDirection, side);
      }
    }
    this.callbacks.handles(handles);
  }

  private async preview(live = false) {
    if (this.pending || !this.active || this.disposed) return;
    this.previewPending = true;
    this.callbacks.changed(true);
    if (live) await new Promise(requestAnimationFrame);
    const version = this.version;
    const interaction = this.interaction;
    try {
      if (!this.active || this.disposed) return;
      const request = await this.build();
      if (version !== this.version || interaction !== this.interaction || !this.active || this.disposed) return;
      this.updateHandles();
      const result = "sceneId" in request
        ? await this.transport.request("surface.extrude", { ...request, preview: true })
        : await this.transport.request("solid.extrude", { ...request, preview: true });
      if (!("revision" in result)) throw new Error("Expected an extrusion preview.");
      if (interaction !== this.interaction || !this.active || this.disposed) return;
      const meshes = await Promise.allSettled([...result.newSolids, ...result.affectedSolids, ...(result.newSurfaces ?? [])].map((body) =>
        this.scene.getProxyFor(body, { preview: true, revision: result.revision })));
      if (interaction !== this.interaction || !this.active || this.disposed) return;
      const proxies = meshes.map((mesh) => {
        if (mesh.status === "rejected") throw mesh.reason;
        return mesh.value;
      });
      this.request = request;
      this.validVersion = version;
      if (version === this.version && request.parameters?.mode === "auto") {
        const mode = result.operation.type === "extrude" ? result.operation.resolvedMode : undefined;
        const label = mode === "join" ? "Join" : mode === "cut" ? "Cut" : "New body";
        this.panel.querySelector<HTMLOptionElement>('#extrude-mode option[value="auto"]')!.textContent = "Auto — " + label;
      }
      this.callbacks.preview(proxies, result.removedSolids.map((body) => body.id));
      this.callbacks.status(version === this.version ? "Extrusion preview" : "Updating extrusion preview…");
    } catch (error) {
      if (version === this.version && interaction === this.interaction && this.active && !this.disposed) {
        this.validVersion = -1;
        this.callbacks.preview();
        const message = error instanceof Error ? error.message : String(error);
        this.failure.textContent = message;
        this.callbacks.status(message);
        await this.callbacks.discardPreview();
      }
    } finally {
      this.previewPending = false;
      if (this.active && !this.disposed && !this.pending && (this.version !== version || this.interaction !== interaction)) {
        this.previewTask = this.preview();
      } else this.callbacks.changed(true);
    }
  }

  get reviewInputs() { return this.request && !("sceneId" in this.request) ? this.request : undefined; }
  async apply() {
    if (!this.ready || !this.request) throw new Error("Wait for a valid preview before applying.");
    try {
      return "sceneId" in this.request
        ? await this.transport.request("surface.extrude", this.request)
        : await this.transport.request("solid.extrude", this.request);
    }
    catch (error) { this.failure.textContent = error instanceof Error ? error.message : String(error); throw error; }
  }

  async cancel() {
    this.close(false);
    await this.previewTask;
    await this.callbacks.discardPreview();
  }

  suspend() {
    cancelAnimationFrame(this.layoutFrame);
    this.layoutFrame = 0;
    this.active = false; this.interaction++;
  }
  resume() { this.active = true; this.updateForm(); this.callbacks.changed(); if (!this.ready) this.change(); else this.updateHandles(); }
  close(discard = true) {
    cancelAnimationFrame(this.layoutFrame);
    this.layoutFrame = 0;
    this.disposed = true;
    for (const field of this.formulas.values()) field.invalidate();
    this.version++;
    this.callbacks.handles();
    if (discard) void this.previewTask?.then(() => this.callbacks.discardPreview()).catch((error) => this.callbacks.status(String(error)));
  }
}
