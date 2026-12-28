import type { BodyProxy, RegionSurface, MeshRegions, MeshGenerateRegions, MeshRegionData, Scene, SketchProxy, Transport } from "@pamatcad/sdk";
import { FormulaInput, unitScale } from "../formula-input";
import { GeometrySelector } from "../geometry-selector";
import type { SelectionItem } from "../selection";
import type { ToolInput } from "../tool-window";
import type { RegionDisplay } from "../viewport";

const regionTools = {
  meshGenerateRegions: { method: "mesh.generateRegions", action: "generate" },
  meshRegenerateRegions: { method: "mesh.regenerateRegions", action: "regenerate" },
  meshCombineRegions: { method: "mesh.combineRegions", action: "combine" },
  meshSplitRegion: { method: "mesh.splitRegion", action: "split" },
  meshCreateRegion: { method: "mesh.createRegion", action: "create" },
  meshReassignTriangles: { method: "mesh.reassignTriangles", action: "reassign" },
  meshAssignSurface: { method: "mesh.assignSurface", action: "assign" },
  meshRefitRegions: { method: "mesh.refitRegions", action: "refit" },
  meshRemoveRegions: { method: "mesh.removeRegions", action: "remove" },
} as const;

export type RegionKind = keyof typeof regionTools;
export const regionKinds = Object.keys(regionTools) as RegionKind[];
export function isRegionTool(kind?: string): kind is RegionKind {
  return !!kind && Object.hasOwn(regionTools, kind);
}

export function legacyRegionKind(input: MeshRegions): RegionKind {
  const action = input.action === "generate" && input.regions?.length ? "regenerate" : input.action;
  return regionKinds.find(kind => regionTools[kind].action === action)!;
}

type RegionInput = MeshGenerateRegions & { regions?: number[]; triangles?: number[]; surface?: RegionSurface };
type Callbacks = { changed(): void; status(text: string): void };

export class MeshRegionsTool {
  private selector: GeometrySelector;
  private source: GeometrySelector;
  private body?: BodyProxy;
  private angle: FormulaInput;
  private smoothness: FormulaInput;
  private tolerance: FormulaInput;
  private command?: RegionInput;
  private legacyAction?: MeshRegions["action"];
  private active = true;
  private version = 0;
  private task?: Promise<void>;
  private timer?: number;
  private get action() { return regionTools[this.kind].action; }
  private get needsRegion() { return this.action !== "generate" && this.action !== "create" && this.action !== "remove"; }
  private get singleRegion() { return ["split", "reassign", "assign"].includes(this.action); }
  private inspect: HTMLSelectElement;
  private regions = new Set<number>();
  private picking: "body" | "regions" | "paint" = "body";
  private inspected?: number;
  private result?: MeshRegionData;
  readonly triangles = new Set<number>();
  pending = false;
  editFeature?: string;

  private field(id: string) { return this.panel.querySelector<HTMLElement>("#region-" + id)!; }
  private input(id: string) { return this.panel.querySelector<HTMLInputElement>("#region-" + id)!; }
  private choice(id: string) { return this.panel.querySelector<HTMLSelectElement>("#region-" + id)!; }

  constructor(readonly kind: RegionKind, private panel: HTMLElement, private scene: Scene, private transport: Transport,
    private sketches: Map<string, SketchProxy>, private bodies: Map<string, BodyProxy>, private callbacks: Callbacks) {
    this.inspect = panel.querySelector("#region-inspect")!;
    if (this.singleRegion) {
      const source = this.field("source");
      source.querySelector("h3")!.textContent = this.action === "reassign" ? "Destination region" : "Input region";
      source.querySelector(".extrude-pick-label")!.textContent = "Select region…";
      source.querySelector("#pick-regions")!.setAttribute("aria-label", "Select region");
      source.querySelector("#clear-regions")!.setAttribute("aria-label", "Clear region");
    }
    this.selector = new GeometrySelector(panel, "mesh", () => { this.picking = "body"; this.display(); },
      () => this.choose(), () => this.body?.meshName);
    this.source = new GeometrySelector(panel, "regions", () => { this.picking = "regions"; this.display(); },
      () => { this.regions.clear(); this.triangles.clear(); this.picking = "regions"; this.change(); });
    const update = () => this.change(true);
    this.angle = new FormulaInput(panel.querySelector("#region-angle")!, "angle", scene, update);
    this.smoothness = new FormulaInput(panel.querySelector("#region-smoothness")!, "angle", scene, update, { optional: true });
    this.smoothness.input.placeholder = "Auto (" + Number((20 / unitScale[scene.units.angle]).toPrecision(5)) + " " + scene.units.angle + ")";
    this.tolerance = new FormulaInput(panel.querySelector("#region-tolerance")!, "length", scene, update);
    this.angle.load(30);
    this.tolerance.load(0.01);
    this.field("reset").onclick = () => { this.triangles.clear(); this.change(); };
    this.field("brush").onclick = () => { this.picking = "paint"; this.display(); };
    this.inspect.onchange = () => { this.inspected = Number(this.inspect.value); this.stats(); this.callbacks.changed(); };
    panel.querySelector(".simplify-fields")!.addEventListener("input", e => {
      if (e.target instanceof HTMLTextAreaElement || e.target === this.inspect || e.target === this.input("erase")) return;
      if (e.target === this.choice("view")) return this.callbacks.changed();
      this.change(e.target instanceof HTMLInputElement && e.target.type === "number");
    });
  }

  get displayMode() { return this.action === "remove" ? undefined : this.choice("view").value as RegionDisplay; }
  get bodyId() { return this.body?.body.id; }
  get regionPreview() {
    return this.command ? { id: this.command.body.id, data: this.result, pickResult: this.action === "generate" } : undefined;
  }
  get filter() {
    return this.picking === "body" ? "bodies" as const : this.picking === "paint" ? "paintTriangles" as const : "meshRegions" as const;
  }
  get selection(): SelectionItem[] {
    if (!this.body || this.picking === "paint") return [];
    const ids = this.inspected ? [this.inspected] : this.result ? [] : [...this.regions];
    return ids.map(region => ({kind:"body", id:this.body!.body.id, region}));
  }
  get profiles(): SelectionItem[] { return this.body ? [{kind:"body", id:this.body.body.id}] : []; }
  get ready() { return !!this.command && !this.pending; }

  async seed(items: SelectionItem[]) {
    const ids = new Set(items.flatMap(item => item.kind === "body" && this.bodies.get(item.id)?.meshName !== undefined ? [item.id] : []));
    const body = ids.size === 1 ? this.bodies.get([...ids][0]) : undefined;
    const regions = items.flatMap(item => item.kind === "body" && item.id === body?.body.id && item.region !== undefined ? [item.region] : []);
    this.choose(body, regions);
  }

  private choose(body?: BodyProxy, regions: number[] = []) {
    this.body = body;
    this.regions = new Set(!this.needsRegion || (this.singleRegion && regions.length !== 1) ? [] : regions);
    this.triangles.clear();
    this.picking = !body || this.action === "remove" ? "body" : this.action === "create" || this.painting && this.regions.size ? "paint" : "regions";
    this.change();
  }

  async load(feature: ToolInput) {
    if (feature.operation.type !== this.kind && feature.operation.type !== "meshRegions") throw Error("Expected a region operation");
    if (feature.operation.type === "meshRegions") this.legacyAction = feature.operation.inputs.action;
    const input: RegionInput = feature.operation.inputs;
    this.editFeature = feature.id;
    if (this.action === "remove") return this.choose(this.bodies.get(input.body.id));
    this.body = this.bodies.get(input.body.id);
    this.regions = new Set(input.regions);
    for (const i of input.triangles ?? []) this.triangles.add(i);
    this.picking = this.triangles.size ? "paint" : "regions";
    this.choice("method").value = input.method ?? "geometric";
    this.choice("recognition").value = input.recognition ?? "conservative";
    this.input("curved").checked = input.detectCurvedSurfaces ?? false;
    this.panel.querySelector<HTMLDetailsElement>("#region-curves")!.open = this.input("curved").checked;
    this.smoothness.load(input.smoothnessAngleDegrees ?? "");
    this.input("curvature").value = String(input.curvatureTolerancePercent ?? "");
    this.input("merge").value = String(input.mergeSensitivity ?? "");
    this.choice("surface").value = input.surface ?? "plane";
    this.input("min").value = String(input.minTriangles ?? 2);
    this.angle.load(input.angleDegrees ?? 30);
    this.panel.querySelector<HTMLDetailsElement>("#region-advanced")!.open =
      input.toleranceMm !== undefined || (input.minTriangles ?? 2) !== 2;
    this.input("auto").checked = input.toleranceMm === undefined;
    this.tolerance.load(input.toleranceMm ?? 0.01);
    this.change();
  }

  async select(item?: SelectionItem) {
    if (!this.active || item?.kind !== "body") return;
    const body = this.bodies.get(item.id);
    if (body?.meshName === undefined) return;
    if (this.picking === "body" || body !== this.body) return this.choose(body);
    if (item.region === undefined) return;
    if (this.action === "generate") {
      this.inspected = item.region;
      this.inspect.value = String(item.region);
      this.stats();
      return this.callbacks.changed();
    }
    if (this.singleRegion) {
      this.regions.clear();
      this.triangles.clear();
    }
    if (this.regions.has(item.region)) this.regions.delete(item.region);
    else this.regions.add(item.region);
    if (this.painting) this.picking = "paint";
    this.change();
  }

  private get painting() { return ["create","split","reassign"].includes(this.action); }
  paint(i: number) {
    const erase = this.input("erase").checked;
    if (!this.active || this.picking !== "paint" || this.triangles.has(i) !== erase) return;
    if (this.action === "split" && !this.regions.has(this.body?.regions?.triangleRegions[i] ?? -1)) return;
    if (erase) this.triangles.delete(i);
    else this.triangles.add(i);
    this.change(true);
  }

  private display() {
    const action = this.action;
    const generate = action === "generate" || action === "regenerate";
    const angular = this.choice("method").value === "angular";
    const needsRegion = this.needsRegion;
    this.selector.update(this.profiles, this.picking === "body", this.sketches, this.bodies);
    this.source.show([...this.regions].map(id=>"Region "+id),this.picking === "regions");
    this.field("source").hidden = !needsRegion;
    this.inspect.parentElement!.hidden = !this.result;
    this.field("paint").hidden = !this.painting;
    this.panel.querySelector<HTMLButtonElement>("#region-brush")!.disabled = !this.body || needsRegion && !this.regions.size;
    this.field("brush").setAttribute("aria-pressed", String(this.picking === "paint"));
    this.field("reset").textContent = "Clear paint (" + this.triangles.size + ")";
    this.panel.querySelector<HTMLButtonElement>("#region-reset")!.disabled = !this.triangles.size;
    this.choice("surface").parentElement!.hidden = action !== "assign";
    this.choice("method").parentElement!.hidden = this.input("min").parentElement!.hidden = !generate;
    this.choice("recognition").parentElement!.hidden = !generate || angular;
    this.field("curves").hidden = !generate || angular;
    this.field("advanced").hidden = action === "remove";
    this.choice("view").parentElement!.hidden = action === "remove";
    this.field("summary").parentElement!.hidden = action === "remove";
    this.field("curve-fields").hidden = !this.input("curved").checked;
    this.angle.input.parentElement!.hidden = !generate || !angular;
    this.tolerance.input.parentElement!.hidden = this.input("auto").checked;
    const count = this.body?.regions?.items.length ?? 0;
    this.panel.querySelector("#selection-hint")!.textContent = !this.body ? "Select a mesh body." :
      action === "remove" ? (count ? `${count.toLocaleString()} ${count === 1 ? "region" : "regions"} will be removed. Mesh geometry stays unchanged.` : "This mesh has no regions.") :
      needsRegion && !this.body.regions ? "Generate and apply regions first." :
      this.picking === "paint" ? "Drag over triangles to paint or erase." :
      action === "combine" ? "Select adjacent regions to combine." :
      action === "assign" ? "Select one region and choose its surface type." :
      action === "split" ? "Select a region, then paint part of it." :
      action === "reassign" ? "Select the destination region, then paint." :
      needsRegion ? "Click the input regions in the viewport." : "Click a region to inspect the result.";
    this.callbacks.changed();
  }

  private stats() {
    if (this.action === "remove") return;
    const data = this.result ?? this.body?.regions;
    const regions = data?.items ?? [];
    const summary = this.field("summary");
    const area = regions.reduce((s,g)=>s+g.areaMm2,0);
    const known = regions.reduce((s,g)=>s+(g.surface==="unknown" || g.surface==="smooth"?0:g.areaMm2),0);
    summary.textContent = regions.length ? regions.length + (regions.length === 1 ? " region, " : " regions, ") + (100*known/(area||1)).toFixed(1) + "% recognized" : "Regions";
    const table = this.field("stats");
    table.replaceChildren();
    const g = regions.find(g=>g.id === Number(this.inspect.value));
    if (!g) return;
    const row = (key:string,value:string) => {
      const tr = document.createElement("tr");
      tr.append(document.createElement("th"),document.createElement("td"));
      tr.cells[0].textContent=key;
      tr.cells[1].textContent=value;
      table.append(tr);
    };
    const length = (v:number) => Number((v/unitScale[this.scene.units.length]).toPrecision(6))+" "+this.scene.units.length;
    const angle = (v:number) => Number((v/unitScale[this.scene.units.angle]).toPrecision(6))+" "+this.scene.units.angle;
    row("Source",g.origin);
    row("Triangles",g.count.toLocaleString());
    row("Area",Number((g.areaMm2/unitScale[this.scene.units.length]**2).toPrecision(6))+" "+this.scene.units.length+"²");
    if (g.radius !== null) row(g.surface === "cone" ? "Reference diameter" : g.surface === "torus" ? "Major diameter" : "Diameter",length(2*g.radius));
    if (g.minorRadius !== undefined) row("Minor radius",length(g.minorRadius));
    if (g.halfAngleDegrees !== null) row("Half-angle",angle(Math.abs(g.halfAngleDegrees)));
    if (g.axis) row(g.surface==="plane"?"Normal":"Axis",g.axis.map(n=>Number(n.toFixed(3))).join(", "));
    for (const c of g.circles) {
      const arc = c.sweepDegrees < 359.999;
      row(arc ? "Arc" : "Circle", "Ø" + length(2*c.radius) + (arc ? ", " + angle(c.sweepDegrees) : ""));
    }
    if (g.maxErrorMm !== null) row("Max. error",length(g.maxErrorMm));
    if (g.rmsErrorMm !== null) row("RMS error",length(g.rmsErrorMm));
    if (g.surface !== "smooth") row("Confidence",Math.round(g.confidence*100)+"%");
    if (this.inspected) this.inspect.parentElement!.parentElement!.scrollIntoView({block:"nearest"});
  }

  private change(debounce = false) {
    this.version++;
    this.command = this.result = this.inspected = undefined;
    this.field("error").hidden = true;
    this.inspect.replaceChildren();
    this.inspect.parentElement!.hidden = true;
    this.stats();
    clearTimeout(this.timer);
    this.display();
    if (!this.active || this.pending) return;
    if (debounce) this.timer = window.setTimeout(() => { this.task = this.preview(); }, 180);
    else this.task = this.preview();
  }

  private async preview() {
    const version = this.version;
    const current = () => this.active && version === this.version;
    this.pending = true;
    this.callbacks.changed();
    try {
      const action = this.action;
      if (!this.body || (action === "remove" && !this.body.regions?.items.length)
        || (this.needsRegion && this.regions.size < (action === "combine" ? 2 : 1))
        || (this.painting && !this.triangles.size)) {
        await this.scene.discardPreview();
        return;
      }
      const input: RegionInput = { body: this.body.body };
      if (this.regions.size) input.regions = [...this.regions];
      if (this.painting) input.triangles = [...this.triangles].sort((a,b)=>a-b);
      if (action === "assign") input.surface = this.choice("surface").value as RegionSurface;
      if (action === "generate" || action === "regenerate") {
        input.method = this.choice("method").value === "angular" ? "angular" : "geometric";
        input.minTriangles = this.input("min").valueAsNumber;
        if (!Number.isInteger(input.minTriangles) || input.minTriangles < 1) throw Error("Enter a positive whole number of triangles.");
        if (input.method === "angular") {
          const angle = await this.angle.evaluate();
          input.angleDegrees = this.angle.expression as RegionInput["angleDegrees"];
          if (!(angle >= 0 && angle <= 180)) {
            throw Error(this.scene.units.angle === "rad" ? "Enter an angle from 0 to π radians." : "Enter an angle from 0 to 180 degrees.");
          }
        } else {
          input.recognition = this.choice("recognition").value === "aggressive" ? "aggressive" : "conservative";
          if (this.input("curved").checked) {
            input.detectCurvedSurfaces = true;
            const angle = this.smoothness.input.value.trim() ? await this.smoothness.evaluate() : undefined;
            const curvature = this.input("curvature");
            const merge = this.input("merge");
            if (angle !== undefined && !(angle >= 0 && angle <= 90)) {
              throw Error(this.scene.units.angle === "rad" ? "Use a smoothness angle from 0 to π/2 radians." : "Use a smoothness angle from 0 to 90 degrees.");
            }
            if (!curvature.validity.valid) throw Error("Use a curvature tolerance from 0 to 100%.");
            if (!merge.validity.valid) throw Error("Use a merge sensitivity from 0 to 100.");
            if (angle !== undefined) input.smoothnessAngleDegrees = this.smoothness.expression as RegionInput["smoothnessAngleDegrees"];
            if (curvature.value !== "") input.curvatureTolerancePercent = curvature.valueAsNumber;
            if (merge.value !== "") input.mergeSensitivity = merge.valueAsNumber;
          }
        }
      }
      if (action !== "remove" && !this.input("auto").checked) {
        if (!(await this.tolerance.evaluate() > 0)) throw Error("Enter a positive tolerance.");
        input.toleranceMm = this.tolerance.expression as RegionInput["toleranceMm"];
      }
      if (!current()) return;
      const preview = await this.transport.request(regionTools[this.kind].method,{...input, preview:true, editFeature:this.editFeature});
      if (!current()) return;
      if (!("revision" in preview)) throw Error("Missing region preview");
      const proxy = await this.scene.getProxyFor(input.body,{preview:true, revision:preview.revision});
      if (!current()) return;
      if (action === "remove") {
        if (proxy.regions) throw Error("The preview still contains regions");
        this.command = input;
        return;
      }
      if (!proxy.regions) throw Error("Missing regions");
      this.result = proxy.regions;
      this.inspect.parentElement!.hidden = false;
      this.command = input;
      const options = document.createDocumentFragment();
      for (const g of this.result.items) options.append(new Option("Region "+g.id+", "+g.surface,String(g.id)));
      this.inspect.replaceChildren(options);
      const selected = this.result.items.find(g=>this.regions.has(g.id));
      if (selected) this.inspect.value = String(selected.id);
      this.stats();
    } catch (error) {
      if (current()) {
        this.field("error").hidden = false;
        this.field("error").textContent = error instanceof Error ? error.message : String(error);
        await this.scene.discardPreview().catch(e=>this.callbacks.status(String(e)));
      }
    } finally {
      this.pending = false;
      this.callbacks.changed();
      if (this.active && version !== this.version) this.task = this.preview();
    }
  }

  get reviewInputs() {
    // A reviewed request must keep the original caller's input format.
    return this.legacyAction && this.command ? { ...this.command, action: this.legacyAction } : this.command;
  }
  async apply() {
    if (!this.ready || !this.command) throw Error("Wait for a valid Regions preview");
    return this.transport.request(regionTools[this.kind].method, { ...this.command, editFeature: this.editFeature });
  }
  async cancel() {
    this.close(false);
    await this.task;
    await this.scene.discardPreview();
  }
  suspend() { this.active = false; this.version++; clearTimeout(this.timer); }
  resume() { this.active = true; this.change(); }
  close(discard = true) {
    this.suspend();
    if (discard) void Promise.resolve(this.task).then(() => this.scene.discardPreview()).catch(error => this.callbacks.status(String(error)));
  }
}
