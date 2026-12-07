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
  type SolidPatternLayout,
  type TimelineEntry,
  type Transport,
} from "@pamatcad/sdk";
import { GeometrySelector, selectGeometry } from "../geometry-selector";
import { accepts, type SelectionFilter, type SelectionItem } from "../selection";
import { FormulaInput } from "../formula-input";
type Kind = SolidPatternLayout["type"];
type Callbacks = {
  changed(): void;
  preview(bodies?: BodyProxy[], removed?: string[]): void;
  status(message: string): void;
};
export const patternSources: ReadonlySet<string> = new Set(
  Object.values(commandCapabilities).flatMap((c) => (c.supportsPatterns ? [c.operation] : [])),
);
const labels = { rectangular: "Rectangular Pattern", circular: "Circular Pattern", line: "Line Pattern" };
export class SolidPatternTool {
  readonly eligible: Map<string, string>;
  private readonly fields = new Map<string, FormulaInput>();
  private picks = new Map<string, GeometrySelector>();
  private items: Record<string, SelectionItem[]> = { source: [], axis: [], second: [], path: [] };
  private featureIds: string[] = [];
  private savedAxes = new Map<string, RevolveAxis>();
  private savedPath?: ConstructionCurve[];
  private slot = "source";
  private version = 0;
  private active = true;
  private closed = false;
  private task?: Promise<void>;
  private command?: SolidPattern;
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
  ) {
    this.eligible = new Map(
      entries
        .filter((e) => patternSources.has(e.type))
        .map((e) => [e.id, names[e.id]?.name ?? `${e.type} · ${e.id}`]),
    );
    panel.querySelector("h2")!.textContent = labels[kind];
    this.choose("copy", "Copy", [
      ["bodies", "Bodies"],
      ["features", "Timeline features"],
    ]);
    this.pick("source", "Sources");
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
      if (id === "copy") this.slot = "source";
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
    this.fields.set(id, new FormulaInput(field, dimension, this.scene, () => this.change()));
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
          if (slot === "source") this.featureIds = [];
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
    return this.input("copy").value === "features";
  }
  get pickingFeatures() {
    return this.active && this.features && this.slot === "source";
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
  async seed(items: SelectionItem[]) {
    this.items.source = items.filter((i) => i.kind === "body");
    this.change();
  }
  async select(item?: SelectionItem, additive = false) {
    if (this.pickingFeatures || !item || !accepts(this.filter, item)) return;
    this.items[this.slot] = selectGeometry(
      this.selection,
      [item],
      additive,
      this.slot === "source" || this.slot === "path",
    );
    this.savedAxes.delete(this.slot);
    if (this.slot === "path") this.savedPath = undefined;
    if (this.filter === "axis") this.slot = "source";
    this.change();
  }
  private update() {
    for (const [id, picker] of this.picks) {
      if (id === "source" && this.features)
        picker.show(
          this.featureIds.map((f) => this.eligible.get(f) ?? f),
          id === this.slot,
          this.featureIds.length ? undefined : "Select timeline features…",
        );
      else picker.update(this.items[id], id === this.slot, this.sketches, this.bodies);
    }
    for (const row of this.panel.querySelectorAll<HTMLElement>("[data-field]")) {
      const id = row.dataset.field!;
      row.hidden =
        (id.startsWith("second") && !this.input("two").checked) ||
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
  private build(): SolidPattern {
    const source = this.features
      ? { kind: "features" as const, features: [...this.featureIds] }
      : {
          kind: "bodies" as const,
          bodies: this.items.source.flatMap((i) =>
            i.kind === "body" ? [{ sceneId: this.scene.id, id: i.id }] : [],
          ),
        };
    if (this.features ? !this.featureIds.length : !this.items.source.length)
      throw Error(this.features ? "Select timeline features." : "Select bodies.");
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
          if (i.kind === "sketchCurve") return { type: "sketch", curve: i.ref };
          throw Error("Select a path curve.");
        });
      if (!curves.length) throw Error("Select a path.");
      layout = {
        type: this.kind,
        mode,
        path: { curves, reverse: this.input("reverse").checked },
        count: this.expr("count"),
        distance: this.expr("distance"),
        orientation: this.input("orientation").value as "keep" | "tangent",
      };
    }
    return { sceneId: this.scene.id, source, layout };
  }
  async load(feature: Feature) {
    if (feature.operation.type !== "pattern") throw Error("Expected a pattern");
    this.editFeature = feature.id;
    const { source, layout } = feature.operation.parameters;
    this.input("copy").value = source.kind;
    if (source.kind === "features") this.featureIds = [...source.features];
    else this.items.source = source.bodies.map((b) => ({ kind: "body", id: b.id }));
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
          c.type === "edge" ? { kind: "edge", ref: c.edge } : { kind: "sketchCurve", ref: c.curve },
        );
        this.input("reverse").checked = !!layout.path.reverse;
        this.input("orientation").value = layout.orientation;
        this.fields.get("distance")!.load(layout.distance);
      }
    }
    this.change();
  }
  private change() {
    this.version++;
    this.command = undefined;
    this.update();
    if (!this.pending) this.task = this.preview();
    this.callbacks.changed();
  }
  private async preview() {
    if (!this.active || this.closed) return;
    const version = this.version;
    this.pending = true;
    const failure = this.panel.querySelector<HTMLElement>("#pattern-error")!;
    try {
      const command = this.build();
      const result = await this.transport.request("solid.pattern", {
        ...command,
        editFeature: this.editFeature,
        preview: true,
      });
      if (!("revision" in result)) throw Error("Expected a pattern preview.");
      const proxies = await Promise.all(
        [...result.newSolids, ...result.affectedSolids].map((b) =>
          this.scene.getProxyFor(b, { preview: true, revision: result.revision }),
        ),
      );
      if (this.version === version) {
        this.command = command;
        failure.textContent = "";
        this.callbacks.preview(
          proxies,
          result.removedSolids.map((b) => b.id),
        );
      }
    } catch (error) {
      if (this.version === version) {
        this.callbacks.preview();
        failure.textContent = error instanceof Error ? error.message : String(error);
        await this.scene.discardPreview();
      }
    } finally {
      this.pending = false;
      this.callbacks.changed();
      if (this.version !== version) this.task = this.preview();
    }
  }
  async apply() {
    if (!this.command || !this.ready) throw Error("Wait for a valid pattern preview.");
    return this.transport.request("solid.pattern", { ...this.command, editFeature: this.editFeature });
  }
  async cancel() {
    this.close(false);
    await this.task;
    await this.scene.discardPreview();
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
      void this.task?.then(() => this.scene.discardPreview()).catch((e) => this.callbacks.status(String(e)));
  }
}
