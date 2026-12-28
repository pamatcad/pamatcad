import type { MeshBoundaryEdge, MeshSurfaceGuide } from "@pamatcad/sdk";
import { meshSurfaceGuide } from "./mesh-surface-guide";
import { CatmullRomCurve3, Vector3 } from "three";
import type { WorldPoint } from "../measure-overlay";
import type { ToolHandle } from "../tool-handles";
import type { Hit, Point, Viewport } from "../viewport";
import { editorTheme } from "../theme";

export type CurveEndpoint = { boundaryIndex?: number; segment: number; parameter: number };
export type BoundarySpan = WorldPoint[] & { fractions?: number[] };
export type BoundaryPoint = {
  position: WorldPoint;
  sharp: boolean;
  meshKey?: string;
  interior?: boolean;
  guide?: MeshSurfaceGuide | null;
  anchor?: CurveEndpoint;
  nodeId?: number;
  edgeToNext?: MeshBoundaryEdge;
  edgeSamples?: BoundarySpan;
};

// The same samples drive the line and insertion hit test. Split at corners so
// the two tangents there are independent, including across the closing edge.
export function boundarySegments(points: readonly Pick<BoundaryPoint, "position" | "sharp" | "edgeSamples">[], closed = true): BoundarySpan[] {
  const count = points.length;
  if (count < 2) return [];
  if (count === 2) return [points[0].edgeSamples ?? [points[0].position, points[1].position]];
  const segments: WorldPoint[][] = [];
  const spans = closed ? count : count - 1;
  const first = closed ? points.findIndex(p => p.sharp) : 0;
  let start = Math.max(0, first);
  const vectors = points.map(p => new Vector3(...p.position));
  for (let n = 0; n < spans;) {
    let length = 1;
    while (n + length < spans && !points[(start + length) % count].sharp) length++;
    const run = Array.from({length: first < 0 ? count : length + 1}, (_, i) => vectors[(start + i) % count]);
    const curve = new CatmullRomCurve3(run, first < 0);
    for (let i = 0; i < length; i++) {
      const index = (start + i) % count;
      const segment = [points[index].position];
      if (length > 1) {
        for (let j = 1; j < 24; j++) segment.push(curve.getPoint((i + j / 24) / length).toArray());
      }
      segment.push(points[(index + 1) % count].position);
      segments[index] = points[index].edgeSamples ?? segment;
    }
    start = (start + length) % count;
    n += length;
  }
  return segments;
}

export class MeshSurfaceBoundary {
  protected points: BoundaryPoint[] = [];
  protected segments: WorldPoint[][] = [];
  private history: { label: string; points: BoundaryPoint[]; restore?: () => void }[] = [];
  protected pins: ToolHandle[] = [];
  private pending?: { point: BoundaryPoint; timer: number };
  private cancelDrag?: () => void;
  protected moving?: BoundaryPoint[];

  constructor(protected viewport: Viewport, private curved: boolean, private changed: (dragging?: boolean) => void) {}

  get boundary() {
    return (this.moving ?? this.points).filter(p => !p.interior)
      .map(({position, sharp, edgeToNext}) => ({position, sharp, edgeToNext}));
  }

  get interior() {
    return (this.moving ?? this.points).filter(p => p.interior).map(p => p.position);
  }

  get guides() {
    return (this.moving ?? this.points).map(p => p.guide ?? null);
  }

  private guide(sample: Hit["meshSample"], point: WorldPoint) {
    if (this.curved && sample) return meshSurfaceGuide(sample.proxy, sample.triangle, sample.matrix, point);
  }

  load(boundary: {position: WorldPoint; sharp?: boolean}[], points: WorldPoint[], guides: (MeshSurfaceGuide | null)[] = []) {
    this.points = [
      ...boundary.map((p,i) => ({position: p.position, sharp: !!p.sharp, guide: guides[i]})),
      ...points.map((position,i) => ({position, sharp: false, interior: true, guide: guides[boundary.length+i]})),
    ];
    this.resume();
  }

  clear(interior: boolean) {
    this.cancelDrag?.();
    this.clearPending();
    this.commit(interior ? "Clear surface points" : "Clear boundary", this.points.filter(p => !!p.interior !== interior));
  }

  get editing() { return !!this.pending || !!this.cancelDrag; }

  get undoLabel() { return this.pending ? "Remove point" : this.history.at(-1)?.label; }

  undo() {
    if (this.cancelDrag) { this.cancelDrag(); return; }
    if (this.clearPending()) { this.changed(); return; }
    const last = this.history.pop();
    if (!last) return;
    this.points = last.points;
    last.restore?.();
    this.resume();
  }

  protected commit(label: string, points: BoundaryPoint[], restore?: () => void) {
    this.history.push({label, points: this.points, restore});
    this.points = points;
    this.resume();
  }

  // Hit-test the displayed spans in pixels. Correct for perspective when
  // converting the screen fraction back to a position on the 3D segment.
  protected nearestOnScreen([x, y]: Point, segments: BoundarySpan[], limit: number) {
    let hit: CurveEndpoint | undefined;
    for (const [i, segment] of segments.entries()) {
      let [ax, ay, aw] = this.viewport.projectToClient(segment[0]);
      for (let j = 1; j < segment.length; j++) {
        const [bx, by, bw] = this.viewport.projectToClient(segment[j]);
        const dx = bx - ax, dy = by - ay;
        const t = Math.max(0, Math.min(1, ((x-ax)*dx + (y-ay)*dy) / (dx*dx + dy*dy || 1)));
        const distance = Math.hypot(x - ax - t*dx, y - ay - t*dy);
        if (aw > 0 && bw > 0 && distance < limit) {
          limit = distance;
          const fraction = t*aw / ((1-t)*bw + t*aw);
          const f = segment.fractions;
          hit = {segment: i, parameter: f ? f[j-1]+fraction*(f[j]-f[j-1]) : (j-1+fraction)/(segment.length-1)};
        }
        ax = bx; ay = by; aw = bw;
      }
    }
    return hit;
  }

  pick({client, world, meshKey, meshSample}: Hit, interior: boolean, start = 0, end?: number) {
    if (!world || !meshKey || this.cancelDrag) return;
    this.removePending();
    const points = this.points.slice();
    const hit = !interior && this.nearestOnScreen(client, this.segments, 6);
    if (hit && points[start+hit.segment].edgeToNext) return;
    const index = interior ? points.length : hit ? start+hit.segment+1 : end ?? this.boundary.length;
    points.splice(index, 0, {position: world, meshKey, sharp: false, interior, guide: this.guide(meshSample,world)});
    this.commit("Add point", points);
  }

  protected clearPending() {
    const pending = this.pending;
    if (pending) window.clearTimeout(pending.timer);
    this.pending = undefined;
    return pending?.point;
  }

  protected removePending() {
    const point = this.clearPending();
    if (point) this.commit("Remove point", this.points.filter(p => p !== point));
  }

  protected dragPoint(point: BoundaryPoint, [x, y]: Point, key?: string): BoundaryPoint | undefined {
    const hit = this.viewport.meshPointAt(x, y, key);
    if (hit) return {...point, position: hit.position, meshKey: hit.meshKey, guide: this.guide(hit.meshSample,hit.position)};
  }

  private start(event: PointerEvent, point: BoundaryPoint) {
    if (event.button !== 0 || this.cancelDrag) return;
    event.preventDefault();
    const pointer = event.pointerId;
    const doubleClick = this.pending?.point === point;
    if (doubleClick) this.clearPending();
    else this.removePending();
    // A pending removal can shift the index of the pressed marker.
    const pin = this.pins[this.points.indexOf(point)];
    if (!pin) return;
    const button = pin.inputs![0].element;
    const [x, y] = this.viewport.projectToClient(pin.origin);
    let dragged = false;
    let key = point.meshKey;
    const move = (e: PointerEvent) => {
      if (e.pointerId !== pointer) return;
      const dx = e.clientX - event.clientX, dy = e.clientY - event.clientY;
      if (!dragged && Math.hypot(dx, dy) <= 4) return;
      dragged = true;
      const moved = this.dragPoint(point, [x + dx, y + dy], key);
      if (!moved) return;
      key = moved.meshKey;
      pin.origin = moved.position;
      this.moving = this.points.map(p => p === point ? moved : p);
      this.draw();
      this.changed(true);
    };
    const escape = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopImmediatePropagation();
        finish(true);
      }
    };
    const finish = (cancelled: boolean) => {
      this.cancelDrag = undefined;
      button.onpointermove = button.onpointerup = button.onpointercancel = button.onlostpointercapture = null;
      window.removeEventListener("keydown", escape, true);
      if (button.hasPointerCapture(pointer)) button.releasePointerCapture(pointer);
      const moved = this.moving;
      this.moving = undefined;
      if (cancelled || dragged && !moved) this.resume();
      else if (moved) this.commit("Move point", moved);
      else if (doubleClick || point.anchor) this.toggle(point);
      else {
        // Keep the marker available for a second press before removing it.
        this.pending = { point, timer: window.setTimeout(() => this.removePending(), 400) };
        this.changed();
      }
    };
    this.cancelDrag = () => finish(true);
    button.onpointermove = move;
    button.onpointerup = e => { if (e.pointerId === pointer) { move(e); finish(false); } };
    button.onpointercancel = button.onlostpointercapture = e => { if (e.pointerId === pointer) finish(true); };
    window.addEventListener("keydown", escape, true);
    button.setPointerCapture(pointer);
  }

  protected toggle(point: BoundaryPoint) {
    if (point.interior && this.curved) { this.changed(); return; }
    this.commit("Change point type", this.points.map(p => p === point ? {...p, sharp: !p.sharp} : p));
  }

  protected polyline(segments: WorldPoint[][]) {
    return segments.flatMap((s, i) => i ? s.slice(1) : s);
  }

  protected draw() {
    this.segments = boundarySegments(this.boundary);
    const line = this.polyline(this.segments);
    this.viewport.setDraftLines(line.length ? [{points: line}] : [], editorTheme.definition.colors.measureSelection);
  }

  suspend() {
    this.cancelDrag?.();
    this.removePending();
  }

  resume() {
    let interior = 0;
    this.pins = this.points.map((point, i): ToolHandle => {
      const button = this.pins[i]?.inputs![0].element ?? document.createElement("button");
      button.setAttribute("type", "button");
      button.className = point.interior ? "boundary-point surface-point" : "boundary-point";
      button.removeAttribute("aria-pressed");
      button.dataset.sharp = String(point.sharp);
      const label = point.interior ? "Surface point " + (++interior) : (point.sharp ? "Sharp" : "Smooth") + " boundary point " + (i + 1);
      button.setAttribute("aria-label", label);
      button.onpointerdown = e => this.start(e, point);
      button.onclick = e => { if (!e.detail) { this.clearPending(); this.toggle(point); } };
      button.onkeydown = e => {
        if (e.key === "Delete" || e.key === "Backspace") {
          e.preventDefault();
          this.clearPending();
          this.commit("Remove point", this.points.filter(p => p !== point));
        }
      };
      return {
        id: "boundary-" + i, style: "point", kind: "length", label, origin: point.position,
        direction: [1,0,0], tangent: [0,1,0], value: 0, unit: "mm",
        inputs: [{element: button, offset: [0,0]}], change() {},
      };
    });
    this.viewport.setHandles(this.pins);
    this.draw();
    this.changed();
  }
}
