# Name

Fillet

# Short Description

Round selected solid edges with constant, per-edge, start–end or variable radii.

# Description

Solid → Edit → Fillet opens the tool window. Click edges to toggle selection; click a face to add all its boundary edges, including holes, without duplicates. Clear removes the selection. Hidden edges can be picked through faces and highlighted through the solid while this tool is active; visible edges take priority where candidates overlap. Hidden bodies remain excluded. Existing edge/face selections seed the tool.

Choose Radius type: Constant, Per edge, Start–end or Variable. Length inputs accept formulas and document parameters and have synchronized in-scene editors. Per edge lists the selected edges and their radii. Start–end shows endpoint editors. Start–end and Variable offer Every edge and Tangent chain. For multiple edges, the preview shows the tangent chain count or explains why the profile repeats. Variable provides a gradient-style position strip with draggable, addable and removable interior control points, position/radius editors and Smoothing. Preview and Apply use the same operation. Apply replaces the selected bodies in place; Cancel restores the original display. Timeline Edit restores the inputs and settings.

# Scope

Solid edge fillets with circular sections and editable radius profiles. Round only explicitly selected edges, with sharp stops where a selection ends at a tangent junction. Double-click an edge to add its tangent chain to the selection. Start–end and Variable measure the profile by arc length. Chaining defaults to Tangent chain, spanning each connected selected tangent chain; Every edge restarts the profile on each selected edge. Disconnected chains receive the same profile independently. Unsupported terminations fail atomically rather than rounding unselected edges.

When direct construction fails, straight through-cutouts between opposing parallel planar caps may use temporary removal and restoration. Use the actual cutout boundaries, including circular holes and slots, to round selected rims on wider temporary support and intersect with independently rounded convex outer edges. Preserve the requested radius; overlapping rounds may meet along a crease rather than a tangent join. Unsupported configurations fail atomically.

# Intent

Round sharp edges with an editable, dependency-tracked operation.

# Inputs

`edges` is a nonempty list of body edge references from one scene. Multiple bodies are permitted. Repeated edges are deduplicated. A new numbered edge reference must match its body's current revision. Saved edges bind to their supporting named faces; missing or ambiguous successors fail rather than selecting another numbered edge. Degenerate, seam, and already tangent edges cannot seed a fillet.

# Parameters

`parameters.radiusType` defaults to `constant`; omitted settings preserve existing constant-radius saves and API calls. Radii and transition sizes are positive `Formula<LengthUnit>` values following shared units and magnitude limits. Execution accepts shared `preview` and `editFeature` fields.

- `constant`: `radius` applies to every selected edge.
- `perEdge`: `edgeRadii` contains one radius per input edge, in the same order. Equal duplicate inputs are deduplicated together; conflicting duplicate radii are rejected. `connection` defaults to `{type:"sharp"}`. Sharp preserves each constant radius and forms a step at unequal-radius tangent junctions. `{type:"smooth",transitionSize:...}` varies radius only within a region centered on each unequal-radius tangent junction. The size is total arc length, half on each adjacent edge. Reject regions extending past a selected edge or overlapping another region. Within the region use `RA + (RB-RA)*(6t^5-15t^4+10t^3)`; outside it preserve the nominal edge radius. Equal-radius junctions need no transition. The editor indicates when Smooth has no unequal-radius tangent junctions to affect.
- `startEnd`: `radius` and `endRadius` define linear variation over the selected edge or tangent chain. `reverse` defaults to false and remains supported for saved/API operations; the editor uses the Chaining selector in its place. Closed chains require equal endpoint radii.
- `variable`: `controlPoints` are strictly increasing `{position,radius}` pairs, with normalized arc-length positions from 0 to 1, including both endpoints. Endpoint positions are fixed; interior points can move or be removed. `smoothing` is in [0,1], default 0.5. Blend piecewise linear interpolation L and shape-preserving cubic Hermite interpolation H as `(1-smoothing)*L+smoothing*H`. Use PCHIP slopes, with cyclic endpoint slopes on closed chains. Values interpolate the entered radii without overshoot; only smoothing 1 guarantees continuous radius slope at the points. Closed chains require equal seam radii. `reverse` reverses the profile while retaining its chain origin.

`chaining` accepts `chain` (default) or `everyEdge` in Start–end and Variable. Chain order and direction follow source topology, independently of selection order. Evaluated `inputs.chains` describes the ordered input-edge indices, curve directions and lengths for positioning viewport controls; recomputation derives it again from the selected geometry. `radius` remains the common/default radius field in all modes; only active-mode radius expressions create dependencies.

# Preview, results and effects

Return the standard feature or preview result with affected bodies. Preserve body IDs. Evaluate and validate all bodies before committing any change. Apply can reuse a validated preview with matching inputs and document revision. Invalid radii, geometry or references leave committed bodies and history unchanged. Formula dependencies, branches, timeline editing, save/open and public-command replay follow the shared modeling lifecycle.

# Topology and references

Carry modified and surviving faces through OCCT history. Name generated strip and corner faces by the feature and their original supporting face identities. Splits use the existing boundary ancestry rules. Persistent references follow [Face references](../../../../dev/face-references.md).

After construction, unify adjacent faces and edges lying on the same surface or curve, using existing modeling tolerances. Remove collapsed strip topology at exact contact before unification. Repair affected faces first and use whole-body repair if local repair fails validation. Apply this cleanup to every radius type and construction path. Preserve original and generated references through repair and merging; tangent surfaces with different supporting geometry remain separate.

Fallbacks compose copy, feature-removal, fillet and Boolean history. Restore the original hole cuts and accept only one valid, positive-volume solid. Do not repair a failure by accepting an open shell, perturbing the radius or increasing modeling tolerances. Symmetric transition fragments can remain ambiguous under the shared face-naming contract; reject persistent selection of such fragments rather than guessing.

# Errors

In the editor, show formula validation beside its field without repeating the same message in the tool footer. Keep geometry/operation failures in the footer and Apply disabled until the preview is valid.

`INVALID_PARAMETER`: empty/mixed-scene selection, nonpositive or incompatible radius, stale input edge, unsupported seed edge or impossible fillet. `NOT_FOUND`: missing body. Missing or ambiguous saved edge supports fail with a reference diagnostic. Kernel failures never publish partial shapes.

# Test cases

- Double-click a sharp plate edge, then Shift-double-click a slot rim. Verify one outer edge and all four rim edges. Double-click the rim alone, open Fillet, and check the four preselected edges. Repeat inside Fillet, preserving existing picks and per-edge radii without duplicates.

- Drag the viewport radius and verify the panel and canvas formulas agree. Check the grip count in each radius mode. Move an interior diamond along the edge, check the panel percentage and fixed endpoints, then delete the point and cancel.

- Type an incomplete parameter name in Radius: show one inline error, keep completion available and Apply disabled. Selecting the suggested parameter clears the error and restores preview; invalid radii and geometry failures retain their footer messages. Check browser and native desktop.

- Join a rounded rectangular sweep to a plate and fillet the aligned plate corner at the same radius. Remove sub-tolerance strip faces by width, merge coincident cylindrical surfaces, preserve face ancestry and volume, and repeat through replay/save/open. Preserve genuine steps for unequal radii.

- Join a 10 × 10 mm rectangle extruded 10 mm upward to a second rectangle with sketch-level R2 corners extruded 5 mm downward. Fillet the four upper vertical edges at R2: require four continuous cylindrical sides, ten faces total, no edge at the join plane, and volume `15 * (100 - 4 * (4 - pi))`. Preview must leave the source unchanged. Original lower-face and generated-fillet references must resolve to the merged faces, survive radius edits, forced replay and cached/cache-free save/open on native/WASM. At upper R1.5 and R1.999 retain eight separate cylinders and the expected stepped volume.
- Compare Every edge and Tangent chain on a connected straight/arc selection in Start–end and Variable; require one global profile in Tangent chain and a restart at each edge in Every edge. Check the option label, chain count and restart hint. Keep disjoint selections and sharp corners separate. Explain when no selected edges meet tangentially and hide the hint on clearing the selection. Restore Chaining on timeline Edit and save/open, preserve legacy reverse settings, and verify viewport editor positions/counts in browser and desktop. Compare Sharp/Smooth geometry and two transition lengths; show why Smooth has no effect for equal radii or disconnected/non-tangent selections.
- Edit a fillet with fresh numbered picks, then save and rebuild after a cache/build mismatch; require named supports in the stored definition. Recover legacy definitions missing supports only from checksum-validated saved topology at the matching input revision. Re-save without caches and rebuild; reject missing, corrupt or conflicting recovery evidence without publishing a scene. Use generated archives, never checked-in fixtures.

- Exercise all four radius types on programmatically built boxes and slot plates in native and WASM. Verify section radii/removed volume for linear profiles and per-edge constants, exact control radii, reversal and selection-order independence. Confirm unequal per-edge Sharp radii form steps, Smooth transitions fit their requested total length and blend without overshoot, and overlapping/oversized regions fail atomically. Cover a partial tangent chain, a closed chain and the existing hole/slot fallback with radius profiles.
- Validate smoothing 0, 0.5 and 1, normalized control-point bounds/order, positive radii, duplicate selections with conflicting radii and closed seam agreement. Preserve old constant calls/saves and constant-radius regression geometry. Exercise active formulas, parameter rename/upstream edits, repeated previews/replay, cached/cache-free save/open and face-reference stability.
- Editor: all radius-type controls, per-edge list and viewport fields, Chaining, control-point creation/deletion/dragging, position/radius inputs, default smoothing 0.5, Sharp/Smooth connection and transition-size validation. Verify panel/viewport formula synchronization, stable focus during preview, camera movement, cancellation cleanup and restored timeline settings on browser and desktop.

- Fillet one 10 mm edge of a 10 mm cube at radius 2 mm. Expect volume `1000 - 40 * (1 - pi/4)`, a valid solid and a cylindrical blend face. Repeat previews and replay; compare geometry and body identity.
- Apply reuses an evaluated preview when the document and Fillet inputs match. Verify creation and feature edits, and verify that changed radius, edge selection, or upstream geometry requires a new evaluation.
- Fillet connected box edges and all edges bounding one face; verify valid corner transitions. Add the same edge twice and compare with a single selection. Cover a circular edge and a concave edge.
- Apply one radius to two bodies atomically. Reject an oversized radius, zero/negative radius, wrong units, missing/foreign/stale edges and unsupported seeds without changing geometry/history; correction succeeds.
- Edit radius and upstream dimensions, rename the radius parameter, seek/recompute and branch. Preserve surviving faces and generated-face references; reject lost/ambiguous inputs. Verify preview isolation and cancel.
- Save/open with cached BREP and without evaluation caches, then repeat recomputation and public-command replay. Compare volumes, face identities and restored inputs.
- Editor: ribbon placement, tool-first and preselection, edge toggles, additive face boundary selection including holes, deduplication, Clear, radius formulas, Apply/Cancel and timeline Edit. Exercise actual visible/hidden-edge picks, highlights through faces, visible-edge priority, hidden-body exclusion and unchanged ordinary selection after closing.
- Verify rapid preview changes, invalid-input recovery and document switching. Run native/WASM API checks and browser/desktop editor checks.
- Build the `holePlate` scenario in `tests/support/fillet.ts` through the public API: a 40 × 20 × 5 mm plate with R3 through-holes centered 4 mm from the sides. Round the four top outer edges and four vertical corners at R1; require a valid solid, unchanged cylindrical hole radius and a volume matching rounded plate minus original holes. Repeat previews, edit radius/upstream thickness, recompute, save/open with and without caches, and public-command replay; verify semantic face geometry and identities.
- Add the four upper hole rims at R1.1. Require one valid solid matching the intersection of separately rounded outer and hole groups; preserve each round's radius and allow intersection creases. Compare reversed input order, repeated construction and native/WASM results. Verify surviving hole/bottom faces, generated faces and saved references after editing, rebuilding and reopening. Include R0.49 (ordinary construction), R0.5 (meeting rounds), and an oversized radius that must still fail without publication. Cover an exterior cylindrical boss and a concave planar edge to ensure unsupported fallbacks never erase material added by concave fillets or fill an exterior feature.
- Use the same fallback on `slotPlate` in `tests/support/fillet.ts`: a 5 mm plate with a 6 mm wide slot and exactly 3 mm clearance to two sides. Explicitly select all upper slot and outer edges; R1, R2.9, R3 and R3.1 must produce one valid solid. At R3 expect volume approximately 2062.92943 mm³. Include circular-hole R1 with outer edges and hole rims selected. Test previews, radius/upstream-thickness edits, selection-order independence, recomputation, public-command replay, cached/uncached reopening and surviving/generated face references in native and WASM.
- Select only one straight slot-rim edge, one semicircular edge, a connected pair, opposite straight pieces, and a partial rim together with outer edges. Keep unselected rim portions sharp and stop at selected endpoints. Check changed volume and generated-face ancestry, repeat preview/edit/replay and reject an impossible selection without publishing a tangent chain. Selecting the top face still explicitly selects every boundary edge. Exercise the slot at R3 through the browser tool.
- Exercise the shared cutout construction in another orientation and on a noncircular curved through-cutout; do not identify cutouts by circle radius or world-axis coordinates. Reject blind or tapered cutouts and concave mixed selections when reconstruction is unsupported.
- Batched sharp stops must preserve generated strip/end-cap identities and geometry for single edges, connected pairs/triples and disjoint selections, including coincident stop planes. Compare selection order, radius edits, saved references, cached/uncached reopening and a rotated slot. Preserve the pre-batching end-cap ancestry: the upper cap, left slot side and lower semicircle. Verify its reference after cached and cache-free reopening. No internal stop faces may remain between selected tangent segments. Opt-in performance checks use the same programmatic hole/slot scenarios, separating construction from meshing after four warm-ups and twenty measured previews.

# History

Initial constant-radius solid fillet, verified with native/WASM shape regressions and browser/desktop tool checks.
Added validated fallbacks for exact hole contact and intersecting convex rounds, with source-face history retained through intermediate operations.
Generalized temporary support to actual through-cutout boundaries in their cap frame. Sharp stops trim removed material at selected endpoints; partial concave contours and terminations that cannot isolate the complete selected blend remain unsupported.
Reduced fallback Booleans by intersecting rounded supports directly and batching sharp-stop splitting/subtraction per contour, preserving existing saved face references.
Added Constant, Per edge, Start–end and Variable radius controls with synchronized viewport inputs. Selected tangent chains use exact arc-length radius laws; per-edge connections support sharp steps or sized quintic transitions. Smoothing defaults to 0.5. Covered native/WASM geometry, formulas, rebuilding and browser/desktop editing with programmatic test geometry.
Added Every edge / Chain for Start–end and Variable, Smooth junction feedback, and endpoint-history handling for varying profiles. Fillet edits bind persistent supports before storage; legacy numbered picks recover only from validated saved topology at the matching revision.
Added final same-domain unification with collapsed-strip cleanup and preserved original/generated face ancestry. Patched OCCT 8.0.1's signed parameter-frame rotation during unification. Verified matching and unequal stacked rounds, replay/save/open, native/WASM regressions and browser face selection.
Renamed Chain to Tangent chain and added selection feedback for both chaining modes.
