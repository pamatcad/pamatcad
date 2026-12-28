import { CoreError } from "@pamatcad/sdk";
import type { BodyProxy, FeaturePreview, ConstructionPlane, Formula, LengthUnit, MeshFitFlatSurface, CurvedSurfaceInputs, Scene, SketchSupport, Transport } from "@pamatcad/sdk";
import { FormulaInput, unitScale } from "../formula-input";
import { GeometrySelector } from "../geometry-selector";
import type { SelectionItem } from "../selection";
import type { ToolInput } from "../tool-window";
import type { Hit, Viewport } from "../viewport";
import { MeshFitCurvedSurfaceTool } from "./mesh-fit-curved-surface";
import { MeshSurfaceBoundary } from "./mesh-surface-boundary";

export type MeshFitKind = "meshFitFlatSurface" | "meshFitCurvedSurface";
export function isMeshFit(kind?: string): kind is MeshFitKind {
  return kind === "meshFitFlatSurface" || kind === "meshFitCurvedSurface";
}
type Fit = MeshFitFlatSurface | CurvedSurfaceInputs;
type Slot = "boundary" | "interior" | "parallel";
type Callbacks = {
  changed(live?: boolean): void;
  planeLabel(plane: ConstructionPlane): string;
  preview(bodies?: BodyProxy[]): void;
  status(text: string): void;
};

export class MeshFitSurfaceTool {
  private boundary: MeshSurfaceBoundary;
  readonly network?: MeshFitCurvedSurfaceTool;
  private slot: Slot = "boundary";
  private parallel?: SketchSupport;
  private selectors = new Map<Slot, GeometrySelector>();
  private offset: FormulaInput;
  private tolerance?: FormulaInput;
  private follow!: HTMLInputElement;
  private influence!: HTMLInputElement;
  private deviation: HTMLOutputElement;
  private hint: HTMLElement;
  private error: HTMLElement;
  private warning?: HTMLElement;
  private active = true;
  private version = 0;
  private task?: Promise<void>;
  private timer?: number;
  private guideRevision?: string;
  private checkedGuide?: {input: string; result: FeaturePreview};
  private dragging = false;
  private queuedMove = false;
  private command?: Fit;
  private hasPreview = false;
  pending = false;
  editFeature?: string;
  readonly profiles: SelectionItem[] = [];

  constructor(readonly kind: MeshFitKind, panel: HTMLElement, private scene: Scene, private transport: Transport,
    private viewport: Viewport, private callbacks: Callbacks, legacyFit: boolean, bodies: Map<string,BodyProxy>) {
    this.hint = panel.querySelector("#selection-hint")!;
    this.error = panel.querySelector("#fit-error")!;
    this.deviation = panel.querySelector("#fit-deviation")!;
    this.offset = new FormulaInput(panel.querySelector("#fit-offset")!, "length", scene, () => this.change());
    this.offset.load(0);
    if (kind === "meshFitCurvedSurface" && !legacyFit) {
      this.warning = panel.querySelector<HTMLElement>("#fit-warning")!;
      this.boundary = this.network = new MeshFitCurvedSurfaceTool(panel,viewport,dragging=>this.change(dragging),bodies);
      return;
    }
    this.boundary = new MeshSurfaceBoundary(viewport, kind === "meshFitCurvedSurface", dragging => this.change(dragging));
    this.follow = panel.querySelector("#fit-follow-tangency")!;
    this.influence = panel.querySelector("#fit-tangency-influence")!;
    this.follow.onchange = () => {
      this.influence.disabled = !this.follow.checked;
      this.change();
    };
    this.influence.oninput = () => this.change();
    const curved = kind === "meshFitCurvedSurface";
    panel.querySelector<HTMLElement>("#fit-parallel")!.hidden = curved;
    panel.querySelector<HTMLElement>("#fit-interior")!.hidden = !curved;
    for (const slot of ["boundary", curved ? "interior" : "parallel"] as const) {
      this.selectors.set(slot, new GeometrySelector(panel, slot, () => {
        this.slot = slot;
        this.update();
      }, () => {
        this.slot = slot;
        if (slot === "parallel") {
          this.parallel = undefined;
          this.slot = "boundary";
          this.change();
        } else this.boundary.clear(slot === "interior");
      }));
    }
    if (curved) {
      this.tolerance = new FormulaInput(panel.querySelector("#fit-tolerance")!, "length", scene, () => this.change());
      this.tolerance.load("0.01 mm", .01);
    }
  }

  get filter() {
    if (this.network?.pickingEdges) return "surfaceEdges" as const;
    return this.slot === "parallel" ? "support" as const : "meshSamples" as const;
  }
  get selection(): SelectionItem[] {
    if (!this.parallel) return [];
    return ["id" in this.parallel ? {kind:"plane",id:this.parallel.id} : {kind:"face",ref:this.parallel,revision:""}];
  }
  get ready() { return !!this.command && !this.pending && !this.boundary.editing && !this.network?.reviewing; }
  get reviewInputs() { return this.command; }
  get undoLabel() { return this.boundary.undoLabel; }
  undo() { this.boundary.undo(); }

  async seed() { this.boundary.resume(); }
  async load({id, operation}: ToolInput) {
    if (operation.type !== "meshFitFlatSurface" && operation.type !== "meshFitCurvedSurface")
      throw Error("Expected a fitted surface");
    this.editFeature = id;
    const input = operation.inputs;
    this.offset.load(input.offset ?? 0);
    if ("lines" in input) {
      this.network!.loadNetwork(input);
    } else if ("points" in input) {
      this.tolerance!.load(input.tolerance ?? "0.01 mm");
      this.follow.checked = input.followMeshTangency ?? true;
      this.influence.disabled = !this.follow.checked;
      this.influence.value = String(input.tangencyInfluence ?? 50);
      this.boundary.load(input.boundary, input.points, input.guides);
    } else {
      this.parallel = input.parallelTo;
      this.boundary.load(input.boundary, []);
    }
  }

  select(item?: SelectionItem) {
    if (this.slot !== "parallel") return;
    if (item?.kind === "face") this.parallel = item.ref;
    else if (item?.kind === "plane") this.parallel = {sceneId: this.scene.id, id: item.id};
    else return;
    this.slot = "boundary";
    this.change();
  }

  pick(hit: Hit) {
    if (this.slot === "parallel") this.select(hit.item);
    else this.boundary.pick(hit, this.slot === "interior");
  }

  private update() {
    if (this.network) { this.callbacks.changed(); return; }
    const n = this.boundary.boundary.length;
    const m = this.boundary.interior.length;
    for (const [slot, selector] of this.selectors) {
      if (slot === "parallel") {
        const ref = this.parallel;
        const plane = ref && "id" in ref && this.scene.construction.planes.find(p => p.reference.id === ref.id);
        selector.show(ref ? [plane ? this.callbacks.planeLabel(plane) : "Planar face"] : [], this.slot === slot);
      } else {
        const count = slot === "boundary" ? n : m;
        selector.show(count ? [count + (count === 1 ? " point" : " points")] : [], this.slot === slot);
      }
    }
    this.hint.textContent = this.slot === "parallel" ? "Pick a plane or planar face to set the orientation."
      : this.slot === "interior" ? "Pick points on the curved surface, including across gaps. Drag to move or click to remove."
      : n < 3 ? "Pick three points on the mesh to close the loop."
      : "Click the mesh to add a point or a segment to insert one. Drag to move, click to remove or double-click to switch between smooth and sharp.";
    this.callbacks.changed();
  }

  private execute(command: Fit, preview = false) {
    const execution = {preview, editFeature:this.editFeature};
    return "lines" in command || "points" in command
      ? this.transport.request("mesh.fitCurvedSurface", {...command, ...execution})
      : this.transport.request("mesh.fitFlatSurface", {...command, ...execution});
  }

  private change(dragging = false) {
    if (!this.active) return;
    // Keep at most one live move in flight. Coalesce subsequent moves,
    // but a release, edit or cancel always supersedes the moving draft.
    if (dragging && this.dragging && this.pending && this.guideRevision) {
      this.queuedMove = true;
      return;
    }
    this.queuedMove = false;
    this.dragging = dragging;
    this.version++;
    this.command = undefined;
    this.network?.previewStarted();
    this.error.textContent = "";
    if (this.warning) {
      this.warning.textContent = "";
      this.viewport.setFitDiagnostics();
    }
    this.deviation.value = "";
    clearTimeout(this.timer);
    this.timer = undefined;
    if (dragging && this.guideRevision) {
      if (!this.pending) this.task = this.preview();
      this.callbacks.changed(true);
    } else if (dragging) {
      this.timer = window.setTimeout(() => {
        this.timer = undefined;
        if (!this.pending) this.task = this.preview();
      }, 60);
      this.callbacks.changed(true);
    } else {
      if (!this.pending) this.task = this.preview();
      this.update();
    }
  }

  private clearGuidePanels() {
    this.checkedGuide = undefined;
    this.guideRevision = undefined;
    this.viewport.setGuidePanels();
  }

  private async preview(validate = false) {
    const version = this.version;
    const current = () => this.active && version === this.version;
    const boundary = this.boundary.boundary, points = this.boundary.interior;
    const incomplete = boundary.length < 3 || (this.network ? !this.network.previewEnabled : this.tolerance && !points.length);
    if (incomplete) {
      // Keep the last complete guide network while picking a new line.
      if (this.network?.drawingLine && this.guideRevision) return;
      if (this.network) this.clearGuidePanels();
      this.callbacks.preview();
      if (!this.hasPreview) return;
    }
    this.pending = true;
    try {
      if (incomplete) {
        await this.scene.discardPreview();
        this.hasPreview = false;
        return;
      }
      await Promise.all([this.offset.evaluate(), this.tolerance?.evaluate()]);
      if (!current()) return;
      const base = {sceneId: this.scene.id, boundary, offset: this.offset.expression as Formula<LengthUnit>};
      if (this.tolerance && this.follow.checked && (!this.influence.value || !this.influence.validity.valid))
        throw Error("Tangency influence must be between 0 and 100 percent");
      const command: Fit = this.network ? {...base, ...this.network.inputs()} : this.tolerance
        ? {...base, points, tolerance: this.tolerance.expression as Formula<LengthUnit>,
          guides: this.boundary.guides, followMeshTangency: this.follow.checked,
          tangencyInfluence: this.influence.validity.valid && this.influence.value ? this.influence.valueAsNumber : 50}
        : {...base, parallelTo: this.parallel};
      const incremental = "lines" in command && command.method === "curveNetwork";
      // Selecting a line and cancelling an unfinished line both call resume().
      // A matching validated revision remains applicable without another solve.
      const key = incremental ? JSON.stringify(command) : undefined;
      const checked = key && this.checkedGuide?.input === key ? this.checkedGuide.result : undefined;
      if (!checked) this.checkedGuide = undefined;
      const result = checked ?? await this.execute(incremental
        ? {...command,draft:{baseRevision:this.guideRevision,validate}} : command, true);
      this.hasPreview = true;
      if (!current()) return;
      if (!("revision" in result)) throw Error("Missing fitted surface preview");
      if (incremental) {
        const draft = result.fitDraft;
        if (!draft?.panels.length || (!checked && draft.validated !== validate)) throw Error("Missing guide panels");
        if (!this.guideRevision) this.callbacks.preview();
        if (!checked) {
          this.network?.showAdjustedSpans(draft.adjustedSpans);
          this.viewport.setGuidePanels(draft.panels);
        }
        this.guideRevision = result.revision;
        if (!draft.validated) {
          this.viewport.setFitDiagnostics(result.fitDiagnostics);
          if (!this.dragging) {
            this.deviation.value = "Checking surface…";
            this.timer = window.setTimeout(() => {
              this.timer = undefined;
              if (current()) this.task = this.preview(true);
            }, 350);
          }
          return;
        }
        this.viewport.setFitDiagnostics();
        if (!result.newSurfaces?.length) throw Error("Missing validated surface");
        this.checkedGuide = {input:key!,result};
      } else {
        if (!result.newSurfaces?.length) throw Error("Missing fitted surface preview");
        const proxy = await this.scene.getProxyFor(result.newSurfaces[0], {preview:true, revision:result.revision});
        if (!current()) return;
        if (this.network) this.clearGuidePanels();
        this.callbacks.preview([proxy]);
      }
      if (result.maxPointErrorMm !== undefined) {
        const unit = this.scene.units.length;
        const value = result.maxPointErrorMm < 1e-9 ? 0 : Number((result.maxPointErrorMm / unitScale[unit]).toPrecision(4));
        this.deviation.value = this.network
          ? "Max error " + (value > 0 && value < .0001 ? "<0.0001" : value) + " " + unit
          : "Maximum deviation " + value + " " + unit;
      }
      this.network?.previewFinished(true,result.fitDiagnostics);
      this.command = command;
      if (this.warning && result.fitDiagnostics?.tightBendTriangles.length) {
        this.warning.textContent = "Orange areas bend sharply. The sheet passed validation and can be applied.";
        this.viewport.setFitDiagnostics(result.fitDiagnostics);
      }
    } catch (error) {
      if (current()) {
        this.error.textContent = error instanceof Error ? error.message : String(error);
        this.deviation.value = "";
        if (this.network) this.clearGuidePanels();
        this.callbacks.preview();
        if (this.network) {
          const diagnostics=error instanceof CoreError?error.details?.fitDiagnostics:undefined;
          this.viewport.setFitDiagnostics(diagnostics);
          // Junction and support errors use the same point markers as collapses.
          this.network.previewFinished(false,diagnostics?.intersections.length || this.error.textContent.includes("collapses")
            ? diagnostics : undefined);
        }
        await this.scene.discardPreview().catch(e => this.callbacks.status(String(e)));
        this.hasPreview = false;
      }
    } finally {
      this.pending = false;
      if (this.active && this.timer === undefined && (version !== this.version || this.queuedMove)) {
        this.queuedMove = false;
        this.task = this.preview();
      }
      if (this.active) this.callbacks.changed();
    }
  }

  async apply() {
    if (!this.ready || !this.command) throw Error("Wait for a valid fitted surface");
    return this.execute(this.command);
  }
  suspend() {
    this.active = false;
    this.version++;
    clearTimeout(this.timer);
    if (this.network) {
      this.clearGuidePanels();
      this.viewport.setFitDiagnostics();
    }
    this.boundary.suspend();
  }
  resume() { this.active = true; this.boundary.resume(); }
  async cancel() {
    this.close(false);
    await this.task;
    await this.scene.discardPreview();
  }
  close(discard = true) {
    this.suspend();
    this.offset.invalidate();
    this.tolerance?.invalidate();
    if (discard) void Promise.resolve(this.task).then(() => this.scene.discardPreview()).catch(e=>this.callbacks.status(String(e)));
  }
}
