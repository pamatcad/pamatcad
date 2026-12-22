import type { ToolInput } from "../tool-window";
import type {
  BodyProxy,
  Coil,
  CoilSection,
  ConstructionPointInput,
  FaceRef,
  Formula,
  HelicalGuide,
  HelixDefinition,
  HelixExtent,
  HelixShape,
  PitchStation,
  ProfileRef,
  RevolveAxis,
  Scene,
  SketchProxy,
  Thread,
  ThreadFamily,
  ThreadSection,
  Transport,
} from "@pamatcad/sdk";
import { FormulaInput } from "../formula-input";
import { GeometrySelector } from "../geometry-selector";
import { accepts, changeSelection, type SelectionFilter, type SelectionItem } from "../selection";
import type { ToolHandle } from "../tool-handles";
import { Vector2, Vector3 } from "three";
import { edgeDimension, edgeField, edgeTrack, faceStation, sourceFace } from "./edge-handles";
import helixGuide from "../icons/handle-helix.svg?raw";

type Callbacks = {
  changed(live?: boolean): void;
  discardPreview(): Promise<void>;
  preview(bodies?: BodyProxy[], removed?: string[]): void;
  annotation(item?: ThreadSection["annotation"]): void;
  curve(points?: [number, number, number][]): void;
  status(message: string): void;
  handles(items?: ToolHandle[]): void;
};
type Request =
  { type: "helix"; definition: HelixDefinition } | { type: "coil"; input: Coil } | { type: "thread"; input: Thread };
const filters: Record<string, SelectionFilter> = {
  face: "offsetFace",
  axisRef: "axis",
  source: "circle",
  contour: "profiles",
  origin: "points",
  limit: "support",
  helix: "curves",
  profile: "profiles",
  targets: "solidBodies",
};

const catalogs = new WeakMap<Transport, Promise<ThreadFamily[]>>();

export class HelicalTool {
  private slot: string;
  private picks: Record<string, SelectionItem[]> = {};
  private selectors = new Map<string, GeometrySelector>();
  private fields = new Map<string, FormulaInput>();
  private canvasFields = new Map<string, ReturnType<typeof edgeField>>();
  private guide = document.createElement("div");
  private coilGuide?: HelicalGuide;
  private sectionKey = "";
  private catalog: ThreadFamily[] = [];
  private active = true;
  private version = 0;
  private running = false;
  private task?: Promise<void>;
  private valid?: Request;
  private stationKeys: string[] = [];
  private serial = 0;
  editFeature?: string;
  constructor(
    readonly kind: "helix" | "coil" | "thread",
    private panel: HTMLElement,
    private scene: Scene,
    private transport: Transport,
    private sketches: Map<string, SketchProxy>,
    private bodies: Map<string, BodyProxy>,
    private callbacks: Callbacks,
  ) {
    this.slot = kind === "thread" ? "face" : "axisRef";
    for (const input of panel.querySelectorAll<HTMLTextAreaElement>("textarea[data-dimension]"))
      this.fields.set(
        input.id.slice(2),
        new FormulaInput(input, input.dataset.dimension as "length" | "angle" | "scalar", scene, () => this.change(true)),
      );
    this.guide.className = "helix-guides";
    this.guide.innerHTML = helixGuide;
    const sectionFields = new Map([
      ["wire", "Wire Ø"], ["size", "Side"], ["width", "Width"], ["wireHeight", "Height"], ["topWidth", "Top width"],
    ]);
    const dimensions = new Map([["diameter", "Ø"], ["pitch", "Pitch"]]);
    if (kind === "thread") dimensions.set("length", "Length");
    else dimensions.set("height", "Height").set("endDiameter", "End Ø");
    if (kind === "coil") for (const [key, label] of sectionFields) dimensions.set(key, label);
    for (const [key, label] of dimensions) {
      const field = this.field(key);
      const entry = edgeField(kind + "-canvas-" + key, label, field, () => {});
      this.canvasFields.set(key, entry);
      if (kind === "thread" && key !== "length") {
        for (const input of [field.input, entry.input]) input.addEventListener("input", () => this.set("size", ""));
      }
      if (kind === "coil") field.input.addEventListener("focus", () => {
        this.sectionKey = sectionFields.has(key) ? key : "";
        if (this.coilGuide && this.ready) this.handles(undefined, this.coilGuide);
      });
    }
    for (const key in filters)
      if (panel.querySelector("#pick-" + key)) {
        this.picks[key] = [];
        this.selectors.set(
          key,
          new GeometrySelector(
            panel,
            key,
            () => {
              this.slot = key;
              this.update();
              callbacks.changed();
            },
            () => {
              this.picks[key] = [];
              this.slot = key;
              this.change();
            },
            (item) =>
              item.kind === "helix"
                ? scene.construction.helices.find((h) => h.reference.id === item.id)?.name
                : undefined,
          ),
        );
      }
    for (const item of panel.querySelectorAll<HTMLInputElement | HTMLSelectElement>("select,input"))
      item.onchange = () => {
        const k = item.id.slice(2);
        if (kind === "coil" && ["trajectory", "shape", "extent"].includes(k)) this.sectionKey = "";
        if (k === "section") {
          const section = this.value(k);
          this.sectionKey = section === "profile" ? "" : section === "circle" ? "wire" : section === "square" ? "size" : "width";
        }
        if (k === "shape")
          this.slot = this.value(k) === "round" ? "source" : this.value(k) === "profile" ? "contour" : "axisRef";
        if (k === "trajectory") this.slot = this.value(k) === "helix" ? "helix" : "axisRef";
        if (k === "section" && this.value(k) === "profile") this.slot = "profile";
        if (k === "axis") this.slot = "axisRef";
        if (k === "extent" && this.value(k) === "toPlane") this.slot = "limit";
        if (k === "family") this.sizes(true);
        if (k === "size" && this.kind === "thread") this.size();
        this.change();
      };
    if (kind !== "thread") {
      this.addStation({ turn: 0, pitch: 2 });
      this.addStation({ turn: 5, pitch: 4 });
      this.el("add").onclick = () => {
        this.addStation({ turn: this.stationKeys.length * 5, pitch: 4 });
        this.change();
      };
    }
  }
  private el(k: string) {
    return this.panel.querySelector<HTMLInputElement>("#h-" + k)!;
  }
  private value(k: string) {
    return this.el(k).value;
  }
  private checked(k: string) {
    return this.el(k).checked;
  }
  private set(k: string, value: string) {
    this.el(k).value = value;
  }
  private field(k: string) {
    return this.fields.get(k)!;
  }
  private f(k: string) {
    return this.field(k).expression as Formula<"mm">;
  }
  private angle(k: string) {
    return this.field(k).expression as Formula<"deg">;
  }
  private number(k: string) {
    return this.field(k).expression as Formula<"scalar">;
  }
  private show(k: string, yes: boolean) {
    this.panel.querySelector<HTMLElement>('[data-row="' + k + '"]')!.hidden = !yes;
  }
  private item(k: string) {
    return this.picks[k]?.[0];
  }
  private addStation(station: PitchStation) {
    const row = document.createElement("div"),
      id = "station" + this.serial++;
    this.stationKeys.push(id);
    this.el("stations").append(row);
    for (const key of ["turn", "pitch"] as const) {
      const label = document.createElement("label");
      label.className = "extrude-row formula-field";
      const text = document.createElement("span");
      text.textContent = key === "turn" ? "Turn" : "Pitch";
      const input = document.createElement("textarea");
      input.rows = 1;
      input.id = "h-" + id + key;
      label.append(text, input);
      row.append(label);
      const f = new FormulaInput(input, key === "turn" ? "scalar" : "length", this.scene, () => this.change(true));
      f.load(station[key]);
      this.fields.set(id + key, f);
    }
    const remove = document.createElement("button");
    remove.textContent = "Remove station";
    remove.type = "button";
    remove.onclick = () => {
      this.stationKeys = this.stationKeys.filter((k) => k !== id);
      for (const k of ["turn", "pitch"]) {
        this.field(id + k).invalidate();
        this.fields.delete(id + k);
      }
      row.remove();
      this.change();
    };
    row.append(remove);
  }
  get filter() {
    return filters[this.slot];
  }
  get selection() {
    return Object.values(this.picks).flat();
  }
  get profiles() {
    return this.selection;
  }
  get pending() {
    return this.running;
  }
  get ready() {
    return !!this.valid && !this.running;
  }
  private async init() {
    if (this.kind !== "thread") return;
    let catalog = catalogs.get(this.transport);
    if (!catalog) {
      catalog = this.transport.request("solid.thread.catalog", {}).catch(error => {
        catalogs.delete(this.transport);
        throw error;
      });
      catalogs.set(this.transport, catalog);
    }
    this.catalog = await catalog;
    this.el("family").replaceChildren(...this.catalog.map((f) => new Option(f.name, f.id)));
    this.sizes(false);
  }
  private sizes(suggest: boolean) {
    const f = this.catalog.find((f) => f.id === this.value("family"))!;
    const [label, notice] = f.source.split("\n\n", 2);
    this.el("source").textContent = label;
    const license = this.el("notice");
    license.hidden = !notice;
    license.querySelector("small")!.textContent = notice ? f.source.slice(label.length).trim() : "";
    this.el("size").replaceChildren(
      new Option("By dimensions", ""),
      ...f.sizes.map((s, i) => new Option(s.name, String(i))),
    );
    const diameter = this.field("diameter").value || 8;
    const i = f.sizes.reduce(
      (i, s, j) => (Math.abs(s.diameter - diameter) < Math.abs(f.sizes[i].diameter - diameter) ? j : i),
      0,
    );
    if (suggest && !f.sizes.length && ["ball", "gothic"].includes(f.id)) {
      const ball = (this.field("pitch").value || 1.25) * 0.6;
      this.field("ballDiameter").load(ball);
      this.field("grooveRadius").load(ball * 0.52);
      this.field("ballCenterDiameter").load(diameter);
    }
    if (f.sizes.length && suggest) {
      this.set("size", String(i));
      this.size();
    }
    if (!suggest) {
      const j = f.sizes.findIndex(
        (s) => Math.abs(s.diameter - diameter) < 1e-6 && Math.abs(s.pitch - (this.field("pitch").value || 1.25)) < 1e-6,
      );
      if (j >= 0) this.set("size", String(j));
    }
  }
  private size() {
    const n = this.value("size");
    if (!n) return;
    const s = this.catalog.find((f) => f.id === this.value("family"))!.sizes[Number(n)];
    this.field("diameter").load(s.diameter);
    this.field("pitch").load(s.pitch);
  }
  private suggest(face: FaceRef) {
    const body = this.bodies.get(face.bodyId);
    const surface = body?.faces.find((f) =>
      "faceKey" in face
        ? f.faceKeys.includes(face.faceKey)
        : "faceId" in face && "faceId" in f.face && f.face.faceId === face.faceId,
    );
    if (!body || !surface) return;
    const rim = body.edges.find((e) => e.closed && surface.edgeIds.includes(e.edge.edgeId) && e.pointCount > 5);
    if (!rim) return;
    const p = (i: number) => body.edgePoints.subarray(3 * (rim.firstPoint + i), 3 * (rim.firstPoint + i + 1));
    const a = p(0),
      b = p(Math.floor(rim.pointCount / 2));
    const diameter = Math.hypot(...a.map((x, i) => x - b[i]));
    if (diameter > 0) {
      this.field("diameter").load(Number(diameter.toFixed(3)));
      this.sizes(true);
    }
  }
  async seed(items: SelectionItem[]) {
    await this.init();
    for (const item of items) await this.select(item, false, true);
    this.change();
  }
  async select(item?: SelectionItem, additive = false, seed = false) {
    if (!item || !this.active) return;
    if (item.kind === "helix" && this.kind === "coil") {
      this.slot = "helix";
      this.set("trajectory", "helix");
    }
    if (seed && this.kind !== "thread" && item.kind === "face") {
      this.set("shape", "round");
      this.slot = "source";
    }
    if (seed && this.kind !== "thread" && item.kind === "region") {
      this.set("shape", "profile");
      this.slot = "contour";
    }
    if (!accepts(this.filter, item) || (this.slot === "helix" && item.kind !== "helix")) return;
    if (item.kind === "sketch") {
      const r = this.sketches.get(item.id)?.regions?.[0];
      if (!r) return;
      item = { kind: "region", ref: r.region };
    }
    if (this.slot === "axisRef") this.set("axis", "selected");
    this.picks[this.slot] = changeSelection(this.picks[this.slot], item, this.slot === "targets" && additive);
    if (this.kind === "thread" && item.kind === "face") this.suggest(item.ref);
    if (!seed) this.change();
  }
  private face(ref: FaceRef): SelectionItem {
    return { kind: "face", ref, revision: this.bodies.get(ref.bodyId)?.revision ?? "" };
  }
  private profile(ref: ProfileRef): SelectionItem {
    return "sketchId" in ref ? { kind: "region", ref } : this.face(ref);
  }
  private restore(values: object) {
    for (const [key, value] of Object.entries(values)) {
      if (this.fields.has(key)) this.field(key).load(value);
      else if (this.el(key) && typeof value === "string") this.set(key, value);
      else if (this.el(key) && typeof value === "boolean") this.el(key).checked = value;
    }
  }
  private loadPath(d: HelixDefinition) {
    this.restore(d);
    const s = d.shape,
      e = d.extent;
    this.set("shape", s.type);
    this.set("extent", e.type);
    if (d.endScale !== undefined) this.field("pathScale").load(d.endScale);
    if ("axis" in s) {
      const a = s.axis;
      this.set("axis", a.type === "global" ? a.axis : "selected");
      if (a.type !== "global")
        this.picks.axisRef = [
          a.type === "edge"
            ? { kind: "edge", ref: a.edge }
            : a.type === "construction"
              ? { kind: "axis", ref: a.axis }
              : { kind: "sketchCurve", ref: a.line },
        ];
    }
    if (s.type === "conical") this.set("cone", s.taper !== undefined ? "taper" : "endDiameter");
    if (s.type === "round") {
      this.el("override").checked = s.diameter !== undefined;
      const c = s.source;
      if (c.type !== "curve") this.picks.source = [this.face(c.face)];
      else if (c.curve.type !== "helix")
        this.picks.source = [
          c.curve.type === "edge" ? { kind: "edge", ref: c.curve.edge } : { kind: "sketchCurve", ref: c.curve.curve },
        ];
    }
    if (s.type === "profile") this.picks.contour = [this.profile(s.profile)];
    if (e.type === "toPlane")
      this.picks.limit = ["bodyId" in e.plane ? this.face(e.plane) : { kind: "plane", id: e.plane.id }];
    if (e.type === "variable") {
      this.el("stations").replaceChildren();
      for (const k of this.stationKeys) {
        this.fields.delete(k + "turn");
        this.fields.delete(k + "pitch");
      }
      this.stationKeys = [];
      for (const station of e.stations) this.addStation(station);
    }
    const p = d.startPoint;
    if (p)
      this.picks.origin = [
        p.type === "vertex"
          ? { kind: "vertex", ref: p.vertex }
          : p.type === "construction"
            ? { kind: "point", ref: p.point }
            : { kind: "sketchPoint", ref: p.point },
      ];
    this.restore(s);
    this.restore(e);
  }
  async load(feature: ToolInput) {
    this.editFeature = feature.id;
    await this.init();
    const op = feature.operation;
    if (op.type === "helix") this.loadPath(op.inputs.definition);
    if (op.type === "coil") {
      const c = op.inputs,
        s = c.section;
      if (c.trajectory.type === "inline") this.loadPath(c.trajectory.definition);
      else {
        this.set("trajectory", "helix");
        this.picks.helix = [{ kind: "helix", id: c.trajectory.helix.id }];
      }
      this.restore(c);
      this.set("section", s.type);
      if (s.type === "profile") this.picks.profile = [this.profile(s.profile)];
      else if (s.type === "circle") this.field("wire").load(s.diameter);
      else if (s.type === "square") this.field("size").load(s.size);
      else {
        this.field("wireHeight").load(s.height);
        this.field("width").load(s.width);
        if (s.type === "trapezoid") this.field("topWidth").load(s.topWidth);
      }
      this.picks.targets = c.targets?.map((b) => ({ kind: "body", id: b.id })) ?? [];
    }
    if (op.type === "thread") {
      const t = op.inputs;
      this.picks.face = [this.face(t.face)];
      this.restore(t);
      this.sizes(false);
      this.el("partial").checked = t.length !== undefined;
      this.el("separate").checked =
        t.leftCrestRadius !== undefined ||
        t.rightCrestRadius !== undefined ||
        t.leftRootRadius !== undefined ||
        t.rightRootRadius !== undefined;
      this.el("rounding").checked =
        this.checked("separate") || t.rootRadius !== undefined || t.crestRadius !== undefined;
    }
    this.change();
  }
  private update() {
    if (this.kind === "thread") {
      const family = this.value("family"),
        ball = ["ball", "gothic"].includes(family);
      for (const k of ["ballDiameter", "ballCenterDiameter", "grooveRadius"]) this.show(k, ball);
      this.show("contactAngle", family === "gothic");
      this.show("length", this.checked("partial"));
      for (const k of ["leftOffset", "rightOffset", "rootOffset", "crestOffset", "minimumCrest"]) this.show(k, !ball);
      this.el("rounding").closest("details")!.hidden = ball;
      const round = this.checked("rounding") && !ball,
        each = this.checked("separate");
      this.show("separate", round);
      for (const k of ["rootRadius", "crestRadius"]) this.show(k, round && !each);
      for (const k of ["leftCrestRadius", "rightCrestRadius", "leftRootRadius", "rightRootRadius"])
        this.show(k, round && each);
      for (const key of ["start", "finish"]) {
        const mode = this.value(key + "End");
        this.show(key + "Depth", mode !== "straight" && mode !== "auto");
        this.show(key + "ChamferAngle", mode === "chamfer");
      }
    } else {
      const shape = this.value("shape"),
        axis = shape === "circular" || shape === "conical",
        extent = this.value("extent");
      this.show("axis", axis);
      this.show("axisRef", axis && this.value("axis") === "selected");
      this.show("diameter", axis || (shape === "round" && this.checked("override")));
      this.show("override", shape === "round");
      this.show("contour", shape === "profile");
      this.show("source", shape === "round");
      this.show("pathScale", shape === "profile");
      this.show("cone", shape === "conical");
      for (const k of ["endDiameter", "taper"]) this.show(k, shape === "conical" && this.value("cone") === k);
      this.show("pitch", extent !== "heightTurns" && extent !== "variable");
      this.show("height", ["pitchHeight", "heightTurns"].includes(extent));
      this.show("turns", ["pitchTurns", "heightTurns"].includes(extent));
      this.show("stations", extent === "variable");
      this.show("limit", extent === "toPlane");
      if (this.kind === "coil") {
        const inline = this.value("trajectory") === "inline",
          s = this.value("section");
        this.el("inline").hidden = !inline;
        this.show("helix", !inline);
        this.show("profile", s === "profile");
        this.show("wire", s === "circle");
        this.show("size", s === "square");
        this.show("topWidth", s === "trapezoid");
        for (const k of ["width", "wireHeight"]) this.show(k, ["rectangle", "triangle", "trapezoid"].includes(s));
        this.show("targets", this.value("mode") !== "newBody");
      }
    }
    for (const [key, selector] of this.selectors)
      selector.update(this.picks[key], key === this.slot, this.sketches, this.bodies);
  }
  private region(k: string): ProfileRef {
    const p = this.item(k);
    if (p?.kind === "face" || p?.kind === "region") return p.ref;
    throw Error("Select a closed profile.");
  }
  private path(): HelixDefinition {
    let shape: HelixShape, extent: HelixExtent;
    const s = this.value("shape"),
      e = this.value("extent"),
      a = this.item("axisRef"),
      c = this.item("source"),
      limit = this.item("limit");
    if (s === "round") {
      if (!c || !["face", "edge", "sketchCurve"].includes(c.kind)) throw Error("Select a circle or cylinder.");
      if (c.kind !== "face" && c.kind !== "edge" && c.kind !== "sketchCurve") throw Error("Choose a round reference.");
      shape = {
        type: "round",
        source:
          c.kind === "face"
            ? { type: "face", face: c.ref }
            : {
                type: "curve",
                curve: c.kind === "edge" ? { type: "edge", edge: c.ref } : { type: "sketch", curve: c.ref },
              },
        diameter: this.checked("override") ? this.f("diameter") : undefined,
      };
    } else if (s === "profile") shape = { type: "profile", profile: this.region("contour") };
    else {
      const axis: RevolveAxis | undefined =
        this.value("axis") !== "selected"
          ? { type: "global", axis: this.value("axis") as "x" | "y" | "z" }
          : a?.kind === "axis"
            ? { type: "construction", axis: a.ref }
            : a?.kind === "sketchCurve"
              ? { type: "sketchLine", line: a.ref }
              : a?.kind === "edge"
                ? { type: "edge", edge: a.ref }
                : undefined;
      if (!axis) throw Error("Select an axis.");
      shape =
        s === "conical"
          ? {
              type: "conical",
              axis,
              diameter: this.f("diameter"),
              ...(this.value("cone") === "taper"
                ? { taper: this.angle("taper") }
                : { endDiameter: this.f("endDiameter") }),
            }
          : { type: "circular", axis, diameter: this.f("diameter") };
    }
    if (e === "variable")
      extent = {
        type: e,
        stations: this.stationKeys.map((k) => ({ turn: this.number(k + "turn"), pitch: this.f(k + "pitch") })),
      };
    else if (e === "toPlane") {
      if (limit?.kind !== "face" && limit?.kind !== "plane") throw Error("Select an end plane.");
      extent = {
        type: e,
        pitch: this.f("pitch"),
        plane: limit.kind === "face" ? limit.ref : { sceneId: this.scene.id, id: limit.id },
      };
    } else if (e === "pitchTurns") extent = { type: e, pitch: this.f("pitch"), turns: this.number("turns") };
    else if (e === "heightTurns") extent = { type: e, height: this.f("height"), turns: this.number("turns") };
    else extent = { type: "pitchHeight", height: this.f("height"), pitch: this.f("pitch") };
    const p = this.item("origin");
    const startPoint: ConstructionPointInput | undefined =
      p?.kind === "vertex"
        ? { type: "vertex", vertex: p.ref }
        : p?.kind === "point"
          ? { type: "construction", point: p.ref }
          : p?.kind === "sketchPoint"
            ? { type: "sketch", point: p.ref }
            : undefined;
    return {
      shape,
      extent,
      startPoint,
      handedness: this.value("handedness") as "left" | "right",
      reverse: this.checked("reverse"),
      startAngle: this.angle("startAngle"),
      startOffset: this.f("startOffset"),
      endScale: s === "profile" ? this.number("pathScale") : undefined,
    };
  }
  private request(): Request {
    if (this.kind === "helix") return { type: "helix", definition: this.path() };
    if (this.kind === "thread") {
      const face = this.item("face");
      if (face?.kind !== "face") throw Error("Select a cylindrical or conical face.");
      const t: Thread = {
        face: face.ref,
        family: this.value("family"),
        diameter: this.f("diameter"),
        pitch: this.f("pitch"),
        cosmetic: this.checked("cosmetic"),
        reverse: this.checked("reverse"),
      };
      for (const k of ["handedness", "fit", "startEnd", "finishEnd"]) Object.assign(t, { [k]: this.value(k) });
      for (const [key, f] of this.fields) if (!f.input.closest("[hidden]")) Object.assign(t, { [key]: f.expression });
      return { type: "thread", input: t };
    }
    const h = this.item("helix"),
      s = this.value("section");
    if (this.value("trajectory") === "helix" && h?.kind !== "helix") throw Error("Select a helix.");
    const section: CoilSection =
      s === "profile"
        ? { type: s, profile: this.region("profile") }
        : s === "circle"
          ? { type: s, diameter: this.f("wire") }
          : s === "square"
            ? { type: s, size: this.f("size") }
            : s === "trapezoid"
              ? { type: s, width: this.f("width"), height: this.f("wireHeight"), topWidth: this.f("topWidth") }
              : { type: s as "triangle" | "rectangle", width: this.f("width"), height: this.f("wireHeight") };
    const mode = this.value("mode") as Coil["mode"];
    return {
      type: "coil",
      input: {
        sceneId: this.scene.id,
        section,
        mode,
        trajectory:
          this.value("trajectory") === "helix" && h?.kind === "helix"
            ? { type: "helix", helix: { sceneId: this.scene.id, id: h.id } }
            : { type: "inline", definition: this.path() },
        orientation: this.value("orientation") as Coil["orientation"],
        placement: this.value("placement") as Coil["placement"],
        rotation: this.angle("rotation"),
        endScale: this.number("endScale"),
        targets:
          mode !== "newBody" && this.picks.targets.length
            ? this.picks.targets.map((i) => ({ sceneId: this.scene.id, id: (i as { id: string }).id }))
            : undefined,
      },
    };
  }
  private send(req: Request, preview: boolean) {
    const opts = { editFeature: this.editFeature, preview };
    if (req.type === "helix")
      return this.transport.request("scene.construction.helix", {
        sceneId: this.scene.id,
        definition: req.definition,
        ...opts,
      });
    if (req.type === "coil") return this.transport.request("solid.coil", { ...req.input, ...opts });
    return this.transport.request("solid.thread", { ...req.input, ...opts });
  }
  private change(live = false) {
    this.version++;
    this.valid = undefined;
    this.update();
    if (!live) {
      // The old grips may target dimensions hidden by the new section, path, or thread span.
      if (this.kind !== "helix") this.callbacks.handles();
      this.callbacks.changed();
    }
    if (this.active && !this.running) this.task = this.preview();
  }
  private async preview() {
    const version = this.version,
      current = () => this.active && this.version === version;
    this.running = true;
    this.callbacks.changed(true);
    this.el("error").textContent = "";
    try {
      const request = this.request();
      await Promise.all([...this.fields.values()].filter((f) => !f.input.closest("[hidden]")).map((f) => f.evaluate()));
      if (!current()) return;
      const result = await this.send(request, true);
      if (!current() || !("revision" in result)) return;
      const op = result.operation;
      if (op.type === "helix") {
        this.callbacks.curve(op.points);
        this.handles(op.points);
      }
      if (op.type === "thread" && op.section) {
        this.plot(op.section);
        this.callbacks.annotation(op.section.annotation);
      }
      const bodies = await Promise.all(
        [...result.newSolids, ...result.affectedSolids].map((b) =>
          this.scene.getProxyFor(b, { preview: true, revision: result.revision }),
        ),
      );
      if (!current()) return;
      this.callbacks.preview(
        bodies,
        result.removedSolids.map((b) => b.id),
      );
      if (op.type === "coil" || op.type === "thread") {
        if (op.type === "coil") this.coilGuide = result.helicalGuide;
        this.handles(undefined, result.helicalGuide);
      }
      this.valid = request;
      this.callbacks.status("Preview ready");
    } catch (error) {
      if (current()) {
        this.callbacks.preview();
        this.callbacks.curve();
        // Keep the focused editor mounted while the expression is incomplete.
        if (![...this.canvasFields.values()].some(entry => entry.input === document.activeElement)) this.callbacks.handles();
        if (this.kind === "thread") this.callbacks.annotation();
        if (this.kind === "thread") {
          this.el("info").textContent = "";
          this.panel.querySelector<HTMLCanvasElement>("#h-plot")!.getContext("2d")?.clearRect(0, 0, 500, 210);
        }
        this.el("error").textContent = error instanceof Error ? error.message : String(error);
        await this.callbacks.discardPreview().catch(() => {});
      }
    } finally {
      this.running = false;
      this.callbacks.changed(true);
      if (this.active && !current()) this.task = this.preview();
    }
  }
  private handles(points?: [number, number, number][], resolved?: HelicalGuide) {
    if (!resolved && !points?.length) return this.callbacks.handles();
    const thread = this.kind === "thread";
    const tool = thread ? "Thread" : this.kind === "coil" ? "Coil" : "Helix";
    const section = resolved?.section;
    if (section && (this.sectionKey || this.value("trajectory") === "helix")) {
      // Show one pair at a time on the small wire section. A linked path belongs to its Helix.
      const key = this.sectionKey || ["wire", "size", "width"].find(k => !this.field(k).input.closest("[hidden]"));
      const entry = key && this.canvasFields.get(key);
      if (!entry || entry.field.input.closest("[hidden]")) return this.callbacks.handles();
      const center = new Vector3(...section.origin);
      const u = new Vector3(...section.u), v = new Vector3(...section.v);
      if (key === "width" || key === "topWidth")
        center.addScaledVector(v, this.field("wireHeight").value * (key === "width" ? -.5 : .5));
      const direction = key === "wireHeight" ? v : u;
      const label = entry.field.input.previousElementSibling!.textContent!;
      const grip = edgeDimension(key, "Coil " + label.toLowerCase(), entry, center, direction, key === "wireHeight" ? u : v, {}, .5);
      grip.maxStep = entry.field.unit === "in" ? 25.4 / 256 : .05;
      return this.callbacks.handles([grip, {
        ...grip, id: key + "-opposite", direction: direction.clone().negate().toArray(),
        edge: { opposite: true, hideStation: true },
      }]);
    }
    const start = new Vector3(...(resolved?.start ?? points![0]));
    const finish = new Vector3(...(resolved?.end ?? points![points!.length - 1]));
    const shape = thread ? "round" : this.value("shape"), selected = !thread && this.value("axis") === "selected";
    const source=this.item(shape==="round"?"source":shape==="profile"?"contour":"axisRef");
    const origin=new Vector3(), axis=new Vector3();
    if (resolved) {
      origin.fromArray(resolved.frame.origin);
      axis.fromArray(resolved.frame.normal);
    } else if ((shape==="circular" || shape==="conical") && !selected) {
      axis.setComponent(["x","y","z"].indexOf(this.value("axis")),1);
    } else if (source?.kind==="axis") {
      const geometry=this.scene.construction.axes.find(a=>a.reference.id===source.ref.id)?.geometry;
      if(geometry){origin.fromArray(geometry.origin);axis.fromArray(geometry.direction);}
    } else if (source?.kind==="region") {
      const frame=this.sketches.get(source.ref.sketchId)?.frame;
      if(frame){origin.fromArray(frame.origin);axis.fromArray(frame.normal);}
    } else {
      let line:[number,number,number][]|undefined;
      if(source?.kind==="sketchCurve")
        line=this.sketches.get(source.ref.sketchId)?.curves.find(c=>c.entity.id===source.ref.id)?.points;
      if(source?.kind==="edge")
        line=edgeTrack(this.bodies.get(source.ref.bodyId),source.ref)?.samples.map(p=>p.point);
      if(source?.kind==="face"){
        const body=this.bodies.get(source.ref.bodyId),face=body && sourceFace(body,source.ref);
        if(body && face){
          if(shape==="profile"){
            const station=faceStation(body,face);
            if(station){origin.copy(station.origin);axis.copy(station.normal);}
          }else{
            const rim=body.edges.find(e=>face.edgeIds.includes(e.edge.edgeId) && e.pointCount>=3);
            if(rim)line=edgeTrack(body,rim.edge)?.samples.map(p=>p.point);
          }
        }
      }
      if(line?.length){
        origin.fromArray(line[0]);
        if(shape!=="round")axis.fromArray(line[line.length-1]).sub(origin);
        else if(line.length>=3){
          // Recover the source circle's center from three separated boundary samples.
          const u=new Vector3(...line[Math.floor(line.length/3)]).sub(origin);
          const v=new Vector3(...line[Math.floor(line.length*2/3)]).sub(origin);
          axis.crossVectors(u,v);
          const scale=2*axis.lengthSq();
          if(scale)origin.addScaledVector(v.clone().cross(axis),u.lengthSq()/scale)
            .addScaledVector(axis.clone().cross(u),v.lengthSq()/scale);
        }
      }
    }
    if(!axis.lengthSq())return this.callbacks.handles();
    axis.normalize();
    if(finish.clone().sub(start).dot(axis)<0)axis.negate();
    // Use the evaluated endpoints for start offset, custom phase, reversal and derived extents.
    origin.addScaledVector(axis,start.clone().sub(origin).dot(axis));
    const height=finish.clone().sub(origin).dot(axis), top=origin.clone().addScaledVector(axis,height);
    const radial=start.clone().sub(origin), radius=radial.length(), topRadius=finish.distanceTo(top);
    if(!radius)radial.set(Math.abs(axis.x)<.9?1:0,Math.abs(axis.x)<.9?0:1,0).projectOnPlane(axis);
    radial.normalize();
    const tangent=axis.clone().cross(radial);
    const ring=(center:Vector3,r:number)=>Array.from({length:64},(_,i)=>{
      const a=i*Math.PI/32;
      return center.clone().addScaledVector(radial,r*Math.cos(a)).addScaledVector(tangent,r*Math.sin(a)).toArray();
    });
    const baseRing=ring(origin,radius),topRing=ring(top,topRadius);
    const items:ToolHandle[]=[];
    const add=(name:string,opposite=false)=>{
      const entry=this.canvasFields.get(name);
      if(!entry || entry.field.input.closest("[hidden]"))return;
      const dimension={position:new Vector2(),axis:new Vector2(),scale:1,input:entry.input};
      const diameter=name==="diameter" || name==="endDiameter";
      const label = name === "endDiameter" ? "end diameter" : thread && diameter ? "major diameter" : name;
      const handle=edgeDimension(opposite?name+"-opposite":name,tool+" "+label,
        entry,name==="endDiameter"?top:origin,diameter?radial:axis,tangent,{dimension},diameter ? .5 : 1);
      if (thread) handle.maxStep = entry.field.unit === "in" ? 25.4 / 256 : .05;
      if(opposite)handle.inputs=[];
      items.push(handle);
      return handle;
    };
    const diameter=add("diameter"), opposite=add("diameter",true), rise=add(thread ? "length" : "height"), pitch=add("pitch");
    const endDiameter=add("endDiameter"), endOpposite=add("endDiameter",true);
    const guide=this.guide;
    items.unshift({id:this.kind+"-axis",style:"point",kind:"length",label:tool+" dimensions",
      origin:origin.toArray(),direction:axis.toArray(),tangent:radial.toArray(),value:0,unit:"mm",change(){},
      inputs:[{element:guide,offset:[0,0],draw:project=>{
        const base=project(origin.toArray()),end=project(top.toArray());
        const up=end.clone().sub(base), projected=up.length();
        if(projected<1)up.set(0,-1);else up.normalize();
        const across=new Vector2(-up.y,up.x);
        const offset=(p:Vector2,x:number,y:number)=>p.clone().addScaledVector(across,x).addScaledVector(up,y);
        const lower=baseRing.map(project),upper=topRing.map(project);
        const width=(ring:Vector2[],center:Vector2)=>Math.max(...ring.map(p=>Math.abs(p.clone().sub(center).dot(across))));
        const r=width(lower,base),r2=width(upper,end),span=Math.max(r,r2);
        const depth=Math.max(...lower.map(p=>base.clone().sub(p).dot(up)));
        const mm=Math.max(.000001,project(origin.clone().add(radial).toArray()).distanceTo(base),project(origin.clone().add(tangent).toArray()).distanceTo(base));
        const axial=projected<1?mm:projected/height;
        const segment=(a:Vector2,b:Vector2)=>"M"+a.toArray()+"L"+b.toArray();
        const outline=(ring:Vector2[])=>"M"+ring.map(p=>p.toArray()).join("L")+"Z";
        const mark=(selector:string,p:Vector2)=>guide.querySelector(selector)!.setAttribute("transform","translate("+p.toArray()+")");
        mark(".helix-origin",base);mark(".helix-top",end);
        mark(".helix-start",project(start.toArray()));mark(".helix-end",project(finish.toArray()));
        guide.querySelector(".helix-axis")!.setAttribute("d",segment(offset(base,0,-depth-9),offset(end,0,depth+9)));
        guide.querySelector(".helix-envelope")!.setAttribute("d",shape==="profile"?"":outline(lower)+outline(upper)+
          segment(offset(base,-r,0),offset(end,-r2,0))+segment(offset(base,r,0),offset(end,r2,0)));
        let extensions="",dimensions="";
        const upperDepth=Math.max(...upper.map(p=>p.clone().sub(end).dot(up)));
        for(const [positive,negative,station,width,radiusAtStation,out] of [
          [diameter,opposite,base,r,radius,-depth-28],
          [endDiameter,endOpposite,end,r2,topRadius,upperDepth+28],
        ] as const){
          if(!positive || !negative)continue;
          const center=offset(station,0,out);
          dimensions+=segment(offset(center,-width,0),offset(center,width,0));
          for(const [item,side] of [[positive,1],[negative,-1]] as const){
            const d=item.edge!.dimension!;
            d.axis.copy(across).multiplyScalar(side);d.scale=2*radiusAtStation/Math.max(width,.001);
            d.position.copy(offset(center,side*(width<50?width+28:width-14),0));
            extensions+=segment(offset(station,side*width,0),offset(center,side*width,6*Math.sign(out)));
            if(!item.inputs?.length)continue;
            item.inputs[0].offset=offset(center,0,width<90?24*Math.sign(out):0).sub(d.position).toArray();
          }
        }
        for(const [item,side] of [[rise,-1],[pitch,1]] as const){
          if(!item)continue;
          const d=item.edge!.dimension!,amount=item===rise?projected:project(origin.clone().addScaledVector(axis,item.value).toArray()).sub(base).dot(up);
          const lane=side*(span+32),a=offset(base,lane,0),b=offset(a,0,amount);
          const tick=(p:Vector2)=>segment(offset(p,-6,0),offset(p,6,0));
          extensions+=segment(offset(base,side*r,0),offset(a,side*6,0))+
            segment(offset(b,side*(item===rise?r2:r)-lane,0),offset(b,side*6,0));
          dimensions+=segment(a,b)+tick(a)+tick(b);
          d.axis.copy(up);d.scale=1/axial;
          d.position.copy(offset(b,0,amount<46?29:-14));
          item.inputs![0].offset=offset(new Vector2(),side*20,36).toArray();
        }
        guide.querySelector(".helix-extensions")!.setAttribute("d",extensions);
        for(const line of guide.querySelectorAll(".helix-dimensions"))line.setAttribute("d",dimensions);
      }}]});
    this.callbacks.handles(items);
  }
  private plot(section: ThreadSection) {
    const canvas = this.panel.querySelector<HTMLCanvasElement>("#h-plot")!,
      ctx = canvas.getContext("2d")!;
    ctx.clearRect(0, 0, 500, 210);
    const all = [...section.points, ...section.nominal, ...section.mate],
      xs = all.map((p) => p[0]),
      ys = all.map((p) => p[1]);
    const lo = Math.min(...xs),
      bottom = Math.min(...ys),
      width = Math.max(...xs) - lo,
      height = Math.max(...ys) - bottom;
    const scale = Math.min(465 / width, 180 / height);
    for (const [path, color, dash] of [
      [section.nominal, "#929ca2", [7, 5]],
      [section.mate, "#df9654", [3, 5]],
      [section.points, "#249d91", []],
    ] as const) {
      ctx.beginPath();
      ctx.setLineDash([...dash]);
      ctx.strokeStyle = color;
      ctx.lineWidth = 4;
      for (const [x, y] of path)
        ctx.lineTo(250 + (x - lo - width / 2) * scale, 105 - (y - bottom - height / 2) * scale);
      ctx.stroke();
    }
    this.el("info").textContent =
      (section.internal ? "Internal" : "External") +
      " · Ø " +
      section.minor.toFixed(3) +
      " – " +
      section.major.toFixed(3) +
      " mm · Pitch Ø " +
      section.pitchDiameter.toFixed(3) +
      " mm · Clearance < " +
      section.maximumClearance.toFixed(3) +
      " mm" +
      (section.pointed ? " · Pointed crest" : "");
  }
  get reviewInputs() {
    const req = this.valid;
    return req?.type === "helix" ? {sceneId: this.scene.id, definition: req.definition} : req?.input;
  }
  async apply() {
    if (!this.valid || this.running) throw Error("Wait for a valid preview.");
    return this.send(this.valid, false);
  }
  suspend() {
    this.active = false;
    this.version++;
    this.callbacks.handles();
    if (this.kind === "helix") this.callbacks.curve();
    if (this.kind === "thread") this.callbacks.annotation();
  }
  resume() {
    this.active = true;
    this.change();
  }
  close(discard = true) {
    this.suspend();
    for (const f of this.fields.values()) f.invalidate();
    if (discard)
      void Promise.resolve(this.task)
        .then(() => this.callbacks.discardPreview())
        .catch(() => {});
  }
  async cancel() {
    this.close(false);
    await this.task;
    await this.callbacks.discardPreview();
  }
}
