import { CamWorkspace } from "./cam/workspace";
let cam: CamWorkspace | undefined;
import { MeasureTool } from "./tools/measure";
import {NewPartTool} from "./tools/new-part";
import {choosePart,datumId,datumItem,datumKinds,datumNames,partOccurrences,previewOccurrences,previewSketches,type PartOccurrence} from "./parts";
import { showProperties } from "./materials";
import type {SolidMaterial,PhysicalQuery,Parts,PartAction,RemoveTarget} from "@pamatcad/sdk";
import { ConstructionTool, initConstructionRibbon, constructionTools } from "./tools/construction";
import type { ConstructionDefinition } from "@pamatcad/sdk";
import "./style.css";
import { showDiagnostics } from "./runtime/diagnostics";
import wordmarkUrl from "../../../doc/media/logo-letters.svg?url";
import extrudeIcon from "../../../doc/api/command/solid/extrude/icon.svg?raw";
import filletIcon from "./icons/fillet.svg?raw";
import { FilletTool } from "./tools/fillet";
import meshTessellateIcon from "./icons/mesh-tessellate.svg?raw";
import { MeshTessellateTool } from "./tools/mesh-tessellate";
import { MeshFitSurfaceTool, isMeshFit, type MeshFitKind } from "./tools/mesh-fit-surface";
import meshFitFlatSurfaceIcon from "./icons/mesh-fit-flat-surface.svg?raw";
import meshFitCurvedSurfaceIcon from "./icons/mesh-fit-curved-surface.svg?raw";
import { MeshPointsToPlaneTool } from "./tools/mesh-points-to-plane";
import meshPointsToPlaneIcon from "./icons/mesh-points-to-plane.svg?raw";
import meshPointsToPerpendicularPlaneIcon from "./icons/mesh-points-to-perpendicular-plane.svg?raw";
import meshPointsToParallelPlaneIcon from "./icons/mesh-points-to-parallel-plane.svg?raw";
import { MeshCrossSectionsTool } from "./tools/mesh-cross-sections";
import meshCrossSectionsIcon from "./icons/mesh-cross-sections.svg?raw";
import meshParallelPlanesIcon from "./icons/mesh-parallel-planes.svg?raw";
import meshRegionDisplayIcon from "./icons/mesh-region-display.svg?raw";
import { MeshRegionsTool, regionKinds, isRegionTool, legacyRegionKind, type RegionKind } from "./tools/mesh-regions";
import meshSimplifyIcon from "./icons/mesh-simplify.svg?raw";
import meshOrientIcon from "./icons/mesh-orient.svg?raw";
import meshCalibrateIcon from "./icons/mesh-calibrate.svg?raw";
import meshScaleIcon from "./icons/mesh-scale.svg?raw";
import { MeshTransformTool, type MeshTransformKind, isMeshTransform } from "./tools/mesh-transform";
import { MeshSimplifyTool } from "./tools/mesh-simplify";
import shellIcon from "./icons/shell.svg?raw";
import offsetFaceIcon from "./icons/offset-face.svg?raw";
import { ShellTool } from "./tools/shell";
import { OffsetFaceTool } from "./tools/offset-face";
import { IntersectSketchTool } from "./tools/intersect-sketch";
import { BooleanTool } from "./tools/boolean";
import booleanIcon from "./icons/boolean.svg?raw";
import { bodyLabel, bodyMetadata, selectGeometry } from "./geometry-selector";
import { SurfaceExtrudeProfile, SurfaceTool, surfaceKinds, isSurfaceTool, type SurfaceKind } from "./tools/surface";
import { SplitBodyTool } from "./tools/split-body";
import type { WebExportSettings } from "./web-config";
import { publishDialog } from "./tools/publish";
import { exportContents, ExportTool, rememberExportFormat, saveExport, type ExportKind } from "./tools/export";
import splitBodyIcon from "./icons/split-body.svg?raw";
import chamferIcon from "./icons/chamfer.svg?raw";
import { ChamferTool } from "./tools/chamfer";
import helixIcon from "./icons/helix.svg?raw";
import coilIcon from "./icons/coil.svg?raw";
import threadIcon from "./icons/thread.svg?raw";
import sweepIcon from "./icons/sweep.svg?raw";
import { AssemblyTool, activeRevolute, assemblyLabel, assemblyLabels, assemblyPaths, canDrive, isAssemblyTool, jointMarkers, type AssemblyToolKind } from "./tools/assembly";
import { AlignTool } from "./tools/align";
import { SolidPatternTool, patternSources, type MoveDisplay } from "./tools/solid-pattern";
import { LoftTool } from "./tools/loft";
import loftIcon from "./icons/loft.svg?raw";
import { HelicalTool } from "./tools/helical";
import { SweepTool } from "./tools/sweep";
import revolveIcon from "./icons/revolve.svg?raw";
import sketchIcon from "./icons/sketch.svg?raw";
import { Body, Core, Sketch, Scene, type BodyProxy, type ExportTarget, type SketchProxy, type TimelineEntry, type TimelineStatus, type SketchSupport } from "@pamatcad/sdk";
import { editorTransport, modelingMethods } from "./runtime/transport";
import { appendOutput, appendTimelineLog, initOutputDock, logCommand, setConsoleEnabled, updateSceneTree, captureOutput, restoreOutput, type OutputState } from "./dock";
import { Viewport, type Point, type Rectangle, type ViewState } from "./viewport";
import { initSceneBrowser, type BrowserTab, type TreeNode } from "./scene-browser";
import { editorTheme, updateSelectChevron } from "./theme";
import chevronIcon from "./icons/tree-chevron.svg?raw";
import { confirmAction } from "./confirmation";
import { initStatusLine } from "./status-line";
import { initMenu } from "./menu";
import { captureScreenshot, saveScreenshot } from "./screenshot";
import { initDocumentTabs } from "./documents";
import { createDocumentStorage, type DocumentStorage, type StoredDocument, type RecentDocument } from "./files/storage";
import { chooseBrowserFile, downloadFile as downloadBrowserFile, fileBase64 } from "./files/browser-file";
import { initHome } from "./files/home";
import { storeDialog, storeColor, promptName, type StoreActions, type SaveChoice } from "./files/store-browser";
import { resetUiSettings } from "./ui-settings";
import { readDefaultMaterial, readDefaultUnits } from "./settings";
import { initDoubleTaps, shortcutAction } from "./shortcuts";
import { unitScale } from "./formula-input";
import { selectionKey, selectionOwner, changeSelection, tangentChain, type SelectionItem } from "./selection";
import { SketchTool } from "./tools/sketch";
import { RevolveTool } from "./tools/revolve";
import { ExtrudeTool } from "./tools/extrude";
import type { Review, Step } from "./mcp";
import { initToolWindow, type ToolInput, type ToolWindowState } from "./tool-window";
import { sheetTool } from "./tools/sheet-metal";
import { initRibbon, type Workbench } from "./ribbon";
import { initParameters } from "./parameters";
import { initTooltips } from "./tooltips";
import { CutWithPinsTool } from "./tools/cut-with-pins";
import { SlotSupportTool, supportKinds, isSupport, type SupportKind } from "./tools/slot-support";
import { initTimeline, featureIcons, timelineCommandName } from "./timeline";
import { initInspectors } from "./inspectors";

const el = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const button = (id: string) => el<HTMLButtonElement>(id);
const message = (value: unknown) => (value instanceof Error ? value.message : String(value));
const desktop = import.meta.env.MODE === "desktop";
let viewport: Viewport;
let busy = false;
let sheetSelection:SelectionItem[]|undefined;
let sheetPick: ((item: SelectionItem, additive: boolean) => void) | undefined;
let pendingPreview = false;
let pendingRequests = 0;
let stopConsole: (() => void) | undefined;

type EditorDocument = {
  webConfig?: WebExportSettings;
  actionHistory?: Awaited<ReturnType<Scene["history"]["status"]>>;
  actionHistoryRequest?: number;
  historyDirty?: boolean;
  gestureActive?: boolean;
  savedFile?: RecentDocument;
  uploadFingerprint?: string;
  modified?: boolean;
  displayName?: string;
  recoveryId?: string;
  saveQueue?: Promise<void>;
  driveAutosavePending?: boolean;
  workbench: Workbench;
  sketchReturn?: Workbench;
  regionDisplay?: import("./viewport").RegionDisplay;
  scene: Scene;
  entries: TimelineEntry[];
  assembly?: import("@pamatcad/sdk").Feature[];
  joints?: {markers:ReturnType<typeof jointMarkers>;coordinates:import("@pamatcad/sdk").AssemblyResult["coordinates"]};
  openSheets?: Map<string,string>;
  timelineStatus?: TimelineStatus;
  timelineSelected?: string;
  timelineHighlight?: { id: string; items: SelectionItem[] };
  parts?: Parts;
  occurrences?: PartOccurrence[];
  activePartPath?: string;
  selectedPartPath?: string;
  navigatorSelection?: string[];
  placementContext?: { previous?: string };
  timelineRelated?: string[];
  partFilter?:Set<string>;
  logSequence?: number;
  sketches: Map<string, SketchProxy>;
  proxies: Map<string, BodyProxy>;
  materials?: Map<string,SolidMaterial>;
  selection: SelectionItem[];
  solidTool?: AssemblyTool | AlignTool | SurfaceTool | CutWithPinsTool | SlotSupportTool | NewPartTool | ExtrudeTool | RevolveTool | LoftTool | SweepTool | HelicalTool | SolidPatternTool | FilletTool | ChamferTool | MeshTessellateTool | MeshCrossSectionsTool | MeshPointsToPlaneTool | MeshRegionsTool | MeshTransformTool | MeshFitSurfaceTool | MeshSimplifyTool | ShellTool | OffsetFaceTool | SplitBodyTool | BooleanTool | IntersectSketchTool | ConstructionTool;
  featureEdit?: {cursor: number; selection: SelectionItem[]; objectTab: BrowserTab; activePartPath?:string};
  sketchTool?: SketchTool;
  exportTool?: ExportTool;
  measureTool?: MeasureTool;
  toolWindow?: ToolWindowState;
  objectTab: BrowserTab;
  hiddenObjects: Set<string>;
  visibleOrigins?: Set<string>;
  autoHiddenOriginals?: Set<string>;
  shownOriginals?: Set<string>;
  tool?: SurfaceKind | AssemblyToolKind | "align" | "sketch" | "extrude" | "revolve" | "loft" | "helix" | "coil" | "thread" | "sweep" | "fillet" | "chamfer" | "cutWithPins" | SupportKind | "meshTessellate" | "meshPointsToParallelPlane" | "meshPointsToPerpendicularPlane" | "meshPointsToPlane" | "meshCrossSections" | "meshParallelPlanes" | RegionKind | MeshTransformKind | MeshFitKind | "meshSimplify" | "shell" | "offsetFace" | "splitBody" | "boolean" | "intersectSketch" | "pattern" | "construction" | "part" | "export" | "measure";
  anchor?: Point;
  drawing: boolean;
  draft?: Rectangle;
  previewOwner?: EditorDocument["solidTool"];
  previewBodies: BodyProxy[];
  previewRemoved: string[];
  previewMove?: MoveDisplay;
  panel: Node[];
  view?: ViewState;
  output?: OutputState;
  status: string;
};
const documents = new Map<string, EditorDocument>();
let mcp: Awaited<ReturnType<typeof import("./mcp").initMcp>> | undefined;
let mcpTool: { selection: SelectionItem[]; editable: boolean; decide(apply: boolean): void } | undefined;
const mcpRefresh = new Set<string>();
const mcpClosed = new Set<string>();
let activeDocument: EditorDocument | undefined;
let nextDocument = 0;
let documentTabs: ReturnType<typeof initDocumentTabs>;
let documentStorage: DocumentStorage;
let home: ReturnType<typeof initHome>;
let browser: ReturnType<typeof initSceneBrowser>;
let menu: ReturnType<typeof initMenu>;
let timeline: ReturnType<typeof initTimeline>;
let toolWindow: ReturnType<typeof initToolWindow>;
let ribbon: ReturnType<typeof initRibbon>;
const status = (text: string) => {
  // A formula error already has an accessible message in the active tool.
  if (text && activeDocument?.solidTool && [...el("tool-panel").querySelectorAll<HTMLTextAreaElement>(
    'textarea[aria-invalid="true"]')].some(field => field.validationMessage === text)) text = "";
  el("status").textContent = text;
  if (activeDocument) activeDocument.status = text;
};

const transport = editorTransport((method, params) => {
  // Idle maintenance should not fill the command log.
  if (method === "core.performance" && (params as {collectCache?: boolean}).collectCache) return;
  // Claim the preview when the modeling command leaves the editor, not on
  // tool open or on a dependent read. Cancellation can race a later tool.
  if (activeDocument?.solidTool && (params as {preview?: boolean})?.preview &&
      method !== "scene.getProxyFor" && method !== "sketch.getProxy" && method !== "sketch.state") {
    activeDocument.previewOwner = activeDocument.solidTool;
  }
  const logged = method === "scene.open" ? { base64: "<PamatCAD archive>" }
    : method === "solid.import" || method==="mesh.import" && !!(params as {base64?:string})?.base64 ? { ...(params as object), base64: "<import file>" } : params;
  return logCommand(method, logged);
}, (method, input, result) => {
  const params = input as {sceneId?:string;body?:{sceneId:string};sketch?:{sceneId:string};profile?:unknown;edges?:{sceneId?:string;edge?:{sceneId:string}}[];preview?:boolean;apply?:boolean};
  if (params.preview || method === "scene.timeline.mutate" && !params.apply) return;
  if (params.sketch && method.startsWith("sketch.")) {
    const doc = documents.get(params.sketch.sceneId);
    if (doc) {
      if (method === "sketch.gesture.begin") doc.gestureActive = true;
      if (method === "sketch.gesture.finish" || method === "sketch.gesture.cancel") doc.gestureActive = false;
      // The core only records a history entry when the gesture ends.
      if (doc.gestureActive) return;
    }
  }
  const documentChange = modelingMethods.has(method) || [
    "body.setMaterial", "solid.import", "sketch.complete", "cam.setup", "cam.edit", "cam.pocket", "cam.contour",
    "scene.remove", "scene.construction.resizePlane", "scene.parameters.change", "scene.features.metadata",
    "scene.timeline.mutate", "scene.timeline.branches.create", "scene.timeline.branches.activate",
    "scene.timeline.recompute", "scene.timeline.replay",
  ].includes(method);
  // In-progress sketch edits affect undo history. Only Finish commits the sketch.
  if (!documentChange && !/^sketch\.(create|cancel|gesture\.(finish|cancel)|settings|recompute|remove|construction|project|transform|primitives\.add|patterns\.(add|update)|texts\.(update|explode)|constraints\.add|dimensions\.(add|update)|curves\.modify|splines\.(join|setHandleMode)|support\.update)$/.test(method)) return;
  if (method === "scene.timeline.recompute" && !(result as {success:boolean}[]).some(r=>r.success) ||
      method === "scene.timeline.replay" && !(result as {success:boolean}).success) return;
  const profile = Array.isArray(params.profile) ? params.profile[0] : params.profile;
  const sceneId = params.sceneId ?? params.body?.sceneId ?? params.sketch?.sceneId ?? (profile as {sceneId?:string}|undefined)?.sceneId ?? params.edges?.[0]?.sceneId ?? params.edges?.[0]?.edge?.sceneId ?? activeDocument?.scene.id;
  const doc = sceneId ? documents.get(sceneId) : undefined;
  if (!doc) return;
  // A script can switch branches more than once before the timeline refreshes.
  // Only use the displayed branch to suppress a no-op on a clean document.
  if (method === "scene.timeline.branches.activate" && !doc.modified && doc.timelineStatus?.branch === (result as TimelineStatus).branch) return;
  if (busy && doc === activeDocument) doc.historyDirty = true;
  else void refreshActionHistory(doc).catch(error => appendOutput(message(error), true));
  if (documentChange) {
    doc.modified = true;
    // The engine serializes archive generation and viewport reads. Finish
    // refreshing the committed drive before requesting its recovery archive.
    if (method === "assembly.drive" && busy && doc === activeDocument && doc.tool === "assemblyDrive") {
      doc.driveAutosavePending = true;
    } else queueAutosave(doc);
    controls();
  }
}, count => {
  pendingRequests = count;
  updateWaitingCursor();
}, {interactive: () => !!(activeDocument?.sketchTool || activeDocument?.solidTool || sheetPick)});
const core = new Core(transport);

function updateWaitingCursor() {
  const waiting = (busy && !sheetPick) || pendingPreview;
  document.documentElement.toggleAttribute("data-waiting", waiting || pendingRequests > 0);
  el("progress").hidden = !waiting;
}

function controls() {
  if (!busy && !pendingPreview) {
    for (const id of mcpClosed) {
      mcpClosed.delete(id);
      removeDocument(id);
    }
  }
  updateWaitingCursor();
  const doc = activeDocument;
  const openStatus=button("sheet-open-status");
  openStatus.hidden=!doc?.openSheets?.size || doc.workbench!=="sheetMetal" || !!doc.tool || !!sheetPick;
  openStatus.disabled=busy || pendingPreview;
  cam?.activate(doc?.workbench==="cam" && !doc.tool ? doc : undefined);
  const unavailable = !doc?.timelineStatus?.canCreate;
  button("parameters").disabled = !!mcpTool || busy || !doc || !!doc.sketchTool?.blocking;
  button("new-sketch").disabled = unavailable || busy || pendingPreview || !doc || !!doc.tool;
  button("extrude").disabled = unavailable || busy || pendingPreview || !doc || !!doc.tool;
  button("revolve").disabled = button("extrude").disabled;
  if (ribbon) {
    button("intersectSketch").disabled = button("extrude").disabled ||
      [...doc?.sketches.values() ?? []].filter(s => !s.spatial).length < 2;
    button("intersectSketch").setAttribute("aria-pressed", String(doc?.tool === "intersectSketch"));
  }
  button("pattern-meshMove").disabled=button("extrude").disabled || ![...doc?.proxies.values() ?? []].some(p=>p.meshName!==undefined);
  const pattern = doc?.solidTool instanceof SolidPatternTool ? doc.solidTool.kind : undefined;
  for (const id of ["pattern-meshImport", "solid-meshImport"]) {
    button(id).disabled = button("extrude").disabled;
    button(id).setAttribute("aria-pressed", String(pattern === "meshImport"));
  }
  button("pattern-meshMove").setAttribute("aria-pressed", String(pattern === "meshMove"));
  for(const kind of Object.keys(assemblyLabels) as AssemblyToolKind[]){
    const available=kind==="assemblyInterference" ? !!doc&&[...doc.proxies.values()].some(p=>p.kind==="solid") : kind==="assemblyDrive" ?
      doc?.assembly?.some(f=>canDrive(f.operation)) :
      kind==="assemblyMotionLink"||kind==="assemblyGuidedChain" ? (doc?.assembly?.filter(activeRevolute).length??0)>=2 :
      kind==="assemblyFlexibility" ? doc?.occurrences?.some(o=>o.parentPath) :
      kind==="assemblyRigidGroup" ? (doc?.occurrences?.length??0)>1 : !!doc?.occurrences?.length;
    button(kind).disabled=button("extrude").disabled||!available;
    button(kind).setAttribute("aria-pressed",String(doc?.tool===kind));
  }
  button("align").disabled=button("extrude").disabled || !doc || (![...doc.proxies.values()].some(p=>p.kind==="solid") && !doc.occurrences?.length);
  button("align").setAttribute("aria-pressed",String(doc?.tool==="align"));
  const hasPatternSources = !!doc && (doc.proxies.size > 0 || doc.entries.slice(0,doc.timelineStatus?.cursor).some(e=>patternSources.has(e.type)));
  for (const command of document.querySelectorAll<HTMLButtonElement>("[data-solid-pattern]")) {
    const kind=command.dataset.solidPattern;
    command.setAttribute("aria-pressed", String(pattern === kind));
    const available=hasPatternSources || (kind==="move" || kind==="mirror") && !!doc?.occurrences?.length || kind==="move" && !!doc?.sketches.size;
    command.disabled=button("extrude").disabled || !available;
  }
  for (const command of document.querySelectorAll<HTMLButtonElement>("[data-part-command]")) {
    if (command.dataset.partCommand === "create") command.setAttribute("aria-pressed", String(doc?.tool === "part"));
    command.disabled = button("extrude").disabled || command.dataset.partCommand !== "create" && !doc?.occurrences?.length;
  }
  button("loft").disabled = button("extrude").disabled;
  button("sweep").disabled = button("extrude").disabled;
  button("fillet").disabled = button("extrude").disabled || ![...doc?.proxies.values() ?? []].some(p=>p.kind!=="surface");
  button("cutWithPins").disabled = button("fillet").disabled;
  for (const kind of supportKinds) button(kind).disabled = button("fillet").disabled;
  button("meshTessellate").disabled = button("extrude").disabled ||
    ![...doc?.proxies.values() ?? []].some(p => p.kind === "solid");
  button("meshFitFlatSurface").disabled = button("meshFitCurvedSurface").disabled = button("pattern-meshMove").disabled;
  button("meshPointsToPlane").disabled = button("pattern-meshMove").disabled;
  button("meshPointsToPerpendicularPlane").disabled = button("pattern-meshMove").disabled;
  button("meshPointsToParallelPlane").disabled = button("pattern-meshMove").disabled;
  button("meshCrossSections").disabled = button("meshParallelPlanes").disabled = button("pattern-meshMove").disabled;
  const hasRegions = [...doc?.proxies.values() ?? []].some(p => p.regions);
  for (const kind of regionKinds) {
    const needsRegions = kind !== "meshGenerateRegions" && kind !== "meshCreateRegion";
    button(kind).disabled = button("pattern-meshMove").disabled || (needsRegions && !hasRegions);
    button(kind).setAttribute("aria-pressed", String(doc?.tool === kind));
  }
  button("meshRegionDisplay").disabled = button("pattern-meshMove").disabled || !hasRegions;
  const displayName = doc?.regionDisplay === "regions" ? "Region colors" : doc?.regionDisplay === "surfaces" ? "Surface types" : "Normal";
  const display = button("meshRegionDisplay");
  const displayLabel = display.querySelector(".ribbon-command-label")!;
  if (!display.dataset.tooltipDescription || displayLabel.textContent !== displayName) {
    displayLabel.textContent = displayName;
    const currentMode = displayName === "Normal" ? "normal shading" : displayName.toLowerCase();
    display.dataset.tooltipDescription = `Cycle between normal shading, individual region colors and surface type colors. Now showing ${currentMode}.`;
  }
  display.setAttribute("aria-pressed", String(!!doc?.regionDisplay && doc.regionDisplay !== "normal"));
  button("meshScale").disabled = button("pattern-meshMove").disabled;
  button("meshCalibrate").disabled = button("pattern-meshMove").disabled;
  button("meshOrient").disabled = button("pattern-meshMove").disabled;
  button("meshSimplify").disabled = button("extrude").disabled ||
    ![...doc?.proxies.values() ?? []].some(p => p.meshName !== undefined && p.triangles.length > 300);
  button("shell").disabled = button("extrude").disabled || ![...doc?.proxies.values() ?? []].some(p => p.kind === "solid");
  button("helix").disabled = button("coil").disabled = button("extrude").disabled;
  button("thread").disabled = button("fillet").disabled;
  button("offsetFace").disabled = button("fillet").disabled;
  button("measure").disabled = busy || pendingPreview || !doc || !!doc.tool;
  button("boolean").disabled = button("extrude").disabled ||
    [...doc?.proxies.values() ?? []].filter(p => p.kind === "solid").length < 2;
  for(const kind of surfaceKinds) {
    button(kind).disabled=button("extrude").disabled;
    button(kind).setAttribute("aria-pressed",String(doc?.tool===kind));
  }
  button("surface-sketch").disabled=button("new-sketch").disabled;
  button("splitBody").disabled = button("fillet").disabled;
  button("chamfer").disabled = button("fillet").disabled;
  for (const command of document.querySelectorAll<HTMLButtonElement>(".ribbon [data-construction]")) {
    command.disabled = button("extrude").disabled;
    command.setAttribute("aria-pressed", String(doc?.solidTool instanceof ConstructionTool && doc.solidTool.kind === command.dataset.construction));
  }
  for (const [id, name] of [
    ["new-sketch", "sketch"],
    ["extrude", "extrude"], ["revolve", "revolve"], ["helix","helix"], ["coil","coil"], ["thread","thread"], ["sweep", "sweep"], ["loft","loft"], ["fillet", "fillet"], ["chamfer", "chamfer"], ["cutWithPins", "cutWithPins"], ...supportKinds.map(kind => [kind,kind] as const), ["meshTessellate", "meshTessellate"], ["meshPointsToPlane", "meshPointsToPlane"], ["meshPointsToPerpendicularPlane", "meshPointsToPerpendicularPlane"], ["meshPointsToParallelPlane", "meshPointsToParallelPlane"], ["meshCrossSections", "meshCrossSections"], ["meshParallelPlanes", "meshParallelPlanes"], ["meshFitFlatSurface", "meshFitFlatSurface"], ["meshFitCurvedSurface", "meshFitCurvedSurface"], ["meshScale", "meshScale"], ["meshCalibrate", "meshCalibrate"], ["meshOrient", "meshOrient"], ["meshSimplify", "meshSimplify"], ["shell", "shell"], ["offsetFace", "offsetFace"], ["splitBody", "splitBody"], ["boolean", "boolean"], ["measure", "measure"],
  ]) {
    button(id).setAttribute("aria-pressed", String(doc?.tool === name));
  }
  // Overflow indicators read the current pressed state, including hidden commands.
  ribbon?.render(doc?.workbench ?? "solid", doc?.sketchTool, (unavailable && !doc?.sketchTool) || busy || (doc?.sketchTool ? doc.sketchTool.blocking : pendingPreview), !!doc);
  button("sketch-view").hidden = !doc?.sketchTool?.sketch;
  setConsoleEnabled(!busy && !!doc && !doc.tool && !pendingPreview, stopConsole);
  const available = !mcpTool && !!doc && !busy && !pendingPreview && !doc.solidTool && !doc.exportTool && !doc.measureTool && !doc.sketchTool?.historyBusy;
  const undo = !busy && !mcpTool && (doc?.solidTool instanceof MeshFitSurfaceTool) ? doc.solidTool.undoLabel ?? null
    : !busy && !mcpTool && (doc?.solidTool instanceof MeshPointsToPlaneTool || doc?.solidTool instanceof SlotSupportTool || doc?.solidTool instanceof CutWithPinsTool) && doc.solidTool.canUndo
    ? "Add point" : available ? doc.actionHistory?.undo : null;
  const redo = available ? doc.actionHistory?.redo : null;
  const canExportSolid = !!doc && !doc.tool && exportContents(doc, { type: "all" }).solid;
  menu?.setBusy(busy || pendingPreview, !!doc, !!doc?.savedFile, undo, redo, !!doc && !doc.tool, !button("pattern-meshImport").disabled, canExportSolid);
  timeline?.setHistory(undo, redo);
  documentTabs?.render([...documents.values()].map(doc => ({ id: doc.scene.id, name: `${doc.savedFile?.name ?? doc.displayName ?? doc.scene.name ?? "Untitled"}${doc.modified ? "*" : ""}`, color: storeColor(doc.savedFile ? "local" : "autosave") })), activeDocument?.scene.id, busy || pendingPreview);
  document.title = doc ? `PamatCAD · ${doc.savedFile?.name ?? doc.displayName ?? doc.scene.name ?? "Untitled"}${doc.modified ? "*" : ""}` : "PamatCAD";
  if (doc?.tool) {
    doc.exportTool?.updateSolidScope(doc);
    button("cancel").disabled = busy || !!mcpTool && !mcpTool.editable;
    if (doc.tool !== "measure") button("apply").disabled = busy || !!mcpTool && !mcpTool.editable || !(doc.sketchTool?.ready ?? doc.solidTool?.ready ?? doc.exportTool?.ready);
  }
  if (desktop && doc && !busy && !pendingPreview && !doc.tool && mcpRefresh.delete(doc.scene.id)) {
    void work(() => refresh(true));
  }
}

async function work(fn: () => Promise<void>, rethrow = false, failureTitle?: string, readOnly = false) {
  if (busy) return;
  busy = true;
  controls();
  try {
    await fn();
  } catch (e) {
    readOnly = false;
    status(message(e));
    appendOutput(message(e), true);
    if (failureTitle) timeline?.showFailure(failureTitle, e);
    if (rethrow) throw e;
  } finally {
    const doc = activeDocument;
    if (doc) {
      try {
        if (doc.historyDirty) await refreshActionHistory(doc).catch(error => appendOutput(message(error), true));
        if (!readOnly) {
          const page = await doc.scene.log.read(doc.logSequence ?? 0);
          appendTimelineLog(page, new Map(doc.timelineStatus?.branches.map(b => [b.id,b.name]) ?? []));
          doc.logSequence = page.next;
        }
      } catch (error) { appendOutput(`Could not read timeline log: ${message(error)}`, true); }
      // Flush even on refresh failure, before Save, Close or switching tabs.
      if (doc.driveAutosavePending) queueAutosave(doc);
    }
    busy = false;
    drawLists();
    controls();
  }
}

function currentSelection():SelectionItem[] { return sheetSelection ?? activeDocument?.solidTool?.selection ?? activeDocument?.sketchTool?.selection ?? activeDocument?.measureTool?.selection ?? activeDocument?.selection ?? []; }

let mcpRevealed = false;
function drawViewportSelection() {
  const doc = activeDocument;
  if (doc?.solidTool?.editFeature) {
    const hidden = new Set(doc.hiddenObjects);
    for (const item of doc.solidTool.profiles) {
      if (item.kind === "region" || ((doc.tool === "surfacePatch" || doc.tool === "surfaceLoft" || doc.tool === "loft") && item.kind === "sketchPoint") ||
          ((doc.tool === "surfaceExtrude" || doc.tool === "surfaceRevolve" || doc.tool === "surfaceLoft" || doc.tool === "surfaceTrim" || doc.tool === "surfacePatch") && item.kind === "sketchCurve"))
        hidden.delete(item.ref.sketchId);
    }
    if (doc.solidTool instanceof IntersectSketchTool)
      for (const item of doc.solidTool.selection) hidden.delete(selectionOwner(item));
    viewport.setVisibility(hidden);
  }
  if(doc?.solidTool instanceof ConstructionTool){
    const hidden=new Set(doc.hiddenObjects);
    if (constructionTools[doc.solidTool.kind].group === "plane" && !doc.featureEdit) {
      for (const ref of [...Object.values(doc.scene.construction.builtin.planes), ...Object.values(doc.scene.construction.builtin.axes)]) hidden.delete(ref.id);
    } else if (doc.solidTool.filter === "support") {
      for (const plane of doc.scene.construction.planes) hidden.delete(plane.reference.id);
    }
    viewport.setVisibility(hidden);
  }
  if(doc?.solidTool instanceof SweepTool || doc?.solidTool instanceof MeshFitSurfaceTool || doc?.solidTool instanceof MeshCrossSectionsTool) {
    const hidden=new Set(doc.hiddenObjects);
    if(doc.solidTool.editFeature)for(const item of doc.solidTool.profiles)if(item.kind==="region" || (doc.tool==="surfaceSweep" && item.kind==="sketchCurve"))hidden.delete(item.ref.sketchId);
    if(doc.solidTool.filter==="support" || doc.solidTool.filter==="splitCutters")for(const plane of doc.scene.construction.planes)hidden.delete(plane.reference.id);
    viewport.setVisibility(hidden);
  }
  const agentInputs = doc && (!doc.tool || mcpTool && !mcpTool.editable) ? mcp?.highlight(doc.scene.id) ?? [] : [];
  if (doc && (!doc.tool || mcpTool) && (agentInputs.length || mcpRevealed)) {
    const visible = new Set(doc.hiddenObjects);
    for (const item of agentInputs) visible.delete(selectionOwner(item));
    viewport.setVisibility(visible);
    mcpRevealed = !!agentInputs.length;
  }
  mcp?.selection();
  const highlight = doc?.timelineHighlight;
  const visibleHighlight = doc && !doc.tool && highlight && highlight.id === doc.timelineSelected
    ? highlight.items : [];
  viewport.align=doc?.solidTool instanceof AlignTool || doc?.solidTool instanceof AssemblyTool && doc.solidTool.picker
    ? doc.solidTool : undefined;
  const driving=doc?.solidTool instanceof AssemblyTool?doc.solidTool.driveJoint:undefined;
  viewport.setJointMarkers(doc?.joints?.markers,driving??doc?.timelineSelected,
    driving!==undefined?"drive":doc?.tool||sheetPick?"passive":"select");
  viewport.pickPartPivot=doc?.solidTool instanceof SolidPatternTool && doc.solidTool.pickingPartPivot;
  const origins=new Set(doc?.visibleOrigins);
  for(const item of currentSelection())if(item.datum){
    if(item.datum==="frame")for(const d of ["point","x","y","z"] as const)origins.add(datumId(d,item.partPath));
    else origins.add(selectionOwner(item));
  }
  viewport.setOrigins(doc?.scene.id??"",origins);
  const assemblyFeature=doc?.assembly?.find(f=>f.id===doc.timelineSelected);
  viewport.selectedPartPaths = doc?.solidTool instanceof AssemblyTool ? doc.solidTool.pickedPartPaths :
    doc && !doc.tool && assemblyFeature && "result" in assemblyFeature.operation ?
      assemblyPaths(assemblyFeature.operation,doc.assembly??[]) : doc?.solidTool instanceof SolidPatternTool || doc?.solidTool instanceof AlignTool ? doc.solidTool.pickedPartPaths :
    doc && (!doc.tool || doc.tool === "export") && !doc.timelineSelected && doc.objectTab === "Parts"
      ? doc.navigatorSelection?.filter(key => key.startsWith("|") && !key.includes("#"))
        ?? (doc.selectedPartPath ? [doc.selectedPartPath] : []) : [];
  const support = doc?.solidTool instanceof SlotSupportTool ? doc.solidTool : undefined;
  const regionTool = doc?.solidTool instanceof MeshRegionsTool ? doc.solidTool : undefined;
  viewport.slotBody = doc?.solidTool instanceof MeshTransformTool ? doc.solidTool.bodyId : doc?.solidTool instanceof CutWithPinsTool ? doc.solidTool.body?.id : regionTool?.bodyId ?? support?.body?.id;
  viewport.paintedTriangles = regionTool?.triangles ?? support?.triangles;
  viewport.regionDisplay = regionTool?.displayMode ?? (doc?.workbench === "mesh" ? doc.regionDisplay : undefined) ?? "normal";
  viewport.regionPreview = regionTool?.regionPreview;
  viewport.pickMeshPivot=doc?.solidTool instanceof SolidPatternTool && doc.solidTool.kind==="meshMove" && doc.solidTool.filter==="points";
  viewport.highlightPickedPoints=doc?.solidTool instanceof ConstructionTool &&
    (doc.solidTool.kind==="threePointPlane" || doc.solidTool.kind==="twoPointAxis");
  viewport.setSelection(currentSelection(), doc?.solidTool?.filter ?? doc?.sketchTool?.filter ?? (doc?.measureTool ? "measure" : "all"), [...visibleHighlight,...agentInputs]);
}

function drawSelection(reportSelection = false) {
  drawViewportSelection();
  drawLists();
  controls();
  const doc = activeDocument;
  if (!reportSelection || !doc || doc.tool) return;
  const count = doc.navigatorSelection?.length ?? doc.selection.length;
  const selected = doc.selection[0];
  if (count === 1 && selected?.kind === "body" && selected.region !== undefined) {
    const region = doc.proxies.get(selected.id)?.regions?.items.find(g => g.id === selected.region);
    const unit = doc.scene.units.length;
    if (region) return status(`Region ${region.id}, ${region.surface}, ${region.count} triangles` +
      (region.radius === null ? "" : `, diameter ${Number((region.radius*2/unitScale[unit]).toPrecision(6))} ${unit}`));
  }
  status(count > 1 ? `${count} items selected` : !count ? "Ready" : doc.selectedPartPath ? "Part selected" :
    ({ helix: "Helix", point: "Construction point", sketchPoint:"Sketch point", axis: "Axis", sketchCurve: "Sketch curve", region: "Profile", sketch: "Profile", face: "Face", edge: "Edge", vertex: "Vertex", body: "Body", plane: "Plane" }[doc.selection[0].kind] + " selected"));
}

function select(item?: SelectionItem, additive = false, doubleClick = false) {
  if (mcpTool && !mcpTool.editable) return;
  const doc = activeDocument;
  if (!doc || busy) return;
  if(item?.datum&&doc.tool&&!(doc.solidTool instanceof AlignTool || doc.solidTool instanceof AssemblyTool || doc.solidTool instanceof NewPartTool ||
    doc.solidTool instanceof SolidPatternTool && doc.solidTool.pickingPartPivot)){
    const ref=activeDatum(doc,item);
    if(!ref){status("Activate the Part to use its local axes and planes.");return}
    item=ref;
  }
  if (doc.sketchTool) { doc.sketchTool.click({ item, point: null, additive, picks: [], client: [0, 0] }); return; }
  const body = doubleClick && item?.kind === "edge" ? doc.proxies.get(item.ref.bodyId) : undefined;
  if (item && body?.kind === "solid" && (doc.solidTool instanceof FilletTool || doc.solidTool instanceof ChamferTool)) {
    void doc.solidTool.seed(tangentChain(item, body));
    return;
  }
  if (doc.solidTool) { void doc.solidTool.select(item, additive); return; }
  if (doc.measureTool) { doc.measureTool.pick(item); return; }
  doc.navigatorSelection = undefined;
  doc.selectedPartPath=undefined;
  doc.selection = item && body?.kind === "solid" && !doc.tool && doc.workbench === "solid"
    ? selectGeometry(doc.selection, tangentChain(item, body), additive, true, true)
    : changeSelection(doc.selection, item, additive);
  if (item && (item.datum || doc.parts?.owners[selectionOwner(item)])) doc.objectTab = "Parts";
  else if (item?.kind === "plane" || item?.kind === "axis" || item?.kind === "point") doc.objectTab = "Construction";
  else if (item) doc.objectTab = item.kind === "sketch" || item.kind === "region" || item.kind === "sketchCurve" ? "Sketches" : "Bodies";
  drawSelection(true);
}

async function editPartFeature(id:string) {
  const doc=activeDocument;
  if (!doc || busy || doc.tool) return;
  const feature=await doc.scene.features.get(id);
  if(feature.operation.type!=="part") return;
  const action=feature.operation.inputs.action;
  if(action.type==="place" || action.type==="moveSketches") {await beginSolid("pattern",feature,undefined,action.transform.type);return;}
  if(action.type==="create") {await beginSolid("part", feature); return;}
  if(action.type==="rename") {
    const name=await promptName("Edit Part name",action.name,false);
    if(name) await work(async()=>{await doc.scene.parts.apply({...action,name},id);await refresh();});
  } else if (action.type==="ground") {
    const choice=await choosePart("Ground instance",[{id:"yes",name:"Grounded"},{id:"no",name:"Free"}],action.grounded?"yes":"no");
    if(choice) await work(async()=>{await doc.scene.parts.apply({...action,grounded:choice==="yes"},id);await refresh();});
  } else {
    const earlier = new Set(doc.entries.slice(0, doc.entries.findIndex(entry => entry.id === id)).map(entry => entry.id));
    if (action.type === "instance") {
      const choices = Object.entries(doc.parts?.definitions ?? {}).flatMap(([key, name]) =>
        name && earlier.has(key) ? [{id: key, name}] : []);
      const choice = await choosePart("Instance of", choices, action.part);
      if (choice) await work(async () => { await doc.scene.parts.apply({...action, part: choice}, id); await refresh(); });
    } else {
      const candidates = (doc.occurrences ?? []).filter(item =>
        item.path.split("|").filter(Boolean).every(key => earlier.has(key.split("/")[0])));
      const choices = [{id: "root", name: "Document root"}, ...candidates.map(item => ({id: item.path, name: item.qualifiedName}))];
      const defaultPath = candidates.find(item => item.part === action.destination)?.path;
      const initial = action.destinationPath?.length ? "|" + action.destinationPath.join("|") : defaultPath ?? "root";
      const choice = await choosePart("Move to Part", choices, initial);
      if (!choice) return;
      const target = candidates.find(item => item.path === choice);
      await work(async () => {
        await doc.scene.parts.apply({...action, destination: target?.part ?? null, destinationPath: target?.path.split("|").filter(Boolean) ?? []}, id);
        await refresh();
      });
    }
  }
}

async function partCommand(command:string,source?:string,fromPath?:string) {
  const doc=activeDocument;
  if(!doc || busy || doc.tool) return;
  const occurrences=doc.occurrences ?? [];
  const active=occurrences.find(item=>item.path===doc.activePartPath);
  const choices=occurrences.map(item=>({id:item.path,name:item.qualifiedName}));
  let action:PartAction;
  if(command==="create") {
    await beginSolid("part");
    return;
  } else if(command==="transfer" || command==="remove") {
    if(!source)return;
    const selected=[...new Set(doc.selection.map(selectionOwner))];
    const objects=selected.includes(source)?selected:[source];
    const path=command==="transfer"?await choosePart("Move to Part",choices,doc.selectedPartPath):"";
    if(path===null)return;
    const sources:Record<string,string[]>={};
    for(const id of objects) {
      const owner=doc.parts?.owners[id];
      if(!owner) continue;
      const candidates=occurrences.filter(i=>i.part===owner);
      const selected=candidates.find(i=>i.path===fromPath)?.path ?? candidates.find(i=>i.path===doc.activePartPath)?.path ??
        (candidates.length===1 ? candidates[0].path : await choosePart("Transfer from instance",choices.filter(c=>candidates.some(i=>i.path===c.id))));
      if(!selected) return;
      sources[id]=selected.split("|").filter(Boolean);
    }
    action={type:"transfer",objects,destination:occurrences.find(i=>i.path===path)?.part ?? null,
      sources,destinationPath:path.split("|").filter(Boolean)};
  } else {
    const path=source ?? doc.selectedPartPath ?? await choosePart("Choose Part",choices);
    if(!path)return;
    const target=occurrences.find(i=>i.path===path);
    if(command==="activate") {
      const next = target?.path === doc.activePartPath ? occurrences.find(o => o.path === target?.parentPath) : target;
      await work(async () => {
        await doc.scene.parts.activate(next?.part ?? null);
        viewport.reframePartCamera(active, next);
        doc.activePartPath = next?.path;
        doc.selectedPartPath = next?.path;
        doc.navigatorSelection = undefined;
        doc.objectTab = "Parts";
        doc.selection = [];
        displayObjects(doc);
        drawViewportSelection();
      });
      return;
    }
    if(!target)return;
    if(command==="find") {
      const related=new Set<string>();
      for(const item of occurrences.filter(item=>item.path===target.path || item.path.startsWith(target.path+"|"))) {
        for(const feature of doc.parts?.relatedFeatures[item.part]??[]) related.add(feature);
      }
      doc.timelineRelated=[...related];
      doc.partFilter=related;
      drawLists();
      return;
    }
    if(command==="rename") {
      const name=await promptName("Edit Part name",doc.parts!.definitions[target.part],false);
      if(!name)return;
      action={type:"rename",part:target.part,name};
    } else action={type:"ground",instance:target.instance,grounded:!target.grounded};
  }
  await work(async()=>{
    await doc.scene.parts.apply(action);
    await refresh();doc.objectTab="Parts";drawLists();
  });
}

function partMembers(doc: EditorDocument, parent: string | null) {
  const members = new Map<string, {label: string; item: SelectionItem}>();
  const add = (item: SelectionItem, label: string) => {
    const id = selectionOwner(item);
    if ((doc.parts?.owners[id] ?? null) === parent) members.set(id, {item, label: doc.timelineStatus?.metadata[id]?.name ?? label});
  };
  Array.from(doc.proxies.keys()).forEach((id, i) => add({kind: "body", id}, bodyLabel(id, doc.proxies, "Body " + (i + 1))));
  Array.from(doc.sketches.keys()).forEach((id, i) => add({kind: "sketch", id}, "Sketch " + (i + 1)));
  const c = doc.scene.construction;
  const custom = new Set(doc.entries.filter(e => e.type === "construction" || e.type === "meshPointsToParallelPlane" || e.type === "meshPointsToPerpendicularPlane" || e.type === "meshPointsToPlane").map(e => e.id));
  for (const p of c.planes) if (!Object.values(c.builtin.planes).some(b => b.id === p.reference.id)) add({kind: "plane", id: p.reference.id}, p.name);
  for (const a of c.axes) if (custom.has(a.reference.id)) add({kind: "axis", ref: a.reference}, a.name);
  for (const p of c.points) if (custom.has(p.reference.id)) add({kind: "point", ref: p.reference}, p.name);
  return members;
}

function treeNodes(): TreeNode[] {
  const doc = activeDocument;
  if (!doc) return [];
  const leaf = (id: string, label: string, kind: "body" | "sketch" | "plane" | "axis" | "point" | "helix"): TreeNode => ({
    id, label: kind === "body" ? bodyLabel(id, doc.proxies, label) : doc.timelineStatus?.metadata[id]?.name ?? label,
    surface:doc.proxies.get(id)?.kind==="surface", mesh:doc.proxies.get(id)?.meshName!==undefined, kind, visible: doc.sketchTool?.sketch?.id === id || !doc.hiddenObjects.has(id),
    selected: currentSelection().some((item) => selectionOwner(item) === id),
  });
  let children: TreeNode[] = [];
  if (doc.objectTab === "Parts") {
    const nodes = new Map<string,TreeNode>();
    const selected=new Set(currentSelection().filter(i=>i.datum).map(selectionOwner));
    const origin=(path?:string):TreeNode=>{
      const children:TreeNode[]=datumKinds.filter(d=>d!=="frame").map(d=>{
        const id=datumId(d,path);
        return {id,label:datumNames[d],kind:d==="point"?"point":d.length===1?"axis":"plane",
          selected:selected.has(id),visible:!!doc.visibleOrigins?.has(id)};
      });
      const id=datumId("frame",path);
      return {id,kind:"frame",label:path?"Origin":"Assembly origin",children,
        selected:selected.has(id),visible:children.some(c=>c.visible)};
    };
    if(doc.occurrences?.length||doc.solidTool instanceof NewPartTool||doc.solidTool instanceof AlignTool)children.push(origin());
    for (const item of doc.occurrences ?? []) {
      const node:TreeNode = {id:item.path, kind:"part", grounded:item.grounded, label:item.label+(doc.activePartPath===item.path?" (active)":"")+(item.grounded?" (grounded)":""),
        selected:doc.solidTool instanceof AssemblyTool ? doc.solidTool.pickedPartPaths.includes(item.path) : doc.navigatorSelection?.includes(item.path) ?? doc.selectedPartPath===item.path, visible:!doc.hiddenObjects.has(item.path),children:[]};
      nodes.set(item.path,node);
      const parent=item.parentPath && nodes.get(item.parentPath);
      (parent ? parent.children! : children).push(node);
      node.children!.push(origin(item.path));
      for(const [object,owner] of Object.entries(doc.parts?.owners??{})) {
        if(owner!==item.part) continue;
        const body=[...doc.proxies.keys()].indexOf(object), sketch=[...doc.sketches.keys()].indexOf(object);
        const construction=[...doc.scene.construction.planes,...doc.scene.construction.axes,...doc.scene.construction.points,...doc.scene.construction.helices].find(c=>c.reference.id===object);
        const kind=body>=0?"body":sketch>=0?"sketch":construction?("frame" in construction?"plane":"geometry" in construction?"axis":"points" in construction?"helix":"point"):undefined;
        if(!kind) continue;
        const child=leaf(object,doc.timelineStatus?.metadata[object]?.name??construction?.name??(body>=0?"Body "+(body+1):"Sketch "+(sketch+1)),kind);
        const key = item.path + "#" + object;
        node.children!.push({...child, id: key,
          selected: doc.solidTool instanceof AlignTool || doc.solidTool instanceof AssemblyTool
            ? doc.solidTool.selection.some(p=>p.partPath===item.path && selectionOwner(p)===object)
            : doc.navigatorSelection?.includes(key) ?? child.selected});
      }
    }
  }
  if(doc.objectTab==="Parts"&&doc.assembly?.length) {
    const selected=doc.solidTool instanceof AssemblyTool?doc.solidTool.driveJoint??doc.timelineSelected:doc.timelineSelected;
    children.push({id:"@relationships",kind:"group",label:"Relationships",children:doc.assembly.map(feature=>({
      id:feature.id,kind:"relationship",label:doc.timelineStatus?.metadata[feature.id]?.name??assemblyLabel(feature),
      selected:selected===feature.id,
    }))});
  }
  if (doc.objectTab === "Bodies") children = [...doc.proxies.keys()].map((id, i) => ({
    ...leaf(id, "Body " + (i + 1), "body"),
    selected: (sheetSelection ? undefined : doc.navigatorSelection?.includes(id)) ?? currentSelection().some(item => selectionOwner(item) === id),
  }));
  if (doc.objectTab === "Sketches") children = [...doc.sketches.keys()].map(id=>({id})).map((entry, i) => ({
    ...leaf(entry.id, (doc.sketches.get(entry.id)?.spatial ? "3D Sketch " : "Sketch ") + (i + 1), "sketch"),
    children: (doc.sketches.get(entry.id)?.regions ?? []).map(({ region }, index) => ({
      id: entry.id + "/" + region.id, label: doc.timelineStatus?.metadata[entry.id + "/" + region.id]?.name ?? "Region " + (index + 1), kind: "region" as const,
      visible: doc.sketchTool?.sketch?.id === entry.id || !doc.hiddenObjects.has(entry.id), selected: currentSelection().some((item) =>
        item.kind === "region" && item.ref.sketchId === entry.id && item.ref.id === region.id),
    })),
  }));
  if (doc.objectTab === "Construction") {
    const planes = doc.scene.construction.planes.filter(p=>Object.values(doc.scene.construction.builtin.planes).some(b=>b.id===p.reference.id)).map(p=>leaf(p.reference.id,p.name+" plane","plane"));
    const builtin = new Set(Object.values(doc.scene.construction.builtin.axes).map(axis => axis.id));
    const axes = doc.scene.construction.axes.filter(axis => builtin.has(axis.reference.id)).map(axis => leaf(axis.reference.id, axis.name, "axis"));
    const origin = [...planes, ...axes];
    children = [{ id: "origin", stateKey: "origin", label: "Origin", kind: "group", children: origin,
      visible: origin.some(item => item.visible) },
      ...doc.scene.construction.axes.filter(axis => !builtin.has(axis.reference.id)).map(axis => leaf(axis.reference.id, doc.timelineStatus?.metadata[axis.reference.id]?.name ?? axis.name, "axis")),
      ...doc.scene.construction.planes.filter(p=>!planes.some(b=>b.id===p.reference.id)).map(p=>leaf(p.reference.id,doc.timelineStatus?.metadata[p.reference.id]?.name ?? p.name,"plane")),
      ...doc.scene.construction.helices.map(h=>leaf(h.reference.id,h.name,"helix")),
      ...doc.scene.construction.points.map(p=>leaf(p.reference.id,doc.timelineStatus?.metadata[p.reference.id]?.name ?? p.name,"point"))];
  }
  if (doc.objectTab !== "Parts") children = children.filter(node => !doc.parts?.owners[node.id]);
  return children;
}

function drawTimeline() {
  const doc = activeDocument;
  timeline?.render(doc?.scene.id ?? "", doc?.entries ?? [], doc?.timelineStatus, doc?.timelineSelected,
    !doc || busy || pendingPreview || !!doc.tool, doc?.timelineRelated,
    doc?.solidTool instanceof SolidPatternTool && doc.solidTool.pickingFeatures ? doc.solidTool.eligible : undefined,
    doc?.solidTool instanceof SolidPatternTool ? doc.solidTool.pickedFeatures : [],doc?.partFilter);
}

function drawLists() {
  const doc = activeDocument;
  if (doc?.timelineStatus) bodyMetadata.set(doc.proxies, doc.timelineStatus.metadata);
  browser?.render(doc?.objectTab ?? browser.activeTab, treeNodes(), busy, doc?.scene.id, doc?.sketchTool?.filter === "none", !!sheetSelection);
  drawTimeline();
  if (!doc) {
    updateSceneTree([]);
    return;
  }
  updateSceneTree([
    ["Construction", [...doc.scene.construction.planes, ...doc.scene.construction.axes, ...doc.scene.construction.points,...doc.scene.construction.helices]
      .map(object => object.name + " · " + object.reference.id)],
    ["Bodies", [...doc.proxies.keys()]],
    ["Sketches", doc.entries.filter((e) => e.type === "sketch" || e.type === "intersectSketch").map((e) => e.id)],
    ["Timeline", doc.entries.map((e) => e.type + " · " + e.id)],
  ]);
}

async function timelineOperation<T>(action: () => Promise<T>): Promise<T> {
  let result!: T;
  await work(async () => {
    result = await action();
    await refresh();
  }, true);
  return result;
}

function highlightRelated(id?: string) {
  const doc = activeDocument;
  if (!doc || busy || doc.tool) return;
  const source = id ?? (doc.selection[0] ? selectionOwner(doc.selection[0]) : doc.timelineSelected);
  if (!source) { status("Select a body, sketch, or timeline feature first"); return; }
  void work(async () => {
    const related = await doc.scene.features.related(source);
    doc.timelineRelated = related.features;
    drawLists(); status(`${related.features.length} related timeline features highlighted`);
  }, false, undefined, true);
}

async function updateTimelineHighlight(doc: EditorDocument) {
  doc.timelineHighlight = undefined;
  const index = doc.entries.findIndex(entry => entry.id === doc.timelineSelected);
  if (index < 0 || index >= (doc.timelineStatus?.cursor ?? 0)) return;
  const { id, type } = doc.entries[index];
  if (type === "branch" || type === "remove" || isAssemblyTool(type)) return;
  const items: SelectionItem[] = [];
  const highlight = { id, items };
  doc.timelineHighlight = highlight;
  if (type === "sketch" || type === "intersectSketch") {
    if (doc.sketches.has(id)) items.push({ kind: "sketch", id });
  } else if (type === "helix") {
    items.push({kind: "helix", id});
  } else if (type === "meshCrossSections" || type === "meshParallelPlanes") {
    for (const plane of doc.scene.construction.planes) {
      if (plane.reference.id.startsWith(id + ":plane:")) items.push({kind: "plane", id: plane.reference.id});
    }
  } else if (type === "construction" || type === "meshPointsToParallelPlane" || type === "meshPointsToPerpendicularPlane" || type === "meshPointsToPlane") {
    const { planes, axes, points } = doc.scene.construction;
    const axis = axes.find(object => object.reference.id === id);
    const point = points.find(object => object.reference.id === id);
    if (axis) items.push({ kind: "axis", ref: axis.reference });
    else if (point) items.push({ kind: "point", ref: point.reference });
    else if (planes.some(object => object.reference.id === id)) items.push({ kind: "plane", id });
  } else {
    try {
      if(type==="cutWithPins" || type==="meshImport" || type==="meshMove" || type==="meshRegions" || isRegionTool(type) || type==="meshScale" || type==="meshCalibrate" || type==="meshOrient" || type==="meshSimplify" || type==="meshTessellate" || isSupport(type)){
        const feature=await doc.scene.features.get(id);
        if(doc.timelineHighlight===highlight) for(const body of [...feature.newMeshes??[],...feature.affectedMeshes??[]]){
          if(doc.proxies.has(body.id))items.push({kind:"body",id:body.id});
        }
        if (type === "meshOrient" && doc.timelineHighlight === highlight) {
          for (const plane of doc.scene.construction.planes) {
            if (plane.reference.id.startsWith(id + ":plane:")) items.push({kind:"plane",id:plane.reference.id});
          }
        }
        if(type!=="cutWithPins" || feature.newMeshes?.length) return;
      }
      const faces = await doc.scene.features.faces(id);
      if (doc.timelineHighlight !== highlight) return;
      for (const ref of faces) {
        const proxy = doc.proxies.get(ref.bodyId);
        if (proxy) items.push({ kind: "face", ref, revision: proxy.revision });
      }
    } catch (error) {
      if (doc.timelineHighlight === highlight && activeDocument === doc) appendOutput(message(error), true);
    }
  }
}

function selectTimelineFeature(id: string) {
  const doc = activeDocument;
  if (!doc) return;
  if(doc.solidTool instanceof SolidPatternTool && doc.solidTool.pickingFeatures){doc.solidTool.pickFeature(id);return;}
  doc.timelineSelected = id;
  const pending = updateTimelineHighlight(doc);
  const highlight = doc.timelineHighlight;
  drawTimeline();
  drawViewportSelection();
  if (highlight && !highlight.items.length) void pending.then(() => {
    if (activeDocument === doc && doc.timelineHighlight === highlight) drawViewportSelection();
  });
}

async function refreshActionHistory(doc: EditorDocument) {
  doc.historyDirty = false;
  const request = (doc.actionHistoryRequest ?? 0) + 1;
  doc.actionHistoryRequest = request;
  const result = await doc.scene.history.status();
  if (doc.actionHistoryRequest !== request) return;
  doc.actionHistory = result;
  if (activeDocument === doc) controls();
}

async function changeHistory(redo: boolean) {
  if (mcpTool) return;
  const doc = activeDocument;
  if (doc?.solidTool instanceof MeshFitSurfaceTool) {
    if (!busy && !redo) doc.solidTool.undo();
    return;
  }
  if (!busy && (doc?.solidTool instanceof MeshPointsToPlaneTool || doc?.solidTool instanceof SlotSupportTool || doc?.solidTool instanceof CutWithPinsTool)) {
    if (!redo) doc.solidTool.undo();
    return;
  }
  if (!doc || busy || pendingPreview || doc.solidTool || doc.exportTool || doc.measureTool || doc.sketchTool?.historyBusy || !doc.actionHistory?.[redo ? "redo" : "undo"]) return;
  await work(async () => {
    const result = await (redo ? doc.scene.history.redo() : doc.scene.history.undo());
    doc.actionHistoryRequest = (doc.actionHistoryRequest ?? 0) + 1;
    doc.actionHistory = result;
    doc.timelineSelected = undefined;
    doc.selection = [];
    if (doc.sketchTool && (!result.activeSketch || result.activeSketch.id !== doc.sketchTool.sketch?.id)) {
      closeTool(false);
      doc.featureEdit = undefined;
    }
    await refresh(false, undefined, true);
    if (result.activeSketch) {
      if (doc.sketchTool) await doc.sketchTool.restoreHistory(new Sketch(transport, result.activeSketch));
      else {
        const draft = result.activeSketch;
        const saved = doc.entries.some(entry => entry.id === draft.id)
          ? { cursor: doc.entries.length, selection: [], objectTab: doc.objectTab } : undefined;
        doc.featureEdit = saved;
        await beginSketch(undefined, new Sketch(transport, draft));
      }
    }
    if (result.documentChanged) { doc.modified = true; queueAutosave(doc); }
    status(redo ? "Redo complete" : "Undo complete");
  });
}

function displayObjects(doc?:EditorDocument, occurrences=doc?.occurrences) {
  viewport.lengthUnit=doc?.scene.units.length??"mm";
  viewport.setPartContext(doc?.parts?.owners,occurrences,doc?.activePartPath);
  viewport.setOrigins(doc?.scene.id??"",doc?.visibleOrigins??[]);
  viewport.setBodies(doc?.proxies ?? new Map(),doc?.materials);
  viewport.setHelices(doc?.scene.construction.helices ?? []);
  viewport.setThreadAnnotations(doc?.scene.construction.threadAnnotations ?? []);
  viewport.setConstruction(doc?.scene.construction.planes ?? [],doc?.scene.construction.axes ?? [],doc?.scene.construction.points ?? []);
  viewport.setSketches(doc?.sketches ?? new Map());
}

async function refresh(showExternalDraft = false, knownTimeline?: TimelineStatus, knownHistory = false) {
  const doc = activeDocument;
  if (!doc) return;
  doc.timelineHighlight = undefined;
  const [timeline, bodies, timelineStatus, parts] = await Promise.all([
    doc.scene.timeline.list(), doc.scene.bodies.revisions(), knownTimeline ?? doc.scene.timeline.status(),
    doc.parts && doc.scene.parts.list(), doc.scene.construction.list(), knownHistory ? undefined : refreshActionHistory(doc),
  ]);
  // Hide retained solids and reference planes only while their outputs exist. A
  // rollback must reveal the input without changing manual visibility choices.
  const originals = [...timelineStatus.tessellatedSources ?? [], ...timelineStatus.orientedSources ?? []];
  if (doc.autoHiddenOriginals?.size || originals.length) {
    for (const id of doc.autoHiddenOriginals ?? []) doc.hiddenObjects.delete(id);
    doc.autoHiddenOriginals = new Set(originals.filter(id =>
      !doc.hiddenObjects.has(id) && !doc.shownOriginals?.has(id)));
    for (const id of doc.autoHiddenOriginals) doc.hiddenObjects.add(id);
    if (doc === activeDocument) viewport.setVisibility(doc.hiddenObjects);
  }
  doc.timelineStatus = timelineStatus;
  if (timeline.some(entry=>entry.type==="part") || doc.parts) {
    doc.parts = parts ?? await doc.scene.parts.list();
    doc.occurrences=partOccurrences(doc.parts);
    if(doc.activePartPath && !doc.occurrences.some(item=>item.path===doc.activePartPath)) {
      doc.activePartPath=undefined;
      if(!doc.featureEdit) await doc.scene.parts.activate(null);
    }
  }
  const nextProxies = new Map<string, BodyProxy>();
  doc.materials = new Map();
  for (let i = 0; i < bodies.length; i += 16) {
    const proxies = await Promise.all(bodies.slice(i, i + 16).map(({body, revision, material}) => {
      if (material) doc.materials!.set(body.id, material);
      const cached = doc.proxies.get(body.id);
      return cached?.revision === revision ? cached : doc.scene.getProxyFor(body, {revision});
    }));
    for (const proxy of proxies) nextProxies.set(proxy.body.id, proxy);
  }
  if (doc===activeDocument) cam?.invalidate();
  const previousFeatures = new Set(doc.entries.map((entry) => entry.id));
  const latestCreated = timeline.findLast((entry) => !previousFeatures.has(entry.id));
  if (latestCreated && latestCreated.type !== "remove") doc.objectTab = latestCreated.type === "part" || isAssemblyTool(latestCreated.type) || doc.parts?.owners[latestCreated.id] ? "Parts" : latestCreated.type === "sketch" || latestCreated.type === "intersectSketch" ? "Sketches" : latestCreated.type === "meshPointsToParallelPlane" || latestCreated.type === "meshPointsToPerpendicularPlane" || latestCreated.type === "meshPointsToPlane" || latestCreated.type === "meshCrossSections" || latestCreated.type === "meshParallelPlanes" || latestCreated.type === "construction" || latestCreated.type === "helix" ? "Construction" : "Bodies";
  doc.entries = timeline;
  const assemblyEntries=timeline.slice(0,timelineStatus.cursor).filter(entry=>isAssemblyTool(entry.type));
  doc.assembly=await Promise.all(assemblyEntries.map(entry=>doc.scene.features.get(entry.id)));
  doc.joints=undefined;
  if(doc.assembly.some(({operation:op})=>op.type==="assemblyJoint"&&!op.inputs.suppressed)){
    try{
      const {frames,coordinates}=await doc.scene.assembly.inspect();
      doc.joints={markers:jointMarkers(doc.assembly,doc.occurrences??[],frames),coordinates};
    }catch(error){
      // Broken relationships must remain editable even if the mechanism cannot be inspected.
      appendOutput(message(error),true);
    }
  }
  const sheetEvents=timeline.slice(0,timelineStatus.cursor).filter(e=>e.type==="unfold" || e.type==="refold");
  const openSheets=new Map<string,string>();
  if(sheetEvents.length){
    const uncertain=new Set<string>();
    for(const f of await Promise.all(sheetEvents.map(e=>doc.scene.features.get(e.id)))){
      const op=f.operation;
      if(op.type==="unfold" || op.type==="refold"){
        const id=op.inputs.body.id;
        uncertain.delete(id);
        if(op.type==="unfold")openSheets.set(id,f.id);
        else if(op.inputs.bends)uncertain.add(id);
        else openSheets.delete(id);
      }
    }
    for(const id of openSheets.keys()){
      if(!nextProxies.has(id) || (uncertain.has(id) && !(await core.sheetMetal.info({sceneId:doc.scene.id,id}).catch(()=>undefined))?.unfoldId))openSheets.delete(id);
    }
  }
  doc.openSheets=openSheets;
  doc.proxies.clear();
  // Order each kind by its permanent number without moving mesh slots.
  const solids = [...nextProxies.values()].filter(p => p.kind === "solid")
    .sort((a,b) => (a.bodyNumber ?? 0) - (b.bodyNumber ?? 0));
  const surfaces = [...nextProxies.values()].filter(p => p.kind === "surface")
    .sort((a,b) => (a.surfaceNumber ?? 0) - (b.surfaceNumber ?? 0));
  let surfaceIndex = 0, solidIndex = 0;
  for (const proxy of nextProxies.values()) {
    const current = proxy.kind === "surface" ? surfaces[surfaceIndex++] : proxy.kind === "solid" ? solids[solidIndex++] : proxy;
    doc.proxies.set(current.body.id, current);
  }
  const removed = new Set(timelineStatus.removedObjects);
  const ids = new Set(timeline.slice(0, timelineStatus.cursor)
    .filter(entry => (entry.type === "sketch" || entry.type === "intersectSketch") && !removed.has(entry.id))
    .map(entry => entry.id));
  for (const id of Object.keys(doc.parts?.linkedSketches ?? {})) ids.add(id);
  const draft = doc.actionHistory?.activeSketch;
  if (showExternalDraft && draft && !doc.sketchTool) ids.add(draft.id);
  const sketches = new Map<string, SketchProxy>();
  const ordered = [...ids];
  for (let i = 0; i < ordered.length; i += 16) {
    const chunk = ordered.slice(i, i + 16);
    const results = await transport.refreshSketches(doc.scene.id, chunk, doc.sketches);
    results.forEach((result, index) => {
      if (result.status === "fulfilled") sketches.set(chunk[index], result.value);
      else appendOutput(message(result.reason), true);
    });
  }
  doc.sketches.clear();
  sketches.forEach((proxy, id) => doc.sketches.set(id, proxy));
  doc.selection = doc.selection.map(item => {
    if (item.kind === "face" && "faceKey" in item.ref) {
      const ref = item.ref;
      const proxy = [...doc.proxies.values()].find(p => p.faces.some(f => f.faceKeys.includes(ref.faceKey)));
      if (proxy) return {...item, ref: {...ref, bodyId: proxy.body.id}, revision: proxy.revision};
    }
    return item;
  }).filter((item) => {
    if (item.kind === "helix") return doc.scene.construction.helices.some(h=>h.reference.id===item.id);
    if (item.kind === "plane") return doc.scene.construction.planes.some(p=>p.reference.id===item.id);
    if (item.kind === "axis") return doc.scene.construction.axes.some(a=>a.reference.id===item.ref.id);
    if (item.kind === "point") return doc.scene.construction.points.some(p=>p.reference.id===item.ref.id);
    if (item.kind === "sketchPoint") return doc.sketches.get(item.ref.sketchId)?.points.some(p=>p.entity.id===item.ref.id)??false;
    if (item.kind === "sketch") return doc.sketches.has(item.id);
    if (item.kind === "sketchCurve") return doc.sketches.get(item.ref.sketchId)?.curves.some(curve => curve.entity.id === item.ref.id) ?? false;
    if (item.kind === "region") return doc.sketches.get(item.ref.sketchId)?.regions?.some(r => r.region.id === item.ref.id);
    if (item.kind === "vertex") return doc.proxies.has(item.ref.bodyId);
    if (item.kind === "body") return doc.proxies.has(item.id);
    if (item.kind === "face") {
      const ref = item.ref;
      return "faceKey" in ref ? doc.proxies.get(ref.bodyId)?.faces.some(f => f.faceKeys.includes(ref.faceKey))
        : doc.proxies.get(ref.bodyId)?.revision === item.revision;
    }
    if (item.kind === "edge") return doc.proxies.get(item.ref.bodyId)?.revision === item.ref.revision;
    return true;
  });
  doc.navigatorSelection = doc.navigatorSelection?.filter(key => navigatorItem(doc, key) || doc.occurrences?.some(o => o.path === key));
  await updateTimelineHighlight(doc);
  displayObjects(doc);
  drawSelection();
}

function closeTool(discard = true) {
  const doc = activeDocument;
  if (!doc) return;
  if (discard && doc.solidTool) doc.selection = [...(doc.solidTool instanceof AssemblyTool || doc.solidTool instanceof NewPartTool || doc.solidTool instanceof AlignTool ? doc.solidTool.originalSelection : doc.solidTool.profiles)];
  if (doc.placementContext) { doc.activePartPath = doc.placementContext.previous; doc.placementContext = undefined; }
  if(doc.solidTool instanceof AssemblyTool || doc.solidTool instanceof AlignTool || doc.solidTool instanceof SolidPatternTool && (doc.solidTool.kind==="mirror" || doc.solidTool.kind==="move")) displayObjects(doc);
  if (doc.solidTool instanceof MeshCrossSectionsTool || doc.solidTool instanceof MeshPointsToPlaneTool || doc.solidTool instanceof MeshTransformTool || doc.solidTool instanceof MeshFitSurfaceTool || doc.solidTool instanceof SlotSupportTool || doc.solidTool instanceof CutWithPinsTool) pendingPreview = false;
  if(doc.solidTool instanceof AssemblyTool || doc.solidTool instanceof AlignTool) {viewport.align=undefined;pendingPreview=false;}
  if(doc.solidTool instanceof AssemblyTool)viewport.setDraftLines([],0);
  doc.solidTool?.close(discard);
  if (!discard && doc.previewOwner === doc.solidTool) doc.previewOwner = undefined;
  doc.solidTool = undefined;
  doc.exportTool = undefined;
  if (doc.measureTool) {
    doc.measureTool.close();
    doc.measureTool = undefined;
    viewport.setMeasurements();
  }
  const sketchTool = doc.sketchTool;
  doc.sketchTool = undefined;
  sketchTool?.close();
  viewport.setVisibility(doc.hiddenObjects);
  viewport.setHandles();
  const wasSketching = doc.tool === "sketch";
  if (wasSketching) doc.workbench = doc.sketchReturn ?? "solid";
  doc.tool = undefined;
  doc.anchor = undefined;
  doc.drawing = false;
  el("tool-panel").hidden = true;
  setDraft();
  setPreview();
  if (wasSketching) viewport.sketching(false);
  drawSelection();
}

function setPreview(bodies: BodyProxy[] = [], removed: string[] = [], move?: MoveDisplay) {
  if (activeDocument) {
    activeDocument.previewBodies = bodies;
    activeDocument.previewRemoved = removed;
    activeDocument.previewMove = move;
  }
  viewport.setPreview(bodies, removed, move, isMeshFit(activeDocument?.tool));
}

function setDraft(rectangle?: Rectangle) {
  if (activeDocument) activeDocument.draft = rectangle;
  viewport.setDraft(rectangle);
}

function presentation(doc: EditorDocument, webConfig = doc.webConfig): string {
  return JSON.stringify({webConfig, view: doc === activeDocument ? viewport.captureView() : doc.view, hiddenObjects: [...doc.hiddenObjects].filter(id => !doc.autoHiddenOriginals?.has(id)),
    visibleOrigins:doc.visibleOrigins?.size?[...doc.visibleOrigins]:undefined,
    shownOriginals: doc.shownOriginals?.size ? [...doc.shownOriginals] : undefined, objectTab: doc.objectTab,activePartPath:doc.activePartPath});
}
function queueAutosave(doc: EditorDocument) {
  doc.driveAutosavePending = false;
  if (doc.savedFile) return;
  const archive = doc.scene.save(presentation(doc));
  // Observe immediately, even while an earlier storage write is pending.
  const captured = archive.then(value => ({value}), error => ({error}));
  doc.saveQueue = (doc.saveQueue ?? Promise.resolve()).then(async () => {
    const result = await captured;
    if ("error" in result) throw result.error;
    const entry = await documentStorage.write({archive: {...result.value, name: doc.savedFile?.name ?? doc.displayName ?? result.value.name}, recoveryId: doc.recoveryId});
    doc.recoveryId = entry.id;
    if (home.visible) await home.refresh();
  }).catch(error => {
    const text = "Autosave failed: " + message(error);
    appendOutput(text, true);
    if (activeDocument === doc) status(text);
  });
}
const storeActions: StoreActions = {
  open: async entry => { if (!busy && !pendingPreview) await openStored(await documentStorage.read(entry.id)); },
  delete: deleteStored,
  discardAutosaves: async () => {
    if (busy || pendingPreview) throw new Error("Wait for the current operation to finish.");
    if (!await confirmAction("Discard autosaves for closed documents? Autosaves for open documents will be kept.", "Discard", "Discard autosaves")) return;
    await work(async () => {
      const openDocuments = [...documents.values()];
      await Promise.all(openDocuments.map(doc => doc.saveQueue));
      const openRecoveryIds = new Set(openDocuments.map(doc => doc.recoveryId));
      const autosaves = (await documentStorage.list()).filter(entry =>
        entry.kind === "autosave" && !openRecoveryIds.has(entry.id));
      for (const entry of autosaves) {
        await documentStorage.delete(entry.id);
      }
    }, true);
  },
  saveAs: async entry => {
    const opened = [activeDocument, ...documents.values()].find(doc => doc && (doc.savedFile?.id === entry.id || doc.recoveryId === entry.id));
    if (opened) await manualSave(true, undefined, opened);
    else {
      const choice = await storeDialog(documentStorage, storeActions, {mode:"save",name:entry.name,saved:entry.kind==="manual"});
      if (!choice) return;
      await work(async () => {
        const source = await documentStorage.read(entry.id);
        const restored = await core.scene.open(source.base64);
        try {
          const archive = await restored.scene.save(restored.presentation ?? undefined);
          const written = await documentStorage.write({archive, destination:choice.destination});
          if (entry.id !== written.id && (entry.kind === "autosave" || !choice.preserve)) await documentStorage.delete(entry.id,false,written.id);
        } finally { await restored.scene.close(); }
      }, true);
    }
  },
  create: async folder => { await newScene(); if (folder) await manualSave(true, folder); },
  renameFolder: async (id,name) => {
    if(busy||pendingPreview)throw new Error("Wait for the current operation to finish.");
    const affected=[...documents.values()].filter(doc=>doc.savedFile&&["/","\\"].some(separator=>doc.savedFile!.id.startsWith(id+separator)));
    let renamed: Awaited<ReturnType<typeof documentStorage.renameFolder>>;
    await work(async()=>{
      await Promise.all(affected.map(doc=>doc.saveQueue));
      renamed=await documentStorage.renameFolder(id,name);
      for(const doc of affected)doc.savedFile={...doc.savedFile!,id:renamed.id+doc.savedFile!.id.slice(id.length)};
    },true);
    return renamed!;
  },
  deleteFolder: async id => {
    if(busy||pendingPreview)return;
    if (!await confirmAction("Delete this folder and all files and folders inside it?", "Delete", "Delete folder")) return;
    const ids = new Set<string>();
    const collect = async (folder:string) => {const dir=await documentStorage.browse(folder,{showHidden:true});for(const file of dir.files)ids.add(file.id);for(const child of dir.folders)await collect(child.id);};
    await collect(id);
    const affected=[...documents.values()].filter(doc=>doc.savedFile&&ids.has(doc.savedFile.id));
    await work(async()=>{await Promise.all(affected.map(doc=>doc.saveQueue));await documentStorage.delete(id,true);for(const doc of affected){if(doc.recoveryId)await documentStorage.delete(doc.recoveryId);doc.recoveryId=undefined;}},true);
    for(const doc of affected)await closeDocument(doc.scene.id,true);
  },
};
async function deleteStored(entry:RecentDocument) {
  if (busy || pendingPreview || !await confirmAction(`Delete "${entry.name}"?`, "Delete", "Delete document")) return;
  const affected=[...documents.values()].filter(doc=>doc.savedFile?.id===entry.id||doc.recoveryId===entry.id);
  await work(async()=>{
    await Promise.all(affected.map(doc=>doc.saveQueue));
    await documentStorage.delete(entry.id);
    for(const doc of affected){if(doc.recoveryId&&doc.recoveryId!==entry.id)await documentStorage.delete(doc.recoveryId);doc.recoveryId=undefined;}
  },true);
  for(const doc of affected)await closeDocument(doc.scene.id,true);
}
async function openStoreBrowser() {
  if (!busy && !pendingPreview) await storeDialog(documentStorage,storeActions,{mode:"open"});
}
async function manualSave(as=false,folder?:string,doc=activeDocument) {
  if (!doc || busy || pendingPreview) return;
  try {
    const choice:SaveChoice|null = !as && doc.savedFile ? {destination:doc.savedFile.id,preserve:true} : await storeDialog(documentStorage,storeActions,{mode:"save",name:doc.savedFile?.name??doc.displayName??doc.scene.name??"Untitled",saved:!!doc.savedFile,folder});
    if(!choice)return;
    await work(async()=>{
      await Promise.all([...documents.values()].filter(other=>other===doc||!!doc.recoveryId&&other.recoveryId===doc.recoveryId).map(other=>other.saveQueue));
      const previous=doc.savedFile;
      const archive=await doc.scene.save(presentation(doc));
      const written=await documentStorage.write({archive,destination:choice.destination});
      doc.savedFile=written;
      doc.modified=false;
      // Associate the durable destination before cleanup, so cleanup errors cannot lose it.
      if(doc.recoveryId){const recovery=doc.recoveryId;await documentStorage.delete(recovery);for(const other of documents.values())if(other.recoveryId===recovery)other.recoveryId=undefined;}
      if(previous&&previous.id!==written.id&&!choice.preserve){await documentStorage.delete(previous.id,false,written.id);for(const other of documents.values())if(other.savedFile?.id===previous.id)other.savedFile=written;}
      if(home.visible)await home.refresh();
      status("Document saved");
    },true);
  } catch(error){status("Save failed: "+message(error));appendOutput(message(error),true);}
}
async function renameFile() {
  const doc=activeDocument;if(!doc?.savedFile||busy||pendingPreview)return;
  const name=await promptName("Rename file",doc.savedFile.name);if(!name)return;
  await work(async()=>{await doc.saveQueue;const old=doc.savedFile!;const renamed=await documentStorage.rename(old.id,name);for(const other of documents.values())if(other.savedFile?.id===old.id)other.savedFile=renamed;if(home.visible)await home.refresh();});
}
async function discardAutosave() {
  const doc=activeDocument;if(!doc||doc.savedFile||busy||pendingPreview)return;
  if(!(await confirmDiscard(`Close "${doc.displayName??doc.scene.name}" and discard its autosave?`)))return;
  await work(async()=>{
    await doc.saveQueue;
    const recovery=doc.recoveryId;
    await Promise.all([...documents.values()].filter(other=>other===doc||!!recovery&&other.recoveryId===recovery).map(other=>other.saveQueue));
    if(recovery){await documentStorage.delete(recovery);for(const other of documents.values())if(other.recoveryId===recovery)other.recoveryId=undefined;}
  },true);
  await closeDocument(doc.scene.id,true);
}
async function downloadFile() {
  const doc = activeDocument;
  if (!doc || busy || pendingPreview) return;
  await work(async () => {
    const { file } = await doc.scene.save(presentation(doc));
    const name = doc.savedFile?.name ?? doc.displayName ?? doc.scene.name ?? "Untitled";
    const bytes = Uint8Array.from(atob(file.base64), c => c.charCodeAt(0));
    downloadBrowserFile(`${name}.pamatcad`, new Blob([bytes], { type: file.mediaType }));
  });
}
async function openStored(read: StoredDocument, upload=false) {
  if (busy || pendingPreview) return;
  let uploadFingerprint: string | undefined;
  if (upload) {
    const bytes = new TextEncoder().encode(read.base64);
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
    uploadFingerprint = JSON.stringify([read.entry.name, Array.from(digest)]);
    if (busy || pendingPreview) return;
  }
  const existing = [...documents.values()].find(doc => uploadFingerprint
    ? doc.uploadFingerprint === uploadFingerprint
    : doc.savedFile?.id === read.entry.id || doc.recoveryId === read.entry.id);
  if (existing) {
    activateDocument(existing.scene.id);
    return;
  }
  await work(async () => {
    const progress = el<HTMLProgressElement>("progress");
    const label = el("status");
    const heading = document.querySelector(".store-dialog[open] h2");
    const title = heading?.textContent ?? "";
    label.textContent = "Opening file…";
    if (heading) heading.textContent = label.textContent;
    transport.onOpenProgress = (command, current, total) => {
      label.textContent = command
        ? `Replaying file commands ${current}/${total} (${timelineCommandName(command)})`
        : `Restoring saved steps ${current}/${total}`;
      if (heading) heading.textContent = label.textContent;
      progress.max = total;
      progress.value = current - 1;
    };
    const opened = await core.scene.open(read.base64).finally(() => {
      transport.onOpenProgress = undefined;
      progress.removeAttribute("value");
      progress.removeAttribute("max");
      if (heading) heading.textContent = title;
    });
    saveDocument();
    const doc: EditorDocument = {scene: opened.scene, workbench:"solid", entries:[], sketches:new Map(), proxies:new Map(), selection:[], objectTab:browser.initialTab,
      hiddenObjects:new Set(Object.values(opened.scene.construction.builtin.planes).map(p=>p.id)),drawing:false,previewBodies:[],previewRemoved:[],panel:[],status:opened.rebuilt?"Document rebuilt":"Document opened",
      savedFile:read.entry.kind==="manual"?read.entry:undefined, displayName:read.entry.name, uploadFingerprint,
      recoveryId:!upload&&read.entry.kind==="autosave"?read.entry.id:undefined};
    if (opened.presentation) {
      try {
        const saved = JSON.parse(opened.presentation) as {webConfig?:WebExportSettings;view?:ViewState;hiddenObjects?:string[];shownOriginals?:string[];visibleOrigins?:string[];objectTab?:BrowserTab;activePartPath?:string};
        if(Array.isArray(saved.visibleOrigins))doc.visibleOrigins=new Set(saved.visibleOrigins.filter(id=>typeof id==="string"&&id.startsWith("@origin:")));
        doc.webConfig = saved.webConfig;
        if (saved.view && ["orthographic","perspective"].includes(saved.view.mode) &&
          [saved.view.position,saved.view.target,saved.view.up??[0,0,1]].every(v=>Array.isArray(v)&&v.length===3&&v.every(Number.isFinite)) &&
          Number.isFinite(saved.view.span)&&saved.view.span>0&&Number.isFinite(saved.view.zoom)&&saved.view.zoom>0) doc.view=saved.view;
        if (Array.isArray(saved.shownOriginals)) doc.shownOriginals = new Set(saved.shownOriginals.filter(id => typeof id === "string"));
        if (Array.isArray(saved.hiddenObjects)) doc.hiddenObjects=new Set(saved.hiddenObjects.filter(id=>typeof id==="string"));
        if(typeof saved.activePartPath==="string") doc.activePartPath=saved.activePartPath;
        if (saved.objectTab && ["Parts","Bodies","Sketches","Construction"].includes(saved.objectTab)) doc.objectTab=saved.objectTab;
      } catch { /* Presentation never prevents opening a valid model. */ }
    }
    documents.set(doc.scene.id, doc);showDocument(doc);await refresh();
    const active=doc.occurrences?.find(i=>i.path===doc.activePartPath);
    if(active) await doc.scene.parts.activate(active.part);
    if(upload){queueAutosave(doc);await doc.saveQueue;}else await documentStorage.remember({...read.entry,thumbnail:`data:image/png;base64,${opened.thumbnail.base64}`});
    status(doc.status);
  }, true);
}
async function openFile() {
  if (busy || pendingPreview) return;
  try {const file=await documentStorage.chooseOpen();if(file)await openStored(file,!desktop);}
  catch(error){status("Open failed: "+message(error));appendOutput(message(error),true);}
}
async function importSolid(surface=false) {
  const doc = activeDocument;
  if (!doc || busy || pendingPreview) return;
  if (doc.tool) {
    status("Finish or cancel the current tool before importing geometry.");
    return;
  }
  try {
    let source: {filename: string; base64: string} | null;
    if (desktop) {
      const {invoke} = await import("@tauri-apps/api/core");
      source = await invoke("choose_solid_import");
    } else {
      const file = await chooseBrowserFile(".step,.stp,.brep,.brp");
      source = file ? {filename: file.name, base64: await fileBase64(file)} : null;
    }
    if (!source || activeDocument !== doc || busy || pendingPreview || doc.tool) return;
    const format = /\.(step|stp)$/i.test(source.filename) ? "step"
      : /\.(brep|brp)$/i.test(source.filename) ? "brep" : undefined;
    if (!format) throw new Error("Choose a STEP or BREP file.");
    await work(async () => {
      const feature = surface ? await core.surface.import({sceneId:doc.scene.id,...source}) : await core.solid.import({sceneId: doc.scene.id, ...source, format});
      home.hide();
      await refresh();
      const count = feature.newSolids.length+(feature.newSurfaces?.length??0);
      status(`Imported ${count} ${count === 1 ? "body" : "bodies"} from ${source.filename}`);
    });
  } catch (error) {
    status("Import failed: " + message(error));
    appendOutput(message(error), true);
  }
}
async function showHome() {
  if (busy || pendingPreview) return;
  await Promise.all([...documents.values()].map(doc=>doc.saveQueue));
  await home.show();
}

function saveDocument() {
  if (!activeDocument) return;
  activeDocument.panel = [...el("tool-panel").childNodes];
  activeDocument.view = viewport.captureView();
  activeDocument.output = captureOutput();
  activeDocument?.solidTool?.suspend();
  activeDocument?.sketchTool?.suspend();
}

function showDocument(doc?: EditorDocument) {
  home?.hide();
  activeDocument = doc;
  el("tool-panel").replaceChildren(...doc?.panel ?? []);
  el("tool-panel").hidden = !doc?.tool;
  restoreOutput(doc?.output);
  viewport.setDraft(doc?.draft);
  viewport.setMeasurements(doc?.measureTool?.annotations);
  viewport.setPreview();
  viewport.setVisibility(doc?.hiddenObjects ?? new Set());
  displayObjects(doc);
  viewport.setHandles();
  toolWindow.restore(doc?.toolWindow);
  viewport.sketching(doc?.tool === "sketch");
  viewport.setPreview(doc?.previewBodies, doc?.previewRemoved, doc?.previewMove, isMeshFit(doc?.tool));
  if (doc?.view) viewport.restoreView(doc.view);
  else viewport.home();
  const mode = doc?.view?.mode ?? "orthographic";
  const radio = document.querySelector<HTMLInputElement>(`input[name="projection"][value="${mode}"]`)!;
  radio.checked = true;
  if (!doc?.view) viewport.setCameraMode(mode);
  el("camera-modes").hidden = true;
  button("camera-mode").setAttribute("aria-expanded", "false");
  status(doc?.status ?? "No open documents");
  if (!doc) browser.render(browser.initialTab, [], busy);
  drawLists();
  controls();
  drawSelection();
  doc?.solidTool?.resume();
  doc?.sketchTool?.resume();
}

function activateDocument(id: string) {
  if (!busy && !pendingPreview) home.hide();
  if (busy || pendingPreview || activeDocument?.scene.id === id) return;
  const doc = documents.get(id);
  if (!doc) return;
  saveDocument();
  showDocument(doc);
}

function reorderDocument(id: string, beforeId: string | null) {
  if (busy || pendingPreview || id === beforeId) return;
  const moved = documents.get(id);
  if (!moved || (beforeId !== null && !documents.has(beforeId))) return;
  const ordered = [...documents.entries()].filter(([key]) => key !== id);
  const index = beforeId === null ? ordered.length : ordered.findIndex(([key]) => key === beforeId);
  ordered.splice(index, 0, [id, moved]);
  documents.clear();
  for (const [key, doc] of ordered) documents.set(key, doc);
  controls();
}

function emptyEditorDocument(scene: Scene, timelineStatus?: TimelineStatus): EditorDocument {
  return { workbench: "solid", scene, entries: [], sketches: new Map(), selection: [],
    proxies: new Map(), objectTab: browser.initialTab, timelineStatus,
    hiddenObjects: new Set(Object.values(scene.construction.builtin.planes).map(plane => plane.id)),
    drawing: false, previewBodies: [], previewRemoved: [], panel: [], status: "Ready" };
}

async function newScene() {
  if (pendingPreview) return;
  activeDocument?.solidTool?.suspend();
  activeDocument?.sketchTool?.suspend();
  await work(async () => {
    const created = await core.scene.create("Untitled " + (++nextDocument), readDefaultUnits(), await readDefaultMaterial(core.materials));
    saveDocument();
    const doc = emptyEditorDocument(created, await created.timeline.status());
    documents.set(created.id, doc);
    showDocument(doc);
  });
  const doc = activeDocument;
  if (doc?.solidTool) doc.solidTool.resume();
}

function hasUnsavedChanges(doc: EditorDocument) {
  return !!(doc.tool || (doc.savedFile ? doc.modified : doc.entries.length || doc.modified));
}

async function confirmDiscard(text: string) {
  if (!desktop) return confirmAction(text, "Discard", "Close document");
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<boolean>("confirm_discard", { message: text });
}

async function closeDocument(id: string, confirmed=false) {
  if (busy || pendingPreview) return;
  const doc = documents.get(id);
  if (!doc) return;
  const unsaved = hasUnsavedChanges(doc);
  const name = doc.savedFile?.name ?? doc.displayName ?? doc.scene.name;
  if (!confirmed && unsaved && !(await confirmDiscard(`Discard unsaved changes to "${name}"?`))) return;
  if (doc === activeDocument) saveDocument();
  await work(async () => {
    await doc.saveQueue;
    await doc.scene.close();
    removeDocument(id);
  });
}

function removeDocument(id: string) {
  const doc = documents.get(id);
  if (!doc) return;
  doc.solidTool?.close(false);
  doc.measureTool?.close();
  doc.sketchTool?.suspend();
  const ids = [...documents.keys()];
  const index = ids.indexOf(id);
  documents.delete(id);
  mcpRefresh.delete(id);
  if (activeDocument === doc) {
    const next = ids[index + 1] ?? ids[index - 1];
    showDocument(next ? documents.get(next) : undefined);
  }
}

function changeVisibility(id: string | undefined, visible: boolean) {
  const doc = activeDocument;
  if (!doc || busy) return;
  const origin=id&&datumItem(doc.scene.id,id);
  if(origin&&origin.datum){
    const shown=doc.visibleOrigins??=new Set();
    const refs=origin.datum==="frame"?datumKinds.filter(d=>d!=="frame"):[origin.datum];
    for(const d of refs){
      const key=datumId(d,origin.partPath);
      if(visible)shown.add(key);else shown.delete(key);
    }
    if(!visible)doc.selection=doc.selection.filter(i=>!i.datum||i.partPath!==origin.partPath||i.datum!=="frame"&&origin.datum!=="frame"&&i.datum!==origin.datum);
    drawSelection();return;
  }
  if (id === undefined ? doc.objectTab === "Parts" : doc.occurrences?.some(o => o.path === id)) {
    // Hide instances by path, preserving nested visibility and shared geometry.
    for (const item of doc.occurrences ?? []) {
      if (id === undefined ? item.parentPath : item.path !== id) continue;
      if (visible) doc.hiddenObjects.delete(item.path); else doc.hiddenObjects.add(item.path);
    }
    if (doc.solidTool instanceof ExtrudeTool) doc.solidTool.visibilityChanged();
    viewport.setVisibility(doc.hiddenObjects); drawSelection(); return;
  }
  const owner = id?.split("/region/")[0];
  let bodiesChanged = false;
  const visit = (node: TreeNode, inherited = false) => {
    const change = inherited || node.id === owner;
    if ((change || node.id.split("#")[1]===owner) && ["body", "sketch", "plane", "axis", "point"].includes(node.kind)) {
      if (node.id === doc.sketchTool?.sketch?.id) return;
      const member=node.id.split("#").at(-1)!;
      if (node.kind === "body" && doc.hiddenObjects.has(member) === visible) bodiesChanged = true;
      if (doc.timelineStatus?.tessellatedSources?.includes(member) || doc.timelineStatus?.orientedSources?.includes(member)) {
        doc.autoHiddenOriginals?.delete(member);
        if (visible) (doc.shownOriginals ??= new Set()).add(member);
        else doc.shownOriginals?.delete(member);
      }
      if (visible) doc.hiddenObjects.delete(member); else doc.hiddenObjects.add(member);
      if (!visible) doc.selection = doc.selection.filter((item) => selectionOwner(item) !== node.id);
    }
    node.children?.forEach((child) => visit(child, change));
  };
  treeNodes().forEach((node) => visit(node, id === undefined));
  if (bodiesChanged && doc.solidTool instanceof ExtrudeTool) doc.solidTool.visibilityChanged();
  const hidden = new Set(doc.hiddenObjects);
  if (doc.sketchTool?.sketch) hidden.delete(doc.sketchTool.sketch.id);
  viewport.setVisibility(hidden);
  drawSelection();
}

function openPanel(name: NonNullable<EditorDocument["tool"]>, legacyFit = false) {
  const panel = el("tool-panel");
  const support = isSupport(name);
  const constrainedPlane = name === "meshPointsToParallelPlane" || name === "meshPointsToPerpendicularPlane";
  const template = el<HTMLTemplateElement>((isAssemblyTool(name) ? "assembly" : name === "meshFitFlatSurface" || legacyFit ? "meshFitSurface" : isMeshTransform(name) ? "meshTransform" : constrainedPlane ? "meshPointsToPlane" : name === "surfaceExtrude" ? "extrude" : name === "surfaceRevolve" ? "revolve" : name === "surfaceLoft" ? "loft" : name === "surfaceSweep" ? "sweep" : name === "surfaceMoveFaces" ? "pattern" : isSurfaceTool(name) ? "surface" : support ? "slotSupport" : isRegionTool(name) ? "meshRegions" : name) + "-fields");
  panel.replaceChildren(template.content.cloneNode(true));
  if(isAssemblyTool(name)) {
    const icon=button(name).querySelector("img")!.cloneNode() as HTMLImageElement;
    icon.width=icon.height=24;
    panel.querySelector("h2")!.append(icon,assemblyLabels[name]);
  }
  if (isMeshFit(name) || isMeshTransform(name) || constrainedPlane || isSurfaceTool(name) || support || isRegionTool(name)) panel.querySelector("h2")!.textContent = el(name).dataset.tooltip!;
  if (isMeshFit(name) || isSurfaceTool(name) || support || name === "cutWithPins" || name === "extrude" || name === "revolve" || name === "loft" || name === "helix" || name === "coil" || name === "thread" || name === "sweep" || name === "fillet" || name === "chamfer" || name === "meshTessellate" || name === "meshPointsToParallelPlane" || name === "meshPointsToPerpendicularPlane" || name === "meshPointsToPlane" || name === "meshCrossSections" || name === "meshParallelPlanes" || isRegionTool(name) || name === "meshScale" || name === "meshCalibrate" || name === "meshOrient" || name === "meshSimplify" || name === "shell" || name === "offsetFace" || name === "splitBody" || name === "boolean" || name === "intersectSketch") {
    const icon = el(name).querySelector("svg")!.cloneNode(true) as SVGElement;
    icon.querySelectorAll("[id]").forEach(element => element.removeAttribute("id"));
    icon.removeAttribute("aria-labelledby");
    panel.querySelector("h2")!.prepend(icon);
  }
  panel.hidden = false;
  toolWindow.restore(activeDocument?.toolWindow);
  button("cancel").onclick = () => { void cancelTool(); };
  controls();
  drawLists();
}

function exportTarget(doc: EditorDocument, key: string): ExportTarget | undefined {
  const [path, member] = key.split("#");
  if (member && doc.proxies.has(member) && doc.occurrences?.some(item => item.path === path && item.part === doc.parts?.owners[member])) {
    return { type: "body", id: member, occurrence: path };
  }
  if (doc.occurrences?.some(item => item.path === key)) return { type: "part", occurrence: key };
  if (doc.proxies.has(key)) return { type: "body", id: key };
}

function activeDatum(doc:EditorDocument,item:SelectionItem):SelectionItem|undefined{
  if(!item.datum)return item;
  if(item.partPath!==doc.activePartPath)return;
  const {axes,planes}=doc.scene.construction.builtin;
  switch(item.datum){
    case "xy":case "xz":case "yz":return {kind:"plane",id:planes[item.datum].id};
    case "x":case "y":case "z":return {kind:"axis",ref:axes[item.datum]};
  }
}

function navigatorItem(doc: EditorDocument, key: string): SelectionItem | undefined {
  if(key.startsWith("@origin:"))return datumItem(doc.scene.id,key);
  const [path, member] = key.split("#");
  const id = member ?? path;
  if (member && !doc.occurrences?.some(o => o.path === path && o.part === doc.parts?.owners[id])) return;
  if (doc.proxies.has(id)) return { kind: "body", id };
  if (doc.sketches.has(id)) return { kind: "sketch", id };
  const construction = doc.scene.construction;
  if (construction.planes.some(p => p.reference.id === id)) return { kind: "plane", id };
  if(construction.helices.some(h=>h.reference.id===id))return {kind:"helix",id};
  const axis = construction.axes.find(a => a.reference.id === id);
  if (axis) return { kind: "axis", ref: axis.reference };
  const point = construction.points.find(p => p.reference.id === id);
  if (point) return { kind: "point", ref: point.reference };
}

function removalTarget(doc: EditorDocument, key: string): RemoveTarget | undefined {
  if (doc.occurrences?.some(o => o.path === key)) return { type: "part", occurrence: key };
  const item = navigatorItem(doc, key);
  if (!item) return;
  const id = selectionOwner(item);
  if (item.kind === "body" || item.kind === "sketch") return { type: item.kind, id };
  if (item.kind === "plane" && id.includes(":plane:")) return { type: "construction", id };
  if (doc.entries.some(e => e.id === id && (e.type === "construction"||e.type==="meshPointsToParallelPlane" || e.type==="meshPointsToPerpendicularPlane" || e.type==="meshPointsToPlane"||e.type==="helix"))) return { type: "construction", id };
}

function removeFromScene(doc: EditorDocument, key: string) {
  const selection = selectedNavigatorKeys(doc);
  const targets = new Map<string, RemoveTarget>();
  for (const row of selection.includes(key) ? selection : [key]) {
    const target = removalTarget(doc, row);
    if (target) targets.set(target.type === "part" ? target.occurrence : target.id, target);
  }
  if (!targets.size) return;
  void work(async () => {
    await doc.scene.remove([...targets.values()]);
    doc.selection = [];
    doc.navigatorSelection = undefined;
    doc.selectedPartPath = undefined;
    doc.timelineSelected = undefined;
    doc.timelineRelated = [];
    doc.partFilter = undefined;
    await refresh();
    status(targets.size === 1 ? "Object removed" : targets.size + " objects removed");
  });
}

function selectedNavigatorKeys(doc: EditorDocument): string[] {
  return doc.navigatorSelection ?? [
    ...(doc.selectedPartPath ? [doc.selectedPartPath] : []),
    ...doc.selection.filter(item => ["body", "sketch", "axis", "plane", "point", "helix"].includes(item.kind)).map(selectionOwner),
  ];
}

function beginMeasure() {
  const doc = activeDocument;
  if (!doc || busy || pendingPreview || doc.tool) return;
  doc.tool = "measure";
  openPanel("measure");
  const tool = new MeasureTool(el("tool-panel"), doc.scene, () => {
    if (activeDocument !== doc) return;
    viewport.setMeasurements(tool.annotations);
    drawViewportSelection();
  });
  doc.measureTool = tool;
  tool.seed(doc.selection);
  el<HTMLElement>("tool-panel").querySelector("h2")?.focus({ preventScroll: true });
}

function beginExport(kind: ExportKind, contextKey?: string) {
  const doc = activeDocument;
  if (!doc || busy || pendingPreview || doc.tool) return;
  const targets = (keys: string[]) => keys.flatMap(key => {
    const target = exportTarget(doc, key);
    return target ? [target] : [];
  });
  const selected = () => targets(selectedNavigatorKeys(doc));
  const contextTargets = contextKey === undefined ? undefined
    : selectedNavigatorKeys(doc).includes(contextKey) ? selected() : targets([contextKey]);
  doc.tool = "export";
  openPanel("export");
  const tool = new ExportTool(el("tool-panel"), doc.scene, kind, contextTargets, selected, () => [...doc.hiddenObjects], controls);
  doc.exportTool = tool;
  button("apply").onclick = () => {
    if (!tool.ready || busy || activeDocument !== doc) return;
    void work(async () => {
      try {
        const options = tool.options;
        const name = doc.savedFile?.name ?? doc.displayName ?? doc.scene.name ?? "Untitled";
        if (await saveExport(doc.scene, name, options)) {
          rememberExportFormat(kind, options.format);
          closeTool(false);
          status(`Exported ${options.format.toUpperCase()}`);
        }
      } catch (error) {
        tool.fail(message(error));
        status(message(error));
      }
    });
  };
  controls();
  el("export-format").focus();
}

async function cancelTool() {
  if (mcpTool) return mcpTool.decide(false);
  const doc = activeDocument;
  if (!doc || busy) return;
  if (doc.sketchTool) await work(async () => {
    const saved = doc.featureEdit;
    await doc.sketchTool!.cancel();
    doc.featureEdit = undefined;
    closeTool();
    let timeline = saved && await doc.scene.timeline.status();
    if (saved && timeline?.cursor !== saved.cursor) timeline = await doc.scene.timeline.seek(saved.cursor);
    if (saved) doc.activePartPath = saved.activePartPath;
    // Cancelled new sketches have no timeline entry.
    doc.sketches = new Map([...doc.sketches].filter(([id]) => doc.entries.some(e => e.id === id)));
    await refresh(false, timeline);
    if (saved) {
      doc.selection = saved.selection;
      doc.objectTab = saved.objectTab;
      drawSelection();
    }
    status("Ready");
  });
  else if (doc.solidTool && doc.featureEdit) await work(async () => {
    const saved = doc.featureEdit!;
    await doc.solidTool!.cancel();
    doc.featureEdit = undefined;
    closeTool(false);
    const timeline = await doc.scene.timeline.seek(saved.cursor);
    doc.activePartPath=saved.activePartPath;
    await refresh(false, timeline);
    doc.selection = saved.selection;
    doc.objectTab = saved.objectTab;
    drawSelection();
    status("Feature edit cancelled");
  });
  else { closeTool(); status("Ready"); }
}

async function beginSketch(editId?: string, restored?: Sketch) {
  const doc = activeDocument;
  if (!doc || doc.tool || (!restored && (busy || pendingPreview))) return;
  if (!restored && !editId && !doc.timelineStatus?.canCreate) { status("Repair the current timeline state before adding geometry"); return; }
  const open = async () => {
    const initial = doc.selection[0]&&activeDatum(doc,doc.selection[0]);
    const support: SketchSupport | undefined = initial?.kind === "plane"
      ? doc.scene.construction.planes.find(p => p.reference.id === initial.id)?.reference
      : initial?.kind === "face" ? initial.ref : undefined;
    let existing = restored;
    if (editId) {
      const saved = {cursor: doc.timelineStatus?.cursor ?? doc.entries.length, selection: [...doc.selection], objectTab: doc.objectTab, activePartPath: doc.activePartPath};
      existing = new Sketch(transport, await transport.request("sketch.edit", {sketch: {sceneId: doc.scene.id, id: editId}}));
      doc.featureEdit = saved;
    }
    doc.tool = "sketch";
    doc.sketchReturn = editId || restored ? (doc.workbench === "surface" ? "surface" : "solid") : doc.workbench;
    doc.workbench = "sketch";
    doc.selection = [];
    const tool = new SketchTool(el("tool-panel"), doc.scene, viewport, {
      sketchState: id => transport.request("sketch.state", {sketch: {sceneId: doc.scene.id, id}}),
      changed(pending, live) {
        if (activeDocument !== doc) return;
        // Live geometry doesn't change selection. Keep the pending controls
        // current without rebuilding the navigator and timeline per sample.
        if (live && pending === pendingPreview && button("apply").disabled) return;
        pendingPreview = pending;
        if (live) controls();
        else drawSelection();
      },
      proxy(proxy) {
        if (activeDocument !== doc) return;
        // The first geometry-only result clears old fills. Subsequent frames
        // use showSketch until a full proxy restores the regular scene.
        const continuing = proxy.regions === null && doc.sketches.get(proxy.sketch.id)?.regions === null;
        doc.sketches.set(proxy.sketch.id, proxy);
        if (!continuing) {
          viewport.setSketches(doc.sketches);
          if (proxy.regions === null) drawLists();
        }
      },
      visibility(choosing, fitting) {
        if (activeDocument !== doc) return;
        const hidden = new Set(doc.hiddenObjects);
        // Fit Geometry draws the chosen contours and highlights the picked interval.
        if (fitting) for (const plane of doc.scene.construction.planes) if (plane.contours) hidden.add(plane.reference.id);
        if (choosing) for (const ref of [...Object.values(doc.scene.construction.builtin.planes), ...Object.values(doc.scene.construction.builtin.axes)]) hidden.delete(ref.id);
        if (doc.sketchTool?.sketch) hidden.delete(doc.sketchTool.sketch.id);
        viewport.setVisibility(hidden);
        drawSelection();
      },
      status(text) { if (activeDocument === doc) status(text); },
    });
    doc.sketchTool = tool;
    el("tool-panel").hidden = false;
    toolWindow.restore(doc.toolWindow);
    button("cancel").onclick = () => { void cancelTool(); };
    button("apply").onclick = () => mcpTool ? mcpTool.decide(true) : work(async () => {
      const id = await tool.finish();
      const saved = doc.featureEdit;
      const plane = tool.sketch?.plane;
      if (!saved && plane && "id" in plane) doc.hiddenObjects.add(plane.id);
      doc.featureEdit = undefined;
      doc.hiddenObjects.delete(id);
      doc.selection = [];
      if (saved) doc.timelineSelected = undefined;
      doc.objectTab = (saved?.activePartPath ?? doc.activePartPath) ? "Parts" : "Sketches";
      closeTool(false);
      let timeline: TimelineStatus | undefined;
      try { if (saved) timeline = await doc.scene.timeline.seek(Math.max(saved.cursor, doc.entries.findIndex(entry => entry.id === id) + 1)); }
      finally { if (saved) doc.activePartPath = saved.activePartPath; await refresh(false, timeline); }
      status("Sketch complete");
    }, false, editId ? "Sketch edit could not finish" : undefined);
    try {
      if (existing && !restored) await refresh();
      await tool.start(existing, support, !!existing);
      drawSelection();
    } catch (error) {
      if (!restored) {
        if (existing) await existing.cancel();
        else await tool.cancel();
      }
      const saved = doc.featureEdit;
      doc.featureEdit = undefined;
      closeTool(false);
      await refresh();
      if (saved) {
        doc.selection = saved.selection; doc.objectTab = saved.objectTab;
        drawSelection();
      }
      throw error;
    }
  };
  if (restored) await open();
  else await work(open, false, editId ? "Could not open sketch edit" : undefined);
}

function openSheetTool(kind:string, edit?:string) {
  const doc = activeDocument;
  if (!doc || doc.tool || busy || pendingPreview) return;
  const title = button("sheet-"+kind).getAttribute("aria-label")!;
  void work(async () => {
    const saved = edit && (kind === "cutout" || kind === "sheetHole" || kind === "sheetSlot" || kind === "punch" || kind === "sheetRectangularPattern" || kind === "sheetCircularPattern" || kind === "sheetMirror" || kind === "edgeFlange" || kind === "bend" || kind === "refold" || kind === "unfold") ? {
      cursor: doc.timelineStatus!.cursor, selection: [...doc.selection],
      objectTab: doc.objectTab, activePartPath: doc.activePartPath,
    } : undefined;
    try {
      if (saved) {
        const boundary = doc.entries.findIndex(entry => entry.id === edit);
        const timeline = await doc.scene.timeline.seek(boundary);
        doc.featureEdit = saved;
        await refresh(false, timeline);
      }
      const ids = kind==="bendTables" || kind==="sheetMetalRules" || kind==="baseFlange" ? [] :
        doc.entries.slice(0,doc.timelineStatus?.cursor).filter(e=>e.type==="baseFlange" || e.type==="convertToSolid");
      const bases = await Promise.all(ids.map(e=>doc.scene.features.get(e.id)));
      const unfolded=doc.openSheets??new Map<string,string>();
      const converted=new Set(bases.filter(f=>f.operation.type==="convertToSolid").flatMap(f=>f.affectedSolids.map(b=>b.id)));
      const bodies = bases.flatMap(f=>f.newSolids.map(b=>b.id)).filter(id=>doc.proxies.has(id) && !converted.has(id)
        && (kind!=="refold" || unfolded.has(id)) && (kind!=="unfold" || !unfolded.has(id)));
      const panel = el("tool-panel");
      const command = button("sheet-" + kind);
      const changed = await sheetTool(core, doc.scene, kind, title, doc.selection, doc.sketches,
        bodies, doc.proxies, setPreview, panel, (items, handles, filter) => {
          if(filter && sheetPick){
            sheetSelection=items;
            browser.render(doc.objectTab,treeNodes(),busy,doc.scene.id,false,true);
          }
          viewport.setSelection(items, filter ?? (kind === "bend" ? "bendLine" : "chamfer"));
          viewport.setHandles(handles);
        }, (points=[])=>viewport.setDraftLines(points.length?[{points}]:[],0xf45c49), pick => {
          sheetPick = pick;
          if (!pick) sheetSelection=undefined;
          panel.hidden = !pick;
          if (pick) {
            viewport.setJointMarkers(doc.joints?.markers,doc.timelineSelected,"passive");
            const icon = command.querySelector("svg, img")?.cloneNode(true);
            if (icon) panel.querySelector("h2")!.prepend(icon);
            toolWindow.restore(doc.toolWindow);
            const filter = kind === "baseFlange" || kind === "cutout" ? "profiles" :
              kind === "bend" ? "bendLine" : kind === "edgeFlange" ? "chamfer" : kind==="unfold" ? "faces" : "none";
            viewport.setSelection(doc.selection, filter);
          } else {
            drawSelection();
          }
          updateWaitingCursor();
        }, edit, unfolded);
      if (changed) {
        doc.selection=[];
        doc.objectTab="Bodies";
        if (!saved) await refresh();
        status(title+" applied");
      }
    } finally {
      if (saved && doc.featureEdit === saved) {
        doc.featureEdit = undefined;
        doc.activePartPath = saved.activePartPath;
        await refresh(false, await doc.scene.timeline.seek(saved.cursor));
        doc.selection = saved.selection;
        doc.objectTab = saved.objectTab;
        drawSelection();
      }
    }
  },false,"Sheet Metal");
}

async function beginSolid(requestedKind: SurfaceKind | AssemblyToolKind | "align" | "meshRegions" | "extrude" | "revolve" | "loft" | "helix" | "coil" | "thread" | "sweep" | "fillet" | "chamfer" | "cutWithPins" | SupportKind | "meshTessellate" | "meshPointsToParallelPlane" | "meshPointsToPerpendicularPlane" | "meshPointsToPlane" | "meshCrossSections" | "meshParallelPlanes" | RegionKind | MeshTransformKind | MeshFitKind | "meshSimplify" | "shell" | "offsetFace" | "splitBody" | "boolean" | "intersectSketch" | "pattern" | "construction" | "part", edit?: string | import("@pamatcad/sdk").Feature, constructionKind?: ConstructionDefinition["type"], patternKind?: import("./tools/solid-pattern").PlacementToolKind, proposal?: ToolInput) {
  const doc = activeDocument;
  const editId = typeof edit === "string" ? edit : edit?.id;
  if (!doc || doc.tool || busy || pendingPreview) return;
  if (!editId && !doc.timelineStatus?.canCreate) { status("Repair the current timeline state before adding geometry"); return; }
  await work(async () => {
    const initial = isAssemblyTool(requestedKind)||requestedKind==="align"||requestedKind==="part" ? doc.selection :
      doc.selection.flatMap(item=>activeDatum(doc,item)??[]);
    const existing = typeof edit === "string" ? await doc.scene.features.get(edit) : edit;
    if (existing) {
      const saved = {cursor: doc.timelineStatus!.cursor, selection: [...initial], objectTab: doc.objectTab,activePartPath:doc.activePartPath};
      const timeline = await doc.scene.timeline.seek(doc.entries.findIndex(entry => entry.id === existing.id));
      doc.featureEdit = saved;
      if(doc.occurrences?.length) {
        const action=existing.operation.type==="part"?existing.operation.inputs.action:undefined;
        const parent=action?.type==="create" ? action.parent : action?.type==="place" ? doc.parts?.instances[action.instances[0]]?.parent : existing.ownerPart;
        const current=doc.occurrences.find(o=>o.path===doc.activePartPath);
        if(action?.type==="place" && action.context?.length)doc.activePartPath="|"+action.context.join("|");
        else if(action?.type==="create" && action.frame?.type==="custom" && action.frame.context?.length)doc.activePartPath="|"+action.frame.context.join("|");
        else if(existing.operation.type==="align")doc.activePartPath=existing.operation.inputs.context?.length ? "|"+existing.operation.inputs.context.join("|") : undefined;
        else if(current?.part!==parent) doc.activePartPath=doc.occurrences.find(o=>o.part===parent)?.path;
      }
      await refresh(false, timeline);
    }
    const feature = proposal ?? existing;
    const kind = requestedKind === "meshRegions" && feature?.operation.type === "meshRegions"
      ? legacyRegionKind(feature.operation.inputs) : requestedKind;
    if (kind === "meshRegions") throw Error("Missing original region inputs");
    if (!feature && (patternKind === "move" || patternKind === "mirror") && doc.objectTab === "Parts") {
      const selected = doc.occurrences?.find(o => o.path === doc.selectedPartPath);
      if (selected && selected.parentPath !== doc.activePartPath) {
        doc.placementContext = {previous: doc.activePartPath};
        doc.activePartPath = selected.parentPath;
        displayObjects(doc);
      }
    }
    const coordinates=kind==="assemblyDrive"?doc.joints?.coordinates??(await doc.scene.assembly.inspect()).coordinates:undefined;
    doc.selection = [];
    doc.tool = kind;
    const legacyFit = feature?.operation.type === "meshFitCurvedSurface" && "points" in feature.operation.inputs;
    openPanel(kind, legacyFit);
    let previewingInstances=false;
    const callbacks = {
      previewSketch(sketch?: SketchProxy) {
        if (activeDocument === doc && doc.solidTool === tool) viewport.setIntersectionPreview(sketch);
      },
      visibleTargets() {
        const solids = [...doc.proxies.values()].filter(proxy =>
          proxy.kind === "solid" && (doc.parts?.owners[proxy.body.id] ?? null) === parent);
        const path = doc.activePartPath;
        const hiddenPart = path && [...doc.hiddenObjects].some(id => path === id || path.startsWith(id + "|"));
        const visible = hiddenPart ? [] : solids.filter(proxy => !doc.hiddenObjects.has(proxy.body.id));
        // Keep the implicit all-bodies scope when visibility excludes nothing.
        return visible.length === solids.length ? undefined : visible.map(proxy => proxy.body);
      },
      previewAssembly(result?:import("@pamatcad/sdk").AssemblyResult){
        if(activeDocument!==doc||doc.solidTool!==tool)return;
        const occurrences=result&&doc.parts?partOccurrences({...doc.parts,placements:{...doc.parts.placements,...result.placements}}):doc.occurrences;
        if (kind === "assemblyDrive" && result && !doc.activePartPath && doc.parts) {
          viewport.setPartContext(doc.parts.owners,occurrences,undefined,true);
          viewport.setOrigins(doc.scene.id,doc.visibleOrigins??[]);
        } else displayObjects(doc,occurrences);
        return occurrences;
      },
      assemblyAxes(origin:[number,number,number],ends:[number,number,number][]){
        if(activeDocument!==doc||doc.solidTool!==tool)return;
        const {axisX,axisY,axisZ}=editorTheme.definition.colors;
        viewport.setDraftLines(ends.map((end,i)=>({points:[origin,end],color:[axisX,axisY,axisZ][i],width:3})),axisZ);
      },
      previewInstances(action?: Pick<Extract<PartAction,{type:"place"}>,"type"|"instances"|"resolved"|"copy"> | Extract<PartAction,{type:"moveSketches"}>, assembly?:import("@pamatcad/sdk").AssemblyResult) {
        if(activeDocument!==doc || (!action && !previewingInstances)) return;
        previewingInstances=!!action;
        if(assembly)callbacks.previewAssembly(assembly);
        else displayObjects(doc,action?.type==="place" && doc.parts?previewOccurrences(doc.parts,action):doc.occurrences);
        if(action?.type==="moveSketches") viewport.setSketches(previewSketches(doc.sketches,action));
      },
      changed(live = false) {
        if (activeDocument !== doc || doc.solidTool && doc.solidTool !== tool) return;
        if (live && pendingPreview && tool.pending) return;
        pendingPreview = tool.pending;
        if (live) controls();
        else drawSelection();
      },
      async discardPreview() {
        if (doc.previewOwner !== tool) return;
        doc.previewOwner = undefined;
        try { await doc.scene.discardPreview(); }
        catch (error) {
          if (!doc.previewOwner && doc.solidTool === tool) doc.previewOwner = tool;
          throw error;
        }
      },
      releasedEdges(lines: [number, number, number][][]) {
        if (activeDocument === doc && doc.solidTool === tool)
          viewport.setDraftLines(lines.map(points => ({points, width: 3})), 0xf18a32);
      },
      seam(points: [number,number,number][] = [], failed = false) {
        if (activeDocument !== doc || doc.solidTool !== tool) return;
        viewport.setDraftLines(points.length > 1 ? [{points}] : [], failed ? 0xf45c49 : 0x30df8b);
      },
      planeLabel(plane: import("@pamatcad/sdk").ConstructionPlane) {
        return doc.timelineStatus?.metadata[plane.reference.id]?.name ?? plane.name;
      },
      sectionPlane(frame?: import("@pamatcad/sdk").PlaneFrame) {
        if (activeDocument === doc && doc.solidTool === tool) viewport.sectionPickFrame = frame;
      },
      planes(planes: import("@pamatcad/sdk").FittedPlane[]) {
        if (activeDocument === doc && doc.solidTool === tool) viewport.setSamplePreview([],tool instanceof MeshCrossSectionsTool ? 1 : 0,planes);
      },
      measurements(items: import("./measure-overlay").MeasureAnnotation[]) {
        if (activeDocument === doc && doc.solidTool === tool) viewport.setMeasurements(items);
      },
      samples(points: [number, number, number][]) {
        if (activeDocument === doc && doc.solidTool === tool) viewport.setSamplePreview([{key:1,points}],1,[]);
      },
      preview(bodies: BodyProxy[] = [], removed: string[] = [], move?: MoveDisplay) {
        if (activeDocument !== doc || doc.solidTool !== tool) return;
        setPreview(bodies, removed, move);
      },
      project(point: [number,number,number]) { return viewport.projectToClient(point); },
      pixelLength() { return viewport.pixelLength; },
      handles(items?: import("./tool-handles").ToolHandle[]) { if (activeDocument === doc) viewport.setHandles(items); },
      status(text: string) { if (activeDocument === doc) status(text); },
    };
    const parent = doc.occurrences?.find(item => item.path === doc.activePartPath)?.part ?? null;
    const tool = isAssemblyTool(kind)? new AssemblyTool(el("tool-panel"),kind,doc.scene,doc.parts,doc.occurrences??[],doc.assembly??[],doc.sketches,doc.proxies,callbacks,doc.activePartPath,doc.timelineSelected,coordinates)
      : kind === "align" ? new AlignTool(el("tool-panel"),doc.scene,transport,doc.sketches,doc.proxies,callbacks,doc.parts,doc.occurrences??[],doc.activePartPath)
      : kind === "surfaceExtrude" ? new ExtrudeTool(el("tool-panel"), doc.scene, transport, doc.sketches, doc.proxies, callbacks,
      new SurfaceExtrudeProfile(el("tool-panel"), doc.scene, doc.sketches, doc.proxies))
      : kind === "surfaceRevolve" ? new RevolveTool(el("tool-panel"), doc.scene, transport, doc.sketches, doc.proxies, callbacks, true)
      : kind === "surfaceSweep" ? new SweepTool(el("tool-panel"), doc.scene, transport, doc.sketches, doc.proxies, callbacks, true)
      : kind === "surfaceLoft" ? new LoftTool(el("tool-panel"), doc.scene, transport, doc.sketches, doc.proxies, callbacks, true)
      : kind === "pattern" || kind === "surfaceMoveFaces" ? new SolidPatternTool(el("tool-panel"), doc.scene, transport,
        kind==="surfaceMoveFaces" ? kind : feature?.operation.type==="pattern"?(feature.operation.parameters.layout.type==="transform"?feature.operation.parameters.layout.transform.type:feature.operation.parameters.layout.type):feature?.operation.type === "move" || feature?.operation.type === "mirror" || feature?.operation.type === "meshImport" || feature?.operation.type === "meshMove" ? feature.operation.type : patternKind!,
        doc.entries.slice(0,doc.timelineStatus!.cursor), doc.timelineStatus!.metadata, doc.sketches,doc.proxies,callbacks,(doc.occurrences??[]).filter(item=>item.parentPath===doc.activePartPath),
        doc.occurrences?.find(item=>item.path===doc.activePartPath),doc.occurrences)
      : isSurfaceTool(kind) ? new SurfaceTool(kind,el("tool-panel"),doc.scene,transport,doc.sketches,doc.proxies,callbacks)
      : kind === "part" ? new NewPartTool(el("tool-panel"), doc.scene, parent, partMembers(doc, parent),
      "Part " + (Object.keys(doc.parts?.definitions ?? {}).length + 1), callbacks.changed,doc.activePartPath,doc.parts,doc.proxies,doc.sketches)
      : kind === "intersectSketch"
      ? new IntersectSketchTool(el("tool-panel"), doc.scene, doc.sketches, doc.proxies, callbacks)
      : kind === "helix" || kind === "coil" || kind === "thread"
      ? new HelicalTool(kind,el("tool-panel"),doc.scene,transport,doc.sketches,doc.proxies,
        {...callbacks,annotation(item){
          if(activeDocument===doc)viewport.setThreadAnnotations([...(doc.scene.construction.threadAnnotations??[]),...(item?[item]:[])]);
        },curve(points){if(activeDocument===doc)viewport.setHelices(doc.scene.construction.helices,points);}})
      : kind === "cutWithPins"
      ? new CutWithPinsTool(el("tool-panel"), doc.scene, transport, doc.proxies, callbacks)
      : isMeshFit(kind)
      ? new MeshFitSurfaceTool(kind, el("tool-panel"), doc.scene, transport, viewport, callbacks, legacyFit, doc.proxies)
      : isMeshTransform(kind)
      ? new MeshTransformTool(kind, el("tool-panel"), doc.scene, transport, doc.proxies, callbacks)
      : isRegionTool(kind)
      ? new MeshRegionsTool(kind, el("tool-panel"), doc.scene, transport, doc.sketches, doc.proxies, callbacks)
      : isSupport(kind)
      ? new SlotSupportTool(kind, el("tool-panel"), doc.scene, transport, doc.proxies, callbacks)
      : kind === "meshCrossSections"
      ? new MeshCrossSectionsTool(el("tool-panel"),doc.scene,transport,doc.proxies,callbacks)
      : kind === "meshPointsToParallelPlane" || kind === "meshPointsToPerpendicularPlane" || kind === "meshPointsToPlane" || kind === "meshParallelPlanes"
      ? new MeshPointsToPlaneTool(kind, el("tool-panel"), doc.scene, transport, {
          ...callbacks, preview(groups, activeKey, planes) {
            if (activeDocument === doc && doc.solidTool === tool) viewport.setSamplePreview(groups, activeKey, planes);
          },
        })
      : kind === "construction"
      ? new ConstructionTool(el("tool-panel"),doc.scene,feature?.operation.type==="construction"?feature.operation.definition.type:constructionKind!,doc.sketches,doc.proxies,
        {...callbacks,preview(geometry,start,extent) {if(activeDocument===doc&&doc.solidTool===tool)viewport.setConstructionPreview(geometry,start,extent);}})
      : new (kind==="extrude"?ExtrudeTool:kind==="fillet"?FilletTool:kind==="meshTessellate"?MeshTessellateTool:kind==="meshSimplify"?MeshSimplifyTool:kind==="shell"?ShellTool:kind==="offsetFace"?OffsetFaceTool:kind==="splitBody"?SplitBodyTool:kind==="boolean"?BooleanTool:kind==="chamfer"?ChamferTool:kind==="loft"?LoftTool:kind==="sweep"?SweepTool:RevolveTool)(el("tool-panel"),doc.scene,transport,doc.sketches,doc.proxies,callbacks);
    doc.solidTool = tool;
    button("apply").onclick = () => mcpTool ? mcpTool.decide(true) : work(async () => {
      const feature = await tool.apply();
      if (tool instanceof MeshRegionsTool && tool.displayMode) doc.regionDisplay = tool.displayMode;
      const saved = doc.featureEdit;
      if (tool instanceof IntersectSketchTool && tool.hideSources && feature.operation.type === "intersectSketch") {
        doc.hiddenObjects.add(feature.operation.inputs.first.sketch.id);
        doc.hiddenObjects.add(feature.operation.inputs.second.sketch.id);
      }
      if (feature.operation.type === "surfaceRevolve") {
        for (const region of feature.operation.inputs.regions ?? []) doc.hiddenObjects.add(region.sketchId);
      }
      if (feature.operation.type === "surfaceExtrude" || feature.operation.type === "surfaceRevolve") {
        for (const curve of feature.operation.inputs.profile?.curves ?? [])
          if (curve.type === "sketch") doc.hiddenObjects.add(curve.curve.sketchId);
      }
      if (tool instanceof SweepTool && feature.operation.type === "surfaceSweep") {
        for (const item of tool.profiles)
          if (item.kind === "region" || item.kind === "sketchCurve") doc.hiddenObjects.add(item.ref.sketchId);
      }
      if (tool instanceof SurfaceTool) {
        for (const item of tool.profiles)
          if (item.kind === "sketchCurve" || (tool.kind === "surfacePatch" && item.kind === "sketchPoint"))
            doc.hiddenObjects.add(item.ref.sketchId);
      }
      if (feature.operation.type === "loft" || feature.operation.type === "surfaceLoft") {
        for (const section of feature.operation.inputs.sections) {
          if ("profile" in section) {
            if ("sketchId" in section.profile) doc.hiddenObjects.add(section.profile.sketchId);
          } else if ("point" in section) {
            if (section.point.type === "sketch") doc.hiddenObjects.add(section.point.point.sketchId);
          } else for (const curve of section.curves) if (curve.type === "sketch") doc.hiddenObjects.add(curve.curve.sketchId);
        }
      }
      if(feature.operation.type==="extrude" || feature.operation.type==="revolve" || feature.operation.type==="sweep") {
      const profiles = feature.operation.inputs.profile;
      for (const profile of Array.isArray(profiles) ? profiles : [profiles]) {
        if ("sketchId" in profile) doc.hiddenObjects.add(profile.sketchId);
        else if (feature.operation.type === "revolve" && "id" in profile) doc.hiddenObjects.add(profile.id);
      }
      }
      doc.featureEdit = undefined;
      doc.selection = [];
      if (saved) doc.timelineSelected = undefined;
      viewport.setVisibility(doc.hiddenObjects);
      doc.objectTab = isAssemblyTool(feature.operation.type) || feature.operation.type === "part" || feature.operation.type==="align" && feature.operation.inputs.objects.type==="instances" || (saved?.activePartPath ?? doc.activePartPath) ? "Parts" : (kind === "construction" || kind==="meshPointsToParallelPlane" || kind==="meshPointsToPerpendicularPlane" || kind==="meshPointsToPlane" || kind==="meshCrossSections" || kind==="meshParallelPlanes" || kind==="helix") ? "Construction" : kind === "intersectSketch" ? "Sketches" : "Bodies";
      closeTool(false);
      let timeline: TimelineStatus | undefined;
      try { if (saved) timeline = await doc.scene.timeline.seek(Math.max(saved.cursor, doc.entries.findIndex(entry => entry.id === editId) + 1)); }
      finally { if(saved) doc.activePartPath=saved.activePartPath; await refresh(false, timeline); }
      if (kind === "part" && "id" in feature) { doc.timelineSelected = undefined; doc.navigatorSelection = undefined; doc.selectedPartPath = (doc.activePartPath ?? "") + "|" + feature.id; drawSelection(); }
      status(`${isAssemblyTool(kind) ? assemblyLabels[kind] : kind==="align" ? "Align" : isMeshFit(kind) || isSurfaceTool(kind) ? el(kind).dataset.tooltip : kind === "intersectSketch" ? "Intersect Sketch" : kind === "part" ? "Part" : tool instanceof SolidPatternTool ? tool.kind==="meshImport" ? "Mesh import" : tool.kind==="meshMove" ? "Mesh move" : tool.kind==="move" ? "Move" : tool.kind==="mirror" ? "Mirror" : "Pattern" : kind === "construction" ? "Construction" : kind === "helix" ? "Helix" : kind === "coil" ? "Coil" : kind === "thread" ? "Thread" : kind === "loft" ? "Loft" : kind === "sweep" ? "Sweep" : kind === "revolve" ? "Revolve" : kind === "fillet" ? "Fillet" : kind === "cutWithPins" || isSupport(kind) || isRegionTool(kind) ? el(kind).dataset.tooltip : kind === "meshTessellate" ? "Tessellate" : kind === "meshCrossSections" ? "Cross Sections" : kind === "meshParallelPlanes" ? "Parallel Planes" : kind === "meshPointsToPlane" ? "Points to Plane" : kind === "meshPointsToPerpendicularPlane" ? "Points to Perpendicular Plane" : kind === "meshPointsToParallelPlane" ? "Points to Parallel Plane" : kind === "meshScale" ? "Scale" : kind === "meshCalibrate" ? "Calibrate" : kind === "meshOrient" ? "Orient" : kind === "meshSimplify" ? "Simplify Mesh" : kind === "shell" ? "Shell" : kind === "offsetFace" ? "Offset Face" : kind === "splitBody" ? "Split Body" : kind === "boolean" ? "Boolean" : kind === "chamfer" ? "Chamfer" : "Extrusion"} ${editId ? "updated" : "created"}`);
    }, false, editId ? "Feature edit could not finish" : undefined);
    try {
      if (feature) {
        if (editId) {
          el("tool-panel").querySelector("h2")!.append(" · Edit");
          button("apply").dataset.tooltip = "Apply changes to this feature";
        }
        await tool.load(feature);
      } else if (tool instanceof AlignTool || tool instanceof AssemblyTool) {
        const keys=doc.objectTab==="Parts" ? doc.navigatorSelection ?? (doc.selectedPartPath?[doc.selectedPartPath]:[]) : [];
        await tool.seed(initial,keys);
      } else if (tool instanceof SolidPatternTool && (tool.kind==="move" || tool.kind==="mirror") && doc.objectTab==="Parts" && doc.selectedPartPath) {
        const part=doc.occurrences?.find(item=>item.path===doc.selectedPartPath);
        if(part) tool.pickInstance(part.instance);
        else await tool.seed(initial);
      } else await tool.seed(initial);
    } catch (error) {
      await tool.cancel().catch(cleanupError => appendOutput("Could not discard edit preview: " + message(cleanupError), true));
      const saved = doc.featureEdit;
      doc.featureEdit = undefined;
      closeTool(false);
      if (saved) {
        try {
          const timeline = await doc.scene.timeline.seek(saved.cursor);
          doc.activePartPath=saved.activePartPath;
          await refresh(false, timeline);
          doc.selection = saved.selection; doc.objectTab = saved.objectTab;
          drawSelection();
        } catch (restoreError) {
          appendOutput("Could not restore timeline position: " + message(restoreError), true);
        }
      }
      throw error;
    }
  }, !!proposal, editId ? "Could not open feature edit" : undefined, !editId && !proposal);
}
// Only the MCP host commits a reviewed command. The normal tools supply their
// existing selection, formula evaluation and preview, including for feature edits.
async function presentMcpTool(step: Step, decide: (apply: boolean) => void, draftId?: string): Promise<Review | undefined> {
  const doc = activeDocument;
  if (!doc || doc.tool || doc.scene.id !== step.sceneId || mcpTool) return;
  const operation = step.operation;
  const draft = doc.actionHistory?.activeSketch;
  if (draftId ? draft?.id !== draftId : !operation) return;
  if (operation?.type === "remove" || operation?.type === "surfaceImport" || operation?.type === "importSolid" || operation?.type === "meshImport") return;
  if (operation?.type === "part" && !["create","place","moveSketches"].includes(operation.inputs.action.type)) return;

  const panel = el("tool-panel");
  const ribbon = document.querySelector<HTMLElement>(".ribbon")!;
  const tabs = document.querySelector<HTMLElement>(".document-bar")!;
  mcpTool = {selection: [...doc.selection], editable: false, decide};
  const owner = mcpTool;
  tabs.inert = ribbon.inert = panel.inert = true;
  const release = () => {
    doc.selection = owner.selection;
    mcpTool = undefined;
    tabs.inert = ribbon.inert = panel.inert = false;
    pendingPreview = false;
    drawSelection();
  };
  try {
    if (draftId && draft) {
      await beginSketch(undefined, new Sketch(transport, draft));
    } else if (operation) {
      const kind = operation.type === "part" ? operation.inputs.action.type === "create" ? "part" : "pattern"
        : operation.type === "move" || operation.type === "mirror" || operation.type === "meshMove" ? "pattern" : operation.type;
      const edit = typeof step.inputs.editFeature === "string" ? step.inputs.editFeature : undefined;
      const placement = operation.type === "part" && (operation.inputs.action.type === "place" || operation.inputs.action.type === "moveSketches")
        ? operation.inputs.action.transform.type : undefined;
      if (kind==="convertToSolid" || kind==="baseFlange" || kind==="edgeFlange" || kind==="cutout" || kind==="sheetHole" || kind==="sheetSlot" || kind==="punch" || kind==="sheetRectangularPattern" || kind==="sheetCircularPattern" || kind==="sheetMirror" || kind==="unfold" || kind==="refold" || kind==="bend") {
        throw new Error("Use the Sheet Metal workbench to edit this feature.");
      }
      await beginSolid(kind, edit, undefined, placement, {id: edit, operation});
    }
    const solid = doc.solidTool;
    const sketch = doc.sketchTool;
    if (!solid && !sketch) { release(); return; }
    // A calculation may schedule a second preview when dependent fields resolve.
    while (solid?.pending) await new Promise(resolve => setTimeout(resolve, 16));
    const apply = button("apply"), reject = button("cancel");
    apply.textContent = "Apply";
    reject.textContent = "Reject";
    reject.dataset.tooltip = "Reject this step";
    let baseline: string | undefined;
    const snapshot = () => JSON.stringify((sketch ? sketch.state : solid?.reviewInputs) ?? null);
    const changed = () => baseline !== undefined && (baseline !== snapshot() || !(solid ?? sketch)!.ready);
    return {
      changed,
      editable(enabled) {
        if (owner !== mcpTool) return;
        if (enabled) baseline ??= snapshot();
        owner.editable = enabled;
        panel.inert = false;
        el("tool-window-fields").inert = !enabled;
        ribbon.inert = !enabled;
        apply.hidden = reject.hidden = !enabled;
        controls();
      },
      async finish(decision) {
        let reply: object = {};
        if (decision === "apply") {
          if (sketch) {
            const draft = await sketch.prepareFinish();
            if (changed()) reply = {sketchState: await draft.state()};
          } else if (solid && changed()) {
            if (!solid.ready || !solid.reviewInputs) throw Error("Wait for a valid preview");
            reply = {inputs: {...solid.reviewInputs, editFeature: solid.editFeature}};
          }
        }
        const saved = doc.featureEdit;
        try {
          if (decision === "reject" && sketch) await sketch.cancel();
          if (solid) await solid.cancel();
        } finally {
          doc.featureEdit = undefined;
          closeTool(false);
          release();
        }
        const timeline = saved && await doc.scene.timeline.seek(saved.cursor);
        if (saved) doc.activePartPath = saved.activePartPath;
        if (saved || decision === "reject" && sketch) await refresh(false, timeline);
        return reply;
      },
    };
  } catch (error) {
    release();
    throw error;
  }
}

async function resizeEditorWindow(args: unknown[]) {
  let [width, height] = args;
  if (args.length === 1 && typeof width === "string") {
    switch (width.trim().toLowerCase()) {
      case "4320p": case "8k": [width, height] = [7680, 4320]; break;
      case "2160p": case "4k": [width, height] = [3840, 2160]; break;
      case "1440p": case "2k": [width, height] = [2560, 1440]; break;
      case "1080p": case "fhd": [width, height] = [1920, 1080]; break;
      case "720p": case "hd": [width, height] = [1280, 720]; break;
      default: throw new Error("Unknown window size. Use 4320p (8K), 2160p (4K), 1440p (2K), 1080p (FHD) or 720p (HD).");
    }
  } else if (args.length !== 2) {
    throw new Error('Use window.resize(width, height) or window.resize("1080p").');
  }
  if (typeof width !== "number" || typeof height !== "number" ||
      !Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 800 || height < 600) {
    throw new Error("Window dimensions must be whole numbers of at least 800 × 600 logical pixels.");
  }
  if (!desktop) throw new Error(`Resizing the window to ${width} × ${height} is available only in the PamatCAD desktop app.`);
  const { getCurrentWindow, LogicalSize } = await import("@tauri-apps/api/window");
  const main = getCurrentWindow();
  // The native content frame can include space outside the usable webview on macOS.
  const scale = await main.scaleFactor();
  const before = (await main.innerSize()).toLogical(scale);
  const insetX = Math.round(before.width) - window.innerWidth;
  const insetY = Math.round(before.height) - window.innerHeight;
  await main.setSize(new LogicalSize(width + insetX, height + insetY));
  const actual = (await main.innerSize()).toLogical(scale);
  if (window.innerWidth !== Math.round(actual.width) - insetX ||
      window.innerHeight !== Math.round(actual.height) - insetY) {
    // The webview can receive its resize after setSize resolves.
    await new Promise<void>(resolve => {
      const done = () => {
        window.removeEventListener("resize", done);
        clearTimeout(timeout);
        resolve();
      };
      const timeout = setTimeout(done, 500);
      window.addEventListener("resize", done);
    });
  }
  return { width: window.innerWidth, height: window.innerHeight };
}

async function runConsole(source: string) {
  const doc = activeDocument;
  if (!doc) return;
  await work(async () => {
    appendOutput("› " + source);
    const worker = new Worker(new URL("./runtime/console.worker.ts", import.meta.url), { type: "module" });
    const { id, name, units } = doc.scene;
    const construction = await doc.scene.construction.list();
    const pending = new Set<Promise<unknown>>();
    let finished = false;
    let stopped = false;
    try {
      await new Promise<void>((resolve, reject) => {
        stopConsole = () => {
          stopped = finished = true;
          worker.terminate();
          status("Stopping script…");
          resolve();
        };
        controls();
        worker.onerror = (event) => reject(new Error(event.message));
        worker.onmessage = ({ data }) => {
          if (finished) return;
          if ("id" in data) {
            const job = data.method === "window.resize"
              ? resizeEditorWindow(data.params)
              : transport.request(data.method, data.params);
            pending.add(job);
            void job.then(
              (value) => { if (!finished) worker.postMessage({ id: data.id, value }); },
              (e) => {
                if (!finished) worker.postMessage({ id: data.id, error: message(e) });
                else appendOutput(message(e), true);
              },
            ).catch(reject).finally(() => pending.delete(job));
          } else {
            appendOutput(data.failure ?? data.output, !!data.failure);
            resolve();
          }
        };
        worker.postMessage({ source, scene: { id, name, construction, units } });
      });
    } finally {
      finished = true;
      stopConsole = undefined;
      worker.terminate();
      controls();
      // Stopping JavaScript cannot cancel requests already sent to the geometry engine.
      await Promise.allSettled(pending);
      await refresh();
      if (stopped) {
        appendOutput("Script stopped");
        status("Script stopped");
      }
    }
  });
}

export async function startEditor() {
  editorTheme.apply(document);
  updateSelectChevron(chevronIcon, editorTheme.definition.colors.foreground);
  initStatusLine();
  document.querySelector<HTMLImageElement>(".wordmark")!.src = wordmarkUrl;
  document.querySelector("#extrude img")!.outerHTML = extrudeIcon;
  document.querySelector("#revolve img")!.outerHTML = revolveIcon;
  document.querySelector("#loft img")!.outerHTML = loftIcon;
  for(const [name,icon] of Object.entries({helix:helixIcon,coil:coilIcon,thread:threadIcon})) {
    document.querySelector("#"+name+" img")!.outerHTML=icon;
  }
  document.querySelector("#sweep img")!.outerHTML = sweepIcon;
  document.querySelector("#fillet img")!.outerHTML = filletIcon;
  for (const kind of ["cutWithPins", ...supportKinds, ...regionKinds] as const) {
    document.querySelector("#"+kind+" img")!.outerHTML = featureIcons[kind];
    button(kind).onclick = () => { void beginSolid(kind); };
  }
  document.querySelector("#meshTessellate img")!.outerHTML = meshTessellateIcon;
  document.querySelector("#meshFitFlatSurface img")!.outerHTML = meshFitFlatSurfaceIcon;
  document.querySelector("#meshFitCurvedSurface img")!.outerHTML = meshFitCurvedSurfaceIcon;
  document.querySelector("#meshPointsToPlane img")!.outerHTML = meshPointsToPlaneIcon;
  document.querySelector("#meshPointsToPerpendicularPlane img")!.outerHTML = meshPointsToPerpendicularPlaneIcon;
  document.querySelector("#meshPointsToParallelPlane img")!.outerHTML = meshPointsToParallelPlaneIcon;
  document.querySelector("#meshCrossSections img")!.outerHTML = meshCrossSectionsIcon;
  document.querySelector("#meshParallelPlanes img")!.outerHTML = meshParallelPlanesIcon;
  document.querySelector("#meshRegionDisplay img")!.outerHTML = meshRegionDisplayIcon;
  document.querySelector("#meshSimplify img")!.outerHTML = meshSimplifyIcon;
  document.querySelector("#meshOrient img")!.outerHTML = meshOrientIcon;
  document.querySelector("#meshCalibrate img")!.outerHTML = meshCalibrateIcon;
  document.querySelector("#meshScale img")!.outerHTML = meshScaleIcon;
  document.querySelector("#shell img")!.outerHTML = shellIcon;
  document.querySelector("#offsetFace img")!.outerHTML = offsetFaceIcon;
  document.querySelector("#boolean img")!.outerHTML = booleanIcon;
  document.querySelector("#splitBody img")!.outerHTML = splitBodyIcon;
  document.querySelector("#chamfer img")!.outerHTML = chamferIcon;
  document.querySelector("#new-sketch img")!.outerHTML = sketchIcon;
  for (const kind of surfaceKinds) document.querySelector("#"+kind+" img")!.outerHTML=featureIcons[kind];
  document.querySelector("#surface-sketch img")!.outerHTML=sketchIcon;
  for (const icon of document.querySelectorAll("#solid-ribbon svg, #surface-ribbon svg")) icon.setAttribute("aria-hidden", "true");
  el("web-menu").hidden = desktop;
  let shiftedPath: SelectionItem[] = [];
  viewport = new Viewport(
    el("viewport"),
    (hit) => {
      const doc = activeDocument;
      if (sheetPick && hit.item) return sheetPick(hit.item, hit.additive);
      if (!doc || busy) return;
      if(hit.item?.datum){select(hit.item,hit.additive);return}
      const tool = doc.solidTool;
      const beforeClick = shiftedPath;
      shiftedPath = [];
      if ((hit.doubleClick || hit.additive) && !doc.sketchTool && (!mcpTool || mcpTool.editable) &&
          (tool instanceof SweepTool || tool instanceof LoftTool || tool instanceof SolidPatternTool ||
           tool instanceof ConstructionTool && tool.isPath || tool instanceof SurfaceTool ||
           tool instanceof ExtrudeTool || tool instanceof RevolveTool) &&
          (tool.filter === "curves" || tool.filter === "surfaceProfiles" || tool.filter === "planarSketches")) {
        const item = hit.item;
        const source = item?.kind === "sketchCurve" ? doc.sketches.get(item.ref.sketchId)
          : item?.kind === "edge" ? doc.proxies.get(item.ref.bodyId) : undefined;
        if (item && source && hit.doubleClick) {
          const chain = tangentChain(item, source);
          // A first Shift-click can toggle off the path's direction reference.
          const restore = hit.additive && beforeClick.some(i => selectionKey(i) === selectionKey(item));
          void tool.select(restore ? selectGeometry(beforeClick, chain, true, true, true) : chain, hit.additive && !restore);
          return;
        }
        if (source && hit.additive) shiftedPath = [...(tool instanceof SurfaceTool ? tool.items() : tool.selection)];
      }
      if (doc.sketchTool) doc.sketchTool.click(hit);
      else if (doc.solidTool instanceof MeshCrossSectionsTool && doc.solidTool.placingAxis) {
        if (!mcpTool || mcpTool.editable) doc.solidTool.pickAxis(hit.point);
      }
      else if (doc.solidTool instanceof MeshFitSurfaceTool) doc.solidTool.pick(hit);
      else if (doc.measureTool) doc.measureTool.pick(hit.item, hit.world);
      else if (doc.solidTool instanceof SurfaceTool || doc.solidTool instanceof MeshTransformTool || doc.solidTool instanceof MeshPointsToPlaneTool || doc.solidTool instanceof SlotSupportTool || doc.solidTool instanceof CutWithPinsTool) {
        if (!mcpTool || mcpTool.editable) doc.solidTool.select(hit.item, hit.additive, hit.world);
      } else select(hit.item, hit.additive, hit.doubleClick);
    },
    point => {
      activeDocument?.sketchTool?.move(point);
      const tool = activeDocument?.solidTool;
      if (tool instanceof MeshCrossSectionsTool && tool.placingAxis && (!mcpTool || mcpTool.editable)) tool.hoverAxis(point);
    },
    editorTheme.definition,
  );
  el("model-canvas").addEventListener("contextmenu",event=>{
    if(!activeDocument || activeDocument.tool || busy || pendingPreview) return;
    const key=viewport.solidAt(event);
    if(key) browser.showPropertiesMenu(event,key);
  });
  viewport.onPaintTriangle = index => {
    const tool = activeDocument?.solidTool;
    if (!busy && (!mcpTool || mcpTool.editable) && (tool instanceof SlotSupportTool || tool instanceof MeshRegionsTool)) tool.paint(index);
  };
  viewport.onPickPart=(path,additive)=>{
    const doc=activeDocument;
    const occurrence=doc?.occurrences?.find(item=>item.path===path || path.startsWith(item.path+"|") && item.parentPath===doc.activePartPath);
    if(doc?.solidTool instanceof AlignTool || doc?.solidTool instanceof AssemblyTool) doc.solidTool.pickInstance(path,additive);
    else if(occurrence && doc?.solidTool instanceof SolidPatternTool) doc.solidTool.pickInstance(occurrence.instance,additive);
    else if(doc && !doc.tool) {doc.navigatorSelection=undefined;doc.selectedPartPath=path;doc.selection=[];doc.objectTab="Parts";drawSelection();}
  };
  viewport.onPickJoint=(id,drive)=>{
    const doc=activeDocument;
    if(!doc||busy||mcpTool&&!mcpTool.editable)return;
    if(doc.solidTool instanceof AssemblyTool&&doc.tool==="assemblyDrive"){
      if(!drive)doc.solidTool.pickRelationship(id);
    }else if(!doc.tool){
      if(doc.timelineSelected!==id){selectTimelineFeature(id);drawLists()}
      if(drive&&!button("assemblyDrive").disabled)void beginSolid("assemblyDrive");
    }
  };
  toolWindow = initToolWindow(el("tool-panel"), (state) => { if (activeDocument) activeDocument.toolWindow = state; });
  editorTheme.subscribe((theme) => {
    updateSelectChevron(chevronIcon, theme.colors.foreground);
    viewport.setTheme(theme);
  });
  button("new-sketch").onclick = () => { void beginSketch(); };
  button("sketch-view").onclick = () => viewport.alignSketch(undefined, activeDocument?.sketchTool?.alignmentView);
  button("extrude").onclick = () => { void beginSolid("extrude"); };
  button("revolve").onclick = () => { void beginSolid("revolve"); };
  for(const kind of Object.keys(assemblyLabels) as AssemblyToolKind[])button(kind).onclick=()=>void beginSolid(kind);
  button("align").onclick=()=>void beginSolid("align");
  for(const kind of ["rectangular","circular","line","move","mirror"] as const)button("pattern-"+kind).onclick=()=>{void beginSolid("pattern",undefined,undefined,kind);};
  button("loft").onclick = () => { void beginSolid("loft"); };
  for(const name of ["helix","coil","thread"] as const)button(name).onclick=()=>{void beginSolid(name)};
  button("sweep").onclick = () => { void beginSolid("sweep"); };
  button("fillet").onclick = () => { void beginSolid("fillet"); };
  button("meshTessellate").onclick = () => { void beginSolid("meshTessellate"); };
  button("meshFitFlatSurface").onclick = () => { void beginSolid("meshFitFlatSurface"); };
  button("meshFitCurvedSurface").onclick = () => { void beginSolid("meshFitCurvedSurface"); };
  button("meshPointsToPlane").onclick = () => { void beginSolid("meshPointsToPlane"); };
  button("meshPointsToPerpendicularPlane").onclick = () => { void beginSolid("meshPointsToPerpendicularPlane"); };
  button("meshPointsToParallelPlane").onclick = () => { void beginSolid("meshPointsToParallelPlane"); };
  button("meshCrossSections").onclick = () => { void beginSolid("meshCrossSections"); };
  button("meshParallelPlanes").onclick = () => { void beginSolid("meshParallelPlanes"); };
  button("meshRegionDisplay").onclick = () => {
    const doc = activeDocument;
    if (!doc) return;
    doc.regionDisplay = doc.regionDisplay === "regions" ? "surfaces" : doc.regionDisplay === "surfaces" ? "normal" : "regions";
    doc.selection = doc.selection.filter(p => p.kind !== "body" || p.region === undefined);
    drawSelection();
  };
  button("meshSimplify").onclick = () => { void beginSolid("meshSimplify"); };
  button("meshOrient").onclick = () => { void beginSolid("meshOrient"); };
  button("meshCalibrate").onclick = () => { void beginSolid("meshCalibrate"); };
  button("meshScale").onclick = () => { void beginSolid("meshScale"); };
  button("shell").onclick = () => { void beginSolid("shell"); };
  button("offsetFace").onclick = () => { void beginSolid("offsetFace"); };
  const importMesh = () => void beginSolid("pattern", undefined, undefined, "meshImport");
  button("pattern-meshImport").onclick = importMesh;
  button("solid-meshImport").onclick = importMesh;
  button("pattern-meshMove").onclick=()=>void beginSolid("pattern",undefined,undefined,"meshMove");
  button("measure").onclick = beginMeasure;
  button("boolean").onclick = () => { void beginSolid("boolean"); };
  for(const kind of surfaceKinds)button(kind).onclick=()=>void beginSolid(kind);
  button("surface-sketch").onclick=()=>void beginSketch();
  button("splitBody").onclick = () => { void beginSolid("splitBody"); };
  button("chamfer").onclick = () => { void beginSolid("chamfer"); };
  initConstructionRibbon(kind=>{void beginSolid("construction",undefined,kind);});
  viewport.onPlaneResize=async(plane,display)=>{
    const doc=activeDocument;if(!doc||doc.tool)return;
    try {
      const construction = doc.scene.construction;
      const updated = await construction.resizePlane(plane, display);
      const previous = construction.planes.find(item => item.reference.id === plane.id);
      if (previous) {
        Object.assign(previous, updated);
        construction.planeDisplays[plane.id] = updated.display;
      } else await construction.list();
      status("Plane display resized");
    }
    catch(error){status(message(error));throw error;}
  };
  cam = new CamWorkspace(viewport);
  const runShortcut = (command: HTMLButtonElement) => {
    if (command.dataset.tool === "dimension") activeDocument?.sketchTool?.choose("dimension");
    else if (command.dataset.cam && cam?.ready) {
      // Initial CAM setup selection closes panels. Ignore stale keys after a workspace change.
      const ready = cam.ready;
      void ready.then(() => {
        if (cam?.ready === ready && !home.visible && !document.querySelector("dialog[open]")) command.click();
      });
    } else command.click();
  };
  ribbon = initRibbon(document.querySelector<HTMLElement>(".ribbon")!, value => {
    if (!activeDocument) return;
    activeDocument.workbench = value;
    drawViewportSelection();
    controls();
  }, () => activeDocument?.sketchTool, runShortcut);
  button("sheet-open-status").onclick=()=>openSheetTool("refold");
  for (const command of document.querySelectorAll<HTMLButtonElement>("[data-sheet]")) {
    command.onclick = () => openSheetTool(command.dataset.sheet!);
  }
  button("intersectSketch").onclick = () => { void beginSolid("intersectSketch"); };
  const parameters = initParameters({
    current: () => activeDocument?.scene,
    locked: () => !!activeDocument?.tool && activeDocument.tool !== "sketch",
    highlight: features => {if(activeDocument){activeDocument.timelineRelated=features;drawLists();}},
    apply: async changes => {
      const doc = activeDocument!;
      let result: Awaited<ReturnType<Scene["parameters"]["apply"]>> | undefined, failure: unknown;
      await work(async () => {
        try {
          result = await doc.scene.parameters.apply(changes);
          await refresh();
          await doc.sketchTool?.refreshParameters();
          status("Parameters updated");
        } catch(error) {failure=error;throw error;}
      });
      if(failure)throw failure;
      return result!;
    },
  });
  button("parameters").onclick = () => {void parameters.show();};
  initTooltips([document.querySelector<HTMLElement>(".timeline")!, document.querySelector<HTMLElement>(".ribbon")!, el("viewport"), el("parameters-dialog")]);
  button("home").onclick = () => viewport.home();
  const cameraButton = button("camera-mode");
  const cameraModes = el("camera-modes");
  const setCameraMenuOpen = (open: boolean) => {
    cameraModes.hidden = !open;
    cameraButton.setAttribute("aria-expanded", String(open));
    if (open) cameraModes.querySelector<HTMLInputElement>("input:checked")!.focus();
  };
  cameraButton.onclick = () => setCameraMenuOpen(cameraModes.hidden);
  cameraModes.onclick = (event) => {
    const choice = event.target;
    if (!(choice instanceof HTMLInputElement)) return;
    if (choice.value !== "orthographic" && choice.value !== "perspective") return;
    viewport.setCameraMode(choice.value);
    setCameraMenuOpen(false);
    cameraButton.focus();
  };
  const closeCameraMenuOutside = (event: Event) => {
    if (cameraModes.hidden || !(event.target instanceof Node)) return;
    if (!cameraButton.contains(event.target) && !cameraModes.contains(event.target)) setCameraMenuOpen(false);
  };
  document.addEventListener("pointerdown", closeCameraMenuOutside);
  document.addEventListener("focusin", closeCameraMenuOutside);
  for (const b of document.querySelectorAll<HTMLButtonElement>("[data-part-command]")) b.onclick=()=>void partCommand(b.dataset.partCommand!);
  browser = initSceneBrowser({
    properties(key) {
      const doc=activeDocument;
      const [path,member]=key.split("#"), id=member??path;
      const proxy=doc?.proxies.get(id);
      if(!doc || !proxy || proxy.meshName!==undefined || busy || pendingPreview || doc.tool) return;
      if(proxy.kind==="surface")return ()=>void work(async()=>{
        const info=await core.surface.properties(proxy.body);
        status(`Surface area ${Number(info.areaMm2.toPrecision(8))} mm², ${info.faces} faces, ${info.freeEdges} free edges`);
      });
      const world=member ? doc.occurrences?.find(o=>o.path===path)?.world.elements : undefined;
      const placement:PhysicalQuery["placement"]=world ? [
        [world[0],world[4],world[8],world[12]], [world[1],world[5],world[9],world[13]],
        [world[2],world[6],world[10],world[14]],
      ] : undefined;
      const label=bodyLabel(id,doc.proxies);
      return ()=>void work(async()=>{
        const body = new Body(transport, proxy.body);
        await showProperties(core,doc.scene,body,label,placement,p=>viewport.markCenter(p), async () => {
          const [bodies, timeline] = await Promise.all([doc.scene.bodies.revisions(), doc.scene.timeline.status()]);
          if (bodies.length !== doc.proxies.size || bodies.some(({body, revision}) => doc.proxies.get(body.id)?.revision !== revision)) {
            return refresh(false, timeline);
          }
          doc.timelineStatus = timeline;
          doc.materials = new Map(bodies.flatMap(({body, material}) => material ? [[body.id, material] as const] : []));
          if (doc === activeDocument) viewport.setBodies(doc.proxies, doc.materials);
        });
      },false,"Could not measure solid");
    },
    renameAction(node) {
      const doc = activeDocument;
      if (!doc || busy || pendingPreview || doc.tool || node.kind === "part" || node.id.startsWith("@origin:")) return;
      const id = node.id.split("#").at(-1)!;
      const builtin = doc.scene.construction.builtin;
      if ([...Object.values(builtin.planes), ...Object.values(builtin.axes)].some(ref => ref.id === id)) return;
      return async () => {
        const name = await promptName("Rename", node.label, false, true);
        if (!name || name === node.label || doc !== activeDocument) return;
        await work(async () => {
          await doc.scene.features.metadata(id, {name, color: doc.timelineStatus?.metadata[id]?.color ?? null});
          doc.timelineStatus = await doc.scene.timeline.status();
        });
      };
    },
    removeAction(key) {
      const doc = activeDocument;
      if (!doc || busy || pendingPreview || doc.tool || !doc.timelineStatus?.canCreate || !removalTarget(doc, key)) return;
      return () => removeFromScene(doc, key);
    },
    exportActions(key) {
      const doc = activeDocument;
      if (!doc || busy || pendingPreview || doc.tool) return [];
      const target = exportTarget(doc, key);
      if (!target) return [];
      const actions = [{ label: "Export Mesh…", run: () => beginExport("mesh", key) }];
      if (exportContents(doc, { type: "selected", targets: [target] }).solid)
        actions.unshift({ label: "Export Solid…", run: () => beginExport("solid", key) });
      return actions;
    },
    partActions(key) {
      const [path,member]=key.split("#");const id=member??path;
      const doc=activeDocument;
      if (!doc || busy || doc.tool || !doc.timelineStatus?.canCreate) return [];
      const relationship=doc.assembly?.find(f=>f.id===id);
      if(relationship&&isAssemblyTool(relationship.operation.type)){
        const type=relationship.operation.type;
        const actions=[{label:"Edit "+assemblyLabels[type],run:()=>void beginSolid(type,id)}];
        const op=relationship.operation;
        if(op.type==="assemblyJoint"||op.type==="assemblyConstraint"||op.type==="assemblyRigidGroup"||
          op.type==="assemblyMotionLink"||op.type==="assemblyGuidedChain"){
          const suppressed=!op.inputs.suppressed;
          actions.push({label:suppressed?"Suppress":"Resume",run:()=>void work(async()=>{
            const edit={editFeature:id,suppressed};
            if(op.type==="assemblyJoint")await doc.scene.assembly.joint({...op.inputs,...edit});
            else if(op.type==="assemblyConstraint")await doc.scene.assembly.constraint({...op.inputs,...edit});
            else if(op.type==="assemblyMotionLink")await doc.scene.assembly.motionLink({...op.inputs,...edit});
            else if(op.type==="assemblyGuidedChain")await doc.scene.assembly.guidedChain({...op.inputs,...edit});
            else await doc.scene.assembly.rigidGroup({...op.inputs,...edit});
            await refresh();
          })});
        }
        const driver=(op.type==="assemblyGuidedChain"||op.type==="assemblyMotionLink")&&!op.inputs.suppressed
          ? doc.assembly?.find(f=>f.id===op.inputs.driver) : relationship;
        if(driver&&canDrive(driver.operation))
          actions.push({label:"Drive",run:()=>{selectTimelineFeature(driver.id);void beginSolid("assemblyDrive")}});
        return actions;
      }
      if (doc.occurrences?.some(i=>i.path===id)) return [id===doc.activePartPath?"Deactivate":"Activate","Rename Part","Ground / Unground","Find in timeline"].map((label,i)=>({
        label,run:()=>void partCommand(["activate","rename","ground","find"][i],id),
      }));
      if (!doc.occurrences?.length || !(doc.proxies.has(id) || doc.sketches.has(id) || [...doc.scene.construction.axes,...doc.scene.construction.planes,...doc.scene.construction.points,...doc.scene.construction.helices].some(o=>o.reference.id===id)) || [...Object.values(doc.scene.construction.builtin.axes),...Object.values(doc.scene.construction.builtin.planes)].some(r=>r.id===id)) return [];
      const actions=[{label:"Move to Part",run:()=>void partCommand("transfer",id,member?path:undefined)}];
      if(doc.parts?.owners[id]) actions.push({label:"Remove from Part",run:()=>void partCommand("remove",id,member?path:undefined)});
      return actions;
    },
    onTab(tab) {
      if (activeDocument) activeDocument.objectTab = tab;
      drawLists();
    },
    onSelect(key, additive) {
      const [path,member]=key.split("#");const id=member??path;
      const doc = activeDocument;
      if (!doc) return;
      if(doc.assembly?.some(f=>f.id===key)){
        if(doc.solidTool instanceof AssemblyTool)doc.solidTool.pickRelationship(key);
        else if(!doc.tool){selectTimelineFeature(key);drawLists()}
        return;
      }
      const item = navigatorItem(doc, key);
      if(sheetPick && sheetSelection){
        if(item)sheetPick(item,additive);
        else {
          const region=doc.sketches.get(key.split("/region/")[0])?.regions?.find(r=>r.region.sketchId+"/"+r.region.id===key);
          if(region)sheetPick({kind:"region",ref:region.region},additive);
        }
        return;
      }
      if(item?.datum){select(item,additive);return}
      if ((!doc.tool && (item || doc.occurrences?.some(o => o.path === key))) ||
          (doc.tool === "export" && exportTarget(doc, key))) {
        const previous = selectedNavigatorKeys(doc);
        const keys = !additive ? [key] : previous.includes(key) ? previous.filter(id => id !== key) : [...previous, key];
        doc.navigatorSelection = keys;
        doc.selectedPartPath = keys.findLast(id => exportTarget(doc, id)?.type === "part");
        const items = new Map<string, SelectionItem>();
        for (const row of keys) {
          const selected = navigatorItem(doc, row);
          if (selected) items.set(selectionOwner(selected), selected);
        }
        doc.selection = [...items.values()];
        drawSelection(true);
        return;
      }
      const occurrence=doc.occurrences?.find(i=>i.path===id);
      if (occurrence) {
        if(doc.solidTool instanceof AssemblyTool){doc.solidTool.pickInstance(id,additive);return}
        doc.selectedPartPath=id;
        if(doc.solidTool instanceof AlignTool) doc.solidTool.pickInstance(id,additive);
        else if(doc.solidTool instanceof SolidPatternTool) doc.solidTool.pickInstance(occurrence.instance,additive);
        drawSelection(); return;
      }
      if (item) {
        const scoped=doc.solidTool instanceof AlignTool || doc.solidTool instanceof AssemblyTool || doc.solidTool instanceof NewPartTool ||
          doc.solidTool instanceof SolidPatternTool && doc.solidTool.pickingPartPivot;
        select(scoped && member?{...item,partPath:path}:item, additive);
      }
      else {
        const region = doc.sketches.get(id.split("/region/")[0])?.regions?.find(r => r.region.sketchId + "/" + r.region.id === id);
        if (region) select({ kind: "region", ref: region.region }, additive);
      }
    },
    onActivate(key) {
      let id=key.split("#").at(-1)!;
      const doc=activeDocument;
      const feature=doc?.assembly?.find(f=>f.id===id);
      if(feature&&isAssemblyTool(feature.operation.type)){void beginSolid(feature.operation.type,id);return}
      if(doc?.occurrences?.some(i=>i.path===id)) {void partCommand("activate",id);return;}
      if(!doc?.sketches.has(id)) return;
      if (doc.sketches.get(id)?.spatial) { void beginSolid("intersectSketch", id); return; }
      while(doc.parts?.linkedSketches[id]) id=doc.parts.linkedSketches[id]!;
      void beginSketch(id);
    },
    onVisibility: (key, visible) => changeVisibility(key?.split("#").at(-1), visible),
    onFind(key) {
      const id=key.split("#").at(-1)!;
      changeVisibility(id, true);
      viewport.frameObject(id.split("/region/")[0]);
    },
    canHighlightTimeline(id) {
      const doc = activeDocument;
      if (!doc || id.startsWith("@origin:")) return false;
      return ![...Object.values(doc.scene.construction.builtin.axes), ...Object.values(doc.scene.construction.builtin.planes)].some(ref => ref.id === id);
    },
    onHighlightTimeline(key) {
      const id=key.split("#").at(-1)!;
      const doc = activeDocument;
      if (!doc || busy) return;
      const owner = id.split("/region/")[0];
      void work(async () => {
        const entries = doc.entries.slice(0, doc.timelineStatus?.cursor ?? 0);
        let ids: string[];
        if (doc.proxies.has(owner)) {
          const solidEntries = entries.filter(entry => !["sketch", "construction", "meshPointsToParallelPlane", "meshPointsToPerpendicularPlane", "meshPointsToPlane", "meshCrossSections", "meshParallelPlanes", "branch"].includes(entry.type));
          const features = await Promise.all(solidEntries.map(entry => doc.scene.features.get(entry.id)));
          ids = features.filter(feature => [...feature.newSolids, ...feature.affectedSolids, ...feature.removedSolids,...feature.newSurfaces??[],...feature.affectedSurfaces??[],...feature.removedSurfaces??[],...feature.newMeshes??[],...feature.affectedMeshes??[]].some(body => body.id === owner)).map(feature => feature.id);
        } else ids = entries.filter(entry => entry.id === owner).map(entry => entry.id);
        if (activeDocument !== doc) return;
        doc.timelineRelated = ids;
        drawTimeline();
        timeline.revealFeatures(ids);
        status(ids.length ? `${ids.length} timeline feature${ids.length === 1 ? "" : "s"} highlighted` : "No timeline features found");
      }, false, undefined, true);
    },
  });
  documentStorage = await createDocumentStorage();
  home = initHome(documentStorage, {...storeActions, upload:()=>{void openFile();}, openDialog:()=>{void openStoreBrowser();},close:()=>home.hide()});
  window.addEventListener("pamatcad:store-colors",controls);
  window.addEventListener("pamatcad:reset-ui",controls);
  documentTabs = initDocumentTabs({ home: () => {void showHome();}, activate: activateDocument, close: (id) => { void closeDocument(id); }, create: () => { void newScene(); }, reorder: reorderDocument });
  await initOutputDock(runConsole, status);
  timeline = initTimeline({
    undo: () => { void changeHistory(false); },
    redo: () => { void changeHistory(true); },
    async seek(after) {
      const doc = activeDocument;
      if (!doc || busy || pendingPreview || doc.tool) return;
      await work(async () => {
        try { doc.timelineStatus = await doc.scene.timeline.seek(after); }
        catch (error) {
          await refresh().catch(refreshError => appendOutput("Could not refresh timeline: " + message(refreshError), true));
          throw error;
        }
        await refresh(false, doc.timelineStatus);
        status(after === doc.timelineStatus.head ? "Timeline end" : `Viewing state after feature ${after}`);
      }, true);
    },
    select: selectTimelineFeature,
    activate: branch => work(async () => {
      const doc = activeDocument!;
      const timeline = await doc.scene.timeline.branches.activate(branch);
      doc.selection = []; doc.navigatorSelection = undefined; doc.timelineRelated = [];
      await refresh(false, timeline);
    }, true),
    create: (after, name) => timelineOperation(() => activeDocument!.scene.timeline.branches.create({after,name})),
    recompute: branches => timelineOperation(() => activeDocument!.scene.timeline.recompute({
      scope: branches ? "selected" : "all", branches, throughHead: true,
    })),
    replay: after => timelineOperation(() => activeDocument!.scene.timeline.replay({branch:activeDocument!.timelineStatus!.branch,after})),
    inspect: (id, action) => activeDocument!.scene.timeline.inspectChange(id,action),
    apply: (id, action, revision) => timelineOperation(() => activeDocument!.scene.timeline.applyChange(id,action,revision)),
    metadata: (id, metadata) => work(async () => {
      const doc = activeDocument!;
      await doc.scene.features.metadata(id, metadata);
      // Status includes branch names, metadata and the revision used by timeline edits.
      doc.timelineStatus = await doc.scene.timeline.status();
    }, true),
    related: highlightRelated,
    clearRelated() { if(activeDocument) {activeDocument.timelineRelated=[];activeDocument.partFilter=undefined;drawLists();} },
    edit(id) {
      const doc = activeDocument;
      if (!doc || busy || pendingPreview || doc.tool) return;
      const type = doc.entries.find(entry => entry.id === id)?.type;
      if (type === "remove" || type === "importSolid" || type === "surfaceImport") return;
      if(type==="convertToSolid")return;
    if (type==="baseFlange" || type==="edgeFlange" || type==="cutout" || type==="sheetHole" || type==="sheetSlot" || type==="punch" || type==="sheetRectangularPattern" || type==="sheetCircularPattern" || type==="sheetMirror" || type==="unfold" || type==="refold" || type==="bend") {openSheetTool(type,id);return;}
    if (type === "part") {void editPartFeature(id);return;}
      if (type&&isAssemblyTool(type)) { void beginSolid(type,id);return; }
      if (type === "align") { void beginSolid("align",id);return; }
      if (type === "construction") { void beginSolid("construction", id); return; }
      if (type === "pattern" || type === "move" || type === "mirror" || type==="meshImport" || type==="meshMove") { void beginSolid("pattern", id); return; }
      if (type === "fillet") { void beginSolid("fillet", id); return; }
      if (type === "cutWithPins" || isSupport(type)) { void beginSolid(type,id); return; }
      if (type === "meshTessellate") { void beginSolid("meshTessellate", id); return; }
      if (type === "meshPointsToParallelPlane" || type === "meshPointsToPerpendicularPlane" || type === "meshPointsToPlane" || type === "meshCrossSections" || type === "meshParallelPlanes") { void beginSolid(type, id); return; }
      if (type === "meshRegions" || isRegionTool(type)) { void beginSolid(type, id); return; }
      if (type === "meshSimplify") { void beginSolid("meshSimplify", id); return; }
      if (type === "meshOrient") { void beginSolid("meshOrient", id); return; }
      if (type === "meshCalibrate") { void beginSolid("meshCalibrate", id); return; }
      if (isMeshFit(type)) { void beginSolid(type, id); return; }
      if (type === "meshScale") { void beginSolid("meshScale", id); return; }
      if (type === "shell") { void beginSolid("shell", id); return; }
      if (type === "offsetFace") { void beginSolid("offsetFace", id); return; }
      if (type === "intersectSketch") { void beginSolid("intersectSketch", id); return; }
      if (type === "boolean") { void beginSolid("boolean", id); return; }
      if (isSurfaceTool(type)) { void beginSolid(type,id); return; }
      if (type === "splitBody") { void beginSolid("splitBody", id); return; }
      if (type === "chamfer") { void beginSolid("chamfer", id); return; }
      if (type === "loft") { void beginSolid("loft", id); return; }
      if (type==="helix"||type==="coil"||type==="thread"){void beginSolid(type,id);return;}
      if (type === "sweep") { void beginSolid("sweep", id); return; }
      if (type === "revolve") { void beginSolid("revolve", id); return; }
      if (type === "extrude") { void beginSolid("extrude", id); return; }
      void beginSketch(id);
    },
  });
  document.addEventListener("click", event => {
    const doc = activeDocument;
    if (!doc?.timelineSelected || !(event.target instanceof Element) ||
      event.target.closest(".timeline, .timeline-menu, .timeline-dialog, .joint-marker") ||
      event.target.closest("#assemblyDrive") && doc.assembly?.some(f=>f.id===doc.timelineSelected)) return;
    doc.timelineSelected = undefined;
    doc.timelineHighlight = undefined;
    if (document.activeElement instanceof HTMLElement && document.activeElement.closest(".timeline")) document.activeElement.blur();
    drawTimeline();
    drawViewportSelection();
  }, { capture: true });
  const inspectors = initInspectors(() => activeDocument?.scene, (id, related) => {
    if (activeDocument) { activeDocument.timelineRelated = related; selectTimelineFeature(id); }
  }, id => {
    const type = activeDocument?.entries.find(entry => entry.id === id)?.type;
    if(type==="convertToSolid")return;
    if (type==="baseFlange" || type==="edgeFlange" || type==="cutout" || type==="sheetHole" || type==="sheetSlot" || type==="punch" || type==="sheetRectangularPattern" || type==="sheetCircularPattern" || type==="sheetMirror" || type==="unfold" || type==="refold" || type==="bend") {openSheetTool(type,id);return;}
    if (type === "part") {void editPartFeature(id);return;}
    if (type === "importSolid" || type === "surfaceImport" || type === "remove") return;
    if (type === "sketch") void beginSketch(id);
    else if (type === "move" || type === "mirror" || type==="meshImport" || type==="meshMove") void beginSolid("pattern", id);
    else void beginSolid(type && type !== "branch" ? type : "extrude", id);
  });
  window.addEventListener("pamatcad:log-feature", event => {
    const {branch,feature} = (event as CustomEvent<{branch:string;feature:string}>).detail;
    const doc=activeDocument;if(!doc||busy||doc.tool)return;
    void work(async()=>{const timeline = doc.timelineStatus?.branch !== branch ? await doc.scene.timeline.branches.activate(branch) : undefined; await refresh(false, timeline); selectTimelineFeature(feature);});
  });
  let cleanupTimer: number | undefined;
  menu = initMenu({ diagnostics: () => showDiagnostics(viewport), performance: core.performance,
    scheduleCacheCleanup(seconds) {
      window.clearInterval(cleanupTimer);
      cleanupTimer = window.setInterval(() => {
        if (!documents.size || busy || pendingPreview || pendingRequests || activeDocument?.tool) return;
        void core.performance(undefined, {collectCache: true}).catch(error => appendOutput(message(error), true));
      }, seconds * 1000);
    },
    materials: core.materials, evaluateLength: async expression => {
    const scene = await core.scene.create(null, { length: "mm", angle: "deg", weight: "g" });
    try {
      const result = await scene.evaluateFormula(expression, { expectedDimension: "length" });
      if (result.references?.length) throw new Error("Viewport size cannot reference parameters.");
      return result.computed.value * unitScale[result.computed.unit];
    } finally { await scene.close(); }
  }, applyViewport: settings => viewport.setViewportSettings(settings),
    exportWeb: () => {
      const doc = activeDocument;
      if (!doc || doc.tool) return;
      void work(async () => {
        const name = doc.savedFile?.name ?? doc.displayName ?? doc.scene.name ?? "Untitled";
        const exported = await publishDialog(core, doc.scene, name, doc.webConfig,
          config => presentation(doc, config), config => {
            if (JSON.stringify(doc.webConfig) === JSON.stringify(config)) return;
            doc.webConfig = config;
            doc.modified = true;
            queueAutosave(doc);
          });
        if (exported) status("Website exported");
      });
    },
    importMesh, exportSolid: () => beginExport("solid"), exportMesh: () => beginExport("mesh"),
    undo: () => { void changeHistory(false); }, redo: () => { void changeHistory(true); }, open: () => {void openStoreBrowser();}, importSurface:()=>{void importSolid(true);}, importSolid: () => {void importSolid();}, upload:()=>{void openFile();}, save: () => {void manualSave();}, saveAs:()=>{void manualSave(true);}, rename:()=>{void renameFile();}, delete:()=>{if(activeDocument?.savedFile)void deleteStored(activeDocument.savedFile).catch(error=>status(message(error)));}, close:()=>{void discardAutosave().catch(error=>status(message(error)));}, download:()=>{void downloadFile();}, graph: inspectors.graph, cache: inspectors.cache, newScene: () => { void newScene(); }, screenshot: async (mode) => {
    try {
      await saveScreenshot(await captureScreenshot(viewport, mode), mode);
    } catch (error) {
      const text = "Could not capture screenshot: " + message(error);
      status(text);
      appendOutput(text, true);
    }
  }, resetUi: () => {
    resetUiSettings();
    for (const doc of documents.values()) {
      doc.objectTab = "Bodies";
      doc.toolWindow = undefined;
    }
    toolWindow.restore();
    viewport.setCameraMode("orthographic");
    document.querySelector<HTMLInputElement>('input[name="projection"][value="orthographic"]')!.checked = true;
    drawLists();
  } });
  initDoubleTaps();
  const handleShortcut = (e: KeyboardEvent) => {
    const doc = activeDocument;
    if (e.defaultPrevented || e.target instanceof Element && e.target.closest("dialog")) return;
    // Space already activates the focused control on release.
    if (e.type === "keyup" && e.code === "Space" && e.target instanceof Element && e.target.closest("button, summary, input, [role=button]")) return;
    if (mcpTool && (!mcpTool.editable || e.metaKey || e.ctrlKey)) return;
    const action = shortcutAction(e, home.visible ? undefined : doc?.workbench);
    if (e.type === "keyup" && !action) return;
    if (action === "autocomplete") return; // Handled only by formula fields.
    const typing = e.target instanceof HTMLElement && (e.target.isContentEditable ||
      e.target.closest("textarea, input:not([type=range]):not([type=checkbox]):not([type=radio]), select, [role=textbox]"));
    if ((action === "save" || action === "open") && (!typing || e.metaKey || e.ctrlKey) && !mcpTool) {
      e.preventDefault();
      if (!e.repeat) void (action === "save" ? manualSave() : openStoreBrowser());
      return;
    }
    if (home.visible) {if(e.key==="Escape")home.hide();return;}
    if ((action === "undo" || action === "redo") && !typing) {
      e.preventDefault();
      void changeHistory(action === "redo");
      return;
    }
    if (!cameraModes.hidden) {
      if (e.key === "Escape") {
        setCameraMenuOpen(false);
        cameraButton.focus();
      } else if (e.key === "Enter" && e.target instanceof HTMLInputElement && cameraModes.contains(e.target)) {
        e.preventDefault();
        e.target.click();
      }
      return;
    }
    if (doc?.workbench === "surface" && !doc.tool && !mcpTool && !typing && !busy && !pendingPreview &&
        !e.metaKey && !e.ctrlKey && !e.altKey && (e.key === "Delete" || e.key === "Backspace") &&
        doc.timelineStatus?.canCreate && doc.selection.length && doc.selection.every(item => item.kind === "face") &&
        !(e.target instanceof Element && e.target.closest("[role=menu], #web-menu details[open]"))) {
      e.preventDefault();
      if (e.repeat) return;
      const faces = doc.selection.map(item => item.ref);
      void work(async () => {
        await core.surface.deleteFaces({sceneId:doc.scene.id, faces});
        doc.selection = [];
        doc.navigatorSelection = undefined;
        await refresh();
        status(faces.length === 1 ? "Face deleted" : faces.length + " faces deleted");
      });
      return;
    }
    if (action && doc && !typing && !(e.target instanceof Element && e.target.closest(".sketch-popup, [role=menu], #web-menu details[open]"))) {
      if (mcpTool && doc.workbench !== "sketch") return;
      if (action === "commandSearch") {
        e.preventDefault();
        if (!e.repeat) ribbon.openSearch();
        return;
      }
      if (action === "close") {
        if (mcpTool) return;
        e.preventDefault();
        if (!e.repeat) void closeDocument(doc.scene.id);
        return;
      }
      const command = typeof action === "string" ? button(action) : action;
      if (!command || command.disabled) return;
      e.preventDefault();
      if (!e.repeat) runShortcut(command);
      return;
    }
    if (!typing && doc?.solidTool instanceof MeshFitSurfaceTool && doc.solidTool.network?.handleKey(e.key)) {
      e.preventDefault();
      return;
    }
    if (sheetPick && e.key === "Escape") {
      e.preventDefault();
      button("cancel").click();
      return;
    }
    if (e.key === "Escape" && doc?.tool) {
      if (doc.solidTool instanceof MeshCrossSectionsTool && doc.solidTool.undoAxisPick()) {
        e.preventDefault();
      } else if (doc.sketchTool) {
        e.preventDefault();
        doc.sketchTool.escape();
      } else if (!busy) void cancelTool();
    }
    if (e.key === "Enter" && (doc?.tool === "surfaceExtend" || doc?.tool === "surfaceExtrude" || doc?.tool === "surfaceRevolve" || doc?.tool === "surfaceLoft" || doc?.tool === "surfaceSweep" || doc?.tool === "surfaceMoveFaces" || doc?.tool === "extrude" || doc?.tool === "revolve" || doc?.tool === "loft" || doc?.tool === "helix" || doc?.tool === "coil" || doc?.tool === "thread" || doc?.tool === "sweep" || doc?.tool === "fillet" || doc?.tool === "chamfer" || doc?.tool === "cutWithPins" || isSupport(doc?.tool) || doc?.tool === "meshTessellate" || isRegionTool(doc?.tool) || isMeshFit(doc?.tool) || doc?.tool === "meshScale" || doc?.tool === "meshCalibrate" || doc?.tool === "meshOrient" || doc?.tool === "meshSimplify" || doc?.tool === "shell" || doc?.tool === "offsetFace" || doc?.tool === "pattern" || doc?.tool === "construction") && (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement)) { e.preventDefault(); button("apply").click(); }
  };
  document.addEventListener("keydown", handleShortcut);
  document.addEventListener("keyup", handleShortcut);
  await newScene();
  if (!activeDocument) throw new Error(el("status").textContent || "Could not create the initial scene");
  if (desktop) {
    const [{ listen }, { invoke }] = await Promise.all([
      import("@tauri-apps/api/event"), import("@tauri-apps/api/core"),
    ]);
    let closing = false;
    await listen("editor-close-requested", async () => {
      if (closing) return;
      if (busy || pendingPreview) { status("Wait for the current operation to finish before closing"); return; }
      closing = true;
      try {
        const unsaved = [...documents.values()].filter(hasUnsavedChanges);
        const names = unsaved.map(doc => doc.savedFile?.name ?? doc.displayName ?? doc.scene.name ?? "Untitled");
        if (names.length && !(await confirmDiscard(`Discard unsaved changes to these documents?\n\n${names.join("\n")}`))) return;
        await Promise.all([...documents.values()].map(doc => doc.saveQueue));
        await invoke("exit_editor");
      } catch (error) { status(message(error)); appendOutput(message(error), true); }
      finally { closing = false; }
    });
    // Keep camera controls available while the agent owns the tool inputs.
    el("viewport").addEventListener("pointerdown", event => {
      if (mcpTool && !mcpTool.editable && event.button === 0 && event.target instanceof Element &&
          event.target.closest("#model-canvas, .tool-move-access")) event.stopImmediatePropagation();
    }, true);
    const { initMcp } = await import("./mcp");
    mcp = await initMcp({
      active: () => activeDocument,
      selection: () => mcpTool?.selection ?? currentSelection(),
      present: presentMcpTool,
      async discardDraft(sketch) {
        const doc = documents.get(sketch.sceneId);
        if (!doc || (await doc.scene.history.status()).activeSketch?.id !== sketch.id) return;
        await transport.request("sketch.cancel", {sketch});
        mcpRefresh.add(sketch.sceneId);
        controls();
      },
      redraw: drawViewportSelection,
      prepare(id) {
        if (busy || pendingPreview || activeDocument?.tool || (id && documents.get(id)?.tool)) return false;
        if (id) activateDocument(id);
        return true;
      },
      async apply(payload, visual) {
        if (payload.closed) {
          mcpClosed.add(payload.sceneId);
          controls();
          return;
        }
        let doc = documents.get(payload.sceneId);
        const isNew = !doc && !!payload.scene;
        if (!doc && payload.scene) {
          doc = emptyEditorDocument(new Scene(transport, payload.scene));
          documents.set(payload.sceneId, doc);
        }
        if (!doc) return;
        if (payload.documentChanged) { doc.modified = true; queueAutosave(doc); }
        if (isNew || visual) activateDocument(payload.sceneId);
        if (visual && doc === activeDocument && mcpTool && doc.sketchTool) {
          await refreshActionHistory(doc);
          const draft = doc.actionHistory?.activeSketch;
          if (draft) await doc.sketchTool.restoreHistory(new Sketch(transport, draft));
        } else if (visual && doc === activeDocument && !busy && !pendingPreview && !doc.tool) {
          await work(() => refresh(true), true);
          // Let the renderer present this step before the next MCP command.
          await new Promise<void>(resolve => {
            const fallback = window.setTimeout(resolve, 180);
            requestAnimationFrame(() => requestAnimationFrame(() => { clearTimeout(fallback); resolve(); }));
          });
        } else {
          mcpRefresh.add(payload.sceneId);
          controls();
        }
      },
    });
    await invoke("start_editor_mcp");
  }
}
