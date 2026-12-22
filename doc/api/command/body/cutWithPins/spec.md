# Name
Cut with Pins

# Short Description
Split a solid or mesh and add a matching pin and socket to align the pieces during reassembly.

# Description
In 3D → Edit, pick at least three points around the cut on one body, in any order. Add points to refine the cut line. Choose a round, triangular or square pin. Clear a dimension to restore automatic sizing. Use **Reverse pin orientation** to put the pin on the other piece.

# Scope
One solid or closed, connected mesh in the active scope.

# Intent
Cut locally and create matching alignment geometry for reassembly.

# Inputs
`body.cutWithPins` takes a body and at least three distinct surface points in active coordinates (mm). Sort around the mean of the picks in the least-squares plane. Between adjacent picks, estimate the shortest surface path on connected facets and refine the crossings on the shared edges. A solid uses a tessellated guide and a wire trimmed to its exact faces. The seam must stay within **5% of the greatest pairwise pick distance** of the surface path. This limit applies to the change on the original exterior, excluding internal caps, the connector and separation movement. The seam must close and separate material without cutting a neighbouring fold.

# Parameters
- `surface` defaults to `exact`, a triangle fan from the pick mean to the traced outline. `smoothed` interpolates a smooth surface through the samples and centre.
- `pinStyle` is `round` (default), `triangle` or `square`. Place the shared axis at the area centroid of the completed seam projected onto the fitted plane. Intersect the axis with the cut surface. If a concavity excludes the centre, search nearby for the closest position with room for the socket.
- `baseSize` is the base width, defaulting to half the greatest pairwise pick distance. Use the diameter for a circle, the circumscribed circle diameter for an equilateral triangle and the side length for a square.
- `depth` defaults to one third of the greatest pairwise pick distance, shortened to keep the socket inside the body. An explicit depth must fit.
- `taper` is the angle from the fitted normal, default 10°. Zero gives straight walls. The tip must have positive dimensions.
- `offset` adds clearance at each side and at the tip, defaulting to one tenth of the base size.
- `reverse` defaults to false. The smaller piece carries the pin by default.

Lengths and angles accept formulas. Base width and depth must be positive, clearance and taper nonnegative.

# Preview, results and effects
Preview and Apply use the same geometry. Retain the piece with the greatest bounding-box diagonal and move smaller pieces away along the fitted normal by twice the resolved depth. Solids use a bounded CAD split. Meshes retain untouched triangles and fill both sides of the seam. Mesh previews reuse the split when only pin dimensions or orientation change.

If a mesh seam leaves a connection or folds across itself, try a minimum cut through adjacent triangles within the same 5% corridor. Prefer the picked vertices. Accept only one simple separating loop within reach of every pick.

Try the original centre first. If the mesh centre is outside, the seat lacks material or the fill fails, search along the normal into the larger piece for up to one pick span. Keep the rim and pin orientation fixed, stay in the first material interval and validate the socket and fill. Preserve explicit dimensions.

A successful preview includes the ordered, implicitly closed loop in `pinSeam`. Draw the seam in green. If a failure includes a `highlight` polyline, draw it in red.

`pinGuide` gives the pin base centre after separation, the unit direction toward the tip and a radial unit vector perpendicular to a pin wall in the base plane. The editor uses it for the active dimension. Clearing an inline formula restores automatic sizing.

For mesh previews, `pinMesh` lists the retained and new pieces in that order. Each entry gives half-open pairs of original triangle indices in `runs`, their translation in `shift`, and the added triangle corners as Base64 little-endian float32 XYZ triples in final positions. Full proxies remain available.

# Topology and references
Retain the largest piece's body ID. Track inherited faces and cut and connector faces on solids. Recompute omitted dimensions on edit and replay.

# Errors
Reject ambiguous samples, incomplete separation, invalid dimensions, invalid mesh shells or insufficient material without partial results.

# Test cases
- Check guide placement on solid and mesh previews, including reversed pins, cached edits and recessed seats. Verify paired width grips, depth, clearance, taper, zero values, formula recovery, automatic sizing and cleanup on repick or close.
- Pick shuffled corners on a box. Verify preview isolation, retained ID, exact volumes, automatic dimensions, separation, edit, reversed orientation, cylindrical pins, formula overrides, undo and replay.
- Cut a rectangular post with picks midway along the walls and with eight uneven wall picks away from corners. Verify both surface modes on solids and meshes, unchanged automatic sizing and replay. Cut a round body from sparse picks. Keep the opposite arm of a U intact for solid and mesh sources.
- Exercise nonplanar picks in both modes, tilted cuts, thin material, explicit breakthrough, oversized pins, missed and partial cuts, wrong bodies and degenerate points. Check distant material is unchanged.
- Verify mesh outputs are closed with matching pins, correct bounds and deterministic cached and uncached reopening. Test placed meshes and nonplanar cuts in both modes. Reject an open shell.
- Check a closed sleeve around an arm, irregular and tilted picks, and a nearby surface beyond the hard limit. Exercise the 5% bound on both sides of the threshold. Compare the preview seam with known shortest paths over box corners. Confirm that a failed span reports its position and creates no timeline entry.
- Detour around a narrow bridge within the corridor and reject a distant connection. Check the returned seam, closed parts and replay.
- Deepen a recessed mesh cut toward the larger piece only. Check both axis directions, the span limit, unchanged rim, orientation, automatic sizing, cached edits and replay.
- Verify triangular and square pins and sockets on meshes and solids, side clearance, taper, corner fit, height overrides, reversal, preview, timeline editing and replay. Check the mesh rim at grazing angles against the exported cut.
- Check the pin centre on unevenly sampled outlines in both surface modes and on an L where the area centroid lies outside the cut. Verify automatic depth stays independent of width and old rectangular cuts replay unchanged.
- In the editor verify the seam overlay, point locking, removal, automatic sizing, orientation, preview, Apply, cancel and timeline editing.
- In the opt-in performance suite, measure the first preview, changed dimensions, proxy retrieval and Apply on a 1.2 million triangle closed mesh. Check for preserved detail and compare with a fresh evaluation.

# History
Existing rectangular pins retain their original dimensions and placement on replay. Editing and applying converts them to square pins.
Trace surface paths before fitting the cut and enforce a hard 5% limit on exterior seam deviation.
