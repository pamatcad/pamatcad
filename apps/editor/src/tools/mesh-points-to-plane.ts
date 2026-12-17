import type { FittedPlane, MeshParallelPlanes, MeshPlaneSamples, MeshPointsToPlane, Scene, Transport } from "@pamatcad/sdk";
import type { SelectionItem } from "../selection";
import type { ToolInput } from "../tool-window";

type Callbacks = {
  changed(): void;
  preview(groups: MeshPlaneSamples[], activeKey: number, planes: FittedPlane[]): void;
  status(text: string): void;
};

export class MeshPointsToPlaneTool {
  readonly filter = "meshSamples";
  readonly selection: SelectionItem[] = [];
  readonly profiles = this.selection;
  editFeature?: string;
  pending = false;
  private active = true;
  private groups: MeshPlaneSamples[] = [{key: 1, points: []}];
  private activeKey = 1;
  private nextKey = 2;
  private fitted: FittedPlane[] = [];
  private validated?: MeshPointsToPlane | MeshParallelPlanes;
  private task?: Promise<void>;
  private count: HTMLOutputElement;
  private clear: HTMLButtonElement;
  private error: HTMLElement;
  private list: HTMLElement | null;

  constructor(private kind: "meshPointsToPlane" | "meshParallelPlanes", panel: HTMLElement,
      private scene: Scene, private transport: Transport, private callbacks: Callbacks) {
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
  get ready() { return !!this.validated && !this.pending; }
  get reviewInputs() { return this.validated; }
  get canUndo() { return this.points.length > 0; }

  async seed() { this.refit(this.groups); }
  async load({id, operation}: ToolInput) {
    this.editFeature = id;
    if (operation.type === "meshParallelPlanes") {
      const groups = operation.inputs.planes;
      this.nextKey = groups.reduce((key, p) => Math.max(key, p.key + 1), 1);
      this.activeKey = groups[0].key;
      this.refit(groups);
    } else if (operation.type === "meshPointsToPlane") this.update(operation.inputs.points);
    else throw Error("Expected a plane reconstruction feature");
  }

  select(item?: SelectionItem, _additive?: boolean, position?: [number, number, number]) {
    if (!this.active || !this.groups.length) return;
    if (item?.kind === "point" && item.ref.sceneId === "preview") {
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
    if (!this.pending && groups.some(p => p.points.length >= 3)) this.task = this.preview();
    else this.callbacks.changed();
  }

  private async preview() {
    this.pending = true;
    this.callbacks.changed();
    // Only the latest set of samples can enable Apply or replace the preview.
    while (this.active && this.groups.some(p => p.points.length >= 3)) {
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
          const {operation} = await this.transport.request("mesh.pointsToPlane", {sceneId, points, ...execution});
          if (!this.active || groups !== this.groups) continue;
          if (operation.type !== "meshPointsToPlane" || !operation.resolved || !operation.display)
            throw Error("Missing fitted plane");
          this.fitted = [{key: this.activeKey, frame: operation.resolved, display: operation.display}];
          this.validated = {sceneId, points};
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
