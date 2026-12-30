import type { BodyProxy, SketchProxy, PointRef, SketchEntityRef, AxisRef, EdgeRef, LineRef, FaceRef, RegionRef, VertexRef } from "@pamatcad/sdk";
import { Vector3 } from "three";

export type SelectionItem = { partPath?: string; datum?: import("@pamatcad/sdk").PartDatum } & (
  | { kind: "helix"; id:string }
  | { kind: "point"; ref: PointRef }
  | { kind: "sketchPoint"; ref: SketchEntityRef }
  | { kind: "axis"; ref: AxisRef }
  | { kind: "region"; ref: RegionRef }
  | { kind: "face"; ref: FaceRef; revision: string }
  | { kind: "sketchCurve"; ref: LineRef }
  | { kind: "edge"; ref: EdgeRef }
  | { kind: "vertex"; ref: VertexRef }
  | { kind: "body"; id: string; booleanTool?: boolean; triangle?: number; region?: number }
  | { kind: "sketch"; id: string }
  | { kind: "plane"; id: string });
export type SelectionFilter = "sheetFaces" | "align" | "bendLine" | "trimRegions" | "calibration" | "planes" | "meshRegions" | "slotSamples" | "slotWalls" | "slotCutoff" | "paintTriangles" | "meshSamples" | "parts" | "sharedEdges" | "surfaceEdges" | "surfaceProfiles" | "planarSketches" | "all" | "profiles" | "faces" | "bodies" | "solidBodies" | "regions" | "axis" | "support" | "splitCutters" | "curves" | "points" | "circle" | "fillet" | "chamfer" | "offsetFace" | "moveFaces" | "shellFaces" | "measure" | "none";

export function selectionKey(item: SelectionItem): string {
  if (item.kind === "body" && item.region !== undefined) return "meshRegion:" + item.id + ":" + item.region;
  if (item.kind === "body" && item.triangle !== undefined) return "triangle:" + item.id + ":" + item.triangle;
  if ("id" in item) return item.kind + ":" + item.id;
  if (item.kind === "point") return "point:" + item.ref.id;
  if (item.kind === "sketchPoint") return "sketchPoint:" + item.ref.sketchId + ":" + item.ref.id;
  if (item.kind === "axis") return "axis:" + item.ref.id;
  if (item.kind === "sketchCurve") return "sketchCurve:" + item.ref.sketchId + ":" + item.ref.id;
  if (item.kind === "region") return "region:" + item.ref.sketchId + ":" + item.ref.id;
  if (item.kind === "vertex") return "vertex:" + item.ref.bodyId + ":" + item.ref.vertexId;
  if (item.kind === "edge") return "edge:" + item.ref.bodyId + ":" + item.ref.edgeId;
  if ("faceKey" in item.ref) return "face:" + item.ref.sceneId + ":" + item.ref.faceKey;
  return "face:" + item.ref.bodyId + ":" + ("faceId" in item.ref ? item.ref.faceId : JSON.stringify(item.ref.origin));
}

export function selectionOwner(item: SelectionItem): string {
  return "id" in item ? item.id : (item.kind === "axis" || item.kind === "point") ? item.ref.id : (item.kind === "region" || item.kind === "sketchCurve" || item.kind === "sketchPoint") ? item.ref.sketchId : item.ref.bodyId;
}

/** Keep the picked curve first, as the kernel uses its direction to traverse the path. */
export function tangentChain(seed: SelectionItem, source: SketchProxy | BodyProxy): SelectionItem[] {
  const chain = [seed];
  if (selectionOwner(seed) !== ("sketch" in source ? source.sketch.id : source.body.id)) return chain;
  const toleranceSq = "sketch" in source ? 1e-14 : 1e-12, limit = -Math.cos(Math.PI / 180);
  const curves: { item: SelectionItem; ends: { point: Vector3; tangent: Vector3 }[] }[] = [];
  const append = (item: SelectionItem, count: number, sample: (i: number) => Vector3) => {
    if (count < 2 || sample(0).distanceToSquared(sample(count - 1)) <= toleranceSq) return;
    const ends = [1, -1].map(step => {
      const i = step === 1 ? 0 : count - 1, point = sample(i);
      const tangent = sample(i + step).sub(point);
      if (count > 2) {
        // The tangent of the circle through the first three samples also works for unequal spacing.
        const chord = sample(i + 2 * step).sub(point);
        if (chord.lengthSq()) tangent.addScaledVector(chord, -tangent.lengthSq() / chord.lengthSq());
      }
      return { point, tangent: tangent.normalize() };
    });
    curves.push({ item, ends });
  };
  if ("sketch" in source) {
    for (const curve of source.curves) {
      append({kind: "sketchCurve", ref: curve.entity, partPath: seed.partPath}, curve.points.length, i => new Vector3(...curve.points[i]));
    }
  } else {
    for (const edge of source.edges) {
      if (!edge.closed) append({kind: "edge", ref: edge.edge, partPath: seed.partPath}, edge.pointCount,
        i => new Vector3().fromArray(source.edgePoints, (edge.firstPoint + i) * 3));
    }
  }
  const first = curves.find(c => selectionKey(c.item) === selectionKey(seed));
  if (!first) return chain;
  const used = new Set([first]);
  for (const start of first.ends) {
    let end = start;
    while (true) {
      let next: typeof first | undefined, side = 0;
      for (const curve of curves) {
        if (used.has(curve)) continue;
        const index = curve.ends.findIndex(e => e.point.distanceToSquared(end.point) <= toleranceSq && e.tangent.dot(end.tangent) <= limit);
        if (index < 0) continue;
        if (next) { next = undefined; break; }
        next = curve;
        side = index;
      }
      if (!next) break;
      chain.push(next.item);
      used.add(next);
      end = next.ends[1 - side];
      if (end.point.distanceToSquared(first.ends[1].point) <= toleranceSq && start === first.ends[0]) return chain;
    }
  }
  return chain;
}

export function accepts(filter: SelectionFilter, item: SelectionItem): boolean {
  return filter === "all" || (filter === "align" && !["region","body","sketch"].includes(item.kind)) || (filter === "planes" && item.kind === "plane") ||
    ((filter === "surfaceEdges" || filter === "sharedEdges") && item.kind === "edge") ||
    (filter === "surfaceProfiles" && (accepts("curves", item) || accepts("profiles", item))) ||
    ((filter === "trimRegions" || filter === "slotSamples" || filter === "meshRegions") && item.kind === "body") ||
    (filter === "slotWalls" && item.kind === "face") ||
    (filter === "slotCutoff" && (item.kind === "plane" || item.kind === "face" || item.kind === "body" && item.triangle !== undefined)) ||
    ((filter === "slotSamples" || filter === "meshSamples") && item.kind === "point" && item.ref.sceneId === "preview") ||
    (filter === "bendLine" && item.kind === "sketchCurve") ||
    (filter === "planarSketches" && ["sketchCurve", "sketch"].includes(item.kind)) ||
    (filter === "measure" && ["point", "sketchPoint", "vertex", "edge", "face"].includes(item.kind)) ||
    (filter === "fillet" && (item.kind === "edge" || item.kind === "face")) || (filter === "chamfer" && item.kind === "edge") || (filter === "points" && ["point", "sketchPoint", "vertex"].includes(item.kind)) || (filter === "curves" && ["sketchCurve", "edge", "helix"].includes(item.kind)) || (filter === "circle" && ["sketchCurve", "edge", "face"].includes(item.kind)) || (filter === "axis" && ["axis", "sketchCurve", "edge"].includes(item.kind)) || (filter === "regions" && ["region", "sketch"].includes(item.kind)) || (filter === "profiles" && ["region", "sketch", "face"].includes(item.kind)) ||
    ((filter === "support" || filter === "splitCutters") && ["plane", "face"].includes(item.kind)) || ((filter === "faces" || filter === "sheetFaces" || filter === "shellFaces" || filter === "moveFaces" || filter === "offsetFace") && item.kind === "face") || ((filter === "bodies" || filter === "solidBodies") && item.kind === "body");
}

export function changeSelection(current: SelectionItem[], item: SelectionItem | undefined, additive: boolean): SelectionItem[] {
  if (!item) return additive ? current : [];
  if (!additive) return [item];
  const key = selectionKey(item);
  return current.some((selected) => selectionKey(selected) === key)
    ? current.filter((selected) => selectionKey(selected) !== key) : [...current, item];
}
