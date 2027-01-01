import { Sketch, type Formula, type FormulaUnit, type LengthUnit, type AngleUnit, type Scene, type SketchState, type SketchProxy, type SketchOffset, type SketchEntityRef, type Primitive, type ConstraintKind, type DimensionKind, type SketchSupport, type GeometryData } from "@pamatcad/sdk";
import template from "./sketch.html?raw";
import { drawing, drawingClicks, variants, pointOf, distance, bearing, type DrawingFields, type SketchToolName } from "./sketch-geometry";
import { sketchDisplayDefaults, type SketchDisplayOptions, type SketchPick } from "../sketch-display";
import { type Hit, type Point, type ViewState, Viewport } from "../viewport";
import type { SelectionItem } from "../selection";
import { FormulaInput, formatDimension, niceValue, unitScale } from "../formula-input";
import { resizeFormulaField } from "../formula-autocomplete";
import type { ToolHandle } from "../tool-handles";
import moveAxis from "../icons/handle-sketch-move-axis.svg?raw";
import moveRotation from "../icons/handle-sketch-move-rotate.svg?raw";
import pivotMarker from "../icons/handle-sketch-pivot.svg?raw";
import distanceArrow from "../icons/handle-edge-distance.svg?raw";
const icons = import.meta.glob<string>("../icons/*.svg", { query: "?url", import: "default", eager: true });
const toolIcons = import.meta.glob<string>("../icons/sketch-*.svg", { query: "?raw", import: "default", eager: true });
import { dimensionChoices, dimensionLayout, inferDimension, scaleDimensionFormula } from "../sketch-dimensions";
import { connectedSelection, constraintSelection } from "./sketch-constraints";
import { TextControls } from "./sketch-text";
import { FitGeometryControls } from "./sketch-fit-geometry";
import { PatternControls, patternTools, isPatternTool } from "./sketch-patterns";
const editing = new Set<SketchToolName>(["select", "dimension", "project", "fitGeometry", "offset", "rounding", "scale", "move", "split", "remove", ...patternTools]);
const pointSnapPixels = 8;
const title = (s: string) => (s === "rounding" ? "fillet" : s).replace(/([A-Z])/g, " $1").replace(/^./, c => c.toUpperCase());
const errorText = (e: unknown) => e instanceof Error ? e.message : String(e);
type OffsetLabel = { id: string; from: Point; to: Point; label: Point; value: number; side: 0 | 1; offset?: string; draft: boolean };
const moveFields = ["sketch-move-x", "sketch-move-y", "sketch-angle"] as const;
type MoveDraft = { values: [number, number, number]; sources: [Formula<LengthUnit>, Formula<LengthUnit>, Formula<AngleUnit>]; pivot: Point; copy?: boolean };
type Hooks = {
  sketchState(id: string): Promise<SketchState>;
  changed(pending: boolean, live?: boolean): void;
  proxy(proxy: SketchProxy): void;
  visibility(choosingPlane: boolean, fitting?: boolean): void;
  status(text: string): void;
};
export class SketchTool {
  sketch?: Sketch;
  state?: SketchState;
  private patternIds = new Set<string>();
  proxy?: SketchProxy;
  readonly previousView: ViewState;
  alignmentView: ViewState;
  readonly selected = new Set<string>();
  // "select" is the idle state; it has no ribbon command.
  tool: SketchToolName = "select";
  constraint?: ConstraintKind;
  variant = 0;
  private points: Point[] = [];
  private cursor?: Point;
  private options: SketchDisplayOptions = { ...sketchDisplayDefaults };
  private queue: Promise<unknown> = Promise.resolve();
  private pendingCount = 0;
  private blockingCount = 0;
  private handleVersion = 0;
  private previewQueued = false;
  private updateRunning = false;
  private regionsPending = false;
  private version = 0;
  private interaction = 0;
  private active = true;
  private lifetime?: AbortController;
  private popup?: HTMLElement;
  private textControls: TextControls;
  private fitControls: FitGeometryControls;
  private patternControls: PatternControls;
  private editingText?: string | null; // null is a newly placed, uncommitted text draft.
  private dragText?: { id: string; cursor: Point; origin: Point };
  private dirty = new Set<string>();
  private formulas = new Map<string, FormulaInput>();
  private draftValid = false;
  private pivot: Point = [0, 0];
  private pickingPivot = false;
  private movePivot = document.createElement("button");
  private moveAccepted: MoveDraft = { values: [0,0,0], sources: ["0 mm","0 mm","0 deg"], pivot: [0,0] };
  private moveCandidate?: MoveDraft;
  private moveInput?: string;
  private moveGesture?: { draft: MoveDraft; state?: SketchState; proxy?: SketchProxy };
  private repairingProjection?: string;
  private changingSupport = false;
  private snapRefs = new Map<string, SketchEntityRef>();
  private dimensionKind?: DimensionKind;
  private filletDimension?: string;
  private editingOffset?: string;
  private editPreview?: SketchState;
  private editProxy?: SketchProxy;
  private editAnnotations: OffsetLabel[] = [];
  private shownOffsetAnnotations: OffsetLabel[] = [];
  private offsetPositions: [Point | undefined, Point | undefined] = [undefined, undefined];
  private splitTarget?: { position: Point; curves: SketchEntityRef[] };
  private formulaPointer?: number;
  private drawingPointer?: Point;
  private rawDrawingPoint?: Point;
  private shiftDown = false;
  private lineOrientation?: "horizontal" | "vertical";
  private liveFieldsShown = false;
  private dimensionPosition?: Point;
  private annotationDrag?: { id: string; start: Point; original: Point; position: Point; moved: boolean; offset?: OffsetLabel };
  private dragCircle = false;
  private dragEntity?: SketchEntityRef;
  private dragStart?: { client: Point; source?: SketchProxy };
  private dragGestureOpen = false;
  private dragGestureEnding?: boolean;
  private dragLine?: { cursor: Point; from: Point; to: Point };
  private dragSpline?: { cursor: Point; points: { point: SketchEntityRef; position: Point }[] };
  private dragExcluded = new Set<string>();
  private dragPosition?: Point;
  private dragMoved = false;
  private dragQueued?: { entity: SketchEntityRef; position: Parameters<Sketch["drag"]>[1] };
  private liveDimensions: HTMLElement;
  private creating = false;
  private constructionMode = false;
  private snapGeometry = true;
  private snapGrid = false;
  constructor(private panel: HTMLElement, private scene: Scene, private viewport: Viewport, private hooks: Hooks) {
    this.previousView = viewport.captureView();
    this.alignmentView = this.previousView;
    panel.innerHTML = template;
    this.liveDimensions = this.find(".sketch-live-dimensions");
    // All icon controls share the same accessible toggle and palette styling.
    const option = (group: string, label: string, icon: string, tip: string, pressed: boolean, action: (button: HTMLButtonElement) => void) => {
      const button = document.createElement("button");
      button.type = "button";
      button.dataset.tooltip = tip;
      button.setAttribute("aria-label", label);
      button.setAttribute("aria-pressed", String(pressed));
      const glyph = document.createElement("span");
      glyph.className = "sketch-option-icon";
      glyph.style.setProperty("--icon", `url("${icons[`../icons/${icon}.svg`]}")`);
      glyph.setAttribute("aria-hidden", "true");
      button.append(glyph);
      button.onclick = () => action(button);
      this.get(group).append(button);
      return button;
    };
    for (const construction of [false, true]) {
      const button = option("sketch-construction", construction ? "Construction geometry" : "Normal geometry",
        construction ? "sketch-construction" : "sketch-line",
        construction ? "Construction geometry: guides excluded from closed profiles." : "Normal geometry: contributes to closed profiles for solid operations.",
        !construction, () => {
          const selected = this.geometry();
          const texts = this.state?.texts.filter(t => this.selected.has(t.id)) ?? [];
          if (this.editingText !== undefined) {
            this.constructionMode = construction;
            this.selectionChanged(); this.schedulePreview();
          } else if (texts.length) {
            void this.run(async () => { for (const text of texts) await this.sketch!.texts.update(text.id, { construction }); });
          } else if (selected.length) {
            void this.run(() => this.sketch!.construction(selected.map(e => e.reference), construction));
          } else {
            this.constructionMode = construction;
            this.selectionChanged();
            this.schedulePreview();
          }
        });
      button.dataset.construction = String(construction);
    }
    this.input("sketch-auto").onchange = () => this.run(() => this.sketch!.settings({ autoRecompute: (this.get("sketch-auto") as HTMLInputElement).checked }));
    this.get("sketch-recompute").onclick = () => this.run(() => this.sketch!.recompute());
    for (const [value, label, icon] of [
      ["none", "No highlight", "sketch-highlight-none"], ["constrained", "Constrained geometry", "sketch-highlight-constrained"],
      ["partial", "Partially constrained geometry", "sketch-freedom-partial"], ["unconstrained", "Unconstrained geometry", "sketch-highlight-unconstrained"],
    ] as const) {
      const button = option("sketch-highlight", label, icon, value === "none" ? "Show normal geometry colors" : "Highlight " + label.toLowerCase(), this.options.highlight === value, () => {
        this.options.highlight = this.options.highlight === value ? "none" : value;
        for (const control of this.get("sketch-highlight").querySelectorAll("button")) control.setAttribute("aria-pressed", String(control.dataset.highlight === this.options.highlight));
        this.display();
      });
      button.dataset.highlight = value;
    }
    for (const [name, icon] of [["lines", "sketch-line"], ["points", "sketch-point"], ["constraints", "sketch-display-constraints"],
      ["dimensions", "sketch-display-dimensions"], ["construction", "sketch-display-construction"], ["projections", "sketch-display-projections"]] as const) {
      option("sketch-display-options", "Show " + name, icon, "Show or hide " + name, this.options[name], button => {
        this.options[name] = !this.options[name];
        button.setAttribute("aria-pressed", String(this.options[name]));
        this.display();
      });
    }
    option("sketch-snap-options", "Snap to geometry", "sketch-snap", "Snap to existing sketch points", this.snapGeometry, button => {
      this.snapGeometry = !this.snapGeometry;
      button.setAttribute("aria-pressed", String(this.snapGeometry));
    });
    option("sketch-snap-options", "Snap to grid", "sketch-grid", "Snap to the sketch grid", this.snapGrid, button => {
      this.snapGrid = !this.snapGrid;
      button.setAttribute("aria-pressed", String(this.snapGrid));
    });
    this.get("sketch-action").onclick = () => {
      if (this.creating) return;
      if ((this.tool === "move" || this.tool === "fitGeometry" || isPatternTool(this.tool)) && (this.pending || !this.draftValid || this.moveGesture)) return;
      this.creating = true;
      void this.run(() => this.action()).finally(() => {
        this.creating = false;
        if (this.active) this.hooks.changed(this.pending);
      });
    };
    this.get("sketch-pivot").innerHTML = toolIcons["../icons/sketch-pivot.svg"];
    this.get("sketch-pivot").querySelector("svg")!.setAttribute("aria-hidden","true");
    this.movePivot.type = "button";
    this.movePivot.className = "sketch-move-pivot";
    this.movePivot.setAttribute("aria-label","Change move pivot");
    this.movePivot.dataset.tooltip = "Pick pivot";
    this.movePivot.innerHTML = pivotMarker;
    const source = document.createElement("span");
    source.setAttribute("aria-hidden", "true");
    source.innerHTML = pivotMarker;
    this.movePivot.append(source);
    this.movePivot.onclick = () => this.get("sketch-pivot").click();
    this.get("sketch-pivot").onclick = () => {
      this.pickingPivot = !this.pickingPivot;
      if (this.tool === "move" || this.tool === "scale") {
        this.cursor = undefined;
        this.movePivot.classList.remove("snapped");
        this.display();
      }
      this.get("sketch-pivot").setAttribute("aria-pressed",String(this.pickingPivot));
      this.hooks.status(this.pickingPivot ? "Pick the transform pivot in the sketch." : "Pivot selection cancelled.");
      void this.handles();
    };
    this.get("sketch-repair-support").onclick = () => {
      this.changingSupport = true;
      this.supportChooser(true);
    };
    this.textControls = new TextControls(this.panel, this.scene, this.hooks.sketchState,
      () => { if (this.active) this.schedulePreview(); }, message => { if (this.active) this.showError(message); });
    this.get("sketch-text-cancel").onclick = () => this.choose("select");
    this.get("sketch-text-done").onclick = () => {
      if (this.creating || !this.draftValid || this.pending) return;
      this.creating = true;
      void this.run(() => this.action()).finally(() => { this.creating = false; this.hooks.changed(this.pending); });
    };
    for (const field of this.panel.querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>("#sketch-config input, #sketch-config select, #sketch-config textarea, .sketch-live-dimensions textarea")) {
      if (field.closest("#sketch-fit, #sketch-pattern-controls") || field.type === "file" || ["sketch-font-family", "sketch-weight"].includes(field.id)) {
        continue;
      }
      const changed = () => {
        if (this.tool === "move") this.moveCandidate = undefined;
        this.dirty.add(field.id);
        this.schedulePreview();
        void this.handles();
      };
      const dimension = field.dataset.dimension as "length" | "angle" | undefined;
      if (field instanceof HTMLTextAreaElement && (dimension || field.id === "sketch-scale")) {
        this.formulas.set(field.id, new FormulaInput(field, dimension ?? "scalar", this.scene, changed, {
          sketch: () => this.sketch,
          resized: () => this.viewport.render(),
          error: this.get("sketch-error"),
        }));
        this.setNumericField(field.id, Number(field.value));
      } else field.addEventListener("input", changed);
    }
    this.get("sketch-fit-cancel").onclick = () => this.escape();
    this.fitControls = new FitGeometryControls(this.panel, this.scene, this.viewport, () => {
      if (this.active && this.tool === "fitGeometry") this.schedulePreview();
    });
    this.patternControls = new PatternControls(this.panel, this.scene, () => this.sketch, () => {
      if (!this.active || !isPatternTool(this.tool)) return;
      this.options.patternInputs = this.patternControls.inputs; this.options.patternDirections = this.patternControls.directions;
      this.schedulePreview(); this.display();
    }, () => this.escape());
    this.choose("select");
    this.resume();
    this.supportChooser(true);
  }
  private get(id: string) {
    return (this.panel.querySelector<HTMLElement>(`#${id}`) ?? this.liveDimensions.querySelector<HTMLElement>(`#${id}`))!;
  }
  private find(selector: string) {
    return this.panel.querySelector<HTMLElement>(selector)!;
  }
  private input(id: string) {
    return this.get(id) as HTMLInputElement | HTMLTextAreaElement;
  }
  get pending() {
    return this.pendingCount > 0;
  }
  get historyBusy() { return !!this.dragEntity || this.dragGestureOpen || this.dragGestureEnding !== undefined; }
  get blocking() {
    return this.creating || this.blockingCount > 0;
  }
  get ready() {
    return this.tool !== "fitGeometry" && !!this.sketch && !this.pickingSupport && !this.pending && !this.creating && !this.points.length &&
      !this.dragEntity && !this.editingText && (!isPatternTool(this.tool) || !this.patternControls.hasDraft) && !this.annotationDrag && !this.dragQueued && !this.updateRunning && !this.previewQueued;
  }
  get pickingSupport() {
    return !this.sketch || this.changingSupport;
  }
  get filter() {
    return this.pickingSupport ? "support" as const : this.tool === "project" ? "all" as const : this.tool === "dimension" || this.pickingPatternAxis ? "axis" as const : "none" as const;
  }
  get pickingPatternAxis() { return isPatternTool(this.tool) && this.patternControls.pickingAxis; }
  get selection(): SelectionItem[] | undefined {
    if (!isPatternTool(this.tool) && !this.options.patternHighlight) return undefined;
    const pattern = this.state?.patterns.find(p => p.id === this.options.patternHighlight);
    const directions = isPatternTool(this.tool) && this.options.patternInputs ? this.patternControls.directions : pattern?.parameters.type === "grid" ? pattern.parameters.directions : [];
    return directions.flatMap(d => d.axis ? [{ kind: "axis" as const, ref: d.axis }] : []);
  }
  private geometry() {
    return this.state?.entities.filter(e => this.selected.has(e.reference.id)) ?? [];
  }
  private supportChooser(show: boolean) {
    this.get("sketch-support").hidden = !show;
    this.get("sketch-workspace").hidden = !this.sketch;
    this.hooks.visibility(show);
    this.updateCursor();
    this.hooks.changed(this.pending);
  }
  async start(existing?: Sketch, support?: SketchSupport, alreadyEditing = false) {
    if (existing) {
      this.sketch = existing;
      if (!alreadyEditing) await existing.edit();
      this.viewport.sketching(true);
      await this.reload();
      this.supportChooser(false);
      this.choose("select");
      this.viewport.alignSketch(this.proxy, this.alignmentView);
    }
    else if (support) {
      await this.setSupport(support);
    }
  }
  async restoreHistory(sketch: Sketch) {
    this.sketch = sketch;
    this.selected.clear();
    this.choose("select");
    await this.reload();
  }
  private async setSupport(support: SketchSupport) {
    const pickView = this.viewport.captureView();
    let solved: SketchState | undefined;
    if (this.sketch) {
      solved = await this.sketch.support.update(support);
    }
    else {
      this.sketch = await this.scene.sketches.create(support);
    }
    this.changingSupport = false;
    await this.reload(true, solved);
    this.supportChooser(false);
    this.viewport.sketching(true);
    this.viewport.setSketchFrame(this.state!.frame);
    this.alignmentView = pickView;
    this.viewport.alignSketch(undefined, this.alignmentView);
    this.hooks.status("Sketch plane selected. Select geometry or choose a drawing tool.");
    this.schedulePreview();
  }
  private run(action: () => Promise<unknown>, reload: boolean | "manual" = true, background = false) {
    this.pendingCount++;
    if (!background) this.blockingCount++;
    this.hooks.changed(true, reload === "manual");
    this.showError("");
    const next = this.queue.then(action).then(result => {
      if (reload === true) {
        const solved = result && typeof result === "object" && "entities" in result && "autoRecompute" in result
          ? result as SketchState : undefined;
        return this.reload(!background, solved);
      }
      if (reload === false) this.display();
    }).catch(e => this.showError(errorText(e))).finally(() => {
      this.pendingCount--;
      if (!background) this.blockingCount--;
      // The drag queue publishes its own idle state after the last update.
      if (this.active && reload !== "manual") this.hooks.changed(this.pending);
      this.flushUpdates();
    });
    this.queue = next;
    return next;
  }
  private showError(message: string) {
    this.get("sketch-error").textContent = message;
    this.get("sketch-error").hidden = !message;
    if (message) {
      this.hooks.status(message);
    }
  }
  async refreshParameters() {
    await this.queue;
    this.version++;
    this.handleVersion++;
    this.previewQueued = false;
    this.editPreview = undefined;
    this.editProxy = undefined;
    await this.reload();
    this.schedulePreview();
  }
  private async reload(regions = true, solved?: SketchState) {
    if (!this.sketch) {
      return;
    }
    const sketch = this.sketch, interaction = this.interaction;
    // Settle both reads before the next queued mutation can replace their source.
    const results = await Promise.allSettled([solved ?? sketch.state(), sketch.getProxy({ regions })]);
    if (results[0].status === "rejected") throw results[0].reason;
    if (results[1].status === "rejected") throw results[1].reason;
    if (sketch !== this.sketch || interaction !== this.interaction || !this.active) {
      this.regionsPending = true;
      return;
    }
    const state = results[0].value, proxy = results[1].value;
    this.regionsPending = !regions;
    this.state = state;
    this.patternIds = new Set(state.patterns.flatMap(p => p.instances.flatMap(i => Object.values(i.entities).map(r => r!.id))));
    this.textControls.remember(state.texts.map(text => text.parameters));
    this.proxy = proxy;
    if (!this.active) {
      return;
    }
    (this.get("sketch-auto") as HTMLInputElement).checked = state.autoRecompute;
    this.get("sketch-recompute").hidden = state.autoRecompute;
    this.hooks.proxy(proxy);
    this.references();
    this.selectionChanged(false, !regions);
  }
  private display(state = (this.tool === "move" || this.tool === "fitGeometry" || isPatternTool(this.tool)) ? this.editPreview ?? this.state : this.state, proxy = (this.tool === "move" || this.tool === "fitGeometry" || isPatternTool(this.tool)) ? this.editProxy ?? this.proxy : this.proxy, hover?: string) {
    if (this.pickingPivot) {
      state = this.state;
      proxy = this.proxy;
    }
    if (state && proxy && this.active) {
      if (this.annotationDrag) {
        const drag = this.annotationDrag;
        state = { ...state, dimensions: state.dimensions.map(d => d.id === drag.id ? { ...d, parameters: { ...d.parameters, annotation: { position: drag.position } } } : d) };
      }
      const candidate = this.tool === "dimension" ? inferDimension(state, this.selected, this.dimensionPosition, this.dimensionKind) : undefined;
      if (candidate) {
        const unit = this.scene.units[candidate.kind === "angle" ? "angle" : "length"];
        state = { ...state, dimensions: [...state.dimensions, { id: "dimension-preview", kind: candidate.kind, parameters: candidate.parameters, computed: { value: candidate.value / unitScale[unit], unit }, dependencies: [] }] };
      }
      const annotations: typeof this.editAnnotations = [];
      for (const offset of state.offsets) {
        if (this.tool === "offset" && (offset.id === this.editingOffset || !this.state?.offsets.some(o => o.id === offset.id))) continue;
        for (const [i, formula] of [offset.distance1, offset.distance2].entries()) {
          if (!formula || typeof formula !== "object") continue;
          const value = formula.computed.value * unitScale[formula.computed.unit];
          const annotation = this.offsetAnnotation(state, offset.sources, value, i as 0 | 1, offset, proxy, false);
          if (annotation) annotations.push(annotation);
        }
      }
      if (this.tool === "offset") annotations.push(...this.editAnnotations);
      this.shownOffsetAnnotations = annotations;
      if (annotations.length) {
        state = { ...state, entities: [...state.entities], dimensions: [...state.dimensions] };
        for (const annotation of annotations) {
          const refs = ["from", "to"].map(s => ({ sceneId: this.scene.id, sketchId: this.sketch!.id, id: annotation.id+"-"+s }));
          refs.forEach((reference,i) => state!.entities.push({ reference, geometry: { type: "point", position: i ? annotation.to : annotation.from }, construction: true, projected: false }));
          // During placement the pickable span follows the arrow guide. Its field has a separate screen position.
          state.dimensions.push({ id: annotation.id, kind: "distance", parameters: { mode: "driven", points: refs, annotation: { position: annotation.draft ? annotation.from : annotation.label } }, computed: { value: Math.abs(annotation.value)/unitScale[this.scene.units.length], unit: this.scene.units.length }, dependencies: [] });
        }
      }
      const move = proxy === this.editProxy && this.proxy && (this.tool === "scale" && this.dirty.has("sketch-scale") || this.tool === "move" && this.moveAccepted.values.some(v => v !== 0))
        ? {source:this.proxy, copy:this.tool === "move" && this.moveAccepted.copy} : undefined;
      this.viewport.showSketch(state, proxy, this.selected, { ...this.options, move, patternAxes: this.scene.construction.axes,
        patternDirections: isPatternTool(this.tool) && proxy === this.editProxy ? [] : this.options.patternDirections,
        lengthUnit: this.scene.units.length, dragging: this.dragEntity?.id,
        dragSource: this.dragEntity && this.dragMoved ? this.dragStart?.source : undefined }, hover);
    }
  }
  private selectionChanged(preservePatternSources = false, live = false) {
    if (!this.state) {
      return;
    }
    if (isPatternTool(this.tool) && !preservePatternSources && ![...this.state.patterns, ...this.editPreview?.patterns ?? []].some(p => this.selected.has(p.id))) {
      const changed = this.patternControls.setSources(this.geometry().map(e => e.reference));
      this.options.patternInputs = this.patternControls.inputs; this.options.patternDirections = this.patternControls.directions;
      if (changed) this.schedulePreview();
    }
    const status = this.state.status;
    const selected = this.geometry();
    const selectedTexts = this.state.texts.filter(text => this.selected.has(text.id));
    const freedom = selected.length === 1 ? status.entities.find(e => e.entity.id === selected[0].reference.id) : undefined;
    const summary = this.get("sketch-status");
    summary.hidden = false;
    summary.dataset.solveState = status.state === "stale" ? "stale" : freedom ? freedom.degreesOfFreedom === 0 ? "constrained" : "underconstrained" : status.state;
    this.get("sketch-status-label").textContent = selectedTexts.length ? selectedTexts.length === 1 ? "Text" : `${selectedTexts.length} text objects` : freedom ? title(selected[0].geometry.type) : status.state;
    this.get("sketch-dof").hidden = selectedTexts.length > 0;
    this.get("sketch-dof").textContent = `${freedom?.degreesOfFreedom ?? status.degreesOfFreedom} DOF`;
    if (status.warnings.length) {
      this.get("sketch-status-label").textContent += " · " + status.warnings.join(" · ");
    }
    for (const button of this.get("sketch-construction").querySelectorAll("button")) {
      const construction = button.dataset.construction === "true";
      button.disabled = selected.some(e => e.projected || this.state!.texts.some(t => Object.values(t.frame ?? {}).some(r => r.id === e.reference.id)) || this.state!.splines.some(s => s.envelope.some(r => r.id === e.reference.id) || s.fitPoints.some(p => [p.incoming, p.outgoing].some(r => r?.id === e.reference.id))));
      button.setAttribute("aria-pressed", String(this.editingText ? this.constructionMode === construction : selectedTexts.length ? selectedTexts.every(t => t.parameters.construction === construction) : selected.length ? selected.every(e => e.construction === construction) : this.constructionMode === construction));
    }
    this.handles();
    this.display();
    this.hooks.changed(this.pending, live);
  }
  private references() {
    const list = this.get("sketch-projections");
    list.replaceChildren();
    for (const p of this.state?.projections ?? []) {
      const row = document.createElement("div");
      row.className = "sketch-reference";
      const label = document.createElement("span");
      label.textContent = p.id + (p.warning ? " · " + p.warning : "");
      const repair = document.createElement("button");
      repair.type = "button";
      repair.textContent = "Update";
      repair.dataset.tooltip = "Update projection";
      repair.onclick = () => {
        this.repairingProjection = p.id;
        this.choose("project");
      };
      const remove = document.createElement("button");
      remove.type = "button";
      remove.textContent = "Remove";
      remove.dataset.tooltip = "Remove projection";
      remove.onclick = () => this.run(() => this.sketch!.remove([p.id]));
      row.append(label, repair, remove);
      list.append(row);
    }
  }
  private get diameterInput() {
    return this.tool === "circle" && (this.variant === 0 || this.variant === 2);
  }
  choose(tool: SketchToolName, variant = 0) {
    const previous = this.tool;
    if (previous === "fitGeometry") this.fitControls.clear();
    const patternSources = this.geometry().map(e => e.reference);
    this.options.patternHighlight = undefined; this.options.patternInputs = undefined; this.options.patternDirections = undefined;
    const discardText = this.editingText !== undefined && !this.creating;
    this.editingText = undefined;
    this.dragText = undefined;
    this.get("sketch-text-edit-actions").hidden = true;
    this.get("sketch-text-done").setAttribute("disabled", "");
    this.dragEntity = undefined;
    this.dragStart = undefined;
    this.dragLine = undefined;
    this.dragSpline = undefined;
    this.dragQueued = undefined;
    this.annotationDrag = undefined;
    this.dimensionPosition = undefined;
    this.dimensionKind = undefined;
    this.filletDimension = undefined;
    this.editingOffset = undefined;
    this.editPreview = undefined; this.editProxy = undefined;
    this.editAnnotations = [];
    this.offsetPositions = [undefined, undefined];
    this.splitTarget = undefined;
    this.tool = tool;
    this.constraint = undefined;
    this.variant = variant;
    this.viewport.pickVertices = tool === "project";
    this.points = [];
    this.cursor = undefined;
    this.rawDrawingPoint = undefined;
    this.lineOrientation = undefined;
    this.snapRefs.clear();
    this.dirty.clear();
    this.draftValid = false;
    this.pickingPivot = false;
    this.get("sketch-pivot").setAttribute("aria-pressed","false");
    this.moveInput = undefined; this.moveCandidate = undefined; this.moveGesture = undefined;
    this.version++;
    this.interaction++;
    this.previewQueued = false;
    this.popup?.remove();
    this.get("sketch-config").hidden = tool === "select";
    this.get("sketch-tool-title").textContent = title(tool);
    this.get("sketch-tool-icon").innerHTML = toolIcons[`../icons/sketch-${tool.replace(/[A-Z]/g, c => "-" + c.toLowerCase())}.svg`];
    this.get("sketch-tool-empty").hidden = !["point", "line", "spline", "dimension", "project", "remove"].includes(tool);
    this.get("sketch-tool-empty").textContent = tool === "line" ? "Enter to finish, Esc to exit" : tool === "spline" ? "Enter to finish, Esc to exit. Click the first point to close." : tool === "remove" ? "Click a curve portion to remove it between intersections. Esc to exit." : "This tool has no configuration.";
    if (tool === "remove") this.selected.clear();
    const group = this.find(".sketch-variants");
    group.replaceChildren();
    group.hidden = variants[tool].length < 2;
    variants[tool].forEach((name, i) => {
      const b = document.createElement("button");
      b.type = "button";
      b.dataset.tooltip = name;
      b.setAttribute("aria-label", name);
      const icon = toolIcons[`../icons/sketch-${tool}-${i}.svg`];
      if (icon) {
        b.classList.add("sketch-variant-icon");
        b.innerHTML = icon;
        b.querySelector("svg")!.setAttribute("aria-hidden", "true");
      }
      b.append(document.createTextNode(name));
      b.setAttribute("aria-pressed", String(i === variant));
      b.onclick = () => {
        if (tool === "offset" && this.editingOffset) {
          const id = this.editingOffset, positions = this.offsetPositions; this.choose(tool, i); this.editingOffset = id; this.offsetPositions = positions;
          this.dirty.add("sketch-offset"); this.schedulePreview();
        }
        else this.choose(tool, i);
      };
      group.append(b);
    });
    for (const id of ["sketch-radius", "sketch-angle"]) {
      const label = this.get(id + "-label");
      label.hidden = true;
      const container = tool === "move" && id === "sketch-angle" ? this.liveDimensions.querySelector('[data-move-field="sketch-angle"]')!
        : tool === "rounding" && id === "sketch-radius" ? this.liveDimensions.querySelector('[data-tools="rounding"]')! : this.liveDimensions;
      container.append(this.input(id));
      resizeFormulaField(this.input(id));
    }
    this.input("width").setAttribute("aria-label", tool === "line" ? "Length" : "Width");
    for (const row of [...this.panel.querySelectorAll<HTMLElement>("[data-tools]"), ...this.liveDimensions.querySelectorAll<HTMLElement>("[data-tools]")]) {
      row.hidden = !row.dataset.tools!.split(" ").includes(tool);
    }
    this.input("sketch-offset2").hidden = tool !== "offset" || variant !== 2;
    this.input("sketch-offset2").parentElement!.hidden = this.input("sketch-offset2").hidden;
    this.liveDimensions.querySelector("output")!.hidden = tool !== "offset" || variant !== 1;
    this.movePivot.setAttribute("aria-label",tool === "scale" ? "Change scale pivot" : "Change move pivot");
    const size = this.input("sketch-radius");
    size.dataset.tooltip = this.diameterInput ? "Diameter" : "Radius";
    size.setAttribute("aria-label", size.dataset.tooltip);
    this.get("sketch-radius-label").textContent = size.dataset.tooltip;
    size.hidden = !["circle", "arc", "slot", "rounding"].includes(tool) || tool === "circle" && variant === 4 || tool === "arc" && variant === 1;
    this.input("sketch-angle").hidden = !(tool === "arc" && variant === 0 || tool === "move");
    const action = this.get("sketch-action");
    this.get("sketch-pattern-actions").hidden = !isPatternTool(tool);
    this.get("sketch-fit-actions").hidden = tool !== "fitGeometry";
    this.get(tool === "fitGeometry" ? "sketch-fit-actions" : isPatternTool(tool) ? "sketch-pattern-actions" : "sketch-action-home").append(action);
    action.hidden = tool !== "move" && tool !== "fitGeometry" && !isPatternTool(tool);
    action.toggleAttribute("disabled", tool === "move" || tool === "fitGeometry" || isPatternTool(tool));
    action.textContent = action.hidden ? "" : tool === "fitGeometry" ? "Apply fit" : isPatternTool(tool) ? "Apply pattern" : "Apply " + tool;
    action.dataset.tooltip = action.textContent;
    if (tool === "move") {
      moveFields.forEach(id => this.setNumericField(id,0));
      this.moveAccepted = {values:[0,0,0],sources:moveFields.map(id=>this.fieldSource(id)) as MoveDraft["sources"],pivot:[...this.pivot]};
      this.hooks.status("Drag an axis, the quarter arc or the XY square. Click a handle to enter a formula; Apply commits.");
    }
    if (tool === "arc") this.setNumericField("sketch-angle", 0);
    if (tool === "slot") this.setNumericField("sketch-radius", Math.max(1e-6, 2 * this.viewport.pixelLength) / unitScale[this.scene.units.length]);
    if (tool === "dimension") this.hooks.status("Select geometry, then click to place the dimension. Right-click for alternate measurements.");
    if (tool === "rounding") this.seedFilletRadius();
    if (tool === "scale") this.setNumericField("sketch-scale", 1, "");
    if (["offset", "rounding", "scale"].includes(tool)) this.hooks.status("Select curves, then drag a handle or enter a canvas formula. Release or Enter commits; Esc cancels.");
    if (tool === "offset") this.hooks.status("Drag to change distance; drag a dimension line or Alt-drag an arrow to reposition it. Enter commits; Esc cancels.");
    if (isPatternTool(tool)) {
      this.patternControls.activate(tool, patternSources);
      this.options.patternInputs = this.patternControls.inputs; this.options.patternDirections = this.patternControls.directions;
      this.hooks.status("Select geometry and references. Drag a grip or edit a formula, then Apply pattern. Double-click a saved pattern icon to edit it.");
    }
    if (tool === "split") { this.selected.clear(); this.hooks.status("Hover over an intersection, then click to split the curves there."); }
    this.updateDimensions();
    if (this.proxy) this.hooks.proxy(this.proxy);
    this.display();
    this.handles();
    this.updateCursor();
    this.hooks.changed(this.pending);
    if (discardText || (previous === "fitGeometry" || isPatternTool(previous)) && !this.creating) void this.run(() => this.scene.discardPreview(), false, true);
    if (previous === "fitGeometry" || tool === "fitGeometry") this.hooks.visibility(this.pickingSupport, tool === "fitGeometry");
    if (tool === "fitGeometry" && this.state) {
      this.selected.clear();
      this.fitControls.activate(this.state);
    }
    if (tool === "text") this.textControls.activate();
    if (isPatternTool(tool) && patternSources.length) this.schedulePreview();
    if (["offset", "rounding", "scale", "move"].includes(tool) && this.geometry().length) this.schedulePreview();
    this.flushUpdates();
  }
  private updateCursor() {
    const symbol = !this.active || this.pickingSupport ? undefined : this.constraint ? "constraint-" + this.constraint : this.tool === "select" ? undefined : this.tool;
    this.viewport.setSketchCursor(symbol, !editing.has(this.tool) && this.editingText === undefined);
  }
  constraintState(kind: ConstraintKind) {
    // Annotation selections are not constraint operands.
    const entities = this.geometry();
    return entities.length !== this.selected.size ? "invalid" : constraintSelection(kind, entities, this.patternIds, this.state?.offsets);
  }
  chooseConstraint(kind: ConstraintKind) {
    if (this.constraint === kind) {
      this.selected.clear();
      this.choose("select");
      this.selectionChanged();
      return;
    }
    if (this.constraintState(kind) === "invalid") return;
    this.choose("select");
    this.constraint = kind;
    this.updateCursor();
    this.selectionChanged();
    if (this.constraintState(kind) === "ready") void this.addConstraint(kind);
  }
  escape() {
    if (this.popup?.isConnected) {
      this.popup.remove();
      if (this.tool === "dimension") this.choose("select");
      else this.updateDimensions();
      document.getElementById("model-canvas")!.focus();
      return;
    }
    if (this.creating) {
      void this.queue.then(() => this.choose("select"));
      return;
    }
    const discardLine = ["line", "spline"].includes(this.tool) && this.points.length > 0 || ["offset", "rounding", "scale", "move"].includes(this.tool);
    if (this.tool === "select") this.selected.clear();
    this.repairingProjection = undefined;
    this.choose("select");
    if (discardLine) void this.run(() => this.scene.discardPreview(), false, true);
    this.selectionChanged();
    document.getElementById("model-canvas")!.focus();
  }
  private updateDimensions(primitive?: Primitive) {
    if (this.popup instanceof HTMLTextAreaElement && this.popup.isConnected) return;
    if (this.tool === "circle" && [1, 2].includes(this.variant)) this.input("sketch-radius").hidden = this.points.length < 2;
    if (["offset", "rounding", "scale", "move"].includes(this.tool)) { void this.handles(); return; }
    const visible = this.active && !editing.has(this.tool) && this.points.length > 0;
    this.liveDimensions.hidden = !visible;
    if (!visible || !this.state) {
      this.liveFieldsShown = false;
      this.viewport.setSketchInputs();
      return;
    }
    const a = this.points[0], b = this.cursor ?? this.points.at(-1)!;
    const positions: Record<string, Point> = {
      width: [(a[0] + b[0]) / 2, a[1]], height: [b[0], (a[1] + b[1]) / 2],
      "sketch-radius": [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], "sketch-angle": a,
    };
    if (primitive?.type === "rectangle") {
      const p = primitive.parameters, angle = Number(p.angle) * Math.PI / 180;
      const factor = p.centered ? 2 : 1;
      const w = (p.to[0] - p.from[0]) * factor, h = (p.to[1] - p.from[1]) * factor;
      const center = p.centered ? p.from : [p.from[0] + (w * Math.cos(angle) - h * Math.sin(angle)) / 2, p.from[1] + (w * Math.sin(angle) + h * Math.cos(angle)) / 2];
      positions.width = [center[0] + h * Math.sin(angle) / 2, center[1] - h * Math.cos(angle) / 2];
      positions.height = [center[0] + w * Math.cos(angle) / 2, center[1] + w * Math.sin(angle) / 2];
    } else if (primitive?.type === "ellipse") {
      const p = primitive.parameters;
      const angle = this.variant === 2 && this.points[1] ? bearing(this.points[0], this.points[1]) : 0;
      const widthIsMajor = Math.abs(Math.cos((p.angle ?? 0) * Math.PI / 180 - angle)) > 0.5;
      const w = Number(widthIsMajor ? p.major : p.minor), h = Number(widthIsMajor ? p.minor : p.major);
      positions.width = [p.center[0] + h * Math.sin(angle), p.center[1] - h * Math.cos(angle)];
      positions.height = [p.center[0] + w * Math.cos(angle), p.center[1] + w * Math.sin(angle)];
      if (!this.dirty.has("width")) this.setNumericField("width", 2 * w / unitScale[this.scene.units.length]);
      if (!this.dirty.has("height")) this.setNumericField("height", 2 * h / unitScale[this.scene.units.length]);
    } else if (primitive?.type === "circle") {
      positions["sketch-radius"] = primitive.parameters.center;
      if (!this.dirty.has("sketch-radius")) this.setNumericField("sketch-radius", Number(primitive.parameters.diameter) / (this.diameterInput ? 1 : 2) / unitScale[this.scene.units.length]);
    } else if (primitive?.type === "line") {
      const p = primitive.parameters;
      positions.width = [(p.from[0] + p.to[0]) / 2, (p.from[1] + p.to[1]) / 2];
    }
    const frame = this.state.frame, offset = this.viewport.pixelLength * 24;
    const inputs = [...this.liveDimensions.querySelectorAll<HTMLTextAreaElement>("textarea")].filter(input => !input.hidden);
    const justOpened = inputs.length > 0 && !this.liveFieldsShown;
    this.liveFieldsShown = inputs.length > 0;
    this.viewport.setSketchInputs(inputs.map(element => {
      const p = positions[element.id];
      return { element, position: frame.origin.map((v, i) => v + frame.u[i] * p[0] + frame.v[i] * (p[1] + offset)) as [number, number, number], avoid: this.drawingPointer };
    }));
    if (justOpened) requestAnimationFrame(() => {
      const first = inputs[0];
      if (this.active && !this.liveDimensions.hidden && first.isConnected && !first.hidden &&
          document.activeElement === document.getElementById("model-canvas")) {
        first.focus({ preventScroll: true });
        first.select();
      }
    });
  }
  private linePoint(point: Point, lock: boolean): Point {
    const start = this.points[0];
    this.lineOrientation = undefined;
    if (!lock || !start) return point;
    if (Math.abs(point[0] - start[0]) >= Math.abs(point[1] - start[1])) {
      this.lineOrientation = "horizontal";
      return [point[0], start[1]];
    }
    this.lineOrientation = "vertical";
    return [start[0], point[1]];
  }
  private snapped(point: Point, excluded = new Set<string>()): Point {
    let result: Point = [...point];
    if (this.tool === "spline" && this.points.length >= 3 && distance(point, this.points[0]) < this.viewport.pixelLength * 8) return [...this.points[0]];
    if (this.snapGrid) {
      const spacing = this.viewport.gridSpacing;
      result = result.map(v => Math.round(v / spacing) * spacing) as Point;
    }
    const pivot = this.pickingPivot;
    let ref: SketchEntityRef | undefined;
    if (this.snapGeometry && this.state) {
      let limit = this.viewport.pixelLength * pointSnapPixels;
      for (const entity of this.state.entities) {
        if (entity.geometry.type !== "point" || excluded.has(entity.reference.id)) continue;
        if (pivot && (entity.construction && !this.options.construction || entity.projected && !this.options.projections)) continue;
        const d = distance(entity.geometry.position, point);
        if (d < limit) {
          limit = d;
          result = entity.geometry.position;
          ref = entity.reference;
        }
      }
    }
    if (pivot) this.movePivot.classList.toggle("snapped", !!ref);
    else if (ref) this.snapRefs.set(result.join(","), ref);
    return result;
  }
  private queueDrag(position: Point) {
    if (!this.dragEntity) return;
    const target = this.snapped(position, this.dragExcluded);
    if (this.dragPosition && distance(this.dragPosition, target) < 1e-12) return;
    this.dragPosition = target;
    const line = this.dragLine, spline = this.dragSpline;
    const translated = (point: Point): Point => [point[0] + target[0] - (line ?? spline)!.cursor[0], point[1] + target[1] - (line ?? spline)!.cursor[1]];
    this.dragQueued = { entity: this.dragEntity, position: this.dragText ? [this.dragText.origin[0] + target[0] - this.dragText.cursor[0], this.dragText.origin[1] + target[1] - this.dragText.cursor[1]] : line ? { from: translated(line.from), to: translated(line.to) }
      : spline ? { points: spline.points.map(p => ({ point: p.point, position: translated(p.position) })) } : this.dragCircle ? { position: target } : target };
    this.flushUpdates();
  }
  private flushUpdates() {
    if (this.updateRunning || this.pending || !this.active || this.creating) return;
    if (!this.dragQueued && this.dragGestureEnding !== undefined) {
      const commit = this.dragGestureEnding;
      this.dragGestureEnding = undefined;
      if (this.dragGestureOpen) {
        this.dragGestureOpen = false;
        this.regionsPending = false;
        void this.run(() => commit ? this.sketch!.gesture.finish() : this.sketch!.gesture.cancel());
        return;
      }
    }
    if (!this.dragQueued && !this.previewQueued) {
      if (this.regionsPending && !this.dragEntity && !this.points.length && !this.editingText) {
        this.regionsPending = false;
        void this.run(() => this.reload(), false, true);
      }
      return;
    }
    const request = this.dragQueued;
    this.dragQueued = undefined;
    this.previewQueued = false;
    this.updateRunning = true;
    if (request) this.regionsPending = true;
    const update = request ? this.run(async () => {
      if (!this.dragGestureOpen) {
        await this.sketch!.gesture.begin();
        this.dragGestureOpen = true;
      }
      let solved: SketchState | undefined;
      if (this.state?.texts.some(t => t.id === request.entity.id)) {
        await this.sketch!.texts.update(request.entity.id, { origin: request.position as Point });
      } else {
        solved = await this.sketch!.drag(request.entity, request.position);
      }
      await this.reload(false, solved);
    }, "manual", true) : this.preview();
    void update.finally(() => {
      this.updateRunning = false;
      this.flushUpdates();
      if (this.active && !this.updateRunning && !this.pending) {
        this.hooks.changed(false, !!this.dragEntity || this.tool === "rectangle" && !!this.points.length);
      }
    });
  }
  click(hit: Hit) {
    if (this.creating || this.editingText !== undefined) return;
    if (this.tool === "fitGeometry") { if (hit.point) this.fitControls.pick(hit.point); return; }
    if (hit.picks[0]?.kind === "pattern") { this.pick(hit.picks[0],hit.additive); return; }
    if (isPatternTool(this.tool) && this.state && this.patternControls.picking) {
      if (!this.patternControls.pick(hit.picks, this.state, hit.item, hit.doubleClick ? this.proxy : undefined, hit.additive)) this.hooks.status("Select compatible geometry for the active pattern selector.");
      return;
    }
    if (this.pending && editing.has(this.tool) && !isPatternTool(this.tool) && !this.constraint) {
      return;
    }
    if (this.constraint && !this.pickingSupport) {
      const kind = this.constraint, entities = this.geometry();
      const picks = hit.picks.filter(p => p.kind === "geometry");
      const pick = picks.find(p => this.selected.has(p.id) || this.state?.entities.some(entity =>
        entity.reference.id === p.id && constraintSelection(kind, [...entities, entity], this.patternIds, this.state?.offsets) !== "invalid"));
      if (pick) {
        if (this.selected.has(pick.id)) this.selected.delete(pick.id);
        else this.selected.add(pick.id);
        this.selectionChanged();
        if (this.constraintState(kind) === "ready") void this.addConstraint(kind);
      } else if (!hit.picks.length) {
        this.selected.clear();
        this.selectionChanged();
      } else this.hooks.status("Select compatible geometry for " + title(kind).toLowerCase() + ".");
      return;
    }
    if (this.pickingSupport) {
      const item = hit.item;
      if (item?.kind === "plane") {
        const plane = this.scene.construction.planes.find(p => p.reference.id === item.id)?.reference;
        if (plane) {
          this.run(() => this.setSupport(plane), false);
        }
      }
      else if (item?.kind === "face") {
        this.run(() => this.setSupport(item.ref), false);
      }
      return;
    }
    if (this.tool === "split") {
      if (this.splitTarget) {
        const target = this.splitTarget;
        void this.run(async () => {
          await this.sketch!.modifyCurves(target.curves, { type: "split", position: target.position, tolerance: Math.max(1e-6, this.viewport.pixelLength * 6) });
          this.splitTarget = undefined;
        });
      }
      return;
    }
    if (this.tool === "remove") {
      const pick = hit.picks.find(p => p.kind === "geometry" && this.state?.entities.some(e =>
        e.reference.id === p.id && e.geometry.type !== "point"));
      const entity = this.state?.entities.find(e => e.reference.id === pick?.id);
      if (entity && hit.point && this.sketch) {
        const position = hit.point;
        void this.run(async () => {
          await this.sketch!.modifyCurves([entity.reference], { type: "remove", position });
          this.selected.clear();
          this.hooks.status("Curve portion removed. Click another curve or press Esc to exit.");
        });
      }
      return;
    }
    if (this.tool === "project") {
      const item = hit.item;
      if (item?.kind === "face" || item?.kind === "edge" || item?.kind === "vertex" || item?.kind === "sketchCurve" || item?.kind === "axis") {
        this.run(async () => {
          const source = item.kind === "axis" ? { type: "axis" as const, reference: item.ref } : item.kind === "sketchCurve" ? { type: "sketchCurve" as const, reference: item.ref } : item.kind === "face" ? { type: "face" as const, reference: item.ref } : item.kind === "edge" ? { type: "edge" as const, reference: item.ref } : { type: "vertex" as const, reference: item.ref };
          if (this.repairingProjection) {
            await this.sketch!.projections.update(this.repairingProjection, source);
          }
          else {
            await this.sketch!.projections.add(source);
          }
          this.repairingProjection = undefined;
        });
      }
      return;
    }
    if (this.pickingPivot && hit.point) {
      this.pivot = this.snapped(hit.point);
      this.pickingPivot = false;
      this.cursor = undefined; this.display();
      this.get("sketch-pivot").setAttribute("aria-pressed","false");
      this.handles();
      this.schedulePreview();
      return;
    }
    if (this.tool === "dimension") {
      if (this.popup?.isConnected) return;
      const pick = hit.picks.find(p => p.kind === "geometry");
      if (pick) {
        if (this.selected.size >= 2 && !this.selected.has(pick.id)) this.selected.clear();
        this.dimensionKind = undefined;
        this.dimensionPosition = undefined;
        this.pick(pick, true);
      } else if (hit.item?.kind === "axis") {
        const reference = hit.item.ref;
        const projection = this.state?.projections.find(p =>
          p.source.type === "axis" && p.source.reference.id === reference.id && !p.warning);
        void this.run(async () => {
          const result = projection ?? await this.sketch!.projections.add({ type: "axis", reference });
          const entity = result.entities.at(-1);
          if (!entity) throw new Error("The axis has no projected geometry");
          if (this.selected.size >= 2 && !this.selected.has(entity.id)) this.selected.clear();
          this.selected.add(entity.id);
          this.dimensionKind = undefined;
          this.dimensionPosition = undefined;
        });
      } else if (hit.point && this.state) {
        const candidate = inferDimension(this.state, this.selected, hit.point, this.dimensionKind);
        if (candidate) {
          this.dimensionPosition = hit.point;
          this.display();
          const unit = this.scene.units[candidate.kind === "angle" ? "angle" : "length"];
          this.dimensionFormula(dimensionLayout(this.state, candidate)!.label, `${candidate.value / unitScale[unit]} ${unit}`, async value => {
            await this.sketch!.dimensions.add(candidate.kind, { ...candidate.parameters, value });
            this.selected.clear();
            this.choose("dimension");
          }, "dimension-preview", candidate.kind === "angle" ? "angle" : "length");
        } else this.hooks.status("Select a line, circle, arc, ellipse, two points, two lines, or a point and a line.");
      }
      return;
    }
    if (this.tool === "circle" && this.variant >= 3) {
      const count = this.variant === 3 ? 2 : 3;
      const pick = hit.picks.find(p => p.kind === "geometry" && this.state?.entities.some(e => e.reference.id === p.id && ["line", "circle", "arc"].includes(e.geometry.type)));
      if (pick && (this.selected.size < count || this.selected.has(pick.id))) {
        this.pick(pick, true);
        if (this.selected.size === count && hit.point) { this.points = [hit.point]; this.updateDimensions(); this.schedulePreview(); }
        else { this.points = []; this.updateDimensions(); }
        return;
      }
      if (this.geometry().length !== count) { this.hooks.status(`Select ${count} lines, circles or arcs.`); return; }
      this.points = [];
    }
    if (editing.has(this.tool)) {
      if (this.tool === "move" && this.moveInput && !hit.picks.length) { this.moveInput = undefined; void this.handles(); return; }
      if (["offset", "rounding", "scale"].includes(this.tool) && hit.picks[0]?.kind === "dimension") {
        this.pick(hit.picks[0], hit.additive);
        return;
      }
      this.pick(hit.picks[0], ["offset", "rounding", "scale"].includes(this.tool) || hit.additive);
      if (this.tool === "move") this.choose("move");
      if (["offset", "rounding", "scale"].includes(this.tool)) { this.editPreview = undefined; this.editProxy = undefined; this.schedulePreview(); }
      return;
    }
    if (!hit.point) {
      return;
    }
    const count = drawingClicks(this.tool, this.variant);
    // A rejected final click remains editable without restarting the construction.
    if (["arc", "slot", "circle", "ellipse", "line"].includes(this.tool) && this.points.length >= count) this.points.length = count - 1;
    const point = this.snapped(hit.point);
    this.points.push(this.tool === "line" ? this.linePoint(point, hit.additive) : point);
    this.cursor = undefined;
    if (this.tool === "slot" && this.points.length === 2 && !this.dirty.has("sketch-radius")) {
      const radius = Math.max(1e-6, Math.min(2 * this.viewport.pixelLength, distance(this.points[0], this.points[1]) / 100));
      this.setNumericField("sketch-radius", radius / unitScale[this.scene.units.length]);
    }
    if (this.tool === "circle" && [1, 2].includes(this.variant) && this.points.length === 2 && !this.dirty.has("sketch-radius")) this.setNumericField("sketch-radius", distance(this.points[0], this.points[1]) / (this.diameterInput ? 1 : 2) / unitScale[this.scene.units.length]);
    if (this.tool === "ellipse" && this.variant === 2 && this.points.length === 2 && !this.dirty.has("height")) this.setNumericField("height", Math.max(4 * this.viewport.pixelLength, distance(this.points[0], this.points[1]) / 5) / unitScale[this.scene.units.length]);
    this.updateDimensions();
    if (this.tool === "text") {
      this.editingText = null;
      this.selected.clear();
      this.get("sketch-text-edit-actions").hidden = false;
      this.updateCursor(); this.selectionChanged(); this.schedulePreview();
      (this.get("sketch-text") as HTMLTextAreaElement).focus();
      return;
    }
    const splineEnd = this.tool === "spline" && this.points.length > 1 && (this.points.length > 3 && distance(this.points[0], this.points.at(-1)!) < 1e-7 || this.splineEndpoint(this.snapRefs.get(this.points.at(-1)!.join(","))?.id));
    if (this.tool !== "spline" && this.points.length >= count || splineEnd) {
      this.creating = true;
      void this.run(() => this.create()).finally(() => {
        this.creating = false;
        if (this.active) this.hooks.changed(this.pending);
      });
    }
    else {
      this.schedulePreview();
    }
  }
  move(point: Point | null) {
    if (this.pickingPivot) {
      const cursor = point ? this.snapped(point) : undefined;
      if (cursor === this.cursor) return;
      this.cursor = cursor;
      void this.handles();
      return;
    }
    if (this.tool === "split") { this.splitHover(point); return; }
    if (this.tool === "circle" && this.variant >= 3) {
      if (point && !this.creating && this.geometry().length === (this.variant === 3 ? 2 : 3)) {
        this.points = [point]; this.cursor = undefined; this.updateDimensions(); this.schedulePreview();
      }
      return;
    }
    if (point && this.tool === "dimension" && !this.popup?.isConnected) {
      this.dimensionPosition = point;
      this.display();
      return;
    }
    if (!point || !this.sketch || editing.has(this.tool) || this.creating || this.editingText !== undefined) {
      return;
    }
    const count = drawingClicks(this.tool, this.variant);
    if (["arc", "slot", "circle", "ellipse", "line"].includes(this.tool) && this.points.length >= count) this.points.length = count - 1;
    this.rawDrawingPoint = point;
    const snapped = this.snapped(point);
    this.cursor = this.tool === "line" ? this.linePoint(snapped, this.shiftDown) : snapped;
    const scale = unitScale[this.scene.units.length];
    const update = (id: string, value: number) => {
      if (!this.dirty.has(id)) {
        this.setNumericField(id, value);
      }
    };
    if (this.points.length) {
      const a = this.points[0], b = this.cursor;
      const factor = this.tool === "rectangle" && this.variant === 2 || this.tool === "ellipse" && this.variant === 0 ? 2 : 1;
      if (this.tool === "rectangle" && this.variant === 1) {
        update("width", distance(a, this.points[1] ?? b) / scale);
        if (this.points[1]) {
          const edge = this.points[1], angle = Math.atan2(edge[1] - a[1], edge[0] - a[0]);
          update("height", Math.abs(-(b[0] - edge[0]) * Math.sin(angle) + (b[1] - edge[1]) * Math.cos(angle)) / scale);
        }
      } else {
        update("width", (this.tool === "line" ? distance(a, b) : Math.abs(b[0] - a[0]) * factor) / scale);
        update("height", Math.abs(b[1] - a[1]) * factor / scale);
      }
      if (this.tool === "circle" && this.variant === 0 || this.tool === "arc" && this.variant === 0) {
        update("sketch-radius", distance(a, this.tool === "arc" ? this.points[1] ?? b : b) * (this.diameterInput ? 2 : 1) / scale);
        if (this.tool === "arc" && this.points[1]) {
          const angle = ((bearing(a, b) - bearing(a, this.points[1])) * 180 / Math.PI + 360) % 360;
          update("sketch-angle", angle / unitScale[this.scene.units.angle]);
        }
      }
      if (this.tool === "slot" && this.points[1]) {
        const end = this.points[1], length = distance(a, end);
        if (length > 1e-7) update("sketch-radius", Math.abs((end[0] - a[0]) * (b[1] - a[1]) - (end[1] - a[1]) * (b[0] - a[0])) / length / scale);
      }
      this.schedulePreview();
      this.updateDimensions();
    }
  }
  private editText(id: string) {
    if (this.editingText !== undefined) return;
    const text = this.state?.texts.find(t => t.id === id);
    if (!text) return;
    this.choose("text");
    this.editingText = id;
    this.selected.clear(); this.selected.add(id);
    this.textControls.restore(text.parameters);
    this.points = [[...text.parameters.origin]];
    this.constructionMode = text.parameters.construction ?? false;
    this.formulas.get("sketch-size")!.load(text.parameters.size);
    this.get("sketch-text-edit-actions").hidden = false;
    this.updateCursor(); this.selectionChanged();
    this.schedulePreview();
    (this.get("sketch-text") as HTMLTextAreaElement).focus();
  }
  private editPattern(id: string) {
    const pattern=this.state?.patterns.find(p=>p.id===id); if(!pattern) return;
    const tool=pattern.parameters.type==="grid"?"gridPattern":pattern.parameters.type==="circular"?"circularPattern":"alongLinePattern";
    this.choose(tool); this.patternControls.activate(tool,[],pattern);
    this.options.patternHighlight=id; this.options.patternInputs=this.patternControls.inputs; this.options.patternDirections=this.patternControls.directions;
    this.selected.clear();for (const source of pattern.parameters.sources) this.selected.add(source.id);this.schedulePreview();this.display();
  }
  private pick(pick?: SketchPick, additive = false) {
    this.options.patternHighlight = pick?.kind === "pattern" ? pick.id : undefined;
    this.options.patternInputs=undefined; this.options.patternDirections=undefined;
    if (!additive) {
      this.selected.clear();
    }
    if (pick) {
      if (additive && this.selected.has(pick.id)) {
        this.selected.delete(pick.id);
      }
      else {
        this.selected.add(pick.id);
      }
    }
    this.seedFilletRadius();
    this.selectionChanged(pick?.kind === "pattern");
  }
  private setNumericField(id: string, value: number, suffix?: string) {
    const field = this.formulas.get(id)!;
    const input = this.input(id);
    const selected = document.activeElement === input && input.selectionStart === 0 && input.selectionEnd === input.value.length;
    suffix ??= field.unit === "scalar" ? "" : " " + field.unit;
    field.load(String(value) + suffix, value * unitScale[field.unit], this.liveDimensions.contains(input), true);
    if (selected) input.select();
  }
  private fieldSource<U extends FormulaUnit = LengthUnit>(id: string): Formula<U> {
    return this.formulas.get(id)!.expression as Formula<U>;
  }
  private number(id: string) { return this.formulas.get(id)!.evaluate(); }
  private async fields(): Promise<DrawingFields> {
    const active = (id: string) => !this.input(id).closest<HTMLElement>("[data-tools]")!.hidden;
    const field = async (id: string, fallback: number) => {
      if (!active(id)) return fallback;
      // setNumericField supplies a model-space literal. Typed constraints still evaluate in the core.
      return this.number(id);
    };
    const diameter = this.diameterInput;
    const [width, height, size, angle] = await Promise.all([field("width", 10), field("height", 10), field("sketch-radius", 5), field("sketch-angle", 90)]);
    const radius = diameter ? size / 2 : size;
    return { width, height, radius, angle, radiusTyped: this.dirty.has("sketch-radius"), widthTyped: this.dirty.has("width"), heightTyped: this.dirty.has("height"), size: this.fieldSource("sketch-size"), ...await this.textControls.parameters() };
  }
  private async primitive(preview = false): Promise<Primitive> {
    const tool = this.tool, variant = this.variant, dirty = new Set(this.dirty);
    const entities = tool === "text" ? [] : this.geometry();
    const construction = this.constructionMode, state = this.state!, orientation = this.lineOrientation;
    let points = [...this.points];
    if (!points.length) throw new Error("Pick a starting point in the sketch.");
    if (this.cursor && (preview || tool !== "spline" && points.length < drawingClicks(tool, variant))) {
      points.push(this.cursor);
    }
    if (tool === "circle" && [1, 2].includes(variant) && points.length < 2 || tool === "ellipse" && variant === 2 && (points.length < 2 || points.length < 3 && !preview && !dirty.has("height"))) throw new Error("Complete the construction points first.");
    if (tool === "arc" && (points.length < 2 || points.length < 3 && !(variant === 0 && dirty.has("sketch-angle"))) || tool === "slot" && (points.length < 2 || points.length < 3 && !preview && !dirty.has("sketch-radius"))) {
      throw new Error("Complete the construction points first.");
    }
    const f = await this.fields();
    if (tool === "line" && dirty.has("width")) {
      const a = points[0], b = points[1] ?? [a[0] + 1, a[1]], angle = Math.atan2(b[1] - a[1], b[0] - a[0]);
      points = [a, [a[0] + f.width * Math.cos(angle), a[1] + f.width * Math.sin(angle)]];
    }
    if ((tool === "rectangle" && variant !== 1 || tool === "ellipse" && variant < 2) && (dirty.has("width") || dirty.has("height"))) {
      const a = points[0], b = points[1] ?? [a[0] + f.width, a[1] + f.height];
      const factor = tool === "rectangle" && variant === 2 || tool === "ellipse" && variant === 0 ? 2 : 1;
      points = [a, [dirty.has("width") ? a[0] + (Math.sign(b[0] - a[0]) || 1) * f.width / factor : b[0], dirty.has("height") ? a[1] + (Math.sign(b[1] - a[1]) || 1) * f.height / factor : b[1]]];
    }
    if (tool === "rectangle" && variant === 1 && points[1]) {
      const a = points[0], b = points[1], angle = Math.atan2(b[1] - a[1], b[0] - a[0]);
      if (dirty.has("width")) points[1] = [a[0] + f.width * Math.cos(angle), a[1] + f.width * Math.sin(angle)];
      if (dirty.has("height")) {
        const c = points[2], side = c ? Math.sign(-(c[0] - b[0]) * Math.sin(angle) + (c[1] - b[1]) * Math.cos(angle)) || 1 : 1;
        points[2] = [points[1][0] - side * f.height * Math.sin(angle), points[1][1] + side * f.height * Math.cos(angle)];
      }
    }
    if (tool === "circle" && variant === 0 && dirty.has("sketch-radius")) {
      points = points.slice(0, 1);
    }
    if (tool === "arc" && variant === 0 && dirty.has("sketch-angle") || tool === "slot" && dirty.has("sketch-radius")) points = points.slice(0, 2);
    const primitive = drawing(tool, variant, points, f, construction, entities, state);
    if (primitive.type === "line" && orientation) primitive.parameters.orientation = orientation;
    if (primitive.type === "arc" && variant === 0 && dirty.has("sketch-radius")) primitive.parameters.radius = f.radius;
    if (primitive.type === "text" && this.editingText) primitive.parameters.guide = state.texts.find(t => t.id === this.editingText)?.parameters.guide;
    return primitive;
  }
  private constructionGuide() {
    if (!this.state || !this.proxy) return;
    const points = [...this.points, ...(this.cursor ? [this.cursor] : [])], frame = this.state.frame;
    const world = (p: Point) => frame.origin.map((v, i) => v + frame.u[i] * p[0] + frame.v[i] * p[1]) as [number, number, number];
    const entity = (id: string) => ({ sceneId: this.scene.id, sketchId: this.sketch!.id, id: `draft-${id}` });
    this.display(this.state, { ...this.proxy,
      points: [...this.proxy.points, ...points.map((p, i) => ({ entity: entity(String(i)), position: world(p), construction: true, projected: false }))],
      curves: [...this.proxy.curves, ...(points.length > 1 ? [{ entity: entity("axis"), points: points.map(world), construction: true, projected: false }] : [])],
    });
  }
  private async add(primitive: Primitive, preview = false) {
    // The discriminated primitive union is preserved over the transport.
    const add = this.sketch!.primitives.add as (kind: Primitive["type"], parameters: Primitive["parameters"], options: {
      preview: boolean;
    }) => Promise<GeometryData>;
    return add(primitive.type, primitive.parameters, { preview });
  }
  private schedulePreview() {
    this.version++;
    this.previewQueued = false;
    this.draftValid = false;
    if (this.tool === "move" || this.tool === "fitGeometry" || isPatternTool(this.tool)) this.get("sketch-action").setAttribute("disabled","");
    this.get("sketch-text-done").setAttribute("disabled", "");
    this.hooks.changed(this.pending, this.tool === "rectangle" && !!this.points.length);
    if (this.tool === "fitGeometry") {
      this.editPreview = undefined; this.editProxy = undefined;
      this.showError("");
      if (this.proxy) this.hooks.proxy(this.proxy);
      this.display();
      if (!this.fitControls.input()) return;
    }
    if (!this.sketch || editing.has(this.tool) && !isPatternTool(this.tool) && !["fitGeometry", "offset", "rounding", "scale", "move"].includes(this.tool) || !editing.has(this.tool) && !this.points.length || !this.active) {
      return;
    }
    if (isPatternTool(this.tool) && !this.patternControls.completeSelection) {
      this.editPreview = undefined; this.editProxy = undefined; this.options.patternHighlight = undefined;
      this.patternControls.result(); this.viewport.setHandles(); this.showError(""); this.display(); return;
    }
    if (this.tool === "circle" && [1, 2].includes(this.variant) && (this.points.length < 2 || this.variant === 2 && !this.cursor && this.points.length < 3 && !this.dirty.has("sketch-radius")) || this.tool === "ellipse" && this.variant === 2 && this.points.length < 2 || this.tool === "slot" && this.points.length < 2 || this.tool === "arc" &&
        (this.points.length < 2 || !this.cursor && !(this.variant === 0 && this.dirty.has("sketch-angle")))) {
      this.constructionGuide();
      this.showError("");
      return;
    }
    if (this.tool !== "text" && !(this.tool === "circle" && this.variant >= 3) && !editing.has(this.tool) && this.points.length === 1 && !this.cursor && !this.dirty.size) return;
    this.previewQueued = true;
    this.flushUpdates();
  }
  private preview() {
    const version = this.version, interaction = this.interaction, tool = this.tool;
    const moveCandidate = this.moveCandidate;
    let move: MoveDraft | undefined;
    this.pendingCount++;
    this.hooks.changed(true, tool === "rectangle");
    this.queue = this.queue.then(async () => {
      if (interaction !== this.interaction || !this.active || this.creating) {
        return;
      }
      if (editing.has(tool)) {
        if (tool === "move") move = moveCandidate ?? await this.readMove();
        await this.action(true,move);
      }
      else {
        const primitive = await this.primitive(true);
        if (interaction !== this.interaction || !this.active || this.creating) return;
        if (this.editingText && primitive.type === "text") await this.sketch!.texts.update(this.editingText, { ...primitive.parameters, fontBase64: primitive.parameters.fontBase64 ?? null, fontIndex: primitive.parameters.fontIndex ?? null }, { preview: true });
        else await this.add(primitive, true);
        if (interaction === this.interaction && version === this.version && this.active && !this.creating) this.updateDimensions(primitive);
      }
      if (interaction !== this.interaction || !this.active || this.creating) return;
      // Both reads must settle before another update can replace the preview cache.
      const results = await Promise.allSettled([this.sketch!.state({ preview: true }), this.sketch!.getProxy({ preview: true, regions: false })]);
      if (results[0].status === "rejected") throw results[0].reason;
      if (results[1].status === "rejected") throw results[1].reason;
      const state = results[0].value, proxy = results[1].value;
      if ((tool === "move" || tool === "fitGeometry" || isPatternTool(tool)) && version !== this.version) return;
      if (!editing.has(tool) && tool !== "text" && tool !== "spline") {
        const oldIds = new Set(this.state?.entities.map(e => e.reference.id));
        const created = state.entities.filter(e => !oldIds.has(e.reference.id));
        const measurements: {
          kind: DimensionKind;
          curve?: SketchEntityRef;
          line?: SketchEntityRef;
          value: number;
        }[] = [];
        for (const entity of created) {
          const g = entity.geometry;
          if (g.type === "line" && !entity.construction && tool !== "line" && tool !== "rectangle") {
            measurements.push({ kind: "length", line: entity.reference, value: distance(pointOf(state, g.from), pointOf(state, g.to)) });
          }
          if ((g.type === "circle" || g.type === "arc") && this.input("sketch-radius").hidden) {
            measurements.push({ kind: g.type === "circle" ? "diameter" : "radius", curve: entity.reference, value: g.type === "circle" ? 2 * g.radius : g.radius });
          }
        }
        for (const [i, m] of measurements.entries()) {
          state.dimensions.push({ id: `preview-dimension-${i}`, kind: m.kind, parameters: { curve: m.curve, line: m.line, mode: "driven" }, computed: { value: m.value / unitScale[this.scene.units.length], unit: this.scene.units.length }, dependencies: [] });
        }
      }
      if (interaction === this.interaction && this.active && !this.creating) {
        if (move) { this.moveAccepted = move; this.moveCandidate = undefined; this.writeMove(); }
        if (isPatternTool(tool) || ["fitGeometry", "offset", "rounding", "scale", "move"].includes(tool)) { this.editPreview = state; this.editProxy = proxy; void this.handles(); }
        this.hooks.proxy(proxy);
        this.display(state, proxy);
        const waitingForRadius = tool === "slot" && !this.cursor && this.points.length === 2 && !this.dirty.has("sketch-radius");
        this.draftValid = version === this.version && !waitingForRadius;
        if (tool === "fitGeometry") this.fitControls.result(state);
        if (tool === "text") this.get("sketch-text-done").toggleAttribute("disabled", !this.draftValid);
        if (editing.has(tool)) this.get("sketch-action").toggleAttribute("disabled", !this.draftValid);
        if (version === this.version) {
          const recovering = !this.get("sketch-error").hidden;
          this.showError("");
          if (recovering && ["offset", "rounding", "scale"].includes(tool)) this.hooks.status("Drag a handle or edit a canvas formula. Release or Enter commits; Esc cancels.");
        }
      }
    }).catch(e => {
      if (interaction === this.interaction && version === this.version && this.active && !this.creating) {
        this.draftValid = false;
        if (move) { this.moveCandidate = undefined; this.writeMove(true); void this.handles(); }
        if (tool === "alongLinePattern" && this.proxy && this.state) {
          this.editPreview = undefined; this.editProxy = undefined; this.options.patternHighlight = undefined;
          this.patternControls.result(); this.viewport.setHandles(this.patternControls.handles(this.proxy,this.state));
          this.display();
        }
        this.showError(errorText(e));
      }
    }).finally(() => {
      this.pendingCount--;
      // Keep the editor pending between consecutive rectangle samples.
      // flushUpdates publishes the final state once updateRunning clears.
      if (this.active && tool !== "rectangle") this.hooks.changed(this.pending);
    });
    return this.queue;
  }
  private async create(finishLine = false) {
    const version = ++this.version, tool = this.tool;
    this.interaction++;
    this.previewQueued = false;
    const primitive = await this.primitive();
    if (version !== this.version) return;
    const gesture = this.sketch!.gesture;
    await gesture.begin();
    let result: Awaited<ReturnType<SketchTool["add"]>>;
    try {
      result = await this.add(primitive);
      if (primitive.type === "rectangle") {
        for (const [id, index] of [["width", 0], ["height", 1]] as const) {
          if (this.dirty.has(id)) {
            await this.sketch!.dimensions.add("length", { line: result.curves[index], value: this.fieldSource(id), mode: "driving" });
          }
        }
      }
      else if (["circle", "arc", "slot"].includes(primitive.type) && this.dirty.has("sketch-radius")) {
        await this.sketch!.dimensions.add(this.diameterInput ? "diameter" : "radius", { curve: result.curves[0], value: this.fieldSource("sketch-radius"), mode: "driving" });
      }
      if (primitive.type === "ellipse") {
        const p = primitive.parameters;
        const angle = this.variant === 2 ? bearing(this.points[0], this.points[1]) : 0;
        const widthIsMajor = Math.abs(Math.cos((p.angle ?? 0) * Math.PI / 180 - angle)) > 0.5;
        for (const [id, index] of [["width", widthIsMajor ? 1 : 2], ["height", widthIsMajor ? 2 : 1]] as const) {
          if (this.dirty.has(id)) {
            await this.sketch!.dimensions.add("length", { line: result.curves[index], mode: "driving", value: this.fieldSource(id) });
          }
        }
      }
      if (primitive.type === "arc" && this.variant === 0 && this.dirty.has("sketch-angle")) {
        await this.sketch!.dimensions.add("angle", { curve: result.curves[0], mode: "driving", value: this.fieldSource("sketch-angle") });
      }
      if (primitive.type === "line" && this.dirty.has("width")) {
        await this.sketch!.dimensions.add("length", { line: result.curves[0], mode: "driving", value: this.fieldSource("width") });
      }
      if (this.tool === "circle" && this.variant >= 3) {
        for (const entity of this.geometry()) {
          await this.sketch!.constraints.add("tangent", { curves: [entity.reference, result.curves[0]] });
        }
      }
      const snapPoints = primitive.type === "text" || !this.snapRefs.size ? [] : result.points;
      const state = snapPoints.length ? await this.sketch!.state() : undefined;
      const coincidentArcEndpoints = new Set<string>();
      for (const point of snapPoints) {
        const position = pointOf(state!, point.id);
        const reference = [...this.snapRefs].find(([key]) => distance(key.split(",").map(Number) as Point, position) < 1e-7)?.[1];
        if (reference) {
          if (primitive.type === "spline" && !primitive.parameters.closed && [result.points[0].id, result.points.at(-1)!.id].includes(point.id) && this.splineEndpoint(reference.id)) {
            await this.sketch!.splines.join({ from: point, to: reference });
          } else if (reference.id !== point.id) {
            await this.sketch!.constraints.add("coincident", { points: [reference, point] });
            // Arc points are [center, from, to]. Either endpoint can be the first click.
            if (primitive.type === "arc" && point !== result.points[0]) coincidentArcEndpoints.add(reference.id);
          }
        }
      }
      if (primitive.type === "circle" && [1, 2].includes(this.variant) || primitive.type === "arc" && this.variant === 1) {
        for (const point of this.points.slice(0, this.dirty.has("sketch-radius") ? 2 : 3)) {
          const reference = this.snapRefs.get(point.join(","));
          if (!reference || coincidentArcEndpoints.has(reference.id)) continue;
          await this.sketch!.constraints.add("pointOnCurve", { points: [reference], curves: [result.curves[0]] });
        }
      }
      await gesture.finish();
    } catch (error) {
      await gesture.cancel();
      throw error;
    }
    this.points = [];
    this.cursor = undefined;
    this.snapRefs.clear();
    this.dirty.clear();
    this.hooks.status(title(tool) + " added");
    if (tool === "circle" && this.variant >= 3) this.selected.clear();
    this.choose(tool, this.variant);
    if (primitive.type === "line" && !finishLine) {
      const state = await this.sketch!.state();
      const end = result.points[1], position = pointOf(state, end.id);
      this.points = [position];
      this.snapRefs.set(position.join(","), end);
      this.updateDimensions();
      return state;
    }
  }
  addConstraint(kind: ConstraintKind) {
    if (this.constraintState(kind) !== "ready") return Promise.resolve();
    const entities = this.geometry(), interaction = this.interaction;
    const parameters = { points: entities.filter(e => e.geometry.type === "point").map(e => e.reference), curves: entities.filter(e => e.geometry.type !== "point").map(e => e.reference) };
    this.selected.clear();
    this.selectionChanged();
    return this.run(async () => {
      try {
        if (kind === "coincident" && parameters.points.length === 2 && parameters.points.every(p => this.splineEndpoint(p.id))) {
          return await this.sketch!.splines.join({ from: parameters.points[0], to: parameters.points[1] });
        } else await this.sketch!.constraints.add(kind, parameters);
      } catch (error) {
        if (interaction === this.interaction && this.constraint === kind && !this.selected.size) {
          entities.forEach(e => this.selected.add(e.reference.id));
          this.selectionChanged();
        }
        throw error;
      }
    });
  }
  deleteSelected() {
    if (!this.selected.size || this.pending) return;
    return this.run(async () => {
      const ids = new Set<string>();
      for (const id of this.selected) {
        const projection = this.state?.projections.find(p => p.entities.some(ref => ref.id === id));
        const offset = this.state?.offsets.find(o => id === o.id + "-distance1" || id === o.id + "-distance2");
        ids.add(projection?.id ?? offset?.id ?? id);
      }
      const solved = await this.sketch!.remove([...ids]);
      this.selected.clear();
      return solved;
    });
  }
  private splineEndpoint(id?: string) {
    if (!id || !this.state || this.patternIds.has(id)) return false;
    const curves = this.state.entities.filter(e => e.geometry.type === "spline" && e.geometry.points.includes(id) && this.state!.splines.some(s => s.curve.id === e.reference.id));
    return curves.length === 1 && curves[0].geometry.type === "spline" && !curves[0].geometry.closed && [curves[0].geometry.points[0], curves[0].geometry.points.at(-1)].includes(id);
  }
  private async action(preview = false, move?: MoveDraft) {
    if (this.tool === "fitGeometry") {
      const input=this.fitControls.input(), version=this.version;
      if (!input) throw Error("Select a saved section and a valid fit range.");
      const result=await this.sketch!.fitGeometry({...input,preview});
      if (this.active && this.tool==="fitGeometry" && version===this.version) {
        if (preview) this.fitControls.preview = result;
        else this.choose("select");
      }
      return;
    }
    if (isPatternTool(this.tool)) {
      const parameters=this.patternControls.parameters(), id=this.patternControls.id, interaction=this.interaction, version=this.version, tool=this.tool;
      const pattern=await (id ? this.sketch!.patterns.update(id,parameters,{preview}) : this.sketch!.patterns.add(parameters,{preview}));
      if(interaction!==this.interaction || preview && version!==this.version)return;
      this.patternControls.result(pattern);
      if(preview) { if (!this.selected.has(pattern.id)) this.options.patternHighlight=pattern.id; }
      else { this.selected.clear();this.choose(id?"select":tool); }
      return;
    }
    if (this.editingText) {
      const id = this.editingText, primitive = await this.primitive();
      if (primitive.type !== "text") return;
      await this.sketch!.texts.update(id, { ...primitive.parameters, fontBase64: primitive.parameters.fontBase64 ?? null, fontIndex: primitive.parameters.fontIndex ?? null }, { preview });
      if (!preview) this.choose("select");
      return;
    }
    if (!editing.has(this.tool)) {
      return this.create();
    }
    const tool = this.tool, variant = this.variant;
    let removedRelations = "";
    const entities = this.geometry(), curves = entities.filter(e => e.geometry.type !== "point").map(e => e.reference);
    if (this.tool === "split") {
      await this.sketch!.modifyCurves(curves, { type: "split" });
    }
    else if (this.tool === "rounding") {
      const result = await this.sketch!.modifyCurves(curves, { type: "fillet", radius: this.fieldSource("sketch-radius"), dimension: this.filletDimension }, { preview });
      if (result.removedConstraints.length || result.removedDimensions.length) removedRelations = `Fillet removed ${result.removedConstraints.length} constraints and ${result.removedDimensions.length} dimensions that could not be retained.`;
    }
    else if (this.tool === "offset") {
      await this.sketch!.modifyCurves(curves, { type: "offset", id: this.editingOffset, mode: (["oneSided", "symmetric", "independent"] as const)[this.variant], distance1: this.fieldSource("sketch-offset"), annotations: [this.offsetPositions[0] ? { position: this.offsetPositions[0] } : null, this.offsetPositions[1] ? { position: this.offsetPositions[1] } : null], ...(this.variant === 2 ? { distance2: this.fieldSource("sketch-offset2") } : {}) }, { preview });
    }
    else if (this.tool === "scale" || this.tool === "move") {
      if (this.tool === "move") {
        move ??= await this.readMove();
        move.copy = (this.get("sketch-copy") as HTMLInputElement).checked;
      }
      await this.sketch!.transform({ preview, entities: entities.map(e => e.reference), pivot: move?.pivot ?? this.pivot, copy: move?.copy ?? false, ...(this.tool === "scale" ? { scale: this.fieldSource("sketch-scale") } : { translation: move!.values.slice(0,2) as Point, angle: move!.sources[2] }) });
    }
    if (!preview) {
      this.selected.clear();
      this.choose(tool, variant);
      if (removedRelations) this.hooks.status(removedRelations);
    }
  }
  private async handles() {
    const version=++this.handleVersion;
    if (this.active && isPatternTool(this.tool)) {
      this.viewport.setHandles(this.editProxy && this.editPreview && this.patternControls.handles(this.editProxy,this.editPreview));
      return;
    }
    if (["offset", "rounding"].includes(this.tool)) { await this.editHandles(version); return; }
    if (!this.active || !this.state || (this.tool !== "move" && this.tool !== "scale") || (!this.pickingPivot && !this.geometry().length)) {
      if (this.active) this.viewport.setHandles();
      if (this.tool === "move" || this.tool === "scale") { this.liveDimensions.hidden = true; this.viewport.setSketchInputs(); }
      return;
    }
    const frame = this.state.frame, accepted = this.moveAccepted;
    const world = ([x,y]: Point) => frame.origin.map((v,i)=>v+frame.u[i]*x+frame.v[i]*y) as [number,number,number];
    const scale = this.tool === "scale";
    const origin = scale ? world(this.pivot) : world([accepted.pivot[0]+accepted.values[0],accepted.pivot[1]+accepted.values[1]]);
    this.movePivot.disabled = this.pickingPivot;
    const pivot: ToolHandle = {
      id:scale ? "sketch-scale-pivot" : "sketch-move-pivot", style:"point", kind:"plane", label:"Pick pivot",
      origin:this.pickingPivot ? world(this.cursor ?? this.pivot) : origin,
      guideFrom:this.pickingPivot || scale ? undefined : world(accepted.pivot),
      direction:frame.u, tangent:frame.v, unit:this.scene.units.length, value:0,
      inputs:[{element:this.movePivot,offset:[0,0]}], change:()=>{},
    };
    if (this.pickingPivot) {
      this.liveDimensions.hidden = true;
      this.viewport.setSketchInputs();
      this.viewport.setHandles([pivot]);
      return;
    }
    if (scale) { await this.editHandles(version, pivot); return; }
    const elements = moveFields.map(id=>this.liveDimensions.querySelector<HTMLElement>(`[data-move-field="${id}"]`)!);
    elements.forEach((element,i)=>{ element.hidden = this.moveInput !== moveFields[i] && !(this.moveInput === "sketch-move-xy" && i < 2); });
    this.liveDimensions.hidden = !this.moveInput;
    this.viewport.setSketchInputs();
    const items: ToolHandle[] = [...moveFields,"sketch-move-xy"].map((id,i)=>({
      id,label:["Move X","Move Y","Rotate","Move freely in XY"][i],kind:i === 2 ? "angle" : i === 3 ? "plane" : "length",
      origin,direction:i === 1 ? frame.v : frame.u,tangent:i === 1 ? frame.u : frame.v,
      value:accepted.values[i === 3 ? 0 : i],value2:i === 3 ? accepted.values[1] : undefined,
      unit:this.scene.units[i === 2 ? "angle" : "length"],style:"move",
      artwork:i < 2 ? moveAxis : i === 2 ? moveRotation : undefined,
      axisLabel:i === 0 ? "X" : i === 1 ? "Y" : undefined,
      inputs:this.moveInput !== id ? [] : i === 3 ? [{element:elements[0],offset:[-113,22]},{element:elements[1],offset:[-113,22]}] : [{element:elements[i],offset:i === 0 ? [0,38] : i === 1 ? [68,0] : [67,-38]}],
      activate:()=>{ this.moveInput=id; void this.handles(); },
      begin:()=>{
        if (document.activeElement instanceof HTMLInputElement || document.activeElement instanceof HTMLTextAreaElement) document.activeElement.blur();
        this.moveGesture={draft:this.moveAccepted,state:this.editPreview,proxy:this.editProxy};
      },
      change:(value,second)=>{
        const draft: MoveDraft={values:[...this.moveAccepted.values],sources:[...this.moveAccepted.sources],pivot:[...this.moveAccepted.pivot]};
        const indices = i === 3 ? [0,1] : [i];
        for(const index of indices){const n=index===1&&i===3 ? second! : value;draft.values[index]=n;draft.sources[index]=`${n/unitScale[this.scene.units[index===2?"angle":"length"]]} ${this.scene.units[index===2?"angle":"length"]}`;this.dirty.add(moveFields[index]);}
        this.moveCandidate=draft; this.schedulePreview();
      },
      finish:cancelled=>{
        const gesture=this.moveGesture;this.moveGesture=undefined;
        if(cancelled&&gesture){this.moveAccepted=gesture.draft;this.moveCandidate=gesture.draft;this.editPreview=gesture.state;this.editProxy=gesture.proxy;this.writeMove(true);this.display();this.schedulePreview();}
        void this.handles();this.hooks.changed(this.pending);
      },
    }));
    this.viewport.setHandles([...items, pivot]);
  }

  private async readMove(): Promise<MoveDraft> {
    const sources=moveFields.map(id=>this.fieldSource(id)) as MoveDraft["sources"],pivot:Point=[...this.pivot];
    const values=await Promise.all(moveFields.map(id=>this.number(id))) as MoveDraft["values"];
    return {values,sources,pivot};
  }

  private writeMove(restore = false) {
    if (restore) this.pivot = [...this.moveAccepted.pivot];
    moveFields.forEach((id,i)=>{
      const field=this.input(id),source=this.moveAccepted.sources[i];
      if(document.activeElement===field&&!restore)return;
      this.formulas.get(id)!.load(source, this.moveAccepted.values[i]);
    });
  }

  private commitEdit(cancelled = false) {
    if (cancelled) { this.escape(); return; }
    if (this.creating || !this.dirty.size) return;
    this.creating = true;
    this.previewQueued = false;
    this.version++;
    void this.run(() => this.action()).finally(() => {
      this.creating = false;
      if (this.active) this.hooks.changed(this.pending);
    });
  }

  private offsetAnchor(state: SketchState, sources: SketchEntityRef[], offset?: SketchOffset, proxy = this.proxy, position?: Point) {
    const selected = sources.map(r => state.entities.find(e => e.reference.id === r.id)!).filter(Boolean);
    if (!selected.length) return undefined;
    const frame = state.frame;
    const local = (p: number[]): Point => [frame.u.reduce((s,v,j)=>s+v*(p[j]-frame.origin[j]),0), frame.v.reduce((s,v,j)=>s+v*(p[j]-frame.origin[j]),0)];
    let entity = selected[0], nearest: { point: Point; direction: Point; gap: number } | undefined;
    if (position) for (const candidate of selected) {
      const curve = proxy?.curves.find(c => c.entity.id === candidate.reference.id);
      if (!curve) continue;
      const points = curve.points.map(local);
      for (let i = 1; i < points.length; i++) {
        const a = points[i-1], b = points[i], x = b[0]-a[0], y = b[1]-a[1], squared = x*x+y*y;
        if (squared < 1e-20) continue;
        const t = Math.max(0,Math.min(1,((position[0]-a[0])*x+(position[1]-a[1])*y)/squared));
        const point: Point = [a[0]+x*t,a[1]+y*t], gap = distance(position,point);
        if (!nearest || gap < nearest.gap) { entity = candidate; nearest = { point, direction: [y/Math.sqrt(squared),-x/Math.sqrt(squared)], gap }; }
      }
    }
    const g = entity.geometry;
    let origin: Point, direction: Point;
    if (g.type === "line") {
      const a = pointOf(state, g.from), b = pointOf(state, g.to), length = distance(a, b);
      const t = position ? ((position[0]-a[0])*(b[0]-a[0])+(position[1]-a[1])*(b[1]-a[1]))/(length*length) : 0.5;
      origin = [a[0]+t*(b[0]-a[0]), a[1]+t*(b[1]-a[1])]; direction = [(b[1]-a[1])/length, (a[0]-b[0])/length];
      if (selected.length === 1) direction = direction.map(v => -v) as Point;
    } else if (g.type === "circle" || g.type === "arc") {
      const center = pointOf(state, g.center);
      let angle = position ? Math.atan2(position[1]-center[1],position[0]-center[0]) : g.type === "arc" ? (g.start+g.end)/2 : 0;
      if (position && g.type === "arc") {
        const sign = Math.sign(g.end-g.start), tau = 2*Math.PI, relative = ((angle-g.start)*sign%tau+tau)%tau;
        angle = relative <= Math.abs(g.end-g.start) ? g.start+relative*sign : distance(position,pointOf(state,g.from)) < distance(position,pointOf(state,g.to)) ? g.start : g.end;
      }
      direction = [Math.cos(angle), Math.sin(angle)]; origin = [center[0]+g.radius*direction[0], center[1]+g.radius*direction[1]];
      if (g.type === "arc" && g.end < g.start) direction = direction.map(v => -v) as Point;
    } else {
      const curve = proxy?.curves.find(c => c.entity.id === entity.reference.id);
      if (!curve || curve.points.length < 2) return undefined;
      const i = Math.floor((curve.points.length-1)/2);
      const a = local(curve.points[i]), b = local(curve.points[i+1]), length = distance(a,b);
      origin = nearest?.point ?? a; direction = nearest?.direction ?? [(b[1]-a[1])/length, (a[0]-b[0])/length];
    }
    // OCCT may orient a connected wire differently from its first selected curve.
    // Choose the normal's sign from the generated first side, including open splines.
    if (offset && typeof offset.distance1 === "object") {
      const value = offset.distance1.computed.value * unitScale[offset.distance1.computed.unit];
      let nearest: Point | undefined, gap = Infinity;
      for (const curve of proxy?.curves ?? []) {
        if (!offset.sides[0]?.some(r => r.id === curve.entity.id)) continue;
        const points = curve.points.map(p => [frame.u.reduce((s,v,j)=>s+v*(p[j]-frame.origin[j]),0), frame.v.reduce((s,v,j)=>s+v*(p[j]-frame.origin[j]),0)] as Point);
        for (let i = 1; i < points.length; i++) {
          const a = points[i-1], b = points[i], x = b[0]-a[0], y = b[1]-a[1];
          const t = Math.max(0, Math.min(1, ((origin[0]-a[0])*x+(origin[1]-a[1])*y)/(x*x+y*y)));
          const p: Point = [a[0]+t*x,a[1]+t*y], d = distance(origin,p);
          if (d < gap) { gap = d; nearest = p; }
        }
      }
      if (nearest && ((nearest[0]-origin[0])*direction[0]+(nearest[1]-origin[1])*direction[1])*value < 0) direction = [-direction[0],-direction[1]];
    }
    return { origin, direction };
  }

  private offsetAnnotation(state: SketchState, sources: SketchEntityRef[], value: number, side: 0 | 1, offset: SketchOffset | undefined, proxy: SketchProxy | undefined, draft: boolean): OffsetLabel | undefined {
    const id = draft && !this.editingOffset ? (side ? "sketch-offset2-preview" : "sketch-offset-preview") : (draft ? this.editingOffset : offset!.id)+"-distance"+(side+1);
    const position = this.annotationDrag?.id === id ? this.annotationDrag.position : draft ? this.offsetPositions[side] : offset?.annotations[side]?.position;
    const anchor = this.offsetAnchor(state, sources, offset, proxy, position);
    if (!anchor) return;
    const from = anchor.origin, axis = anchor.direction.map(v => side ? -v : v);
    return { id, offset: offset?.id, side, draft, from, to: [from[0]+axis[0]*value,from[1]+axis[1]*value], value,
      label: position ?? [from[0]+axis[0]*value/2-axis[1]*this.viewport.pixelLength*18,from[1]+axis[1]*value/2+axis[0]*this.viewport.pixelLength*18] };
  }

  private seedFilletRadius() {
    if (this.tool !== "rounding" || !this.state || this.filletDimension || this.dirty.has("sketch-radius")) return;
    const curves = this.geometry().filter(e => e.geometry.type !== "point");
    const lines = curves.filter(e => e.geometry.type === "line");
    const lengths = (lines.length ? lines : curves).map(e => {
      const g = e.geometry;
      if (g.type === "line") return distance(pointOf(this.state!,g.from),pointOf(this.state!,g.to));
      if (g.type === "arc") return g.radius*Math.abs(g.end-g.start);
      if (g.type === "circle") return 2*Math.PI*g.radius;
      const points = this.proxy?.curves.find(c => c.entity.id === e.reference.id)?.points ?? [];
      return points.slice(1).reduce((sum,p,i) => sum+Math.hypot(...p.map((v,j)=>v-points[i][j])),0);
    }).filter(length => length > 1e-7);
    if (lengths.length) this.setNumericField("sketch-radius", niceValue(Math.min(...lengths)/10/unitScale[this.scene.units.length]));
  }

  private editOffset(id: string) {
    const offset = this.state?.offsets.find(o => o.id === id);
    if (!offset) return;
    this.selected.clear(); offset.sources.forEach(r => this.selected.add(r.id));
    this.choose("offset", ["oneSided", "symmetric", "independent"].indexOf(offset.mode));
    this.editingOffset = id;
    this.offsetPositions = [offset.annotations[0]?.position, offset.annotations[1]?.position];
    for (const [field, formula] of [["sketch-offset", offset.distance1], ["sketch-offset2", offset.distance2 ?? offset.distance1]] as const) {
      this.formulas.get(field)!.load(formula);
    }
    this.schedulePreview(); void this.handles();
    this.input("sketch-offset").focus(); this.input("sketch-offset").select();
  }

  private async editHandles(version: number, pivot?: ToolHandle) {
    const selected = this.geometry().filter(e => e.geometry.type !== "point");
    if (!this.active || !this.state || !selected.length || this.pickingPivot) {
      if (this.active) { this.viewport.setHandles(); this.viewport.setSketchInputs(); this.liveDimensions.hidden = true; }
      return;
    }
    const state = this.editPreview ?? this.state, frame = state.frame;
    const world = (p: Point) => frame.origin.map((v, i) => v + frame.u[i] * p[0] + frame.v[i] * p[1]) as [number, number, number];
    let origin: Point = this.pivot, direction: Point = [1, 0], dimension: string | undefined, factor = 1;
    const edge: NonNullable<ToolHandle["edge"]> = {};
    const offset = this.tool === "offset" ? state.offsets.find(o => this.editingOffset ? o.id === this.editingOffset : !this.state!.offsets.some(old => old.id === o.id)) : undefined;
    if (this.tool === "scale") {
      // Measure from the unscaled proxy so successive previews never compound the factor.
      const corner: Point = [0, 0];
      for (const curve of this.proxy?.curves ?? []) {
        if (!this.selected.has(curve.entity.id)) continue;
        for (const point of curve.points) {
          for (const [i, axis] of [frame.u, frame.v].entries()) {
            const delta = axis.reduce((sum,v,j) => sum + v*(point[j]-frame.origin[j]), 0) - origin[i];
            if (Math.abs(delta) > Math.abs(corner[i]) || delta === -corner[i] && delta > 0) corner[i] = delta;
          }
        }
      }
      // A horizontal or vertical selection still needs a diagonal grip.
      const minimum = Math.max(Math.abs(corner[0]), Math.abs(corner[1]), this.viewport.pixelLength * 40) * .35;
      for (const i of [0,1]) if (Math.abs(corner[i]) < minimum) corner[i] = Math.sign(corner[i] || 1) * minimum;
      factor = Math.hypot(...corner);
      direction = [corner[0]/factor,corner[1]/factor];
      edge.hideStation = true;
    } else if (this.tool === "offset") {
      const anchor = this.offsetAnchor(state, selected.map(e => e.reference), offset, this.editProxy ?? this.proxy);
      if (!anchor) return;
      ({ origin, direction } = anchor);
      edge.signed = true;
    } else if (this.tool === "rounding") {
      const d = state.dimensions.find(d => this.filletDimension ? d.id === this.filletDimension : !this.state!.dimensions.some(old => old.id === d.id) && d.kind === "radius");
      const arc = state.entities.find(e => e.reference.id === d?.parameters.curve?.id)?.geometry;
      if (arc?.type === "arc" && d) {
        origin = pointOf(state, arc.center); direction = [Math.cos((arc.start+arc.end)/2), Math.sin((arc.start+arc.end)/2)]; dimension = d.id;
        edge.section = [world(origin),world([origin[0]+direction[0]*arc.radius,origin[1]+direction[1]*arc.radius])];
        // The two endpoint tangents meet on the arc bisector. Avoid an unbounded guide near 180°.
        const cosine = Math.cos((arc.end-arc.start)/2);
        if (cosine > .01) {
          const reach = arc.radius/cosine;
          edge.guide = [world(pointOf(state,arc.from)), world([origin[0]+direction[0]*reach,origin[1]+direction[1]*reach]), world(pointOf(state,arc.to))];
        }
      } else {
        const g = selected[0].geometry;
        origin = g.type === "line" || g.type === "arc" ? pointOf(this.state, g.to) : [0,0]; direction = [-Math.SQRT1_2, Math.SQRT1_2];
      }
    }
    const fields = this.tool === "scale" ? ["sketch-scale"] : this.tool === "rounding" ? ["sketch-radius"] : this.variant === 2 ? ["sketch-offset", "sketch-offset2"] : ["sketch-offset"];
    const items: ToolHandle[] = [], inputs: Parameters<Viewport["setSketchInputs"]>[0] = [], annotations: typeof this.editAnnotations = [];
    try {
      for (const [i,id] of fields.entries()) {
        const scalar = this.tool === "scale", value = await this.number(id);
        const annotation = this.tool === "offset" ? this.offsetAnnotation(state, selected.map(e => e.reference), value, i as 0 | 1, offset, this.editProxy ?? this.proxy, true) : undefined;
        const axis: Point = annotation && value !== 0 ? [(annotation.to[0]-annotation.from[0])/value,(annotation.to[1]-annotation.from[1])/value] : direction.map(v => i ? -v : v) as Point;
        const at = annotation?.from ?? origin;
        const field = this.input(id);
        if (this.filletDimension) field.dataset.dimensionId = this.filletDimension; else delete field.dataset.dimensionId;
        const label = annotation && (this.annotationDrag?.id === annotation.id || this.offsetPositions[i]) ? world(annotation.label) : undefined;
        inputs.push({ element: field, position: label ?? world(at), dimension: annotation?.id ?? dimension });
        if (annotation) annotations.push(annotation);
        const handle: ToolHandle = { id, label: field.getAttribute("aria-label")!, kind: "length", origin: world(at), direction: frame.u.map((v,j)=>v*axis[0]+frame.v[j]*axis[1]) as [number,number,number], tangent: frame.v,
          value, unit: scalar ? "scalar" : this.scene.units.length, factor, dragSign: this.tool === "rounding" ? -1 : 1, min: scalar || this.tool === "rounding" ? 1e-6 : undefined,
          artwork: distanceArrow, edge: { ...edge, label }, inputs: [{element: field.parentElement!, offset: [0,0]}],
          change: value => { this.setNumericField(id, value/(scalar ? 1 : unitScale[this.scene.units.length]), scalar ? "" : " " + this.scene.units.length); this.dirty.add(id); this.schedulePreview(); void this.handles(); },
          finish: cancelled => this.commitEdit(cancelled),
          ...(annotation ? { reposition: {
            start: (event: PointerEvent) => this.beginAnnotation(annotation.id, event),
            move: (event: PointerEvent) => this.moveAnnotation(event),
            finish: (cancelled: boolean) => this.finishAnnotation(cancelled),
          } } : {}),
        };
        items.push(handle);
        if (this.tool === "offset" && this.variant === 1) {
          const mirror = this.liveDimensions.querySelector("output")!;
          mirror.value = formatDimension(value/unitScale[this.scene.units.length])+" "+this.scene.units.length;
          items.push({ ...handle, id: id+"-symmetric", direction: handle.direction.map(v=>-v) as [number,number,number],
            activate: () => { field.focus(); field.select(); },
            edge: { ...edge, hideStation:true }, inputs:[{element:mirror, offset:[0,0]}] });
        }
      }
      if (this.active && version === this.handleVersion) {
        if (pivot) items.push(pivot);
        this.editAnnotations = annotations;
        this.liveDimensions.hidden = false; this.viewport.setHandles(items); this.viewport.setSketchInputs(inputs);
        this.display(this.editPreview ?? this.state, this.editProxy ?? this.proxy);
      }
    } catch { /* The preview loop reports invalid formulas without removing the editable input. */ }
  }

  private splitHover(point: Point | null) {
    if (!this.state || !this.proxy || this.pending) return;
    const state = this.state, frame = state.frame, helpers = new Set([...state.splines.flatMap(s => s.envelope.map(r=>r.id)), ...state.texts.flatMap(t => [...Object.values(t.frame ?? {}).map(r=>r.id), ...t.geometry.curves.map(r=>r.id)])]);
    const curves = this.proxy.curves.filter(c => !this.patternIds.has(c.entity.id) && !c.projected && !helpers.has(c.entity.id) && !state.offsets.some(o => o.sources.some(r => r.id === c.entity.id) || o.sides.flat().some(r => r.id === c.entity.id)));
    const local = (p: number[]): Point => [frame.u.reduce((s,v,j)=>s+v*(p[j]-frame.origin[j]),0), frame.v.reduce((s,v,j)=>s+v*(p[j]-frame.origin[j]),0)];
    let best = this.viewport.pixelLength * 8;
    this.splitTarget = undefined;
    if (point) for (let i=0;i<curves.length;i++) for (let j=i+1;j<curves.length;j++) {
      const a=curves[i].points.map(local), b=curves[j].points.map(local);
      for (let k=1;k<a.length;k++) for (let l=1;l<b.length;l++) {
        const u=[a[k][0]-a[k-1][0],a[k][1]-a[k-1][1]],v=[b[l][0]-b[l-1][0],b[l][1]-b[l-1][1]],w=[b[l-1][0]-a[k-1][0],b[l-1][1]-a[k-1][1]],cross=u[0]*v[1]-u[1]*v[0];
        if (Math.abs(cross)<1e-12) continue;
        const t=(w[0]*v[1]-w[1]*v[0])/cross,s=(w[0]*u[1]-w[1]*u[0])/cross;
        if (t < -1e-8 || t > 1+1e-8 || s < -1e-8 || s > 1+1e-8) continue;
        const at: Point=[a[k-1][0]+t*u[0],a[k-1][1]+t*u[1]];
        if ([a,b].every(points => distance(at,points[0])<1e-7 || distance(at,points.at(-1)!)<1e-7)) continue;
        const gap=distance(at,point);
        if (gap>best) continue;
        best=gap; this.splitTarget={position:at, curves:curves.map(c=>c.entity)};
      }
    }
    if (!this.splitTarget) { this.display(); return; }
    const reference = { sceneId: this.scene.id, sketchId: this.sketch!.id, id: "split-preview" }, p=this.splitTarget.position;
    const position = frame.origin.map((v,i)=>v+frame.u[i]*p[0]+frame.v[i]*p[1]) as [number,number,number];
    this.viewport.showSketch(state, { ...this.proxy, points: [...this.proxy.points, { entity: reference, position, construction: false, projected: false }] }, new Set([...this.selected,reference.id]), this.options);
  }

  private menuAt(client: Point) {
    this.popup?.remove();
    this.updateDimensions();
    const menu = document.createElement("div");
    menu.className = "sketch-popup";
    menu.style.left = client[0] + "px";
    menu.style.top = client[1] + "px";
    document.body.append(menu);
    this.popup = menu;
    return menu;
  }
  private dimensionFormula(at: Point, formula: Formula<FormulaUnit>, save: (value: Formula<FormulaUnit>, changed: boolean) => Promise<void>, dimension = "dimension-preview", kind: "length" | "angle" = "length") {
    this.popup?.remove();
    const value = document.createElement("textarea"), canvas = document.getElementById("model-canvas")!;
    value.className = "sketch-dimension-input";
    value.id = "sketch-dimension-formula";
    const frame = this.state!.frame;
    const position = frame.origin.map((v, i) => v + frame.u[i] * at[0] + frame.v[i] * at[1]) as [number, number, number];
    const place = () => this.viewport.setSketchInputs([{ element: value, position, dimension }]);
    value.setAttribute("aria-label", "Dimension formula");
    value.dataset.dimensionId = dimension;
    value.autocomplete = "off";
    value.spellcheck = false;
    canvas.parentElement!.append(value);
    let changed = false;
    const field = new FormulaInput(value, kind, this.scene, () => { changed = true; }, {
      sketch: () => this.sketch, resized: place, error: this.get("sketch-error"),
    });
    field.load(formula);
    value.onkeydown = e => {
      if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); this.escape(); return; }
      if (e.key !== "Enter" || e.isComposing) return;
      e.preventDefault();
      e.stopPropagation();
      if (e.repeat || this.pending || !value.value.trim()) return;
      void this.run(async () => {
        try {
          await save(changed ? field.expression : formula, changed);
        } catch (error) {
          field.setError(errorText(error));
          place();
          throw error;
        }
        field.invalidate();
        value.remove();
        if (this.active) { this.updateDimensions(); canvas.focus(); }
      });
    };
    this.popup = value;
    this.liveDimensions.hidden = true;
    resizeFormulaField(value); place();
    this.display();
    value.focus(); value.select();
  }
  private editDimension(id: string, client: Point, context = false) {
    const offset = this.state?.offsets.find(o => id === o.id+"-distance1" || id === o.id+"-distance2");
    if (offset) { this.editOffset(offset.id); return; }
    const d = this.state?.dimensions.find(d => d.id === id);
    if (!d) return;
    const formula = d.parameters.value;
    const source = formula != null && typeof formula === "object" ? formula.expression : typeof formula === "number" ? `${formula} ${d.kind === "angle" ? "deg" : "mm"}` : formula ?? `${d.computed.value} ${d.computed.unit}`;
    if (!context) {
      if (d.kind === "radius" && d.parameters.displayKind !== "diameter" && d.parameters.curve && this.state!.constraints.filter(c => c.kind === "tangent" && c.parameters.curves?.some(r => r.id === d.parameters.curve!.id)).length >= 2) {
        this.choose("rounding"); this.selected.clear(); this.selected.add(d.parameters.curve.id);
        this.filletDimension = id; this.formulas.get("sketch-radius")!.load(formula ?? source, d.computed.value * unitScale[d.computed.unit]);
        void this.handles(); this.input("sketch-radius").focus(); this.input("sketch-radius").select(); return;
      }
      if (d.parameters.mode === "driven") { this.hooks.status("This dimension measures the geometry. Right-click to make it driving."); return; }
      const layout = dimensionLayout(this.state!, d);
      if (!layout) return;
      const displayed = layout.valueScale === 1 ? formula ?? source : scaleDimensionFormula(source, layout.valueScale);
      this.dimensionFormula(layout.label, displayed, async (value, changed) => {
        if (!changed) return;
        const stored = typeof value === "string" ? scaleDimensionFormula(value, 1 / layout.valueScale) : value;
        await this.sketch!.dimensions.update(id, { value: stored });
      }, id, d.kind === "angle" ? "angle" : "length");
      return;
    }
    const menu = this.menuAt(client);
    const rename = document.createElement("form"), name = document.createElement("input"), save = document.createElement("button");
    name.value = d.parameters.name ?? d.id; name.setAttribute("aria-label", "Dimension name");
    save.textContent = "Rename"; rename.append(name, save);
    rename.onsubmit = e => { e.preventDefault(); void this.run(async () => { await this.sketch!.dimensions.update(id, { name: name.value }); menu.remove(); }); };
    const mode = document.createElement("button");
    mode.textContent = d.parameters.mode === "driven" ? "Make driving" : "Make driven";
    mode.onclick = () => this.run(async () => {
      await this.sketch!.dimensions.update(id, { mode: d.parameters.mode === "driven" ? "driving" : "driven", ...(d.parameters.mode === "driven" ? { value: `${d.computed.value} ${d.computed.unit}` } : {}) });
      menu.remove();
    });
    menu.append(rename, mode);
    if (d.kind === "radius" || d.kind === "diameter") {
      const displayKind = (d.parameters.displayKind ?? d.kind) === "radius" ? "diameter" : "radius";
      const toggle = document.createElement("button");
      toggle.textContent = "Show as " + displayKind;
      toggle.onclick = () => this.run(async () => {
        const updated = await this.sketch!.dimensions.update(id, { displayKind });
        if (this.state) this.state = { ...this.state, dimensions: this.state.dimensions.map(d => d.id === id ? updated : d) };
        menu.remove();
      }, false);
      menu.append(toggle);
    }
  }
  private beginAnnotation(id: string, event: PointerEvent) {
    if (!this.state) return false;
    const offset = this.shownOffsetAnnotations.find(a => a.id === id);
    const dimension = this.state.dimensions.find(d => d.id === id);
    const label = offset?.label ?? (dimension && dimensionLayout(this.state,dimension)?.label);
    const cursor = this.viewport.point(event);
    if (!cursor || !label) return false;
    this.annotationDrag = { id, start: cursor, original: [...label], position: [...label], moved: false, offset };
    return true;
  }

  private moveAnnotation(event: PointerEvent) {
    const drag = this.annotationDrag, cursor = this.viewport.point(event);
    if (!drag || !cursor) return;
    drag.position = [drag.original[0]+cursor[0]-drag.start[0],drag.original[1]+cursor[1]-drag.start[1]];
    drag.moved ||= distance(cursor,drag.start) > this.viewport.pixelLength;
    if (drag.offset?.draft) void this.handles();
    else this.display();
  }

  private finishAnnotation(cancelled: boolean, additive = false) {
    const drag = this.annotationDrag;
    if (!drag) return;
    this.annotationDrag = undefined;
    if (!cancelled) {
      if (!drag.offset?.draft) this.pick({ kind: "dimension", id: drag.id }, additive);
      if (drag.moved) {
        if (drag.offset?.draft) { this.offsetPositions[drag.offset.side] = drag.position; this.dirty.add("offset-placement"); }
        else void this.placeAnnotation(drag.id,drag.position,drag.offset);
      }
    }
    if (drag.offset?.draft) void this.handles();
    else this.display();
    this.hooks.changed(this.pending);
  }

  private placeAnnotation(id: string, position: Point, offset?: OffsetLabel) {
    if (offset?.offset) {
      const definition = this.state!.offsets.find(o => o.id === offset.offset)!;
      const original = definition.annotations[offset.side];
      definition.annotations[offset.side] = { position };
      this.display();
      return this.run(async () => {
        try {
          await this.sketch!.modifyCurves([], { type: "offsetAnnotation", id: definition.id, side: offset.side, position });
          const current = this.state?.offsets.find(o => o.id === definition.id);
          if (current) current.annotations[offset.side] = { position };
        } catch (error) {
          const current = this.state?.offsets.find(o => o.id === definition.id);
          if (current) current.annotations[offset.side] = original;
          this.display(); throw error;
        }
      }, false);
    }
    const original = this.state!.dimensions.find(d => d.id === id)!;
    this.state = { ...this.state!, dimensions: this.state!.dimensions.map(d => d.id === id ? { ...d, parameters: { ...d.parameters, annotation: { position } } } : d) };
    this.display();
    return this.run(async () => {
      try {
        const updated = await this.sketch!.dimensions.update(id, { annotation: { position } });
        if (this.state) this.state = { ...this.state, dimensions: this.state.dimensions.map(d => d.id === id ? updated : d) };
      } catch (error) {
        if (this.state) this.state = { ...this.state, dimensions: this.state.dimensions.map(d => d.id === id ? original : d) };
        this.display();
        throw error;
      }
    }, false);
  }
  suspend() {
    if (this.tool === "fitGeometry") this.fitControls.clear();
    for (const field of this.formulas.values()) field.invalidate();
    if (this.tool === "move") {
      if (this.moveGesture) {
        this.moveAccepted = this.moveGesture.draft;
        this.editPreview = this.moveGesture.state; this.editProxy = this.moveGesture.proxy;
      }
      this.moveGesture = undefined; this.moveCandidate = undefined; this.writeMove(true);
    }
    if (this.dragEntity || this.dragGestureOpen) {
      const sketch = this.sketch;
      this.queue = this.queue.then(async () => {
        if (!this.dragGestureOpen || !sketch) return;
        this.dragGestureOpen = false;
        await sketch.gesture.cancel();
      }).catch(error => this.showError(errorText(error)));
    }
    this.dragGestureEnding = undefined;
    this.annotationDrag = undefined;
    this.dimensionPosition = undefined;
    this.viewport.pickVertices = false;
    this.active = false;
    this.updateCursor();
    this.dragEntity = undefined;
    this.dragStart = undefined;
    this.dragLine = undefined;
    this.dragSpline = undefined;
    this.dragQueued = undefined;
    this.handleVersion++;
    this.version++;
    this.interaction++;
    this.previewQueued = false;
    this.lifetime?.abort();
    this.popup?.remove();
    this.liveDimensions.remove();
    this.viewport.setSketchInputs();
    this.viewport.setHandles();
  }
  resume() {
    this.viewport.pickVertices = this.tool === "project";
    this.active = true;
    if (this.tool === "fitGeometry") {
      this.hooks.visibility(false, true);
      this.fitControls.refresh();
    }
    this.lifetime?.abort();
    this.lifetime = new AbortController();
    const signal = this.lifetime.signal;
    const canvas = document.getElementById("model-canvas")!;
    canvas.tabIndex = 0;
    canvas.parentElement!.append(this.liveDimensions);
    this.updateDimensions();
    canvas.addEventListener("dblclick", e => {
      if (!this.sketch || this.blocking) {
        return;
      }
      e.preventDefault();
      const picks = this.viewport.sketchPicks(e, true);
      if(picks[0]?.kind === "pattern") { this.editPattern(picks[0].id); return; }
      if (this.tool === "alongLinePattern" && this.patternControls.picking) return;
      const offset = picks[0]?.kind === "geometry" && this.state?.offsets.find(o => o.sides.flat().some(r => r.id === picks[0].id));
      if (offset) { this.editOffset(offset.id); return; }
      if (this.pending && this.tool !== "move" && !isPatternTool(this.tool) || this.creating || !this.state) return;
      if (isPatternTool(this.tool) && this.patternControls.picking) return;
      if (picks[0]?.kind === "text") { this.editText(picks[0].id); return; }
      const frameText = picks[0]?.kind === "geometry" && this.state?.texts.find(t => Object.values(t.frame ?? {}).some(r => r.id === picks[0].id));
      if (frameText) { this.editText(frameText.id); return; }
      if (picks[0]?.kind === "dimension") {
        this.editDimension(picks[0].id, [e.clientX, e.clientY]);
        return;
      }
      const state = this.tool === "move" ? this.editPreview ?? this.state : this.state;
      const entities = new Map(state.entities.map(entity => [entity.reference.id, entity]));
      const geometry = picks.flatMap(p => p.kind === "geometry" && entities.has(p.id) ? [entities.get(p.id)!] : []);
      const points = geometry.filter(e => e.geometry.type === "point"), curves = geometry.filter(e => e.geometry.type !== "point");
      const refs = (id: string): string[] => {
        const g = entities.get(id)?.geometry;
        return g?.type === "line" ? [g.from,g.to] : g?.type === "arc" ? [g.center,g.from,g.to]
          : g?.type === "spline" ? g.points : g && "center" in g ? [g.center] : [];
      };
      const ends = (id: string): string[] => {
        const g = entities.get(id)?.geometry;
        return g?.type === "line" || g?.type === "arc" ? [g.from,g.to] : g?.type === "spline" ? [g.points[0],g.points.at(-1)!] : [];
      };
      const pointer = this.viewport.point(e);
      const point = points[0] ?? (pointer && curves.flatMap(c => ends(c.reference.id)).map(id => entities.get(id)!).find(p => p?.geometry.type === "point" && distance(p.geometry.position,pointer)<=this.viewport.pixelLength*6));
      const at = point?.geometry.type === "point" ? point.geometry.position : undefined;
      const ownsPoint = point && curves.some(c => refs(c.reference.id).includes(point.reference.id));
      const local = new Set(at && ownsPoint ? curves.flatMap(c => refs(c.reference.id)).filter(id => {
        const g = entities.get(id)?.geometry; return g?.type === "point" && distance(g.position,at)<=1e-7;
      }) : []);
      if (point) local.add(point.reference.id);
      let previous = -1;
      while (previous !== local.size) {
        previous = local.size;
        for (const c of state.constraints) if (c.kind === "coincident" && c.parameters.points?.some(p => local.has(p.id))) {
          for (const p of c.parameters.points) local.add(p.id);
        }
      }
      const junction = !!at && points.every(p => local.has(p.reference.id)) && curves.every(c =>
        refs(c.reference.id).some(id => local.has(id)) || state.constraints.some(relation =>
          ["pointOnCurve","midpoint"].includes(relation.kind) && relation.parameters.points?.some(p => local.has(p.id)) && relation.parameters.curves?.some(r => r.id === c.reference.id)));
      // A common endpoint is one target, but coincident curve spans still need the layer picker.
      const owners = new Map(state.splines.flatMap(s => s.envelope.map(r => [r.id,s.curve.id] as const)));
      const rays = curves.map(c => {
        const path = (this.tool === "move" ? this.editProxy ?? this.proxy : this.proxy)?.curves.find(p => p.entity.id === c.reference.id)?.points ?? [];
        const frame = state.frame;
        const xy = path.map(p => [frame.u.reduce((v,u,i)=>v+u*(p[i]-frame.origin[i]),0),frame.v.reduce((v,u,i)=>v+u*(p[i]-frame.origin[i]),0)] as Point);
        return !at || xy.length<2 ? [] : [xy, [...xy].reverse()].flatMap(p => distance(p[0],at)<=1e-7 ? [[p[1][0]-at[0],p[1][1]-at[1]] as Point] : []);
      });
      const layered = junction && curves.some((a,i) => curves.slice(i+1).some((b,j) =>
        (owners.get(a.reference.id) ?? a.reference.id) !== (owners.get(b.reference.id) ?? b.reference.id) &&
        rays[i].some(u => rays[i+j+1].some(v => u[0]*v[0]+u[1]*v[1]>0 && Math.abs(u[0]*v[1]-u[1]*v[0])<=1e-7*Math.min(Math.hypot(...u),Math.hypot(...v))))));
      const fitPoints = points.filter(p => state.splines.some(s => s.fitPoints.some(n => n.point.id === p.reference.id)));
      const ambiguous = picks.some(p => p.kind !== "geometry") || fitPoints.length>1 || geometry.length>1 && (!junction || layered);
      const fitPoint = fitPoints[0];
      if (!ambiguous && fitPoint && !this.patternIds.has(fitPoint.reference.id) && !isPatternTool(this.tool)) {
        if (this.pending) return;
        const node = state.splines.flatMap(s => s.fitPoints).find(p => p.point.id === fitPoint.reference.id)!;
        void this.run(() => this.sketch!.splines.setHandleMode(node.point,node.mode === "aligned" ? "independent" : "aligned"));
        return;
      }
      if (!ambiguous && geometry.length && !this.constraint && !this.pickingPivot && ["select","move","scale","offset","rounding",...patternTools].includes(this.tool)) {
        const connected = connectedSelection(this.state,geometry[0].reference.id);
        if (!e.shiftKey) this.selected.clear();
        for (const id of connected) this.selected.add(id);
        if (this.tool === "move") this.choose("move");
        else {
          this.selectionChanged();
          if (["scale","offset","rounding"].includes(this.tool)) { this.editPreview=undefined; this.editProxy=undefined; this.schedulePreview(); }
        }
        return;
      }
      if (picks.length < 2) {
        return;
      }
      const menu = this.menuAt([e.clientX, e.clientY]);
      for (const pick of picks) {
        const b = document.createElement("button");
        b.textContent = `${pick.kind} · ${pick.id}`;
        b.onpointerenter = () => this.display(this.state, this.proxy, pick.id);
        b.onpointerleave = () => this.display();
        b.onclick = () => {
          this.pick(pick);
          menu.remove();
        };
        menu.append(b);
      }
    }, { signal });
    canvas.addEventListener("contextmenu", e => {
      if (!this.sketch) {
        return;
      }
      const picks = this.viewport.sketchPicks(e);
      const textPick = picks.find(p => p.kind === "text") ?? this.state?.texts.find(t => Object.values(t.frame ?? {}).some(r => picks[0]?.kind === "geometry" && r.id === picks[0].id));
      if (textPick && !this.pending) {
        e.preventDefault();
        const menu = this.menuAt([e.clientX, e.clientY]);
        const edit = document.createElement("button"); edit.textContent = "Edit text";
        edit.onclick = () => { menu.remove(); this.editText(textPick.id); };
        const convert = document.createElement("button"); convert.textContent = "Convert to sketch geometry";
        convert.onclick = () => { menu.remove(); void this.run(async () => { await this.sketch!.texts.explode(textPick.id); this.selected.clear(); this.choose("select"); }); };
        menu.append(edit, convert); return;
      }
      const dimension = picks.find(p => p.kind === "dimension");
      if (dimension && (this.tool !== "dimension" || !this.selected.size)) {
        e.preventDefault();
        this.editDimension(dimension.id, [e.clientX, e.clientY], true);
        return;
      }
      if (this.tool === "dimension" && this.state) {
        e.preventDefault();
        const menu = this.menuAt([e.clientX, e.clientY]);
        for (const kind of dimensionChoices(this.state, this.selected)) {
          const button = document.createElement("button"); button.textContent = title(kind);
          button.onclick = () => { this.dimensionKind = kind; menu.remove(); this.display(); };
          menu.append(button);
        }
        return;
      }
    }, { signal });
    const updateShift = (pressed: boolean) => {
      if (this.shiftDown === pressed) return;
      this.shiftDown = pressed;
      if (this.tool === "line" && this.points.length === 1 && this.rawDrawingPoint) this.move(this.rawDrawingPoint);
    };
    document.addEventListener("keyup", e => { if (e.key === "Shift") updateShift(false); }, { signal });
    window.addEventListener("blur", () => updateShift(false), { signal });
    document.addEventListener("keydown", e => {
      if (e.key === "Shift") updateShift(true);
      if (e.defaultPrevented || e.target instanceof Element && e.target.closest("dialog, .sketch-popup, .sketch-dimension-input")) {
        return;
      }
      if ((e.key === "Delete" || e.key === "Backspace") && !e.ctrlKey && !e.metaKey && !e.altKey && !(e.target instanceof Element && e.target.closest("input, textarea, select, [contenteditable]:not([contenteditable='false']), [role='textbox']"))) {
        if (this.selected.size && !this.pending && !this.pickingSupport) {
          e.preventDefault();
          this.deleteSelected();
        }
        return;
      }
      if (this.tool === "rectangle" && this.points.length && e.target === canvas && !e.ctrlKey && !e.metaKey && !e.altKey && /^[0-9.(+-]$/.test(e.key)) {
        const field = this.input("width");
        e.preventDefault(); field.focus({preventScroll:true}); field.value = e.key;
        field.dispatchEvent(new Event("input", {bubbles:true}));
        return;
      }
      if (e.key === "Tab" && (!editing.has(this.tool) || ["offset", "rounding", "scale"].includes(this.tool))) {
        const fields = [...this.liveDimensions.querySelectorAll<HTMLTextAreaElement>("textarea"), ...this.panel.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>("#sketch-config input, #sketch-config textarea.formula-editor")].filter(f => f.type !== "checkbox" && f.type !== "file" && !!f.getClientRects().length);
        if (fields.length && (e.target === canvas || e.target === document.body || e.target instanceof Element && !!e.target.closest("#sketch-ribbon") || fields.includes(e.target as HTMLInputElement))) {
          e.preventDefault();
          const i = fields.indexOf(e.target as HTMLInputElement);
          const next = fields[(i + (e.shiftKey ? -1 : 1) + fields.length) % fields.length];
          next.focus();
          next.select();
        }
      }
      const geometryInput = (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement && e.target.classList.contains("formula-editor")) && (this.get("sketch-config").contains(e.target) || this.liveDimensions.contains(e.target));
      if (isPatternTool(this.tool) && (geometryInput || e.target instanceof HTMLTextAreaElement && e.target.id.startsWith("pattern-canvas-")) && e.key === "Enter") {
        e.preventDefault(); (e.target as HTMLTextAreaElement).blur(); canvas.focus({preventScroll:true}); return;
      }
      if(this.tool === "move" && geometryInput && e.key === "Enter"){
        e.preventDefault();(e.target as HTMLInputElement).blur();
        if(this.moveInput === "sketch-move-xy" && e.target === this.input("sketch-move-x")){this.input("sketch-move-y").focus();this.input("sketch-move-y").select();}
        else {this.moveInput=undefined;void this.handles();canvas.focus({preventScroll:true});}
        return;
      }
      const drawingOnCanvas = e.target === canvas && (!editing.has(this.tool) && this.points.length > 0 || ["offset", "rounding", "scale"].includes(this.tool) && this.geometry().length > 0);
      if (e.key === "Enter" && (geometryInput || drawingOnCanvas)) {
        e.preventDefault();
        if (this.tool === "line") {
          if (e.repeat || this.creating) return;
          if (geometryInput && this.dirty.has("width")) {
            this.creating = true;
            void this.run(() => this.create(true)).finally(() => { this.creating = false; if (this.active) this.hooks.changed(this.pending); });
          } else { this.choose("line"); void this.run(() => this.scene.discardPreview(), false, true); }
          return;
        }
        if (this.tool !== "text" && !e.repeat && !this.creating && (editing.has(this.tool) || this.points.length)) {
          this.creating = true;
          void this.run(() => this.action()).finally(() => {
            this.creating = false;
            if (this.active) this.hooks.changed(this.pending);
          });
        }
      }
    }, { signal });
    document.addEventListener("pointerdown", e => {
      const field = document.activeElement;
      if (e.button !== 0 || e.target !== canvas || !(field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement && field.classList.contains("formula-editor")) || !(field === this.popup || this.liveDimensions.contains(field) || this.get("sketch-config").contains(field)) || field.type === "checkbox") return;
      const pick = this.viewport.sketchPicks(e).find(p => p.kind === "dimension" && this.state?.dimensions.some(d => d.id === p.id) && p.id !== field.dataset.dimensionId && p.id !== this.filletDimension);
      if (!pick) return;
      // The live input takes focus automatically. A dimension extension can cross the snap target.
      if (this.snapGeometry && this.points.length && !editing.has(this.tool) && this.liveDimensions.contains(field)) {
        const point = this.viewport.point(e);
        const radius = this.viewport.pixelLength * pointSnapPixels;
        if (point && this.state?.entities.some(entity => entity.geometry.type === "point" && distance(entity.geometry.position, point) < radius)) return;
      }
      e.preventDefault(); e.stopImmediatePropagation(); this.formulaPointer = e.pointerId;
      field.setRangeText(`sketches[${this.sketch!.id}]dimension[${pick.id}]`, field.selectionStart ?? field.value.length, field.selectionEnd ?? field.value.length, "end");
      field.dispatchEvent(new Event("input", { bubbles: true })); field.focus({ preventScroll: true });
    }, { capture: true, signal });
    document.addEventListener("pointerup", e => {
      if (e.pointerId === this.formulaPointer) { this.formulaPointer = undefined; e.preventDefault(); e.stopImmediatePropagation(); }
    }, { capture: true, signal });
    document.addEventListener("pointerdown", e => {
      if (this.popup?.isConnected && !this.popup.contains(e.target as Node)) {
        this.popup.remove();
        if (this.popup instanceof HTMLTextAreaElement) this.updateDimensions();
      }
    }, { signal });
    canvas.addEventListener("pointerdown", e => {
      if (e.button === 0) canvas.focus({ preventScroll: true });
      if (e.button !== 0 || !["select", "offset"].includes(this.tool) || this.constraint || this.blocking || this.tool === "select" && this.pending) return;
      const pick = this.viewport.sketchPicks(e)[0];
      if (pick?.kind === "dimension" && this.state) {
        if (this.tool === "offset" && !this.shownOffsetAnnotations.some(a => a.id === pick.id && a.draft)) return;
        if (this.beginAnnotation(pick.id,e)) {
          e.preventDefault(); e.stopImmediatePropagation();
          canvas.setPointerCapture(e.pointerId);
          this.hooks.changed(this.pending);
        }
        return;
      }
      if (this.tool !== "select") return;
      if (pick?.kind === "text" && this.state) {
        const text = this.state.texts.find(t => t.id === pick.id), cursor = this.viewport.point(e);
        if (!text || !cursor) return;
        e.preventDefault(); e.stopImmediatePropagation();
        this.dragText = { id: text.id, cursor, origin: text.frame ? [...pointOf(this.state, text.frame.center.id)] : [...text.parameters.origin] };
        this.dragEntity = text.frame?.center ?? { sceneId: this.scene.id, sketchId: this.sketch!.id, id: text.id };
        this.dragStart = { client: [e.clientX, e.clientY] }; this.dragPosition = cursor; this.dragMoved = false;
        this.dragExcluded = new Set([...text.geometry.points, ...text.geometry.curves, ...Object.values(text.frame ?? {})].map(r => r.id));
        canvas.setPointerCapture(e.pointerId); this.hooks.changed(this.pending); return;
      }
      const entity = pick?.kind === "geometry" ? this.state?.entities.find(entity => entity.reference.id === pick.id) : undefined;
      const frameOwner = entity && this.state?.texts.find(t => Object.values(t.frame ?? {}).some(r => r.id === entity.reference.id));
      if (frameOwner && entity.reference.id !== frameOwner.frame!.center.id) return;
      if (!entity || entity.projected || this.patternIds.has(entity.reference.id) || this.state?.offsets.some(o => o.sides.flat().some(r => r.id === entity.reference.id)) || !["point", "line", "circle", "arc", "spline"].includes(entity.geometry.type)) {
        return;
      }
      const cursor = this.viewport.point(e);
      if (!cursor) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      this.dragEntity = entity.reference;
      this.dragStart = { client: [e.clientX, e.clientY], source: entity.geometry.type === "point" ? this.proxy : undefined };
      this.dragMoved = false;
      const geometry = entity.geometry;
      this.dragCircle = geometry.type === "circle" || geometry.type === "arc";
      this.dragLine = geometry.type === "line" ? { cursor, from: [...pointOf(this.state!, geometry.from)], to: [...pointOf(this.state!, geometry.to)] } : undefined;
      this.dragSpline = undefined;
      if (geometry.type === "spline") {
        const spline = this.state!.splines.find(s => s.curve.id === entity.reference.id);
        const ids = new Set([...geometry.points, ...spline?.fitPoints.flatMap(p => [p.incoming, p.outgoing].filter(r => !!r).map(r => r.id)) ?? []]);
        this.dragSpline = { cursor, points: [...ids].map(id => ({ point: this.state!.entities.find(e => e.reference.id === id)!.reference, position: [...pointOf(this.state!, id)] })) };
      }
      this.dragPosition = geometry.type === "point" ? geometry.position : cursor;
      this.dragExcluded = new Set(this.dragSpline ? this.dragSpline.points.map(p => p.point.id) : geometry.type === "line" ? [geometry.from, geometry.to] : geometry.type === "arc" ? [geometry.center, geometry.from, geometry.to] : geometry.type === "circle" ? [geometry.center] : [entity.reference.id]);
      if (frameOwner) for (const ref of [...Object.values(frameOwner.frame!), ...frameOwner.geometry.points, ...frameOwner.geometry.curves]) this.dragExcluded.add(ref.id);
      // Ignore the moving endpoints and their coincident partners, keeping other snap targets.
      let previousSize = 0;
      while (previousSize !== this.dragExcluded.size) {
        previousSize = this.dragExcluded.size;
        for (const constraint of this.state!.constraints) {
          const points = constraint.parameters.points ?? [];
          if (constraint.kind === "coincident" && points.some(p => this.dragExcluded.has(p.id))) {
            for (const point of points) this.dragExcluded.add(point.id);
          }
        }
      }
      canvas.setPointerCapture(e.pointerId);
      this.hooks.changed(this.pending);
    }, { capture: true, signal });
    canvas.addEventListener("pointermove", e => {
      const bounds = canvas.getBoundingClientRect();
      this.drawingPointer = [e.clientX - bounds.left, e.clientY - bounds.top];
      if (this.annotationDrag && e.buttons === 1) {
        e.stopImmediatePropagation(); this.moveAnnotation(e); return;
      }
      if (!this.dragEntity || e.buttons !== 1) {
        return;
      }
      e.stopImmediatePropagation();
      const point = this.viewport.point(e);
      if (point && this.dragStart && (this.dragMoved || distance(this.dragStart.client, [e.clientX, e.clientY]) > 0)) {
        this.dragMoved = true;
        this.queueDrag(point);
      }
    }, { capture: true, signal });
    canvas.addEventListener("pointerup", e => {
      if (this.annotationDrag && e.button === 0) {
        e.stopImmediatePropagation(); this.moveAnnotation(e); this.finishAnnotation(false,e.shiftKey);
        if (canvas.hasPointerCapture(e.pointerId)) canvas.releasePointerCapture(e.pointerId);
        return;
      }
      if (!this.dragEntity || e.button !== 0) {
        return;
      }
      e.stopImmediatePropagation();
      const ref = this.dragEntity;
      let join: SketchEntityRef | undefined;
      if (this.dragMoved) {
        const point = this.viewport.point(e);
        if (point) {
          if (this.snapGeometry && this.splineEndpoint(ref.id)) join = this.state?.entities.find(entity => entity.geometry.type === "point" && entity.reference.id !== ref.id && this.splineEndpoint(entity.reference.id) && distance(entity.geometry.position, point) < this.viewport.pixelLength * 8)?.reference;
          if (join) this.dragQueued = undefined;
          else this.queueDrag(point);
        }
      } else {
        this.pick({ kind: this.dragText ? "text" : "geometry", id: this.dragText?.id ?? ref.id }, e.shiftKey);
      }
      this.dragEntity = undefined;
      this.dragStart = undefined;
      this.dragText = undefined;
      this.dragLine = undefined;
      this.dragSpline = undefined;
      this.dragGestureEnding = true;
      if (join) {
        const to = join;
        void this.run(async () => {
          if (!this.dragGestureOpen) {
            await this.sketch!.gesture.begin();
            this.dragGestureOpen = true;
          }
          await this.sketch!.splines.join({ from: ref, to });
          if (this.selected.delete(ref.id)) this.selected.add(to.id);
        });
      }
      this.hooks.changed(this.pending);
      this.flushUpdates();
      if (canvas.hasPointerCapture(e.pointerId)) {
        canvas.releasePointerCapture(e.pointerId);
      }
    }, { capture: true, signal });
    const clearDrag = () => {
      if (this.annotationDrag) this.finishAnnotation(true);
      // A normal release has already cleared dragEntity and must retain its queued target.
      if (this.dragEntity) { this.dragQueued = undefined; this.dragGestureEnding = false; }
      this.dragEntity = undefined;
      this.dragText = undefined;
      this.dragLine = undefined;
      this.dragSpline = undefined;
      this.dragStart = undefined;
      this.hooks.changed(this.pending);
      this.flushUpdates();
    };
    canvas.addEventListener("pointercancel", clearDrag, { signal });
    canvas.addEventListener("lostpointercapture", clearDrag, { signal });
    if (this.state) {
      this.viewport.sketching(true);
      this.display();
      this.handles();
      if (this.dirty.size || this.points.length) {
        this.schedulePreview();
      }
    }
    this.updateCursor();
    this.flushUpdates();
  }
  async prepareFinish() {
    if (this.editingText !== undefined) throw new Error("Finish or cancel the text edit before finishing the sketch.");
    if (this.points.length) throw new Error("Complete or cancel the current geometry before finishing the sketch.");
    if (this.dragEntity || this.annotationDrag || this.dragQueued || this.dragGestureOpen || this.dragGestureEnding !== undefined) throw new Error("Finish the current drag before finishing the sketch.");
    this.version++;
    this.interaction++;
    this.previewQueued = false;
    await this.queue;
    if (!this.sketch) {
      throw new Error("Choose a sketch plane first.");
    }
    if (["move", "scale", "offset", "rounding"].includes(this.tool) && this.dirty.size) {
      await this.action();
    }
    return this.sketch;
  }
  async finish() {
    const sketch = await this.prepareFinish();
    await sketch.complete();
    return sketch.id;
  }
  async cancel() {
    this.dragEntity = undefined;
    this.dragStart = undefined;
    this.dragLine = undefined;
    this.dragSpline = undefined;
    this.dragQueued = undefined;
    this.version++;
    this.interaction++;
    this.previewQueued = false;
    await this.queue;
    if (this.sketch) {
      if (this.dragGestureOpen) {
        await this.sketch.gesture.cancel();
        this.dragGestureOpen = false;
      }
      await this.sketch.cancel();
    }
  }
  close() {
    this.suspend();
    this.textControls.dispose();
    this.viewport.sketching(false);
    this.viewport.restoreView(this.previousView);
    this.hooks.visibility(false);
  }
}
