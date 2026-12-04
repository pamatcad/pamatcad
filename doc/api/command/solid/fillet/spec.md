# Name

Fillet

# Short Description

Round selected solid edges with one radius.

# Description

Solid → Edit → Fillet opens the tool window. Click edges to toggle selection; click a face to add all its boundary edges, including holes, without duplicates. Clear removes the selection. Hidden edges can be picked through faces and highlighted through the solid while this tool is active; visible edges take priority where candidates overlap. Hidden bodies remain excluded. Existing edge/face selections seed the tool.

Enter one positive radius using a length, formula or document parameter. Preview and Apply use the same operation. Apply replaces the selected bodies in place; Cancel restores the original display. Timeline Edit restores the original inputs and radius.

# Scope

Solid edge fillets with circular sections and one constant radius. Round only explicitly selected edges, with sharp stops where a selection ends at a tangent junction. Tangent-chain selection is deferred. Unsupported terminations fail atomically rather than rounding unselected edges.

When direct construction fails, straight through-cutouts between opposing parallel planar caps may use temporary removal and restoration. Use the actual cutout boundaries, including circular holes and slots, to round selected rims on wider temporary support and intersect with independently rounded convex outer edges. Preserve the requested radius; overlapping rounds may meet along a crease rather than a tangent join. Unsupported configurations fail atomically.

# Intent

Round sharp edges with an editable, dependency-tracked operation.

# Inputs

`edges` is a nonempty list of body edge references from one scene. Multiple bodies are permitted. Repeated edges are deduplicated. A new numbered edge reference must match its body's current revision. Saved edges bind to their supporting named faces; missing or ambiguous successors fail rather than selecting another numbered edge. Degenerate, seam, and already tangent edges cannot seed a fillet.

# Parameters

`parameters.radius` is a positive `Formula<LengthUnit>` following the shared formula units and magnitude limits. One radius applies to every selected edge. Execution accepts the shared `preview` and `editFeature` fields.

# Preview, results and effects

Return the standard feature or preview result with affected bodies. Preserve body IDs. Evaluate and validate all bodies before committing any change. Invalid radii, geometry or references leave committed bodies and history unchanged. Formula dependencies, branches, timeline editing, save/open and public-command replay follow the shared modeling lifecycle.

# Topology and references

Carry modified and surviving faces through OCCT history. Name generated strip and corner faces by the feature and their original supporting face identities. Splits use the existing boundary ancestry rules. Persistent references follow [Face references](../../../../dev/face-references.md).

Fallbacks compose copy, feature-removal, fillet and Boolean history. Restore the original hole cuts and accept only one valid, positive-volume solid. Do not repair a failure by accepting an open shell, perturbing the radius or increasing modeling tolerances. Symmetric transition fragments can remain ambiguous under the shared face-naming contract; reject persistent selection of such fragments rather than guessing.

# Errors

`INVALID_PARAMETER`: empty/mixed-scene selection, nonpositive or incompatible radius, stale input edge, unsupported seed edge or impossible fillet. `NOT_FOUND`: missing body. Missing or ambiguous saved edge supports fail with a reference diagnostic. Kernel failures never publish partial shapes.

# Test cases

- Fillet one 10 mm edge of a 10 mm cube at radius 2 mm. Expect volume `1000 - 40 * (1 - pi/4)`, a valid solid and a cylindrical blend face. Repeat previews and replay; compare geometry and body identity.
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
