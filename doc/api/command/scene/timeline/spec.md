# Name

Timeline

# Short Description

Inspect completed model states, dependencies, and cache residency.

# Description

Move the timeline cursor to inspect an earlier result. Open the read-only dependency graph or cache breakdown from Tools.

# Timeline states and inspection

## Scope

Scene history, dependency inspection, retained evaluation data, and editing existing sketches and extrusions. Includes selective recalculation, branches, metadata, reordering, deletion, and diagnostic repair navigation.

## Intent

Inspect any completed timeline boundary without replaying modeling commands. Explain dependencies and cache residency through Tools → View dependency graph and Tools → Cache breakdown.

## Inputs

A scene and a boundary from zero (empty scene) through the completed feature count. Navigation is unavailable during a sketch edit or preview. Creating geometry inserts at the current valid boundary and advances past the new operation. Navigating and inserting never truncate later feature definitions. An explicit extrusion edit evaluates its inputs at the boundary before that feature, independently of the displayed cursor. It rejects inputs created later and edits while a sketch is unfinished.

## Parameters

Feature IDs identify commands independently of their definition versions and evaluated body revisions. Input edges record their role and input path. Cross-feature inputs must precede their consumers on each branch; applying an edit with a forward input fails with the conflicting feature and input path. Parameter lookup remains document-wide for editing and cycle validation. Body references resolve against the version at the consumer's boundary. Formula bindings use dimension or document-parameter identities, not display names. Document parameters are shared inputs outside the timeline; their changes recalculate active consumers and mark dependent inactive branches stale. See [Parameters](../parameters/spec.md). Document parameter lookup and dependency validation retain the full definition graph during sketch rollback; this does not expose later geometry for selection or projection. Implicit all-body selection is a query dependency, including its current members.

The retained shape and display-proxy cache has an engine-wide accounted-byte budget of 64 MiB by default. Active, head, and pending-edit return-state shapes are pinned; pins can exceed the budget, including a zero budget. Unpinned least-recently-used shapes are evicted after successful navigation or commits. Native backing files are session-local and removed with their owning cache entries; WASM uses serialized memory backing. Serialized bytes are an accounting measure, not a claim about OCCT heap usage. Sketch solver/region/display caches and transient kernel memory are reported as unmeasured where applicable.

SDK entry points: `scene.timeline.list/status/seek`, `.branches.create/activate`, `.recompute`, `.replay`, `.inspectChange/applyChange`; `scene.features.metadata/related`; `scene.dependencies(branch?)`; `scene.cache.breakdown/configure`; and `scene.log.read(afterSequence)`. Graph/cache inspectors are read-only; cache-budget configuration remains an API operation. Recompute scope is `active`, `selected` (branch IDs), or `all`. Replay and branch creation take a feature ID or `null` for the start. See [Log behavior](../../../../ui/logs_and_console.md) for the fixed retention limit.

`scene.features.get(id)` reads a committed solid feature from the full timeline. `core.solid.extrude(profile, parameters, {editFeature: id, preview?})` replaces that extrusion in place. Preview evaluates only the replacement at its input boundary; Apply atomically recalculates affected features and reapplies retained effects for unaffected features, using existing feature/output identities where compatible. Failure leaves the committed history and displayed cursor unchanged. Successful Apply evaluates only through the cursor. Applying the feature at the cursor’s input boundary explicitly advances through that feature, without evaluating successors. Editing a feature farther ahead requires moving the cursor to its input boundary first.

## Preview, results and effects

Cursor-bounded evaluation applies to parameter changes, recalculation, explicit replay, branch activation, and archive rebuilding. Each branch retains its own cursor. Valid cached boundaries restore without modeling; stale boundaries are rebuilt only when included by the requested cursor.

Completed boundaries retain bodies, sketches, feature records, topology lineage, formula bindings, and diagnostics. Unchanged sketches and shapes are shared. Edits replace the current history atomically; this is not an unlimited edit log. Failed edits and previews do not publish new checkpoints or graph definitions.

Resident restoration runs no modeling or solver operation; previously requested resident display proxies are reused. Evicted shapes restore from serialized BRep with face-slot mappings. Missing or incompatible backing fails explicitly and leaves the cursor unchanged. Closing a scene releases its checkpoints and artifacts.

The timeline scrolls horizontally, uses 24 px command icons in 30 px buttons separated by 6 px cursor slots, and shows a cursor between entries. Selecting a feature is independent from moving the cursor. Right-click or the keyboard context-menu key offers Edit for sketches and extrusions; sketch double-click editing remains available. Extrusion editing loads the existing tool window with saved formulas and geometry inputs, temporarily displays the input boundary, and previews the replacement. Cancel restores the prior cursor, selection, and visibility. Sketch editing rolls back to the boundary immediately after that sketch: earlier body versions remain available, while later geometry is absent from rendering, picking, and geometry queries. Finish commits the sketch and attempts to restore the cursor from before editing, or the boundary after the edited feature if it was later. Apply does the same for solid feature edits. Downstream replay failure keeps the committed edit, closes the tool, and exposes the valid prefix with diagnostics for repair. Later feature definitions remain in history; stale results cannot supply current geometry. Cancel restores the previous cursor and display state. Failure to commit the edited feature retains the working edit for correction. Timeline selection uses a contrasting background without a border. The graph viewer is read-only, supports search, pan, zoom, fit, and input/consumer exploration, and highlights the chosen timeline entry. Cache breakdown reports retained shapes, backing, checkpoints, pins, hits/restores/evictions, and known accounting exclusions.

Branches share feature definitions and retain separate ordered paths, checkpoints and evaluated geometry. Creating a branch inherits the selected prefix, adds a branch entry, and leaves the original continuation intact. Shared edits update all inheriting definitions, recalculate the active branch only through its cursor, and mark other affected branches stale. Switching branches evaluates no farther than that branch’s saved cursor. On failure it exposes only a valid prefix, with diagnostics identifying the failed feature; stale later geometry is unavailable. Creating geometry requires a valid evaluated prefix, exposed as `TimelineStatus.canCreate`; stale or failed successors do not lock that prefix. Inserting in a shared prefix updates inheriting branch paths and their fork boundaries consistently; branch-local insertions stay local. Later results become stale and evaluate only when the cursor advances. Preview and cancellation preserve the original paths and cursor. Recalculation supports active, selected, or all branches; explicit replay forces evaluation from a chosen boundary. Results publish atomically per branch. A failed branch does not prevent other selected branches from being processed.

The compact header shows the active branch name, Show all/Show active, and Recalculate all. Expanded view lists every branch, draws shared operations once, and connects forks from standalone Branch icons. Outgoing branch markers may occupy additional display columns without changing model boundaries. Only visible operations are rendered; a scrollbar beneath the icons navigates the full history. The cursor is compact; counts, navigation arrows, Find, and Latest controls are omitted. End-key navigation and Go to end in the context menu retain access to the head.

Branch statuses use symbols with text in tooltips and accessible labels: Up to date, Needs recalculation, Recalculating, Failed, or Needs repair. Stale/failed geometry keeps its workspace notice. Warnings and retained missing-reference diagnostics use amber badges; failed operations use red error badges; blocked operations are subdued. Selection and related highlights remain distinct from diagnostics. Saved feature colors appear as independent underlines and remain visible in every state; component colors are not yet modeled. Feature names/colors are shared metadata and do not cause modeling.

Selecting a branch row only inspects it. Switch branch, double-click, or Enter activates it. Branch context menus provide switching, branch-only recalculation, and Delete branch; the header recalculates all branches even in a single-branch document. Branch creation, editing, replay, related highlighting/clearing, and feature mutations remain context actions. Subtree deletion confirmation names the removed branches and the surviving parent when switching is necessary. It uses the existing inspected revision before applying the mutation.

Deleting a branch entry removes that branch and its descendants, preserves the shared prefix in surviving branches, and activates the nearest surviving parent if needed. Moving a feature validates every affected branch and blocks conflicting dependencies or inconsistent fork prefixes. Deletion first reports the feature and dependent features removed in each branch; confirmation includes the inspected revision and is rejected if the impact changed. Failed mutations leave definitions and evaluated results intact. Related-feature queries accept a body, feature, or dimension and include producer/consumer paths.

The dependency viewer remains read-only. Nodes can be dragged with attached edges following them; layout is remembered per document/branch and can be reset. Failed features, blocked dependents, and missing/ambiguous references link to the existing feature editor for repair.

## Topology and references

Checkpoints retain each boundary's face-successor mapping. Shape cache serialization preserves named and historical face slots. The dependency graph records profile, support, projection, formula, explicit target, implicit target query, and body-write inputs, with forward and reverse indexes and transitive affected sets. Missing references and cycles are diagnostics; they must not be silently rebound.

## Errors

InvalidParameter for an out-of-range boundary or cache limit. InvalidState for navigation during editing/preview or creation from an invalid current prefix. NotFound for an extrusion edit target outside the scene's solid features. Missing/corrupt cache data returns an error without changing the displayed state. Named-face support/projection failures reject recomputation atomically; legacy and revision-bound fallback warnings remain visible.

## Test cases

- Insert sketches, extrusions, revolves, fillets and construction features at the start, middle and end. Use the displayed body versions; preserve later feature IDs/order and advance only through the insertion. Successive insertions remain available while the suffix is stale. Cancel and invalid previews leave paths, geometry and cursor unchanged. Finishing a new sketch inserts it; cancellation restores the historical view. Forward geometry/formula references fail atomically. A downstream failure appears only on advancing and preserves the inserted operation and valid cursor.
- Insert within shared prefixes, including from a child branch before its marker; update inheriting paths/forks and retain branch-local paths. Verify branches forked earlier remain unchanged. Save/open with and without caches before evaluating the suffix; verify native/WASM shape results, stable references, editor ribbon availability and viewport picking, and desktop behavior.

- create a circle and a two-sided tapered extrusion, seek after the sketch, add an intersecting line and Finish. Retain the full timeline, cursor 1, no bodies and no additional solid evaluations. Advancing to the extrusion preserves its volume and face references. Repeat with subdivisions, holes, dimension edits, cancellation, branches, parameter changes, explicit recalculation/replay, and save/open with and without evaluated caches. Deleted source boundaries fail only when advancing to their consumer; retain the completed sketch and prior cursor. Exercise native/WASM and browser behavior.

- Use checkpoints separated by two to six operations. Compare body volumes, topology references, sketch presence, and unchanged forward history at start/middle/end; repeated retained navigation performs no modeling or solving.
- Small cache budgets evict unpinned shapes, preserve active/head pins, restore shapes and face slots without modeling, and report consistent residency/counts. Scene close releases records. Missing or invalid backing does not move the cursor.
- Editing an earlier sketch keeps feature IDs and compatible output IDs, replaces its definition version, updates downstream geometry, and publishes complete new checkpoints atomically. Cancelled edits/previews preserve prior definitions.
- Graph tests cover sketch → extrusion → face-supported sketch → extrusion, independent intervening features, formula consumers, projections, explicit targets, body writes, and implicit body-set queries. Forward/reverse indexes agree; affected closure excludes unrelated features.
- Editor tests cover shared icons/tooltips, narrow horizontal overflow, feature selection versus cursor selection, start/middle/end navigation, keyboard controls, return to head, document isolation, and sketch double-click editing.
- Both Tools inspectors work from web and native menus. Graph exploration and cache inspection do not change definitions, geometry, or cursor. Empty scenes and diagnostics are readable.
- Run native and WASM API regressions and editor checks. Replay the same public commands with stable geometry; no special test-only model format.
- Edit first, middle, and final extrusions; preserve timeline order/count, feature IDs, compatible body IDs, formulas and bindings, and downstream face-supported sketch results. Exercise result modes, both side settings, object/offset starts, targets and extents. Verify restored checkpoints, graph updates, and repeatability after edits.
- Replacement previews, invalid inputs, forward references, missing feature IDs, and downstream recompute failures never publish partial edits. Cancel restores the exact prior display state, including after switching documents or cancelling an in-flight preview.
- Verify right-click and keyboard Edit, populated Extrude fields, compact spacing, borderless selection, and source-sketch visibility. Hidden sketches remain hidden after cancelling edits, finishing extrusion, navigating history, and switching documents; newly completed sketches remain visible until consumed.
- Editing the first sketch shows no bodies; editing a face-supported sketch retains its original supporting body version and hides all later geometry, including later changes to the same body. Verify body revisions, properties, queries, projection/picking exclusion, cursor position, and unchanged complete timeline/definition graph.
- Sketch rollback permits edits only to the active sketch, preserves dimension bindings and dependent-dimension deletion guards, and blocks timeline navigation, nested edits, new sketches and modeling. Preview and annotations remain local to the working sketch. Finish commits only through the cursor; a failure within that prefix stays in edit mode, and Cancel restores the exact previous head or historical view without solving or modeling, including after cache eviction or document switching.

- Selective recomputation matches forced replay in volume, topology and stable references. Independent features retain revisions and incur no solver/kernel work; changed supports, formulas, projections, body writes and implicit-query membership recalculate all required consumers.
- Empty-branch creation/replay and branch-subtree deletion release unused checkpoints and definitions while preserving surviving prefixes. No-op edits keep other branches current.
- Branch creation/switching preserves shared-prefix identities and original suffixes. Shared edits mark only inheriting branches stale; selected/all recalculation refreshes them independently, including branch failure and subsequent repair. Cache eviction and repeated switching retain branch snapshots and reference lineage.
- Lost named-face support/projection references reject recomputation and retain the last committed result. Legacy/revision-bound fallback geometry marks the branch Needs repair. Both failures identify the affected feature and input in the graph and Log.
- Applying a forward cross-sketch parameter reference fails without publishing a partial model; the working sketch remains available for correction or cancellation.
- Move validation rejects forward inputs, reverse consumers and inconsistent forks with named conflicts. Confirmed deletion removes the inspected closure across branches; stale confirmations and failed rebuilds are atomic. Names/colors do not increase modeling counters.
- Editor tests cover explicit branch status labels/icons and workspace notices, expanded/collapsed horizontal lanes, create/switch/recalculate, drag reorder and deletion impact confirmation, related-feature highlighting, failed/blocked diagnostics and repair entry points. Dragging graph nodes updates edges, preserves layout on refresh, resets correctly, and never mutates graph definitions.
- Timeline rendering checks use public timeline-status shapes with long histories to verify bounded visible icons, scrolling to both ends, independent selection/cursor and color/diagnostic layers, shared-node uniqueness, standalone fork markers, branch inspection versus activation, per-document scroll state, and synchronized scrolling through many branches within a short desktop window. These are rendering checks, not modeling performance benchmarks.
- Editor branch tests confirm Recalculate all, keyboard/context-menu switching, cancelled subtree deletion, confirmed deletion of an active nested subtree with parent fallback, preserved surviving geometry, and revision-checked mutation behavior.

## History

Current-boundary creation: insert operations without truncating successors, preserve shared branch prefixes, restore cancelled sketches, and expose creation availability to the ribbon. Verified with native/WASM shape and persistence regressions and browser/desktop workflows.

Current delivery: dependency-aware evaluation, branching, timeline editing and diagnostics, retained state/cache inspection, and read-only graph exploration.
