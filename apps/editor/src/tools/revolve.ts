import { appendCurveSamples, curveOf, selectionForCurve, surfaceLabel } from "./surface";
import type { ConstructionCurve, RevolveParameters, FaceRef } from "@pamatcad/sdk";
import type { ToolInput } from "../tool-window";
import * as T from "three";
import { type BodyProxy, type Scene, type SketchProxy, type Transport, type Parameters, type RevolveAxis, type RevolveExtent, type AxisGeometry, type Formula, type AngleUnit } from "@pamatcad/sdk";
import { FormulaInput } from "../formula-input";
import { accepts, selectionKey, type SelectionFilter, type SelectionItem } from "../selection";
import { GeometrySelector, selectGeometry } from "../geometry-selector";
import type { ToolHandle } from "../tool-handles";
import reverseIcon from "../icons/reverse-direction.svg?raw";
import originMarker from "../icons/handle-sketch-pivot.svg?raw";

type Slot = "profiles" | "axis" | "limit" | "targets";
type Request = Parameters<"solid.revolve"> | Parameters<"surface.revolve">;
type Callbacks = { changed(live?: boolean): void; discardPreview(): Promise<void>; preview(bodies?: BodyProxy[], removed?: string[]): void; handles(items?: ToolHandle[]): void; status(text: string): void };

export class RevolveTool {
  private inputs: Record<Slot, SelectionItem[]> = { profiles: [], axis: [], limit: [], targets: [] };
  private selectors = new Map<Slot, GeometrySelector>();
  private slot: Slot = "profiles";
  private formulas = new Map<string, FormulaInput>();
  private canvasFields = new Map<string, HTMLTextAreaElement>();
  private originMarker = document.createElement("span");
  private outline?: { profiles: SelectionItem[]; segments: number[] };
  private version = 0;
  private interaction = 0;
  private previewPending = false;
  private active = true;
  private disposed = false;
  private validVersion = -1;
  private request?: Request;
  private previewTask?: Promise<void>;
  private boundCurves = new Map<string, ConstructionCurve>();
  private savedAxis?: RevolveAxis;
  private resolvedAxis?: AxisGeometry;
  private failure: HTMLElement;
  private handleInput = false;
  editFeature?: string;

  constructor(readonly panel: HTMLElement, private scene: Scene, private transport: Transport,
    private sketches: Map<string, SketchProxy>, private bodies: Map<string, BodyProxy>, private callbacks: Callbacks, private surface = false) {
    if (!surface) panel.querySelector("#pick-profiles .extrude-pick-label")!.textContent = "Select regions or planar faces…";
    if (surface) {
      this.field("revolve-mode").value = "newBody";
      this.field("revolve-mode").closest<HTMLElement>("section")!.hidden = true;
      panel.querySelector("#pick-profiles .extrude-pick-label")!.textContent = "Select curves, regions or faces…";
    }
    this.failure = panel.querySelector("#revolve-error")!;
    this.originMarker.className = "revolve-origin";
    this.originMarker.innerHTML = originMarker;
    this.originMarker.setAttribute("aria-hidden", "true");
    const guide = document.createElement("span");
    guide.className = "revolve-axis";
    this.originMarker.prepend(guide);
    for (const id of ["angle1", "angle2"]) this.formulas.set(id, new FormulaInput(this.field(id), "angle", scene, () => this.change(true)));
    for (const id of ["angle1", "angle2"]) {
      const field = this.formulas.get(id)!;
      const input = document.createElement("textarea");
      input.id = "revolve-canvas-" + id;
      input.className = "tool-handle-input sweep-field";
      input.rows = 1;
      this.canvasFields.set(id, input);
      field.bind(input, () => { if (!this.handleInput && this.resolvedAxis) this.scheduleHandles(); });
    }
    for (const select of panel.querySelectorAll("select")) select.onchange = () => {
      if (select.id === "revolve-mode" && select.value !== "auto") select.querySelector<HTMLOptionElement>('option[value="auto"]')!.disabled = true;
      if (select.id === "limit-kind") this.inputs.limit = [];
      this.change();
    };
    const direction = this.field<HTMLButtonElement>("revolve-direction");
    direction.innerHTML = reverseIcon;
    direction.querySelector("svg")!.setAttribute("aria-hidden", "true");
    direction.onclick = () => { direction.setAttribute("aria-pressed", String(direction.getAttribute("aria-pressed") !== "true")); this.change(); };
    for (const button of panel.querySelectorAll<HTMLButtonElement>("[data-revolve-extent], [data-revolve-sides]")) button.onclick = () => {
      this.field<HTMLInputElement>(button.dataset.revolveExtent ? "revolve-extent" : "revolve-sides").value = button.dataset.revolveExtent ?? button.dataset.revolveSides!;
      this.change();
    };
    for (const slot of ["profiles", "axis", "limit", "targets"] as const) {
      this.selectors.set(slot, new GeometrySelector(panel, slot,
        () => { this.slot = slot; this.updateForm(); this.callbacks.changed(); },
        () => { this.inputs[slot] = []; if (slot === "axis") { this.savedAxis = undefined; this.resolvedAxis = undefined; } this.slot = slot; this.change(); },
        item => item.kind === "axis" ? this.scene.construction.axes.find(axis => axis.reference.id === item.ref.id)?.name : this.surface ? surfaceLabel(item, this.bodies) : undefined));
    }
    this.updateForm();
  }
  private field<E extends HTMLElement & { value: string } = HTMLTextAreaElement>(id: string) { return this.panel.querySelector<E>("#" + id)!; }
  private value(id: string) { return this.field(id).value; }
  get selection() { return this.inputs[this.slot]; }
  get profiles() { return this.inputs.profiles; }
  get pending() { return this.previewPending; }
  get ready() { return !this.pending && this.validVersion === this.version && !!this.request; }
  get filter(): SelectionFilter { return this.slot === "profiles" ? (this.surface ? "surfaceProfiles" : "profiles") : this.slot === "axis" ? "axis" : this.slot === "limit" ? this.value("limit-kind") === "body" ? "bodies" : "faces" : "bodies"; }

  async seed(selection: SelectionItem[]) {
    for (const item of selection) await this.select(item, true, true);
    const axis = selection.find(item => this.surface ? item.kind === "axis" : accepts("axis", item));
    if (axis) this.inputs.axis = [axis];
    this.change();
  }
  async select(pick?: SelectionItem | SelectionItem[], additive = false, seed = false) {
    const item = Array.isArray(pick) ? pick[0] : pick;
    if (this.disposed || (item && !accepts(this.filter, item))) return;
    let items: SelectionItem[] = Array.isArray(pick) ? pick : item ? [item] : [];
    if (this.slot === "profiles" && this.surface) {
      if (item?.kind === "sketch") {
        items = (this.sketches.get(item.id)?.curves ?? []).filter(c => !c.construction)
          .map(c => ({kind: "sketchCurve", ref: c.entity}));
      }
      additive ||= !!item && !Array.isArray(pick);
    } else if (this.slot === "profiles") {
      if (item?.kind === "sketch") items = (this.sketches.get(item.id)?.regions ?? []).map(({ region }) => ({kind: "region", ref: region}));
      else if (item?.kind === "region" || item?.kind === "face") items = [item];
      else if (item) return;
      const current = additive ? this.inputs.profiles : [];
      if (current.length && items.some(i => i.kind !== current[0].kind)) {
        this.callbacks.status("Select either sketch regions or coplanar faces."); return;
      }
      if (current[0]?.kind === "region" && items.some(i => i.kind === "region" && i.ref.sketchId !== (current[0] as Extract<SelectionItem, {kind: "region"}>).ref.sketchId)) {
        this.callbacks.status("Select regions from one sketch."); return;
      }
    }
    this.inputs[this.slot] = selectGeometry(this.inputs[this.slot], items, additive, this.slot === "profiles" || this.slot === "targets", seed || Array.isArray(pick));
    if (this.slot === "axis") { this.savedAxis = undefined; this.resolvedAxis = undefined; }
    if (!seed) this.change();
  }
  async load(feature: ToolInput) {
    this.editFeature = feature.id;
    const op = feature.operation;
    let parameters: RevolveParameters;
    if (op.type === "surfaceRevolve" && this.surface) {
      const {profile, regions, faces, angle} = op.inputs;
      parameters = op.inputs.parameters ?? {extent: angle == null ? {type:"fullCircle"} : {type:"partial", angle1:angle}};
      this.field("revolve-profile-order").value = profile?.reverse ? "reverse" : "forward";
      for (const curve of profile?.curves ?? []) {
        const item = selectionForCurve(curve);
        this.boundCurves.set(selectionKey(item), curve);
        this.inputs.profiles.push(item);
      }
      for (const ref of regions ?? []) this.inputs.profiles.push({kind:"region", ref});
      for (const face of faces ?? []) this.inputs.profiles.push(this.faceItem(face));
    } else if (op.type === "revolve" && !this.surface) {
      const {inputs} = op;
      parameters = op.parameters;
      const profiles = Array.isArray(inputs.profile) ? inputs.profile : [inputs.profile];
      for (const profile of profiles) await this.select("bodyId" in profile ? this.faceItem(profile) : "sketchId" in profile ? { kind: "region", ref: profile } : { kind: "sketch", id: profile.id }, true, true);
      this.inputs.targets = (inputs.targets ?? []).map(b => ({kind: "body", id: b.id}));
      this.field("target-scope").value = inputs.targets ? "selected" : "all";
    } else throw new Error("Expected a Revolve feature");
    const {axis} = op.inputs;
    this.savedAxis = axis;
    if (axis.type === "construction") this.inputs.axis = [{kind: "axis", ref: axis.axis}];
    if (axis.type === "global") this.inputs.axis = [{kind: "axis", ref: this.scene.construction.builtin.axes[axis.axis]}];
    if (axis.type === "sketchLine") this.inputs.axis = [{kind: "sketchCurve", ref: axis.line}];
    if (axis.type === "edge") this.inputs.axis = [{kind: "edge", ref: axis.edge}];
    this.field("revolve-mode").value = parameters.mode ?? "newBody";
    const extent = parameters.extent ?? {type: "fullCircle"};
    this.field("revolve-extent").value = extent.type;
    if (extent.type === "toObject") this.field("revolve-direction").setAttribute("aria-pressed", String(extent.direction === "negative"));
    if (extent.type === "partial") {
      this.field("revolve-sides").value = extent.sides ?? "oneSide";
      this.field("symmetric-angle").value = extent.symmetricAngle ?? "total";
      for (const id of ["angle1", "angle2"] as const) {
        let formula = extent[id] ?? 90;
        // Preserve saved formula bindings and implicit units when migrating legacy Flip.
        if (extent.direction === "negative") formula = typeof formula === "number" ? -formula : typeof formula === "string" ? `-(${formula})`
          : {...formula, expression: `-(${formula.expression})`, computed: {...formula.computed, value: -formula.computed.value}};
        this.formulas.get(id)!.load(formula);
      }
    } else if (extent.type === "toObject") {
      const object = extent.object;
      this.field("limit-kind").value = "bodyId" in object ? "face" : "body";
      if ("bodyId" in object) {
        this.inputs.limit = [this.faceItem(object)];
      } else this.inputs.limit = [{kind: "body", id: object.id}];
    }
    this.change();
  }
  private faceItem(ref: FaceRef): SelectionItem {
    const proxy = "faceKey" in ref ? [...this.bodies.values()].find(p => p.faces.some(f => f.faceKeys.includes(ref.faceKey))) : this.bodies.get(ref.bodyId);
    return {kind:"face", ref:{...ref, bodyId:proxy?.body.id ?? ref.bodyId}, revision:proxy?.revision ?? ""};
  }
  private updateForm() {
    const extent = this.value("revolve-extent"), sides = this.value("revolve-sides"), mode = this.value("revolve-mode");
    const show = (id: string, visible: boolean) => { this.panel.querySelector<HTMLElement>("#" + id)!.hidden = !visible; };
    this.field("revolve-profile-order").parentElement!.hidden = !this.surface ||
      !this.inputs.profiles.some(i => accepts("curves", i));
    show("partial-fields", extent === "partial"); show("limit-selection", extent === "toObject");
    show("angle2-field", sides === "twoSides"); show("symmetric-field", sides === "symmetric");
    show("direction-field", extent === "toObject");
    show("targets-section", mode !== "newBody"); show("target-selection", mode !== "newBody" && this.value("target-scope") === "selected");
    this.panel.querySelector("#angle1-label")!.textContent = sides === "symmetric" ? this.value("symmetric-angle") === "half" ? "Half-angle" : "Total angle" : sides === "twoSides" ? "Angle 1" : "Angle";
    for (const button of this.panel.querySelectorAll<HTMLButtonElement>("[data-revolve-extent], [data-revolve-sides]")) button.setAttribute("aria-pressed", String(button.dataset.revolveExtent ? button.dataset.revolveExtent === extent : button.dataset.revolveSides === sides));
    if ((this.slot === "limit" && extent !== "toObject") || (this.slot === "targets" && (mode === "newBody" || this.value("target-scope") !== "selected"))) this.slot = "profiles";
    for (const [slot, selector] of this.selectors) selector.update(this.inputs[slot], slot === this.slot, this.sketches, this.bodies,
      slot === "axis" && this.savedAxis?.type === "global" ? this.savedAxis.axis.toUpperCase() + " axis" : undefined,
      slot === "limit" ? this.value("limit-kind") === "body" ? "Select a body…" : "Select a face…" : undefined);
    this.panel.querySelector("#selection-hint")!.textContent = {profiles: this.surface ? "Select curves, sketch regions or faces. Double-click for a tangent chain. Click again to remove a selection." : "Select sketch regions or coplanar faces. Shift-click adds or removes.",axis: this.surface ? "Select an axis, straight sketch line or straight edge." : "Select a construction axis, straight sketch/construction line or body edge.",limit: "Select the bounded face or body to touch.",targets: "Select Boolean target bodies. Shift-click adds or removes."}[this.slot];
  }
  private change(live = false) {
    this.version++; if (!this.handleInput) this.interaction++;
    this.validVersion = -1; this.failure.textContent = ""; this.updateForm(); if (!live) this.callbacks.changed();
    if (!this.resolvedAxis || !this.inputs.profiles.length) this.callbacks.handles();
    else if (!live) this.updateHandles();
    if (!this.pending) this.previewTask = this.preview(live);
  }
  private async build(): Promise<Request> {
    const profile = this.inputs.profiles.filter(i => i.kind === "region").map(i => i.ref);
    if (!this.inputs.profiles.length) throw new Error(this.surface ? "Select curves, sketch regions or faces." : "Select a closed revolve profile.");
    let axis: RevolveAxis;
    if (this.savedAxis) axis = this.savedAxis;
    else {
      const selected = this.inputs.axis[0];
      if (selected?.kind === "axis") axis = {type: "construction", axis: selected.ref};
      else if (selected?.kind === "sketchCurve") axis = {type: "sketchLine", line: selected.ref};
      else if (selected?.kind === "edge") axis = {type: "edge", edge: selected.ref};
      else throw new Error("Select a straight revolve axis.");
    }
    const type = this.value("revolve-extent");
    const direction = this.field("revolve-direction").getAttribute("aria-pressed") === "true" ? "negative" : "positive";
    let extent: RevolveExtent;
    if (type === "fullCircle") extent = {type};
    else if (type === "toObject") {
      const item = this.inputs.limit[0];
      if (item?.kind !== "body" && item?.kind !== "face") throw new Error("Select the limiting body or face.");
      extent = {type, direction, object: item.kind === "body" ? {sceneId: this.scene.id, id: item.id} : item.ref};
    } else {
      const sides = this.value("revolve-sides") as "oneSide" | "twoSides" | "symmetric";
      await Promise.all(["angle1", ...(sides === "twoSides" ? ["angle2"] : [])].map(id => this.formulas.get(id)!.evaluate()));
      extent = {type: "partial", sides, angle1: this.formulas.get("angle1")!.expression as Formula<AngleUnit>,
        ...(sides === "twoSides" ? {angle2: this.formulas.get("angle2")!.expression as Formula<AngleUnit>} : {}),
        ...(sides === "symmetric" ? {symmetricAngle: this.value("symmetric-angle") as "total" | "half"} : {})};
    }
    if (this.surface) {
      const curves = this.inputs.profiles.filter(i => accepts("curves", i))
        .map(i => this.boundCurves.get(selectionKey(i)) ?? curveOf(i, this.scene.id));
      const faces = this.inputs.profiles.filter(i => i.kind === "face").map(i => i.ref);
      return {
        sceneId: this.scene.id, axis, parameters: {extent},
        ...(curves.length ? {profile: {curves, reverse: this.value("revolve-profile-order") === "reverse" || undefined}} : {}),
        ...(profile.length ? {regions:profile} : {}),
        ...(faces.length ? {faces} : {}),
        ...(this.editFeature ? {editFeature:this.editFeature} : {}),
      };
    }
    const mode = this.value("revolve-mode") as "auto" | "newBody" | "join" | "cut" | "intersect";
    let targets: Parameters<"solid.revolve">["targets"];
    if (mode !== "newBody" && this.value("target-scope") === "selected") {
      targets = this.inputs.targets.filter(i => i.kind === "body").map(i => ({sceneId: this.scene.id, id: i.id}));
      if (!targets.length) throw new Error("Select target bodies or choose All bodies.");
    }
    const faces = this.inputs.profiles.filter(i => i.kind === "face").map(i => i.ref);
    return {profile:faces.length ? faces : profile,axis,parameters:{extent,mode},...(targets ? {targets} : {}),...(this.editFeature ? {editFeature:this.editFeature} : {})};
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
    if (!this.resolvedAxis || !this.inputs.profiles.length) { this.callbacks.handles(); return; }
    if (this.outline?.profiles !== this.inputs.profiles) {
      const segments: number[] = [];
      for (const item of this.inputs.profiles) {
        if (item.kind === "region") {
          const proxy = this.sketches.get(item.ref.sketchId);
          const profile = [...(proxy?.regions ?? []), ...(proxy?.retainedRegions ?? [])].find(p => p.region.id === item.ref.id);
          if (!profile) continue;
          for (const loop of [profile.boundary, ...profile.holes]) {
            for (let i=0; i<loop.length; i++) segments.push(...loop[i], ...loop[(i+1)%loop.length]);
          }
        } else if (item.kind === "face") {
          const proxy = this.bodies.get(item.ref.bodyId);
          const ref = item.ref;
          const face = proxy?.faces.find(f => "faceKey" in ref ? f.faceKeys.includes(ref.faceKey)
            : selectionKey({kind:"face",ref:f.face,revision:proxy.revision}) === selectionKey(item));
          for (const edge of proxy?.edges ?? []) if (face?.edgeIds.includes(edge.edge.edgeId)) {
            appendCurveSamples({kind:"edge",ref:edge.edge}, this.scene, this.sketches, this.bodies, segments);
          }
        } else appendCurveSamples(item, this.scene, this.sketches, this.bodies, segments);
      }
      this.outline = {profiles:this.inputs.profiles,segments};
    }
    const {segments} = this.outline;
    if (!segments.length) { this.callbacks.handles(); return; }
    const axis = new T.Vector3(...this.resolvedAxis.direction), origin = new T.Vector3(...this.resolvedAxis.origin);
    // A surface section can span several planes. Anchor the ring at the
    // farthest selected point projected perpendicular to the resolved axis.
    const radial = new T.Vector3(), point = new T.Vector3();
    let low = Infinity, high = -Infinity, reach = 0;
    for (let i=0; i<segments.length; i+=3) {
      point.fromArray(segments,i).sub(origin);
      const height = point.dot(axis);
      low = Math.min(low,height); high = Math.max(high,height);
      point.addScaledVector(axis, -height);
      if (point.lengthSq() > reach * reach) { reach = point.length(); radial.copy(point); }
    }
    radial.normalize();
    origin.addScaledVector(axis,(low+high)/2);
    const handles: ToolHandle[] = [{
      id:"revolve-origin", label:"Revolution axis", style:"point", kind:"plane", origin:origin.toArray(),
      direction:axis.toArray(), tangent:radial.toArray(), axisSpan:(high-low)/2, outline:segments,
      unit:this.scene.units.length, value:0, inputs:[{element:this.originMarker,offset:[0,0]}], change:()=>{},
    }];
    if (this.value("revolve-extent") !== "partial") { this.callbacks.handles(handles); return; }
    const sides = this.value("revolve-sides");
    for (const side of sides === "twoSides" ? [1,2] : [1]) {
      const id = "angle"+side, field = this.formulas.get(id)!;
      const input = this.canvasFields.get(id)!;
      const factor = sides === "symmetric" && this.value("symmetric-angle") === "total" ? .5 : 1;
      const label = sides === "symmetric" ? (factor === .5 ? "Symmetric total angle" : "Symmetric half-angle") : "Revolve angle " + side;
      input.setAttribute("aria-label", label + " formula");
      input.dataset.tooltip = label;
      const tangent = axis.clone().cross(radial).multiplyScalar(side === 1 ? 1 : -1);
      const limit = sides === "symmetric" ? 180 : 360;
      const initial = field.value;
      let expression: Formula<AngleUnit>;
      handles.push({id: "revolve-angle-" + side,label,kind: "angle",min: -limit,max: limit,origin: origin.toArray(),direction: radial.toArray(),tangent: tangent.toArray(),value: field.value * factor,unit: field.unit,
        revolve:{radius:Math.abs(reach),side,symmetric:sides === "symmetric"},
        inputs: [{ element: input, offset: [0,0] }],
        begin: () => {
          expression = field.expression as Formula<AngleUnit>;
          input.focus({preventScroll:true});
          input.select();
        },
        finish: cancelled => {
          if (!cancelled) return;
          input.blur();
          field.load(expression,initial);
          this.change(true);
        },
        change: value => { this.handleInput = true; try { field.setFromHandle((value || (field.value < 0 ? -.1 : .1) * factor) / factor, input); } finally { this.handleInput = false; } }});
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
      const result = "sceneId" in request
        ? await this.transport.request("surface.revolve", {...request,preview:true})
        : await this.transport.request("solid.revolve", {...request,preview:true});
      if (!("revision" in result) || (result.operation.type !== "revolve" && result.operation.type !== "surfaceRevolve")) throw new Error("Expected a Revolve preview");
      if (interaction !== this.interaction || !this.active || this.disposed) return;
      const meshes = await Promise.allSettled([...result.newSolids,...result.affectedSolids,...(result.newSurfaces ?? [])].map(body => this.scene.getProxyFor(body,{preview:true,revision:result.revision})));
      if (interaction !== this.interaction || !this.active || this.disposed) return;
      const proxies = meshes.map(m => { if (m.status === "rejected") throw m.reason; return m.value; });
      this.request = request; this.validVersion = version; this.resolvedAxis = result.operation.resolvedAxis;
      // Handles use the picked axis orientation; the solver reverses it for a negative sweep.
      const extent = result.operation.type === "revolve" ? result.operation.parameters.extent : result.operation.inputs.parameters?.extent;
      if (this.resolvedAxis && extent?.type === "partial" && typeof extent.angle1 === "object" && extent.angle1.computed.value < 0)
        this.resolvedAxis = {...this.resolvedAxis, direction: this.resolvedAxis.direction.map(v => -v) as [number, number, number]};
      if (version === this.version) {
        if (result.operation.type === "revolve" && request.parameters?.mode === "auto") this.panel.querySelector<HTMLOptionElement>('#revolve-mode option[value="auto"]')!.textContent = "Auto — " + ({join:"Join",cut:"Cut",newBody:"New body",auto:"Auto",intersect:"Intersect"}[result.operation.resolvedMode ?? "newBody"]);
        this.updateHandles();
      }
      this.callbacks.preview(proxies,result.removedSolids.map(b=>b.id));this.callbacks.status("Revolve preview");
    } catch(error) {
      if(version === this.version && interaction === this.interaction && this.active && !this.disposed) {
        this.validVersion=-1;this.callbacks.preview();
        // An unfinished inline expression must remain editable while Apply is disabled.
        if (![...this.canvasFields.values()].includes(document.activeElement as HTMLTextAreaElement)) this.callbacks.handles();
        this.failure.textContent = error instanceof Error ? error.message : String(error);this.callbacks.status(this.failure.textContent);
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
    if(!this.ready || !this.request) throw new Error("Wait for a valid preview before applying.");
    return "sceneId" in this.request
      ? this.transport.request("surface.revolve", this.request)
      : this.transport.request("solid.revolve", this.request);
  }
  async cancel() { this.close(false);await this.previewTask;await this.callbacks.discardPreview(); }
  suspend() {
    cancelAnimationFrame(this.layoutFrame);
    this.layoutFrame = 0;
    this.active = false; this.interaction++;
  }
  resume() {this.active=true;this.updateForm();this.callbacks.changed();if(!this.ready)this.change();else this.updateHandles();}
  close(discard=true) {
    cancelAnimationFrame(this.layoutFrame);
    this.layoutFrame = 0;
    this.disposed = true;
    for (const field of this.formulas.values()) field.invalidate();
    this.version++;
    this.callbacks.handles();
    if (discard) void this.previewTask?.then(() => this.callbacks.discardPreview()).catch(error => this.callbacks.status(String(error)));
  }
}
