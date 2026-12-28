import type { PointRef, SketchEntityRef, AxisRef, EdgeRef, LineRef, FaceRef, RegionRef, VertexRef } from "@pamatcad/sdk";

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
