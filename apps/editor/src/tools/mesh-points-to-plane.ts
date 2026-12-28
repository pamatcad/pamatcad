import type { FittedPlane, MeshParallelPlanes, MeshPlaneSamples, MeshPointsToPlane, MeshPointsToParallelPlane, MeshPointsToPerpendicularPlane, PlaneRef, Scene, Transport } from "@pamatcad/sdk";
import { GeometrySelector } from "../geometry-selector";
import type { SelectionItem } from "../selection";
import type { ToolInput } from "../tool-window";

type Callbacks = {
  changed(): void;
  planeLabel(plane: import("@pamatcad/sdk").ConstructionPlane): string;
  preview(groups: MeshPlaneSamples[], activeKey: number, planes: FittedPlane[]): void;
  status(text: string): void;
};

export class MeshPointsToPlaneTool {
  private references: PlaneRef[] = [];
  private referenceSelectors: GeometrySelector[] = [];
  private picking = -1;
  get filter() { return this.picking < 0 ? "meshSamples" as const : "planes" as const; }
  get selection(): SelectionItem[] { return this.references.map(p => ({kind:"plane",id:p.id})); }
  readonly profiles: SelectionItem[] = [];
  private get enough() {
    if (this.kind === "meshPointsToParallelPlane") return this.references.length === 1 && this.points.length > 0;
    if (this.kind === "meshPointsToPerpendicularPlane") return this.references.length > 0 && this.points.length >= 3 - this.references.length;
    return this.groups.some(p => p.points.length >= 3);
  }
  editFeature?: string;
  pending = false;
  private active = true;
  private groups: MeshPlaneSamples[] = [{key: 1, points: []}];
  private activeKey = 1;
  private nextKey = 2;
  private fitted: FittedPlane[] = [];
  private validated?: MeshPointsToPlane | MeshPointsToParallelPlane | MeshPointsToPerpendicularPlane | MeshParallelPlanes;
  private task?: Promise<void>;
  private count: HTMLOutputElement;
  private clear: HTMLButtonElement;
  private error: HTMLElement;
  private list: HTMLElement | null;

  constructor(private kind: "meshPointsToPlane" | "meshParallelPlanes" | "meshPointsToParallelPlane" | "meshPointsToPerpendicularPlane", private panel: HTMLElement,
      private scene: Scene, private transport: Transport, private callbacks: Callbacks) {
    if (kind === "meshPointsToParallelPlane" || kind === "meshPointsToPerpendicularPlane") {
      this.picking = 0;
      panel.querySelector<HTMLElement>("#selection-hint")!.textContent = "Select a reference plane, then pick one or more mesh points. Click a marker to remove it.";
      const slots = ["sample-reference"];
      if (kind === "meshPointsToPerpendicularPlane") slots.push("sample-second");
      slots.forEach((slot, i) => {
        panel.querySelector<HTMLElement>("#"+slot+"-section")!.hidden = false;
        this.referenceSelectors.push(new GeometrySelector(panel, slot, () => {
          this.picking = this.picking === i && this.references.length ? -1 : i;
          this.error.textContent = "";
          this.showSamples();
          this.callbacks.changed();
        }, () => {
          this.references.splice(i, 1);
          this.picking = this.references.length ? -1 : 0;
          this.refit([...this.groups]);
        }));
      });
    }
    this.count = panel.querySelector("#sample-count")!;
    this.error = panel.querySelector("#fit-error")!;
    this.clear = panel.querySelector("#clear-samples")!;
    this.clear.onclick = () => this.update([]);
    this.list = panel.querySelector("#sample-planes");
    const add = panel.querySelector<HTMLButtonElement>("#add-sample-plane");
    if (add) add.onclick = () => {
      this.activeKey = this.nextKey++;
      this.refit([...this.groups, {key: this.activeKey, points: []}]);
      this.list!.scrollTop = this.list!.scrollHeight;
    };
  }

  private get points() { return this.groups.find(p => p.key === this.activeKey)?.points ?? []; }
  get ready() { return !!this.validated && !this.pending && this.picking < 0; }
  get reviewInputs() { return this.validated; }
  get canUndo() { return this.points.length > 0; }

  async seed(initial: SelectionItem[] = []) {
    if (this.referenceSelectors.length) {
      for (const item of initial) {
        if (item.kind === "plane" && this.references.length < this.referenceSelectors.length) {
          this.picking = this.references.length;
          this.select(item);
        }
      }
    }
    this.refit(this.groups);
  }
  async load({id, operation}: ToolInput) {
    this.editFeature = id;
    if (operation.type === "meshParallelPlanes") {
      const groups = operation.inputs.planes;
      this.nextKey = groups.reduce((key, p) => Math.max(key, p.key + 1), 1);
      this.activeKey = groups[0].key;
      this.refit(groups);
    } else if (operation.type === "meshPointsToPerpendicularPlane") {
      this.references = [...operation.inputs.references];
      this.picking = -1;
      this.update(operation.inputs.points);
    } else if (operation.type === "meshPointsToParallelPlane") {
      this.references = [operation.inputs.reference];
      this.picking = -1;
      this.update(operation.inputs.points);
    } else if (operation.type === "meshPointsToPlane") this.update(operation.inputs.points);
    else throw Error("Expected a plane reconstruction feature");
  }

  select(item?: SelectionItem, _additive?: boolean, position?: [number, number, number]) {
    if (!this.active || !this.groups.length) return;
    if (this.picking >= 0) {
      if (item?.kind !== "plane") return;
      const plane = this.scene.construction.planes.find(p => p.reference.id === item.id);
      if (!plane) return;
      const other = this.references[1-this.picking];
      if (other) {
        const second = this.scene.construction.planes.find(p => p.reference.id === other.id)!;
        const dot = plane.frame.normal.reduce((v,n,i) => v+n*second.frame.normal[i],0);
        if (Math.abs(dot)>1e-8) {
          this.error.textContent = "Select two mutually perpendicular reference planes.";
          this.callbacks.changed();
          return;
        }
      }
      this.references[this.picking] = plane.reference;
      this.picking = -1;
      this.refit([...this.groups]);
    } else if (item?.kind === "point" && item.ref.sceneId === "preview") {
      this.update(this.points.filter((_, index) => index !== Number(item.ref.id)));
    } else if (position) {
      this.update([...this.points, position]);
    }
  }

  undo() {
    if (this.canUndo) this.update(this.points.slice(0, -1));
  }

  private update(points: MeshPlaneSamples["points"]) {
    this.refit(this.groups.map(p => p.key === this.activeKey ? {...p, points} : p));
  }

  private showSamples() {
    if (this.kind === "meshPointsToPerpendicularPlane") {
      this.panel.querySelector<HTMLButtonElement>("#pick-sample-second")!.disabled = !this.references.length;
      this.panel.querySelector<HTMLElement>("#selection-hint")!.textContent = this.references.length === 2
        ? "Pick at least one mesh point to set the offset."
        : "Select one plane and pick two or more mesh points, or select two perpendicular planes and pick one point.";
    }
    this.referenceSelectors.forEach((selector,i) => {
      const plane = this.scene.construction.planes.find(p => p.reference.id === this.references[i]?.id);
      selector.show(plane ? [this.callbacks.planeLabel(plane)] : [], this.picking === i);
    });
    this.count.value = String(this.points.length);
    this.clear.disabled = !this.canUndo;
    this.list?.replaceChildren(...this.groups.map(({key, points}, index) => {
      const row = document.createElement("div");
      row.className = "extrude-pick-group";
      const pick = document.createElement("button");
      pick.type = "button";
      pick.className = "extrude-pick";
      pick.textContent = `Plane ${key} · ${points.length} ${points.length === 1 ? "point" : "points"}`;
      pick.setAttribute("aria-pressed", String(key === this.activeKey));
      pick.onclick = () => {
        this.activeKey = key;
        this.showSamples();
        this.callbacks.changed();
      };
      const remove = document.createElement("button");
      remove.type = "button";
      remove.className = "extrude-clear";
      remove.textContent = "×";
      remove.setAttribute("aria-label", "Remove Plane " + key);
      remove.onclick = () => {
        const remaining = this.groups.filter(p => p.key !== key);
        if (this.activeKey === key) this.activeKey = (remaining[index] ?? remaining.at(-1))?.key ?? 0;
        this.refit(remaining);
      };
      row.append(pick, remove);
      return row;
    }));
    this.callbacks.preview(this.groups, this.activeKey, this.fitted);
  }

  private refit(groups: MeshPlaneSamples[]) {
    this.groups = groups;
    this.validated = undefined;
    this.fitted = [];
    this.error.textContent = "";
    this.showSamples();
    if (!this.pending && this.enough) this.task = this.preview();
    else this.callbacks.changed();
  }

  private async preview() {
    this.pending = true;
    this.callbacks.changed();
    // Only the latest set of samples can enable Apply or replace the preview.
    while (this.active && this.enough) {
      const groups = this.groups;
      const sceneId = this.scene.id;
      const execution = {preview: true, editFeature: this.editFeature};
      try {
        if (this.kind === "meshParallelPlanes") {
          const planes = groups.filter(p => p.points.length);
          const {operation} = await this.transport.request("mesh.parallelPlanes", {sceneId, planes, ...execution});
          if (!this.active || groups !== this.groups) continue;
          if (operation.type !== "meshParallelPlanes") throw Error("Missing fitted planes");
          this.fitted = operation.resolved;
          if (planes.length >= 2 && planes.length === groups.length) this.validated = {sceneId, planes};
        } else {
          const points = groups[0].points;
          const input = this.kind === "meshPointsToParallelPlane" ? {sceneId, points, reference:this.references[0]}
            : this.kind === "meshPointsToPerpendicularPlane" ? {sceneId, points, references:[...this.references]}
            : {sceneId, points};
          const {operation} = input.reference ? await this.transport.request("mesh.pointsToParallelPlane", {...input, reference:input.reference, ...execution})
            : input.references ? await this.transport.request("mesh.pointsToPerpendicularPlane", {...input, references:input.references, ...execution})
            : await this.transport.request("mesh.pointsToPlane", {...input, ...execution});
          if (!this.active || groups !== this.groups) continue;
          if ((operation.type !== "meshPointsToPlane" && operation.type !== "meshPointsToParallelPlane" && operation.type !== "meshPointsToPerpendicularPlane") || !operation.resolved || !operation.display)
            throw Error("Missing fitted plane");
          this.fitted = [{key: this.activeKey, frame: operation.resolved, display: operation.display}];
          this.validated = input;
        }
        this.callbacks.preview(groups, this.activeKey, this.fitted);
      } catch (error) {
        if (!this.active || groups !== this.groups) continue;
        this.error.textContent = error instanceof Error ? error.message : String(error);
      }
      break;
    }
    this.pending = false;
    if (this.active) this.callbacks.changed();
  }

  async apply() {
    if (!this.ready || !this.validated) throw Error("Wait for a valid plane preview");
    const editFeature = this.editFeature;
    if ("references" in this.validated) return this.transport.request("mesh.pointsToPerpendicularPlane", {...this.validated, editFeature});
    if ("reference" in this.validated) return this.transport.request("mesh.pointsToParallelPlane", {...this.validated, editFeature});
    return "planes" in this.validated
      ? this.transport.request("mesh.parallelPlanes", {...this.validated, editFeature})
      : this.transport.request("mesh.pointsToPlane", {...this.validated, editFeature});
  }
  suspend() { this.active = false; }
  resume() { this.active = true; this.refit(this.groups); }
  async cancel() {
    this.suspend();
    await this.task;
    await this.scene.discardPreview();
  }
  close(discard = true) {
    this.suspend();
    this.callbacks.preview([], 0, []);
    if (discard) void Promise.resolve(this.task).then(() => this.scene.discardPreview())
      .catch(error => this.callbacks.status(String(error)));
  }
}
