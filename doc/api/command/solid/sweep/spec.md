# Name

Sweep

# Short Description

Carry a closed profile along a path with selectable orientation, corners and percentage scaling.

# Description

Solid → Create → Sweep opens the dialog. Select closed sketch regions or planar faces, then path curves. Shift-click adds curves. Choose an orientation mode, placement, section size and corner transition; the preview updates before Apply. End size 50% halves dimensions, 100% keeps them, and 200% doubles them. Initial rotation turns the profile before transport. The draft shows the swept tool while validation runs. Highlighted faces show where the tool intersects itself. Edit a Sweep in the timeline to compare settings. [Dialog controls](../../../../ui/sweep.md).

# Scope

Solid Sweep creates closed solids from planar sketch regions or planar faces along a connected path. Open-profile surface bodies and arbitrary twist laws are outside this delivery.

# Intent

Carry a profile along a path with selectable orientation, corner handling, percentage scaling, or successive sections. Preview changes interactively before creating or modifying bodies.

# Inputs

`profile` uses the existing region/planar-face selection types; regions must belong to completed sketches. Multiple initial profiles must be distinct and coplanar. Holes are retained. `path` reuses `ConstructionPath`: explicitly selected exact sketch curves or body edges, without branches, gaps, duplicate edges, or zero-length segments; `reverse` reverses traversal. Display polylines are never modeling inputs. Body-edge references retain their supporting face identities.

Fixed-frame orientation optionally selects a construction plane or planar face; otherwise use the initial profile frame. Fixed-binormal orientation requires an axis reference. Surface orientation requires supporting faces containing the path; geometrically coincident sketch edges acquire surface representations only after checking that they lie on the selected faces. Guide orientation requires a second connected path. All references belong to the same scene and precede the feature.

# Parameters

- `orientation.type`: `correctedFrenet` (default), `frenet`, `fixedFrame`, `fixedBinormal`, `supportSurface`, `guide`, or `discrete`. The selected mode controls frame transport, not section size.
- Guide `contact`: `none` (default), `contact`, or `border`; `correspondence`: `length` (default) or `normalPlane`. Guide modes cannot combine with independent scaling. Border contact supports one section and one boundary; it controls size itself. Contact requires a consistent intersection with each section. A symmetric profile centered on the spine can be ambiguous; use an offset profile or No contact when the contact cannot be resolved.
- `placement.alignment`: `normalToPath` (default) or `preserve`. `rotation` is an angle formula, initially zero, rotating each section in its own plane about the spine's intersection/projection before transport. Preserve retains the supplied section inclination. A single section uses OCCT's automatic attachment at its supplied position, including the path's far end or interior. Profiles keep their offset from the spine; the path need not cross a boundary.
- For a single perpendicular circular section in Frenet or corrected-Frenet mode, its transported centre must stay on the forward side of each circular bend. A zero or negative effective centre radius is an unsupported fold and fails before construction. This checks the section offset, not its radius; large circles centred on the path remain eligible for overlap cleanup.
- `section.type`: `constant` (default), `scale`, or `sections`. Scale supplies a positive finite scalar formula `endPercent`: 100 means unchanged dimensions, 50 half-size, 200 double-size. Scale varies linearly with traveled arc length from 100 at the path start. A closed path requires matching end size (100).
- Additional `sections` contain a profile and scalar-formula `percentage`. Positions are strictly increasing in (0,100], with a final section at 100; the initial profile is at 0. Multiple-section mode accepts one initial region/face, and each section must have the same number of holes. Closed paths require matching seam geometry. Sections are positioned at the specified path stations while retaining their in-plane offset and rotation.
- `transition`: `transformed` (default), `miter`, or `round`. Round requires perpendicular profile alignment. Intersecting sweep faces are split and their enclosed volumes merged, removing internal overlaps. The result must be one valid closed solid with retained face ancestry; unresolved intersections fail. Healing is limited to 0.000001 mm.
- `mode` and `targets` reuse Extrude's New/Auto/Join/Cut/Intersect rules. Formula values retain expressions, references, and units through editing and recomputation.

# Preview, results and effects

Use the existing modeling request, preview overlay, Boolean partition, body identity, and feature-edit lifecycle. Validated preview and commit evaluate the same geometry. Only `preview: true` accepts `draft: true` for a temporary tool before cleanup and Booleans. A draft cannot enable Apply or enter history. When available, `sweepFaces` pairs identify the draft body and face involved in a failed intersection check. Invalid requests leave the scene/history unchanged. Apply creates one Sweep entry or replaces the edited entry; Cancel discards previews. Solid properties, display, export, persistence, CLI replay, and selective recomputation include Sweep. Hide initial profile sketches after Apply.

# Topology and references

Merge adjacent faces on the same surface. For compatible full spline bands on a smooth path, join the control nets without refitting. Keep the validated original if cleanup cannot preserve the solid, its volume, sharp edges or face ancestry.

If surface approximation error is finite and exceeds 0.000001 mm, retry with the path split at second-derivative discontinuities. Request 100 spans per surface initially, then 200, 400 and 800 on successive retries. Keep the same accuracy and solid validation requirements on every attempt.

Use the existing profile-origin face naming: end cap, start cap, then generated faces by initial profile boundary. Distinguish side faces by source path edge and exact span; keep fit-spline span boundaries during construction. Closed paths have no artificial caps. Follow generated faces through overlap cleanup, hole subtraction and result Booleans. Missing or ambiguous source ancestry fails explicitly; unrelated source entities do not rename surviving faces.

# Errors

Report invalid selections, disconnected/branched paths, nonplanar/open profiles, unavailable references, unsupported combinations, nonpositive scale, invalid section stations, absent support curves, impossible guide contact, and invalid/self-intersecting results through existing parameter/kernel errors. Failed previews disable Apply and recover when corrected.

Sweep's polyhedral intersection validation has a deterministic work budget. Exhaustion or an incomplete check fails without changing the document; it does not establish that the geometry is invalid. Internal topology-map failures return a Sweep diagnostic.

# Test cases

- In path pickers, double-click the middle of a tangent chain and verify both directions, clicked curve first, reversed segments, single-click selection, Shift addition without duplicates, preview and Apply. Check closed line/arc loops on sketches and body edges, a 1° tolerance, gaps, sharp corners and ambiguous continuations.

- Check the provisional tool, fault highlights for an unresolved intersection, Boolean preview, Apply gating, cancellation and draft rejection outside preview.

- Compare serial and parallel solid intersection checks for Sweep and Coil, including work-limit exhaustion and subsequent recovery. Record phase, preview and proxy times separately in the opt-in native benchmark.

- Rotate the profile from the viewport. Drag an intermediate section along the path, check its percentage and the fixed final section, then reverse traversal and cancel.

- Verify the [curved Intersect Sketch regression](../../sketch/intersect/spec.md#test-cases) with the default Sweep settings. Check that collinear path segments leave no redundant face boundary and that a real miter remains selectable on both sides. Check the merged solid's volume after a scale edit and a concentric cut.
- Straight circular and rectangular sweeps: analytic volume, cap dimensions and boundary ancestry; compare preview/commit and repeat replay. Repeat with planar face input, holes (including a cleaned outer sweep), multiple disjoint profiles, reverse path and closed circular path.
- Join a rectangular sweep to a matching block. Over 20 mm, merge walls with 8e-11 mm of lateral drift and retain the crease with 1e-6 mm of drift. Check preview, volume and face references through replay.
- Percentage scale 50/100/200 along a straight path: exact frustum volume and end-section dimensions, with matching Apply reusing the preview evaluation; parameter edits, formula rename, and rejection of zero/negative/nonfinite values. Check unequal-length path edges use traveled distance.
- Exercise all seven frame modes with asymmetric sections; compare frame orientation at multiple stations on planar and spatial paths, initial rotation, fixed-frame parallelism, fixed binormal references, and discrete output validity.
- Surface support on a cylinder/body edge and coincident sketch curve; reject off-surface paths and unavailable/ambiguous faces. Guide none/contact/border with length and normal-plane matching; reject impossible contact and scaling conflicts.
- Transformed/miter/round transitions on bent paths; verify valid miter/round geometry, resolve overlapping transformed results where possible, and reject incompatible round alignment.
- Multiple sections at 50/100 percent, including changed section sizes and holes; reject unordered/out-of-range stations, missing final section, topology mismatch and incompatible border-guide inputs.
- Invalid/self-crossing profiles, duplicate/branched/disconnected paths and unresolvable overlapping results fail atomically. Preserve unrelated bodies and existing Extrude/Revolve/Construction behavior.
- Reproduce the reported end-mounted polygon on a nine-point fit spline and the polygon/circle on mid-segment planes of a rounded rectangle with 2 mm corners. The original circle's 2.233 mm inward offset must fail atomically for line/arc, line/arc/line and whole-path selections, including reverse traversal and changing corner modes. A centred 3.45 mm-radius circle on 0.2 mm corners must retain its volume, eight faces and repeatable references after cleanup. Reject unresolvable polygon/spline overlaps; smaller profiles and 5 mm bend variants must succeed. Check cap placement/area, initial rotation, scaling, preview/commit, save/open and repeat replay using public-command-generated geometry. Rejection must recover when the section is rotated or moved to a supported placement.
- Opt-in Sweep performance scenarios separate first/warmed construction or rejection, display meshing and total time for partial/full inverted paths, a normal bend and a valid overlap-cleanup case. Preserve geometry/reference assertions and unchanged scene state; browser measurements include worker transport. No ordinary regression uses wall-clock thresholds.
- Exercise the validation work limit with a pathological offset spline profile; after failure, verify unchanged history and a successful subsequent modeling command in the same engine.
- New/Join/Cut/Intersect/Auto and explicit targets; edit early/final Sweep, downstream sketches supported by generated faces, source edits, branch/cache transitions, formula dependencies, save/open and public-command CLI replay with repeatable geometry and references.
- Browser/desktop: profile/path/guide/support/axis/frame picking and Shift selection, conditional fields, initial rotation and percentage formulas, changing each mode with live previews, errors/recovery, Apply/Cancel, timeline edit, document switching, and compact window layout. Generate editable demonstration scenes using public commands and runtime save files.
- Select a joined Sweep in the timeline and verify only its surviving faces are highlighted. Clicking outside clears the highlight and leaves the timeline cursor and modeling selection unchanged.

# History

Added provisional tool display and intersection diagnostics.

Implemented across the native kernel, protocol, SDK, timeline/persistence and editor. Guide sweeps include pinned OCCT 8.0.1 fixes for approximation derivatives, contact continuity and residual validation. Sweep preserves automatic profile attachment and exact spline spans, bounds intersection work, and resolves overlapping faces with retained ancestry. Folded circular bends now fail before construction; valid centred large circles retain overlap cleanup, with coincident partition cells merged without repeating face intersections. The original tight polygon and spline still fail cleanup. Native API coverage: 439 tests verified, including one validation-budget timeout that passed on isolated rerun; Sweep: 25 WebAssembly tests passing (native CLI replay excluded). Browser/desktop controls, browser viewport picking and folded-section error recovery pass. Opt-in timing covers native and browser workers. Runtime examples are generated by the [inline Sweep example](../../../../ui/sweep.md#reproducible-examples).
