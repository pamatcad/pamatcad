import { bindRibbonPaints, editorTheme } from "./theme";
import { assemblyLabels, isAssemblyTool } from "./tools/assembly";
import assemblyJointIcon from "./icons/assembly-joint.svg?raw";
import assemblyConstraintIcon from "./icons/assembly-constraint.svg?raw";
import assemblyConnectorIcon from "./icons/origin.svg?raw";
import assemblyFlexibilityIcon from "./icons/assembly-flexibility.svg?raw";
import assemblyDriveIcon from "./icons/assembly-drive.svg?raw";
import motionLinkIcon from "./icons/assembly-motion-link.svg?raw";
import guidedChainIcon from "./icons/assembly-guided-chain.svg?raw";
import assemblyPositionIcon from "./icons/assembly-position.svg?raw";
import createPartIcon from "./icons/part-create.svg?raw";
import insertPartIcon from "./icons/part-instance.svg?raw";
import groundPartIcon from "./icons/part-ground.svg?raw";
import editPartIcon from "./icons/part-edit.svg?raw";
import partIcon from "./icons/components.svg?raw";
import alignIcon from "./icons/solid-align.svg?raw";
import moveIcon from "./icons/solid-move.svg?raw";
import mirrorIcon from "./icons/solid-mirror.svg?raw";
import type { TimelineEntry, TimelineStatus, BranchInfo, TimelineAction, TimelineImpact, FeatureMetadata } from "@pamatcad/sdk";
import undoIcon from "./icons/undo.svg?raw";
import redoIcon from "./icons/redo.svg?raw";
import intersectSketchIcon from "./icons/sketch-intersect-sketch.svg?raw";
import sketchIcon from "./icons/sketch.svg?raw";
import extrudeIcon from "../../../doc/api/command/solid/extrude/icon.svg?raw";
import branchIcon from "./icons/branch.svg?raw";
import patternIcon from "./icons/sketch-grid-pattern.svg?raw";
import circularPatternIcon from "./icons/sketch-circular-pattern.svg?raw";
import linePatternIcon from "./icons/sketch-along-line-pattern.svg?raw";
import filletIcon from "./icons/fillet.svg?raw";
import shellIcon from "./icons/shell.svg?raw";
import offsetFaceIcon from "./icons/offset-face.svg?raw";
import booleanIcon from "./icons/boolean.svg?raw";
import splitBodyIcon from "./icons/split-body.svg?raw";
import chamferIcon from "./icons/chamfer.svg?raw";
import loftIcon from "./icons/loft.svg?raw";
import helixIcon from "./icons/helix.svg?raw";
import coilIcon from "./icons/coil.svg?raw";
import threadIcon from "./icons/thread.svg?raw";
import sweepIcon from "./icons/sweep.svg?raw";
import revolveIcon from "./icons/revolve.svg?raw";
import constructionAxisIcon from "./icons/construction-axis.svg?raw";
import constructionPointIcon from "./icons/construction-point.svg?raw";
import constructionIcon from "./icons/construction-plane.svg?raw";
import warningIcon from "./icons/warning.svg?raw";
import errorIcon from "./icons/error.svg?raw";
import removeIcon from "./icons/remove.svg?raw";
import cutWithPins from "./icons/cut-with-pins.svg?raw";
import membraneSlot from "./icons/support-membrane.svg?raw";
import branchedSlot from "./icons/support-branched.svg?raw";
import membraneBottom from "./icons/support-membrane-bottom.svg?raw";
import branchedBottom from "./icons/support-branched-bottom.svg?raw";
import membraneSide from "./icons/support-membrane-side.svg?raw";
import branchedSide from "./icons/support-branched-side.svg?raw";
import meshTessellateIcon from "./icons/mesh-tessellate.svg?raw";
import meshPointsToPlaneIcon from "./icons/mesh-points-to-plane.svg?raw";
import meshPointsToPerpendicularPlaneIcon from "./icons/mesh-points-to-perpendicular-plane.svg?raw";
import meshPointsToParallelPlaneIcon from "./icons/mesh-points-to-parallel-plane.svg?raw";
import meshCrossSectionsIcon from "./icons/mesh-cross-sections.svg?raw";
import meshParallelPlanesIcon from "./icons/mesh-parallel-planes.svg?raw";
import meshRegionsIcon from "./icons/mesh-regions.svg?raw";
import meshRegenerateRegions from "./icons/mesh-regenerate-regions.svg?raw";
import meshCombineRegions from "./icons/mesh-combine-regions.svg?raw";
import meshSplitRegion from "./icons/mesh-split-region.svg?raw";
import meshCreateRegion from "./icons/mesh-create-region.svg?raw";
import meshReassignTriangles from "./icons/mesh-reassign-triangles.svg?raw";
import meshAssignSurface from "./icons/mesh-assign-surface.svg?raw";
import meshRefitRegions from "./icons/mesh-refit-regions.svg?raw";
import meshRemoveRegions from "./icons/mesh-remove-regions.svg?raw";
import meshSimplifyIcon from "./icons/mesh-simplify.svg?raw";
import meshOrientIcon from "./icons/mesh-orient.svg?raw";
import meshCalibrateIcon from "./icons/mesh-calibrate.svg?raw";
import meshFitFlatSurfaceIcon from "./icons/mesh-fit-flat-surface.svg?raw";
import meshFitCurvedSurfaceIcon from "./icons/mesh-fit-curved-surface.svg?raw";
import meshScaleIcon from "./icons/mesh-scale.svg?raw";
import meshImportIcon from "./icons/mesh-import.svg?raw";
import importSolidIcon from "./icons/import-solid.svg?raw";
import surfacePatch from "./icons/surface-patch.svg?raw";
import surfaceExtrude from "./icons/surface-extrude.svg?raw";
import surfaceSweep from "./icons/surface-sweep.svg?raw";
import surfaceRevolve from "./icons/surface-revolve.svg?raw";
import surfaceLoft from "./icons/surface-loft.svg?raw";
import surfaceTrim from "./icons/surface-trim.svg?raw";
import surfaceStitch from "./icons/surface-stitch.svg?raw";
import surfaceUnstitch from "./icons/surface-unstitch.svg?raw";
import surfaceMoveFaces from "./icons/surface-move-faces.svg?raw";
import surfaceDeleteFaces from "./icons/surface-delete-faces.svg?raw";
import surfaceReverseNormals from "./icons/surface-reverse-normals.svg?raw";
import surfaceExtend from "./icons/surface-extend.svg?raw";
import surfaceCutByPlane from "./icons/surface-cut-surface-by-plane.svg?raw";
import surfaceEditControlPoints from "./icons/surface-edit-control-points.svg?raw";
import surfaceImport from "./icons/surface-import.svg?raw";
import baseFlange from "./icons/sheet-baseFlange.svg?raw";
import edgeFlange from "./icons/sheet-edgeFlange.svg?raw";
import bend from "./icons/sheet-bend.svg?raw";
import unfold from "./icons/sheet-unfold.svg?raw";
import refold from "./icons/sheet-refold.svg?raw";
import sheetHole from "./icons/sheet-sheetHole.svg?raw";
import sheetSlot from "./icons/sheet-sheetSlot.svg?raw";
import punch from "./icons/sheet-punch.svg?raw";
import sheetRectangularPattern from "./icons/sheet-sheetRectangularPattern.svg?raw";
import sheetCircularPattern from "./icons/sheet-sheetCircularPattern.svg?raw";
import sheetMirror from "./icons/sheet-sheetMirror.svg?raw";
import cutout from "./icons/sheet-cutout.svg?raw";
export const featureIcons = {
    convertToSolid:extrudeIcon, baseFlange, edgeFlange, bend, cutout, sheetHole, sheetSlot, punch, sheetRectangularPattern, sheetCircularPattern, sheetMirror,  unfold, refold,
    surfacePatch, surfaceExtrude, surfaceSweep, surfaceRevolve, surfaceLoft, surfaceTrim, surfaceStitch, surfaceUnstitch, surfaceMoveFaces, surfaceDeleteFaces, surfaceReverseNormals, surfaceExtend, surfaceCutByPlane, surfaceEditControlPoints, surfaceImport,
     cutWithPins, membraneSlot, branchedSlot, membraneBottom, branchedBottom, membraneSide, branchedSide, helix:helixIcon,coil:coilIcon,thread:threadIcon, remove: removeIcon, meshImport:meshImportIcon, meshMove:moveIcon, meshPointsToPlane:meshPointsToPlaneIcon, meshPointsToPerpendicularPlane:meshPointsToPerpendicularPlaneIcon, meshPointsToParallelPlane:meshPointsToParallelPlaneIcon, meshCrossSections:meshCrossSectionsIcon, meshParallelPlanes:meshParallelPlanesIcon, meshRegions:meshRegionsIcon,
    meshGenerateRegions:meshRegionsIcon, meshRegenerateRegions, meshCombineRegions, meshSplitRegion, meshCreateRegion, meshReassignTriangles, meshAssignSurface, meshRefitRegions, meshRemoveRegions,
    meshFitFlatSurface:meshFitFlatSurfaceIcon, meshFitCurvedSurface:meshFitCurvedSurfaceIcon, meshScale:meshScaleIcon, meshCalibrate:meshCalibrateIcon, meshOrient:meshOrientIcon, meshSimplify:meshSimplifyIcon, meshTessellate:meshTessellateIcon, assemblyJoint:assemblyJointIcon, assemblyConstraint:assemblyConstraintIcon, assemblyConnector:assemblyConnectorIcon, assemblyRigidGroup:partIcon, assemblyFlexibility:assemblyFlexibilityIcon, assemblyMove:moveIcon, assemblyDrive:assemblyDriveIcon, assemblyMotionLink:motionLinkIcon, assemblyGuidedChain:guidedChainIcon, assemblyPosition:assemblyPositionIcon, part:partIcon, importSolid: importSolidIcon, pattern:patternIcon, move:moveIcon, align:alignIcon, mirror:mirrorIcon, sketch: sketchIcon, intersectSketch: intersectSketchIcon, extrude: extrudeIcon, revolve: revolveIcon, loft: loftIcon, sweep: sweepIcon, fillet: filletIcon, chamfer: chamferIcon, shell: shellIcon, offsetFace: offsetFaceIcon, splitBody: splitBodyIcon, boolean: booleanIcon, branch: branchIcon, construction:constructionIcon };
export const branchLabels = { upToDate: "✓ Up to date", stale: "△ Needs recalculation", failed: "× Failed", needsRepair: "! Needs repair" };
type Actions = {
    undo(): void;
    redo(): void;
    seek(after: number): void | Promise<void>;
    select(id: string): void;
    edit(id: string): void;
    activate(branch: string): Promise<unknown>;
    create(after: string | null, name: string): Promise<unknown>;
    recompute(branches?: string[]): Promise<unknown>;
    replay(after: string | null): Promise<unknown>;
    inspect(id: string, action: TimelineAction): Promise<TimelineImpact>;
    apply(id: string, action: TimelineAction, revision: string): Promise<unknown>;
    metadata(id: string, metadata: FeatureMetadata): Promise<unknown>;
    related(id?: string): void;
    clearRelated(): void;
};
export function timelineCommandName(type: TimelineEntry["type"], patternKind?: string) {
    if(isAssemblyTool(type))return assemblyLabels[type];
    return patternKind==="create"?"New Part":patternKind==="instance"?"Insert Instance":patternKind==="ground"?"Ground":patternKind==="transfer"?"Move to Part":patternKind==="edit"?"Rename Part":patternKind === "move" ? "Move" : patternKind === "mirror" ? "Mirror" : type==="cutWithPins" ? "Cut with Pins" : type==="membraneSlot" ? "Membrane Slot Support" : type==="branchedSlot" ? "Branched Slot Support" : type==="membraneBottom" ? "Membrane Bottom Support" : type==="branchedBottom" ? "Branched Bottom Support" : type==="membraneSide" ? "Membrane Side Support" : type==="branchedSide" ? "Branched Side Support" :  type==="meshImport" ? "Import Mesh" : type==="meshMove" ? "Mesh Move" : type==="meshCrossSections" ? "Cross Sections" : type==="meshParallelPlanes" ? "Parallel Planes" : type==="meshPointsToPlane" ? "Points to Plane" : type==="meshPointsToPerpendicularPlane" ? "Points to Perpendicular Plane" : type==="meshPointsToParallelPlane" ? "Points to Parallel Plane" : type==="meshRegions" ? "Regions" :
        type === "meshGenerateRegions" ? "Generate Regions" :
        type === "meshRegenerateRegions" ? "Regenerate Selected" :
        type === "meshCombineRegions" ? "Combine Regions" :
        type === "meshSplitRegion" ? "Split Region" :
        type === "meshCreateRegion" ? "Create Region" :
        type === "meshReassignTriangles" ? "Reassign Triangles" :
        type === "meshAssignSurface" ? "Assign Surface" :
        type === "meshRefitRegions" ? "Refit Regions" :
        type === "meshRemoveRegions" ? "Remove Regions" :
        type==="meshFitFlatSurface" ? "Fit Flat Surface" : type==="meshFitCurvedSurface" ? "Fit Curved Surface" :
        type==="meshScale" ? "Scale" : type==="meshCalibrate" ? "Calibrate" : type==="meshOrient" ? "Orient" : type==="meshSimplify" ? "Simplify Mesh" : type==="meshTessellate" ? "Tessellate" : type === "importSolid" ? "Import Solid"
        : type==="convertToSolid" ? "Convert to Solid" : type==="baseFlange" ? "Base Flange" : type==="edgeFlange" ? "Edge Flange" : type.startsWith("surface") ? type.replace(/([A-Z])/g," $1").replace(/^surface/,"Surface") : type === "intersectSketch" ? "Intersect Sketch" : type === "offsetFace" ? "Offset Face" : type === "splitBody" ? "Split Body" : type[0].toUpperCase() + type.slice(1);
}

export function initTimeline(actions: Actions) {
    const root = document.querySelector<HTMLElement>(".timeline")!;
    const list = document.querySelector<HTMLOListElement>("#features")!;
    const makeButton = (text: string, tooltip = text) => {
        const button = document.createElement("button");
        button.type = "button"; button.textContent = text; button.dataset.tooltip = tooltip;
        return button;
    };
    const toolbar = document.createElement("div"); toolbar.className = "timeline-toolbar";
    const current = makeButton(""); current.className = "timeline-current-branch";
    const expand = makeButton("Show all"); expand.className = "timeline-expand";
    const undo = makeButton("", "Undo"), redo = makeButton("", "Redo");
    for (const [control, name, icon, action] of [
        [undo, "Undo", undoIcon, actions.undo], [redo, "Redo", redoIcon, actions.redo],
    ] as const) {
        control.className = "timeline-history-button";
        control.setAttribute("aria-label", name);
        control.innerHTML = icon;
        control.disabled = true;
        control.onclick = action;
    }
    const switchBranch = makeButton("Switch branch"); switchBranch.className = "timeline-switch";
    const all = makeButton("Recalculate all"); all.className = "timeline-recalculate";
    const clearPart=makeButton("Show full timeline");
    clearPart.hidden=true;
    clearPart.onclick=actions.clearRelated;
    toolbar.append(current, expand, undo, redo, switchBranch, all, clearPart);
    const row = document.createElement("div"); row.className = "timeline-main";
    const branchList = document.createElement("div"); branchList.className = "timeline-branches";
    branchList.setAttribute("aria-label", "All branches");
    const viewport = document.createElement("div"); viewport.className = "timeline-viewport";
    const track = document.createElement("div"); track.className = "timeline-track"; track.tabIndex = -1;
    const content = document.createElement("div"); content.className = "timeline-content";
    const edges = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    edges.classList.add("timeline-edges"); edges.setAttribute("aria-hidden", "true");
    const boundaries = document.createElement("div"); boundaries.className = "timeline-boundaries";
    content.append(edges, list, boundaries); track.append(content);
    const left = makeButton("◀", "Scroll timeline left"), right = makeButton("▶", "Scroll timeline right");
    for (const control of [left, right]) {
        control.className = "timeline-scroll";
        control.setAttribute("aria-label", control.dataset.tooltip!);
    }
    viewport.append(left, track, right); row.append(branchList, viewport); root.replaceChildren(toolbar, row);
    const notice = document.createElement("div"); notice.className = "branch-notice";
    notice.hidden = true; notice.setAttribute("role", "status"); document.querySelector("main")!.append(notice);
    const menu = document.createElement("div"); menu.className = "timeline-menu";
    menu.setAttribute("role", "menu"); menu.hidden = true; document.body.append(menu);
    const scroll = new Map<string, { left: number; top: number }>(), expanded = new Set<string>();
    const cells = new Map<string, HTMLLIElement>(), cursors = new Map<number, HTMLButtonElement>(), rows = new Map<string, HTMLButtonElement>();
    type DisplayNode = { entry: TimelineEntry; branch?: BranchInfo; column: number; lane: number; number: number };
    let documentId = "", status: TimelineStatus | undefined, entries: TimelineEntry[] = [], selected: string | undefined, disabled = true, highlights: string[] = [];
    let inspected: string | undefined, menuFeature: string | undefined, menuBranch: string | undefined, dragging: string | undefined, computing: string[] = [];
    let ordered: BranchInfo[] = [], nodes = new Map<string, DisplayNode>(), shown = new Map<string, DisplayNode>(), laneNodes: DisplayNode[][] = [];
    let activeIndices = new Map<string, number>(), diagnostics = new Map<string, { kind: string; message: string }[]>(), changed = new Set<string>();
    let columns = 0, scrollFrame = 0, restoreFocus: { after?: string; feature?: string; branch?: string } | undefined;
    let layoutEntries: TimelineEntry[] | undefined, layoutStatus: TimelineStatus | undefined, layoutExpanded: boolean | undefined;
    const cellWidth = 36, laneHeight = 36, inset = 8;
    let stops: number[] = [];
    let cursorDrag: { pointer: number; x: number; start: number; frame: number } | undefined;
    let previewAfter: number | undefined, seekTimer = 0;
    const cursor = () => previewAfter ?? status?.cursor ?? 0;
    const isExpanded = () => expanded.has(documentId);
    let partFilter:ReadonlySet<string>|undefined;
    let patternPicks:ReadonlyMap<string,string>|undefined, patternSelection:string[]=[];
    const locked = () => disabled || computing.length > 0;
    const scrollKey = () => `${documentId}/${isExpanded() ? "all" : status?.branch ?? ""}`;
    const branchState = (branch: BranchInfo) => computing.includes(branch.id) ? "Recalculating" : branchLabels[branch.state].slice(2);
    const label = (id: string) => status?.metadata[id]?.name ?? status?.branches.find(b => b.id === id)?.name ?? nodes.get(id)?.entry.type.concat(" · ", id) ?? id;
    const syncChildren = (parent: Element, children: Element[]) => {
        let next = parent.firstElementChild;
        for (const child of children) {
            if (child === next) next = next.nextElementSibling;
            else parent.insertBefore(child, next);
        }
        while (next) { const remove = next; next = next.nextElementSibling; remove.remove(); }
    };
    const closeMenu = (focus = false) => {
        if (!menu.hidden && previewAfter !== undefined && !cursorDrag) scheduleSeek();
        menu.hidden = true;
        if (focus) (menuBranch ? rows.get(menuBranch) ?? current : menuFeature ? cells.get(menuFeature)?.querySelector<HTMLButtonElement>("button") : current)?.focus({ preventScroll: true });
        menuFeature = menuBranch = undefined;
    };
    document.addEventListener("pointerdown", event => { if (!menu.contains(event.target as Node)) closeMenu(); });
    window.addEventListener("resize", () => closeMenu());
    menu.onkeydown = event => {
        event.stopPropagation();
        if (event.key === "Escape") { event.preventDefault(); closeMenu(true); }
        else if (event.key === "Tab") closeMenu();
        else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            const buttons = [...menu.querySelectorAll<HTMLButtonElement>("button:not(:disabled)")];
            const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
            buttons[(index + (event.key === "ArrowDown" ? 1 : -1) + buttons.length) % buttons.length]?.focus();
        }
    };
    function layout() {
        ordered = []; nodes = new Map();
        const pending = new Map((status?.branches ?? []).map(branch => [branch.id, branch]));
        const visit = (branch: BranchInfo) => {
            if (!pending.delete(branch.id)) return;
            ordered.push(branch);
            for (const child of status?.branches ?? []) if (child.parent === branch.id) visit(child);
        };
        for (const branch of status?.branches ?? []) if (!branch.parent || !pending.has(branch.parent)) visit(branch);
        for (const branch of pending.values()) visit(branch);
        const outgoing = new Map<string, Set<string>>(), incoming = new Map<string, number>();
        const edge = (from: string | undefined, to: string | undefined) => {
            if (!from || !to || from === to || outgoing.get(from)?.has(to)) return;
            if (!outgoing.has(from)) outgoing.set(from, new Set());
            outgoing.get(from)!.add(to); incoming.set(to, (incoming.get(to) ?? 0) + 1);
        };
        for (const [lane, branch] of ordered.entries()) {
            const counts = {
                convertToSolid:0, baseFlange:0, edgeFlange:0, bend:0, cutout:0, sheetHole:0, sheetSlot:0, punch:0, sheetRectangularPattern:0, sheetCircularPattern:0, sheetMirror:0,  unfold:0, refold:0, surfacePatch:0, surfaceExtrude:0, surfaceSweep:0, surfaceRevolve:0, surfaceLoft:0, surfaceTrim:0, surfaceStitch:0, surfaceUnstitch:0, surfaceMoveFaces:0, surfaceDeleteFaces:0, surfaceReverseNormals:0, surfaceExtend:0, surfaceCutByPlane:0, surfaceEditControlPoints:0, surfaceImport:0,
                cutWithPins:0,membraneSlot:0,branchedSlot:0,membraneBottom:0,branchedBottom:0,membraneSide:0,branchedSide:0,helix:0,coil:0,thread:0,remove:0,meshImport:0,meshMove:0,meshPointsToPlane:0, meshPointsToPerpendicularPlane:0, meshPointsToParallelPlane:0,meshCrossSections:0,meshParallelPlanes:0,meshRegions:0,
                meshGenerateRegions:0, meshRegenerateRegions:0, meshCombineRegions:0, meshSplitRegion:0, meshCreateRegion:0, meshReassignTriangles:0, meshAssignSurface:0, meshRefitRegions:0, meshRemoveRegions:0,
               meshFitFlatSurface:0, meshFitCurvedSurface:0, meshScale:0, meshCalibrate:0, meshOrient:0, meshSimplify:0,meshTessellate:0, assemblyJoint:0, assemblyConstraint:0, assemblyConnector:0, assemblyRigidGroup:0, assemblyFlexibility:0, assemblyMove:0, assemblyDrive:0, assemblyMotionLink:0, assemblyGuidedChain:0, assemblyPosition:0, part:0, importSolid: 0, pattern:0, move:0, align:0, mirror:0, sketch: 0, intersectSketch: 0, extrude: 0, revolve: 0, loft: 0, sweep: 0, fillet: 0, chamfer: 0, shell: 0, offsetFace: 0, splitBody: 0, boolean: 0, branch: 0, construction: 0 };
            for (const [index, entry] of branch.entries.entries()) {
                const number = ++counts[entry.type];
                if (!nodes.has(entry.id)) nodes.set(entry.id, { entry, branch, column: 0, lane, number });
                edge(branch.entries[index - 1]?.id, entry.id);
            }
        }
        // Branch commands occupy their own display columns at the fork. These
        // columns do not change the engine's feature order or cursor boundaries.
        for (const parent of ordered) {
            const forks = new Map<string | null, BranchInfo[]>();
            for (const child of ordered.filter(branch => branch.parent === parent.id)) {
                const group = forks.get(child.fork) ?? []; group.push(child); forks.set(child.fork, group);
                const marker = nodes.get(child.id);
                if (marker) marker.lane = ordered.indexOf(parent);
            }
            for (const [fork, children] of forks) {
                for (let i = 1; i < children.length; i++) edge(children[i - 1].id, children[i].id);
                const index = fork === null ? -1 : parent.entries.findIndex(entry => entry.id === fork);
                edge(children.at(-1)?.id, parent.entries[index + 1]?.id);
            }
        }
        const queue = [...nodes.keys()].filter(id => !incoming.get(id));
        for (let index = 0; index < queue.length; index++) {
            const node = nodes.get(queue[index])!;
            for (const id of outgoing.get(node.entry.id) ?? []) {
                const next = nodes.get(id); if (!next) continue;
                next.column = Math.max(next.column, node.column + 1);
                incoming.set(id, incoming.get(id)! - 1);
                if (!incoming.get(id)) queue.push(id);
            }
        }
        activeIndices = new Map(entries.map((entry, index) => [entry.id, index]));
        shown = new Map(); laneNodes = Array.from({ length: isExpanded() ? ordered.length : 1 }, () => []);
        const visible = [...nodes.values()].filter(node=>!partFilter || partFilter.has(node.entry.id)).filter(node => isExpanded() || activeIndices.has(node.entry.id) || node.entry.type === "branch" && ordered.find(branch => branch.id === node.entry.id)?.parent === status?.branch);
        visible.sort((a, b) => a.column - b.column || a.lane - b.lane);
        visible.forEach((source, index) => {
            const node = isExpanded() ? source : { ...source, column: index, lane: 0 };
            shown.set(node.entry.id, node); laneNodes[node.lane]?.push(node);
        });
        // Only active-path entries advance the cursor. Fork icons can take extra columns.
        stops = [0];
        entries.forEach((entry, index) => { if (shown.has(entry.id)) stops.push(index + 1); });
        columns = isExpanded() ? visible.reduce((count, node) => Math.max(count, node.column + 1), 0) : visible.length;
        diagnostics = new Map(); changed = new Set();
        for (const branch of ordered.filter(branch => isExpanded() || branch.id === status?.branch)) {
            for (const diagnostic of branch.diagnostics) {
                const found = diagnostics.get(diagnostic.feature) ?? [];
                found.push({ kind: diagnostic.kind, message: `${isExpanded() ? branch.name + ": " : ""}${diagnostic.message}` });
                diagnostics.set(diagnostic.feature, found);
            }
            if (branch.state === "stale") for (const id of branch.changed) changed.add(id);
        }
    }
    function dialog(title: string, build: (body: HTMLElement) => (() => Promise<unknown>) | undefined, action = "Apply", destructive = false) {
        const d = document.createElement("dialog");
        d.className = "timeline-dialog";
        const heading = document.createElement("h2");
        heading.textContent = title;
        if (title === "Create branch" || title === "Rename branch") heading.insertAdjacentHTML("afterbegin", branchIcon);
        d.setAttribute("aria-label", title);
        const form = document.createElement("form"), body = document.createElement("div"), error = document.createElement("p");
        error.className = "error";
        error.setAttribute("role", "alert");
        const buttons = document.createElement("div");
        buttons.className = "actions";
        const cancel = makeButton("Cancel");
        cancel.onclick = () => d.close();
        const submit = makeButton(action);
        submit.type = "submit";
        if (destructive) {
            submit.className = "destructive";
            cancel.autofocus = true;
        }
        const run = build(body);
        submit.hidden = !run;
        buttons.append(cancel, submit);
        form.append(body, error, buttons);
        d.append(heading, form);
        document.body.append(d);
        form.onsubmit = async (event) => {
            event.preventDefault();
            if (!run)
                return;
            submit.disabled = true;
            cancel.disabled = true;
            try {
                await run();
                d.close();
            }
            catch (e) {
                error.textContent = String(e);
            }
            finally {
                submit.disabled = false;
                cancel.disabled = false;
            }
        };
        d.onclose = () => d.remove();
        d.addEventListener("keydown", event => event.stopPropagation());
        d.showModal();
        return d;
    }
    function showFailure(title: string, error: unknown) {
        const failure = dialog(title, body => {
            body.setAttribute("role", "alert");
            body.textContent = error instanceof Error ? error.message : String(error);
            return undefined;
        });
        failure.querySelector(".actions button")!.textContent = "Close";
    }
    async function runAction(title: string, run: () => void | Promise<unknown>) {
        try { await run(); }
        catch (error) { showFailure(title, error); }
    }
    const seek = (after: number) => {
        clearCursorDrag();
        void runAction("Could not evaluate timeline", () => actions.seek(after)).finally(paint);
    };
    function scheduleSeek() {
        window.clearTimeout(seekTimer);
        seekTimer = window.setTimeout(() => {
            if (menu.hidden && previewAfter !== undefined && !locked()) seek(previewAfter);
        }, 450);
    }
    function branchDialog(rename?: BranchInfo) {
        const after = cursor(), doc = documentId, branch = status?.branch, fork = entries[after - 1]?.id ?? null;
        // Keep a pending seek from competing with the dialog action.
        window.clearTimeout(seekTimer);
        const prompt = dialog(rename ? "Rename branch" : "Create branch", body => {
            const field = document.createElement("label"); field.textContent = "Branch name ";
            const input = document.createElement("input"); input.required = true;
            input.value = rename?.name ?? `Branch ${(status?.branches.length ?? 0) + 1}`;
            field.append(input); body.append(field);
            return async () => {
                if (documentId !== doc || status?.branch !== branch) throw new Error("The active branch changed.");
                const name = input.value.trim();
                if (!name) throw new Error("Enter a branch name.");
                if (rename) {
                    if (name === rename.name) return;
                    return actions.metadata(rename.id, { name, color: status?.metadata[rename.id]?.color ?? null });
                }
                if (status?.cursor !== after) await actions.seek(after);
                if (documentId !== doc || status?.branch !== branch || status?.cursor !== after ||
                    (entries[after - 1]?.id ?? null) !== fork) throw new Error("The timeline no longer matches the chosen branch point.");
                return actions.create(fork, name);
            };
        }, rename ? "Rename" : "Create branch");
        if (rename) prompt.querySelector("input")?.select();
        prompt.addEventListener("close", () => { if (previewAfter !== undefined) scheduleSeek(); });
    }
    async function mutation(id: string, action: TimelineAction) {
        try {
            const impact = await actions.inspect(id, action);
            const branch = action.type === "delete" ? status?.branches.find(branch => branch.id === id) : undefined;
            if (branch) {
                const removed = new Set(impact.branches.map(affected => affected.branch));
                let fallback = status?.branches.find(candidate => candidate.id === status?.branch);
                while (fallback && removed.has(fallback.id)) fallback = status?.branches.find(candidate => candidate.id === fallback!.parent);
                const switching = !!status && removed.has(status.branch);
                dialog("Delete branch subtree", body => {
                    const summary = document.createElement("p");
                    summary.textContent = `Delete ${branch.name} and its entire subtree? Shared history in surviving branches is kept.`;
                    const branches = document.createElement("ul");
                    for (const affected of impact.branches) {
                        const item = document.createElement("li");
                        item.textContent = (status?.branches.find(branch => branch.id === affected.branch)?.name ?? affected.branch) + (affected.branch === status?.branch ? " · active" : "");
                        branches.append(item);
                    }
                    body.append(summary, branches);
                    if (switching) { const note = document.createElement("p"); note.textContent = `Switch to ${fallback?.name ?? "the surviving parent"} before deleting.`; body.append(note); }
                    for (const conflict of impact.conflicts) { const error = document.createElement("p"); error.textContent = conflict; body.append(error); }
                    return impact.allowed ? () => actions.apply(id, action, impact.revision) : undefined;
                }, switching ? "Switch and delete" : "Delete subtree", true);
                return;
            }
            dialog(action.type === "delete" ? "Delete feature and dependents" : "Move feature", body => {
                const summary = document.createElement("p");
                summary.textContent = impact.allowed ? (action.type === "delete" ? "The following features will be removed. This affects every listed branch." : "This move affects the following branches. Dependencies have been checked.") : "This move is blocked by dependencies:";
                body.append(summary);
                for (const conflict of impact.conflicts) {
                    const p = document.createElement("p");
                    p.textContent = conflict;
                    body.append(p);
                }
                for (const affected of impact.branches) {
                    const section = document.createElement("section"), h = document.createElement("h3");
                    h.textContent = status?.branches.find(b => b.id === affected.branch)?.name ?? affected.branch;
                    section.append(h);
                    const ul = document.createElement("ul");
                    for (const id of affected.features) {
                        const li = document.createElement("li");
                        li.textContent = label(id);
                        ul.append(li);
                    }
                    section.append(ul);
                    body.append(section);
                }
                return impact.allowed ? () => actions.apply(id, action, impact.revision) : undefined;
            }, action.type === "delete" ? "Delete listed features" : "Move", action.type === "delete");
        }
        catch (error) {
            dialog("Timeline change", body => { body.textContent = String(error); return undefined; });
        }
    }
    function metadata(id: string) {
        dialog("Feature name and color", body => {
            const nameLabel = document.createElement("label");
            nameLabel.textContent = "Name ";
            const name = document.createElement("input");
            name.value = status?.metadata[id]?.name ?? "";
            name.placeholder = label(id);
            nameLabel.append(name);
            const colorLabel = document.createElement("label");
            colorLabel.textContent = "Color ";
            const color = document.createElement("input");
            color.type = "color";
            color.value = status?.metadata[id]?.color ?? editorTheme.definition.colors.timelineSelected;
            colorLabel.append(color);
            const useLabel = document.createElement("label"), use = document.createElement("input");
            use.type = "checkbox";
            use.checked = !!status?.metadata[id]?.color;
            useLabel.append(use, " Use feature color");
            color.oninput = () => { use.checked = true; };
            body.append(nameLabel, colorLabel, useLabel);
            return () => actions.metadata(id, { name: name.value.trim() || null, color: use.checked ? color.value : null });
        });
    }
    async function recalc(branches?: string[]) {
        computing = branches ?? status?.branches.map(b => b.id) ?? [];
        render();
        try {
            await runAction("Recalculation failed", () => actions.recompute(branches));
        }
        finally {
            computing = [];
            render();
        }
    }
    async function activate(id: string) {
        if (locked() || id === status?.branch) return;
        try { await actions.activate(id); }
        catch (error) { dialog("Switch branch", body => { body.textContent = String(error); return undefined; }); }
    }
    function inspectBranch(id: string) {
        inspected = id; renderHeader(); renderBranchList(); paint();
    }
    function showMenu(title: string, x: number, y: number) {
        menu.setAttribute("aria-label", title); menu.hidden = false;
        menu.style.left = `${Math.max(4, Math.min(x, innerWidth - menu.offsetWidth - 4))}px`;
        menu.style.top = `${Math.max(4, Math.min(y, innerHeight - menu.offsetHeight - 4))}px`;
        menu.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus();
    }
    function menuItem(text: string, run: () => void, unavailable = false) {
        const button = makeButton(text); button.setAttribute("role", "menuitem"); button.disabled = unavailable;
        button.onclick = () => { closeMenu(true); run(); }; menu.append(button); return button;
    }
    function openBranchMenu(id: string, x: number, y: number, entryIndex?: number) {
        const branch = ordered.find(branch => branch.id === id); if (!branch || locked()) return;
        inspectBranch(id); menuBranch = id; menuFeature = undefined; menu.replaceChildren();
        menuItem(id === status?.branch ? "Current branch" : "Switch branch", () => { void activate(id); }, id === status?.branch);
        if (entryIndex !== undefined) menuItem("Roll cursor here", () => seek(entryIndex + 1));
        if (id === status?.branch) menuItem("Go to end", () => seek(status!.head), cursor() === status?.head);
        menuItem("Rename branch…", () => branchDialog(branch));
        menuItem("Recalculate branch", () => { void recalc([id]); });
        const remove = menuItem("Delete branch…", () => { void mutation(id, { type: "delete" }); }, !branch.parent);
        remove.className = "timeline-danger";
        if (!branch.parent) remove.dataset.tooltip = "The document root branch cannot be deleted";
        showMenu("Branch actions", x, y);
    }
    function openMenu(id: string | undefined, x: number, y: number, onCursor = false) {
        if (locked()) return;
        const node = id ? shown.get(id) : undefined;
        const entryIndex = id === undefined ? undefined : activeIndices.get(id);
        if (node?.entry.type === "branch") { openBranchMenu(node.entry.id, x, y, entryIndex); return; }
        if (id) actions.select(id);
        menuFeature = id; menuBranch = undefined; menu.replaceChildren();
        const active = id === undefined || entryIndex !== undefined;
        if (node && !active && node.branch) menuItem("Switch branch", () => { void activate(node.branch!.id); });
        if (id) {
            if (node?.entry.type !== "surfaceImport" && node?.entry.type !== "importSolid" && node?.entry.type !== "remove") menuItem("Edit", () => actions.edit(id), !active);
        }
        if (entryIndex !== undefined) menuItem("Roll cursor here", () => seek(entryIndex + 1));
        menuItem("Go to end", () => seek(status?.head ?? 0), cursor() === status?.head);
        if (onCursor) menuItem("Branch from here…", () => branchDialog());
        if (id) menuItem("Name and color…", () => metadata(id));
        menuItem(id ? "Highlight related features" : "Related features", () => actions.related(id), !active);
        if (highlights.length) menuItem("Clear highlights", actions.clearRelated);
        if (id) {
            menuItem("Replay after this feature", () => { void runAction("Replay failed", () => actions.replay(id)); }, !active);
            menuItem("Delete…", () => { void mutation(id, { type: "delete" }); }).className = "timeline-danger";
        }
        showMenu("Timeline feature actions", x, y);
    }
    function drop(target: HTMLElement, before: string | null) {
        target.ondragover = event => { if (!locked() && dragging) { event.preventDefault(); target.classList.add("timeline-drop"); } };
        target.ondragleave = () => target.classList.remove("timeline-drop");
        target.ondrop = event => {
            event.preventDefault(); target.classList.remove("timeline-drop");
            const id = dragging; dragging = undefined;
            if (id && id !== before && !locked()) void mutation(id, { type: "move", before });
        };
    }
    function boundary(after: number) {
        let button = cursors.get(after);
        if (!button) { button = makeButton(""); cursors.set(after, button); }
        button.className = "timeline-boundary"; button.dataset.after = String(after);
        button.dataset.tooltip = after === 0 ? "Show empty scene" : `Show state after ${label(entries[after - 1]?.id ?? "")}`;
        button.setAttribute("aria-label", button.dataset.tooltip);
        button.setAttribute("aria-current", String(cursor() === after));
        button.tabIndex = cursor() === after ? 0 : -1;
        button.disabled = locked(); button.onclick = () => { if (after !== cursor()) seek(after); };
        if (after === entries.length) drop(button, null);
        return button;
    }
    function iconButton(node: DisplayNode, existing?: HTMLButtonElement) {
        const { entry, number } = node, button = existing ?? makeButton("");
        button.className = "timeline-feature"; button.dataset.feature = entry.id;
        const patternKind = status?.patternKinds?.[entry.id];
        const iconKey = entry.type === "construction" ? entry.kind : patternKind ? "pattern-" + patternKind : entry.type;
        if (button.dataset.icon !== iconKey) {
            button.innerHTML = entry.type === "construction" ? { plane: constructionIcon, axis: constructionAxisIcon, point: constructionPointIcon }[entry.kind]
                : patternKind==="create" ? createPartIcon : patternKind==="instance" ? insertPartIcon : patternKind==="ground" ? groundPartIcon : patternKind==="edit" ? editPartIcon : patternKind==="transfer" ? moveIcon : patternKind === "move" ? moveIcon : patternKind === "mirror" ? mirrorIcon : patternKind === "circular" ? circularPatternIcon : patternKind === "line" ? linePatternIcon : featureIcons[entry.type];
            bindRibbonPaints(button);
            button.querySelectorAll("[id]").forEach(element => element.removeAttribute("id"));
            button.querySelector("svg")?.removeAttribute("aria-labelledby");
            button.querySelector("svg")?.setAttribute("aria-hidden", "true"); button.dataset.icon = iconKey;
        }
        const typeLabel = timelineCommandName(entry.type, patternKind);
        const base = entry.type === "branch" ? ordered.find(branch => branch.id === entry.id)?.name ?? "Branch" : `${typeLabel} ${number}`;
        const name = status?.metadata[entry.id]?.name ?? base;
        const issues = diagnostics.get(entry.id) ?? [];
        const diagnostic = issues.find(issue => issue.kind === "failed") ?? issues.find(issue => issue.kind !== "blocked") ?? issues[0];
        const kind = diagnostic?.kind ?? (changed.has(entry.id) ? "stale" : "");
        button.dataset.diagnostic = kind;
        const messages = [...new Set(issues.map(issue => issue.message))];
        if (kind === "stale") messages.push("Changed upstream; needs recalculation");
        if (entry.type === "remove") {
            const target = entry.target;
            if (target.type === "part") messages.unshift("Part " + target.occurrence.slice(1).replaceAll("|", " / "));
            else messages.unshift(status?.metadata[target.id]?.name ?? target.id);
        }
        button.dataset.tooltip = [name, ...messages, "Right-click for actions"].join(" · ");
        button.setAttribute("aria-label", [name + " timeline feature", ...messages].join(" · "));
        button.setAttribute("aria-pressed", String(patternPicks ? patternSelection.includes(entry.id) : entry.id === selected));
        button.disabled = locked() && !patternPicks?.has(entry.id);
        const color = status?.metadata[entry.id]?.color;
        if (color) button.style.setProperty("--feature-color", color); else button.style.removeProperty("--feature-color");
        button.classList.toggle("timeline-colored", !!color);
        button.classList.toggle("timeline-related", highlights.includes(entry.id));
        let badge = button.querySelector<HTMLElement>(".timeline-diagnostic");
        if (kind) {
            if (!badge) { badge = document.createElement("span"); badge.className = "timeline-diagnostic"; badge.setAttribute("aria-hidden", "true"); button.append(badge); }
            if (badge.dataset.kind !== kind) { badge.innerHTML = kind === "failed" ? errorIcon : warningIcon; badge.dataset.kind = kind; }
        } else badge?.remove();
        const active = activeIndices.has(entry.id);
        button.onclick = () => { inspected = active ? status?.branch : entry.type === "branch" ? entry.id : node.branch?.id; actions.select(entry.id); };
        button.oncontextmenu = event => { event.preventDefault(); openMenu(entry.id, event.clientX, event.clientY); };
        button.onkeydown = event => { if (event.key === "ContextMenu" || event.key === "F10" && event.shiftKey) { event.preventDefault(); const rect = button.getBoundingClientRect(); openMenu(entry.id, rect.left, rect.top); } };
        button.ondblclick = () => { if (!locked() && active && (entry.type === "sketch" || entry.type === "intersectSketch")) actions.edit(entry.id); };
        button.draggable = active && !locked();
        button.ondragstart = event => { dragging = entry.id; event.dataTransfer?.setData("text/plain", entry.id); };
        button.ondragend = () => { dragging = undefined; };
        if (active) drop(button, entry.id);
        else button.ondragover = button.ondragleave = button.ondrop = null;
        return button;
    }
    function renderHeader() {
        const branch = ordered.find(branch => branch.id === status?.branch), pending = computing.length > 0;
        current.replaceChildren();
        const glyph = document.createElement("span"); glyph.innerHTML = branchIcon; glyph.setAttribute("aria-hidden", "true");
        const name = document.createElement("span"); name.textContent = branch?.name ?? "Main";
        current.append(glyph, name); current.dataset.branch = branch?.id ?? "";
        current.dataset.tooltip = branch ? `${branch.name} · ${branchState(branch)} · Branch actions` : "Active branch";
        current.setAttribute("aria-label", current.dataset.tooltip);
        const badge = document.createElement("span"); badge.className = "branch-status";
        badge.dataset.state = pending ? "recalculating" : branch?.state ?? "upToDate";
        badge.setAttribute("role", "status"); badge.setAttribute("aria-label", branch ? branchState(branch) : "No document");
        if (branch && branch.state !== "upToDate") { badge.innerHTML = branch.state === "failed" ? errorIcon : warningIcon; current.append(badge); }
        current.disabled = locked();
        expand.textContent = isExpanded() ? "Show active" : "Show all";
        expand.setAttribute("aria-expanded", String(isExpanded())); expand.disabled = !status;
        const target = ordered.find(branch => branch.id === inspected);
        switchBranch.hidden = !isExpanded() || !target || target.id === status?.branch;
        switchBranch.dataset.tooltip = `Switch to ${target?.name ?? "branch"}`; switchBranch.disabled = locked();
        all.textContent = pending ? "Recalculating…" : "Recalculate all"; all.disabled = locked() || !status;
    }
    function renderBranchList() {
        const children = ordered.map(branch => {
            let button = rows.get(branch.id);
            if (!button) {
                button = makeButton(""); button.className = "timeline-branch-row"; button.dataset.branch = branch.id;
                const glyph = document.createElement("span"); glyph.className = "timeline-branch-icon"; glyph.innerHTML = branchIcon; glyph.setAttribute("aria-hidden", "true");
                const name = document.createElement("span"); name.className = "timeline-branch-name";
                const badge = document.createElement("span"); badge.className = "branch-status";
                button.append(glyph, name, badge); rows.set(branch.id, button);
                button.onclick = () => inspectBranch(branch.id); button.ondblclick = () => { void activate(branch.id); };
                button.oncontextmenu = event => { event.preventDefault(); openBranchMenu(branch.id, event.clientX, event.clientY); };
                button.onkeydown = event => {
                    if (event.key === "ContextMenu" || event.key === "F10" && event.shiftKey) { event.preventDefault(); const rect = button!.getBoundingClientRect(); openBranchMenu(branch.id, rect.left, rect.top); }
                    else if (event.key === "Enter") { event.preventDefault(); void activate(branch.id); }
                };
            }
            button.querySelector(".timeline-branch-name")!.textContent = branch.name;
            const badge = button.querySelector<HTMLElement>(".branch-status")!;
            badge.dataset.state = computing.includes(branch.id) ? "recalculating" : branch.state;
            badge.hidden = branch.state === "upToDate" && !computing.includes(branch.id);
            badge.innerHTML = computing.includes(branch.id) ? "↻" : branch.state === "failed" ? errorIcon : warningIcon;
            badge.setAttribute("aria-label", branchState(branch));
            button.dataset.tooltip = `${branch.name} · ${branchState(branch)} · Double-click to switch; right-click for actions`;
            button.setAttribute("aria-label", `${branch.name} · ${branchState(branch)}`);
            button.setAttribute("aria-pressed", String(inspected === branch.id));
            button.dataset.active = String(status?.branch === branch.id); button.disabled = locked();
            return button;
        });
        syncChildren(branchList, children);
        for (const id of rows.keys()) if (!ordered.some(branch => branch.id === id)) rows.delete(id);
    }
    function renderNotice() {
        const branch = ordered.find(branch => branch.id === status?.branch), pending = computing.includes(status?.branch ?? "");
        notice.hidden = !branch || branch.state === "upToDate" && !pending;
        notice.dataset.state = pending ? "recalculating" : branch?.state; notice.replaceChildren();
        if (!notice.hidden && branch) {
            const strong = document.createElement("strong"); strong.textContent = `${branch.name} · ${branchState(branch)}`;
            const detail = document.createElement("span");
            detail.textContent = pending ? "Showing the last successful result while recalculating." : branch.state === "stale" ? "Later features need recalculation. Move the cursor forward to evaluate them." : branch.state === "failed" ? "Recalculation failed. The cursor stays at a valid result; edit the marked feature to repair it." : "Some features or references need repair. Geometry from completed features is available.";
            notice.append(strong, detail);
        }
    }
    function position(after: number) {
        const node = shown.get(entries[after - 1]?.id);
        const column = node ? node.column + 1 : 0;
        return { left: inset + column * cellWidth, top: isExpanded() ? (node?.lane ?? 0) * laneHeight : 0 };
    }
    function reveal(after: number, horizontal = true) {
        const point = position(after);
        if (horizontal) {
            if (point.left - inset < track.scrollLeft) track.scrollLeft = point.left - inset;
            else if (point.left + inset + 6 > track.scrollLeft + track.clientWidth) track.scrollLeft = point.left + inset + 6 - track.clientWidth;
        }
        if (point.top < track.scrollTop) track.scrollTop = point.top;
        else if (point.top + laneHeight > track.scrollTop + track.clientHeight) track.scrollTop = point.top + laneHeight - track.clientHeight;
    }
    function clearCursorDrag() {
        window.clearTimeout(seekTimer);
        previewAfter = undefined;
        if (!cursorDrag) return;
        const { pointer, frame } = cursorDrag;
        cursorDrag = undefined;
        cancelAnimationFrame(frame);
        track.classList.remove("dragging-cursor");
        if (track.hasPointerCapture(pointer)) track.releasePointerCapture(pointer);
    }
    function moveCursor() {
        if (!cursorDrag) return;
        const x = cursorDrag.x - content.getBoundingClientRect().left - 3;
        let low = 0, high = stops.length - 1;
        while (low < high) {
            const mid = (low + high) >>> 1;
            const halfway = (position(stops[mid]).left + position(stops[mid + 1]).left) / 2;
            if (x < halfway) high = mid; else low = mid + 1;
        }
        const previous = cursor();
        if (previous === stops[low]) return;
        previewAfter = stops[low];
        if (isExpanded()) reveal(previewAfter, false);
        // Scrolling repaints the visible window. Snapping only moves the grip.
        if (cursors.has(previous)) boundary(previous);
        if (cursors.get(previewAfter)?.isConnected) boundary(previewAfter);
        else paint();
    }
    function scrollCursor(previous: number) {
        if (!cursorDrag) return;
        cursorDrag.frame = requestAnimationFrame(now => {
            if (!cursorDrag) return;
            const bounds = track.getBoundingClientRect();
            const direction = cursorDrag.x < bounds.left + 24 ? -1 : cursorDrag.x > bounds.right - 24 ? 1 : 0;
            if (direction) {
                track.scrollLeft += direction * Math.min(32, now - previous) * 0.6;
                moveCursor();
            }
            scrollCursor(now);
        });
    }
    track.onpointerdown = event => {
        if (locked() || event.button !== 0 || !event.isPrimary || !(event.target instanceof Element) ||
            !event.target.matches('.timeline-boundary[aria-current="true"]')) return;
        // Suppress native feature dragging under the wider grip.
        event.preventDefault();
        track.focus({ preventScroll: true });
        window.clearTimeout(seekTimer);
        cursorDrag = { pointer: event.pointerId, x: event.clientX, start: event.clientX, frame: 0 };
        // The original button can scroll out of the virtualized window.
        track.setPointerCapture(event.pointerId);
        track.classList.add("dragging-cursor");
    };
    track.onpointermove = event => {
        if (!cursorDrag || cursorDrag.pointer !== event.pointerId) return;
        if (!cursorDrag.frame) {
            if (Math.abs(event.clientX - cursorDrag.start) < 3) return;
            scrollCursor(performance.now());
        }
        cursorDrag.x = event.clientX;
        moveCursor();
    };
    track.onpointerup = event => {
        if (!cursorDrag || cursorDrag.pointer !== event.pointerId) return;
        const after = cursor();
        clearCursorDrag();
        if (after !== status?.cursor) {
            previewAfter = after;
            scheduleSeek();
        }
        reveal(after);
        paint();
        cursors.get(after)?.focus({ preventScroll: true });
    };
    track.onpointercancel = track.onlostpointercapture = event => {
        if (cursorDrag?.pointer === event.pointerId) { clearCursorDrag(); reveal(cursor()); paint(); }
    };
    function paint() {
        left.hidden = right.hidden = columns * cellWidth + 2 * inset + 6 <= viewport.clientWidth;
        left.setAttribute("aria-disabled", String(track.scrollLeft <= 0));
        right.setAttribute("aria-disabled", String(track.scrollLeft + track.clientWidth >= track.scrollWidth - 1));
        const first = Math.max(0, Math.floor(track.scrollLeft / cellWidth) - 2), last = Math.ceil((track.scrollLeft + track.clientWidth) / cellWidth) + 2;
        const firstRow = isExpanded() ? Math.max(0, Math.floor(track.scrollTop / laneHeight) - 1) : 0;
        const lastRow = isExpanded() ? Math.ceil((track.scrollTop + track.clientHeight) / laneHeight) + 1 : 1;
        const visible: DisplayNode[] = [];
        for (const lane of laneNodes.slice(firstRow, lastRow)) {
            let low = 0, high = lane.length;
            while (low < high) { const mid = (low + high) >>> 1; if (lane[mid].column < first) low = mid + 1; else high = mid; }
            for (let i = low; i < lane.length && lane[i].column <= last; i++) visible.push(lane[i]);
        }
        const children = visible.map(node => {
            let li = cells.get(node.entry.id);
            if (!li) { li = document.createElement("li"); li.dataset.feature = node.entry.id; cells.set(node.entry.id, li); }
            const button = iconButton(node, li.querySelector<HTMLButtonElement>(".timeline-feature") ?? undefined);
            if (!button.parentElement) li.append(button);
            li.style.left = `${inset + node.column * cellWidth + 6}px`; li.style.top = `${isExpanded() ? node.lane * laneHeight + 2 : 0}px`;
            li.dataset.lane = String(node.lane);
            li.classList.toggle("timeline-future", activeIndices.has(node.entry.id) && activeIndices.get(node.entry.id)! >= (status?.cursor ?? entries.length));
            return li;
        });
        syncChildren(list, children);
        const live = new Set(visible.map(node => node.entry.id));
        for (const id of cells.keys()) if (!live.has(id)) cells.delete(id);
        const points: HTMLButtonElement[] = [], afters = new Set<number>();
        // Only visible active-path boundaries are interactive, even where an
        // inherited feature is drawn in a parent's lane.
        for (const node of visible) { const index = activeIndices.get(node.entry.id); if (index !== undefined) { afters.add(index); afters.add(index + 1); } }
        if (first === 0 && firstRow === 0) afters.add(0);
        if (previewAfter !== undefined) afters.add(previewAfter);
        for (const after of afters) {
            const point = position(after);
            if (point.left < track.scrollLeft - cellWidth * 2 || point.left > track.scrollLeft + track.clientWidth + cellWidth * 2) continue;
            const button = boundary(after); button.style.left = `${point.left}px`; button.style.top = `${point.top}px`; points.push(button);
        }
        syncChildren(boundaries, points);
        for (const after of cursors.keys()) if (!afters.has(after)) cursors.delete(after);
        edges.replaceChildren();
        if (isExpanded()) for (const branch of ordered) {
            if (!branch.parent) continue;
            const marker = shown.get(branch.id); if (!marker || marker.column < first - 1 || marker.column > last) continue;
            const lane = ordered.indexOf(branch), next = branch.entries[branch.entries.findIndex(entry => entry.id === branch.id) + 1];
            const target = next ? shown.get(next.id) : undefined;
            const x1 = inset + marker.column * cellWidth + 21, x2 = inset + (target?.column ?? marker.column + 1) * cellWidth + 21;
            const y1 = marker.lane * laneHeight + 17, y2 = lane * laneHeight + 17;
            const path = document.createElementNS(edges.namespaceURI, "path");
            path.setAttribute("d", `M${x1} ${y1} C${x2} ${y1} ${x1} ${y2} ${x2} ${y2}`);
            path.setAttribute("data-branch", branch.id); edges.append(path);
        }
    }
    function render() {
        if (layoutEntries !== entries || layoutStatus !== status || layoutExpanded !== isExpanded()) {
            layout(); layoutEntries = entries; layoutStatus = status; layoutExpanded = isExpanded();
        }
        renderHeader(); renderBranchList(); renderNotice();
        branchList.hidden = !isExpanded(); root.classList.toggle("timeline-expanded", isExpanded());
        const height = isExpanded() ? Math.max(1, ordered.length) * laneHeight : 34;
        const width = columns * cellWidth + 2 * inset + 6;
        content.style.width = `${width}px`; content.style.height = `${height}px`;
        edges.setAttribute("width", String(width)); edges.setAttribute("height", String(height));
        document.body.style.setProperty("--timeline-height", `min(${34 + (isExpanded() ? Math.max(1, Math.min(7, ordered.length)) * laneHeight : 34) + (isExpanded() ? 3 : 2)}px, max(73px, calc(100vh - 310px - var(--output-height, 0px))))`);
        paint();
    }
    current.onclick = () => { if (status) { const rect = current.getBoundingClientRect(); openBranchMenu(status.branch, rect.left, rect.top); } };
    current.oncontextmenu = event => { event.preventDefault(); if (status) openBranchMenu(status.branch, event.clientX, event.clientY); };
    all.onclick = () => void recalc();
    switchBranch.onclick = () => { if (inspected) void activate(inspected); };
    expand.onclick = () => {
        scroll.set(scrollKey(), { left: track.scrollLeft, top: track.scrollTop });
        if (isExpanded()) expanded.delete(documentId); else expanded.add(documentId);
        inspected = status?.branch; render();
        const saved = scroll.get(scrollKey()); track.scrollLeft = saved?.left ?? 0; track.scrollTop = saved?.top ?? 0;
        if (!saved) reveal(status?.cursor ?? 0); paint();
    };
    track.onscroll = () => {
        scroll.set(scrollKey(), { left: track.scrollLeft, top: track.scrollTop });
        if (branchList.scrollTop !== track.scrollTop) branchList.scrollTop = track.scrollTop;
        if (!scrollFrame) scrollFrame = requestAnimationFrame(() => { scrollFrame = 0; paint(); });
    };
    branchList.onscroll = () => { if (track.scrollTop !== branchList.scrollTop) track.scrollTop = branchList.scrollTop; };
    track.addEventListener("wheel", event => { if ((!isExpanded() || event.shiftKey) && event.deltaY && !event.deltaX) { event.preventDefault(); track.scrollLeft += event.deltaY; } }, { passive: false });
    track.oncontextmenu = event => {
        const target = event.target as Element;
        if (target.closest(".timeline-feature")) return;
        event.preventDefault();
        openMenu(undefined, event.clientX, event.clientY, target.matches('.timeline-boundary[aria-current="true"]'));
    };
    for (const control of [left, right]) control.onclick = () => {
        track.scrollLeft += (control === left ? -1 : 1) * Math.max(cellWidth, track.clientWidth - cellWidth);
        paint();
    };
    left.onkeydown = right.onkeydown = event => {
        if (!["ArrowLeft", "ArrowRight", "Home", "End", "PageUp", "PageDown"].includes(event.key)) return;
        event.preventDefault();
        track.scrollLeft = event.key === "Home" ? 0 : event.key === "End" ? track.scrollWidth : track.scrollLeft + (event.key === "ArrowLeft" ? -cellWidth : event.key === "ArrowRight" ? cellWidth : event.key === "PageUp" ? -track.clientWidth : track.clientWidth);
        paint();
    };
    track.onkeydown = event => {
        if (event.key === "Escape" && (cursorDrag || previewAfter !== undefined)) {
            event.preventDefault(); clearCursorDrag(); reveal(cursor()); paint();
            cursors.get(cursor())?.focus({ preventScroll: true });
            return;
        }
        if (!(event.target instanceof HTMLElement) || !event.target.matches(".timeline-boundary")) return;
        if ((event.key === "ContextMenu" || event.key === "F10" && event.shiftKey) && event.target.ariaCurrent === "true") {
            event.preventDefault();
            const rect = event.target.getBoundingClientRect();
            openMenu(undefined, rect.left, rect.top, true);
            return;
        }
        let next = cursor();
        if (event.key === "ArrowLeft") next--; else if (event.key === "ArrowRight") next++;
        else if (event.key === "Home") next = 0; else if (event.key === "End") next = status?.head ?? 0; else return;
        event.preventDefault(); if (!locked()) seek(Math.max(0, Math.min(status?.head ?? 0, next)));
    };
    new ResizeObserver(() => paint()).observe(track);
    return { showFailure, revealFeatures(ids: string[]) {
        const node = ids.map(id => shown.get(id)).find(Boolean);
        if (!node) return;
        track.scrollLeft = Math.max(0, node.column * cellWidth - cellWidth);
        if (isExpanded()) track.scrollTop = node.lane * laneHeight;
        paint();
    }, setHistory(undoLabel?: string | null, redoLabel?: string | null) {
        undo.disabled = !undoLabel;
        redo.disabled = !redoLabel;
        undo.dataset.tooltip = undoLabel ? `Undo ${undoLabel}` : "Undo";
        redo.dataset.tooltip = redoLabel ? `Redo ${redoLabel}` : "Redo";
    }, render(id: string, items: TimelineEntry[], next: TimelineStatus | undefined, selection: string | undefined, locked: boolean, related: string[] = [], picks?:ReadonlyMap<string,string>, picked:string[]=[], filter?:ReadonlySet<string>) {
        const switched = documentId !== id || status?.branch !== next?.branch;
        const moved = status?.cursor !== next?.cursor;
        if (locked || switched || moved || next?.revision !== status?.revision || filter !== partFilter) clearCursorDrag();
        if(filter!==partFilter) layoutEntries=undefined;
        partFilter=filter;clearPart.hidden=!filter;
        patternPicks=picks;patternSelection=picked;
        closeMenu();
        const focus = document.activeElement instanceof HTMLElement && root.contains(document.activeElement) ? document.activeElement.dataset : undefined;
        if (focus?.after !== undefined || focus?.feature || focus?.branch) restoreFocus = { after: focus.after, feature: focus.feature, branch: focus.branch };
        const wasEnd = track.scrollLeft + track.clientWidth >= track.scrollWidth - 2;
        if (switched) {
            scroll.set(scrollKey(), { left: track.scrollLeft, top: track.scrollTop });
            restoreFocus = undefined; inspected = next?.branch;
        }
        documentId = id; entries = items; status = next; selected = selection; disabled = locked; highlights = related;
        if (!next?.branches.some(branch => branch.id === inspected)) inspected = next?.branch;
        render();
        if (switched) {
            const saved = scroll.get(scrollKey()); track.scrollLeft = saved?.left ?? 0; track.scrollTop = saved?.top ?? 0;
            if (!saved) reveal(next?.cursor ?? 0);
        } else if (moved) reveal(next?.cursor ?? 0);
        else if (wasEnd) track.scrollLeft = track.scrollWidth;
        paint();
        if (restoreFocus && !disabled) {
            if (restoreFocus.after !== undefined) reveal(cursor());
            paint();
            const target = restoreFocus.after !== undefined ? cursors.get(cursor()) : restoreFocus.feature ? cells.get(restoreFocus.feature)?.querySelector<HTMLButtonElement>("button") : rows.get(restoreFocus.branch!);
            restoreFocus = undefined; target?.focus({ preventScroll: true });
        }
    } };
}
