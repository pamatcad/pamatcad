# Name

Fit Curved Surface

# Short Description

Fit a surface between closed boundaries using mesh picks and crossing guides.

# Description

Pick at least three boundary points. Choose Add line and pick any boundary location or an existing guide point. Continue through existing points. Finish on the boundary or press Enter at a point. Escape cancels the unfinished line.

Choose Add boundary for another closed loop. Pick at least two distinct guide endpoints on each loop. A guide can join different loops or return to the same one. Leave openings free of guides. Select a boundary row to edit its points and edge chains. If a connection is unclear, add a guide or a shared point at the marked location.

In Curve network, choose Use surface edges to pick connected free edges. Finish the chain and continue on the mesh. For a starting chain, click the end to continue from or let the next mesh pick choose the nearer end. The loop closes to the opposite end. Use the chain row to change continuity or remove the chain.

Select a line to add mesh points in any order. Drag a junction to move every connected line. Click a fit point to remove it from the selected line or double-click to switch between smooth and sharp. Drag a boundary endpoint along the loop.

Use Curve network to follow the full guide curves. Start or end a guide on the rim or at a fit point on another guide. Click the same fit point for every guide that meets at a junction. Tangent (G1) gives a smooth join. Choose Position (G0) to allow a crease.

Turn on Preview surface to inspect the sheet and adjust the fit. Orange marks tight bends that pass validation. You can apply the surface with this warning. Red lines mark self-intersections, red dots mark local collapses and red patches mark reversed offsets. Adjust nearby guides or reduce the offset before applying.

# Scope

Mesh → Reconstruction. Creates one surface body.

# Intent

Fit a sheet to an editable network of guide curves across one or more scans.

# Inputs

Supply an ordered closed boundary of at least three distinct points with optional sharp corners. Each entry in `nodes` is a boundary anchor with a zero-based segment and parameter from 0 to 1, or a point with a 3D position and optional sharp flag. Each line in `lines` lists at least two distinct node indices in order. Only endpoints can be boundary anchors. Reuse an index for a shared junction.

In Curve network a boundary point can supply `edgeToNext` with a surface edge `curve`, optional `reversed` and optional `continuity`. Each link replaces one span with a whole open free edge. Its endpoints come from the source sheet. An anchor on that span uses the fraction of length from its start.

Curve network accepts `additionalBoundaries`, an array of loops with the same format as `boundary`. Each anchor's optional `boundaryIndex` is zero for `boundary` (default), then 1, 2 and so on. Segment indices are local to that loop.

# Parameters

Linked spans require zero offset. Choose position (`g0`), tangency (`g1`, default) or curvature (`g2`) per chain independently of Guide join. Smoothing preserves the join.

At a G1 or G2 chain, steer the adjoining free boundary and guide ends into the supporting face's tangent plane. G2 also matches normal curvature. Even a two-point guide can bend. Keep all picks and linked edges fixed. G0 imposes no direction on the joining curves.

At a guide meeting a linked boundary, preserve the selected continuity on both seams. The panels can have different widths across a G1 guide while sharing a tangent plane.

At a singular endpoint, use the limiting tangent plane along the selected edge. G2 also requires convergent curvature. Reject an unstable limit without moving the endpoint or reducing continuity.

`method` is `curveNetwork` for new drafts in the editor. Omitted values retain `pointFitting` for existing commands. Curve network requires distinct rim anchors. Start with a rim-to-rim guide. Additional guides connect loops or divide regions, with ends on a rim or on other guides. Two guides may meet once at a shared point. Smoothing keeps all guides and the rim fixed. Its `continuity` defaults to `g1` and also accepts `g0`. Use G0 if tangents at a junction are incompatible with a smooth join.

`smoothing` ranges from 0 to 100 percent and defaults to 0. Higher values favor less bending between samples. In Point fitting, Preserve all fit points (`preservePoints`) is on by default. Turn it off to allow smoothing to relax ordinary fit points. The perimeter and shared junctions stay fixed during fitting. The mesh supplies positions only.

Signed `offset` defaults to zero. Set `offsetMode` to `normal` (default) to move the sheet along its fitted normals or `radial` to move boundary picks and unique guide picks away from their common centroid before fitting. Negative values reverse the displacement.

Earlier point-only features can be edited with their original boundary, surface points, tangency settings, tolerance and radial offset. New guide features use mesh positions only.

# Preview, results and effects

The translucent preview accepts edits through it. In Curve network, the editor updates changed panels while editing. Apply stays disabled until the current sheet passes full validation. Maximum deviation measures fit point error before normal offset.

When present, `fitDraft.adjustedSpans` gives sampled positions for drawing and picking the adjusted curves. Segment and line indices are zero-based. An omitted line identifies a boundary segment, numbered consecutively across all loops in input order.

With `preview: true`, Curve network accepts `draft: {validate: false}` for display only. Each `fitDraft` lists all current panel IDs and square grids of positions and normals. Supply the previous preview revision as `draft.baseRevision` to omit unchanged grids. Drop absent IDs and replace panels that include geometry. A missing or stale revision returns all grids. Set `draft.validate` to true to sew and check the whole sheet. Only validated previews provide a surface and may be reused on Apply. Ordinary previews retain full validation. Cancel discards the draft. Apply records one editable operation.

Within a draft session, reuse checks only for unchanged sewn faces with equivalent trims, tolerances and shared topology. Check changed faces against every possible contact, including distant folds. Always verify whole-sheet topology, short edges and closure. Fall back to the full check when reuse is uncertain. Native parallel checks follow the core thread limit and report diagnostics in face order.

# Topology and references

Linked edges retain references to their adjoining faces. The new sheet stays separate. Validate its shared boundary against the source at the default Stitch tolerance of 0.000001 mm. Highlight incompatible continuity constraints and block Apply without reducing continuity.

With several loops, the guides must connect them into one sheet and enclose unambiguous regions. Each boundary arc belongs to one region and each guide span to two. Loops must be disjoint. Guides can touch a loop only at their anchors. Loop order and screen projection do not identify openings. Incomplete networks remain editable.

A T-junction can divide one side of a neighboring panel. Three or more guides can meet at one pick. Regions with more or fewer than four sides can contain several joined spline faces in the same sheet.

The sheet follows the adjusted boundary at zero normal offset. Where the fitted sheet has collinear corner tangents, the normal offset starts just inside the rim within 0.000001 mm on the base. Point fitting samples the guide curves between picks and can deviate from these spans. Curve network splits guides at shared points and joins the spline faces along those exact spans before normal offset. An offset must keep the join closed. Saved coordinates, connections and anchors are independent of source meshes.

# Errors

Reject missing or invalid references, degenerate lines, incompatible constraints, self-intersections, local collapses and invalid offsets. Red markers identify unconnected crossings and incompatible G1 tangents. Correct the guides or explicitly choose G0 for a crease. Where a rejected sheet is available, show a click-through approximation for editing. Keep the existing model unchanged on failure.

## Straighten and guide suggestions

In Curve network, `straighten: [line, percent]` projects the interior picks toward the plane through the endpoints and the mean of all interior picks. Line indices start at zero. Use 0 to 100 percent, at least two interior picks and zero radial displacement. Reject an undefined plane. Shared picks travel along the crossing spline without passing adjacent picks. Reject incompatible crossings. The editor saves moved picks and `slideOrigins` entries [line, local pick index, original position] to reconstruct and trim the original crossing curves.

Find guides uses reported intersections or collapses to preview short connecting guides. Accept selected proposals as ordinary lines in one undo step. Validate the complete sheet before Apply.

# Test cases

- Validate a strip network, repeat without changes, move one anchor through several display drafts, validate, undo and offset. Compare geometry and diagnostics with fresh checks. Reject a collapsed edit and recover. Repeat with one thread and the default pool.

- Straighten a bowed guide by half and fully. Check fixed endpoints, a curved crossing before and after sliding, saved source picks, replay, invalid amounts, collinear means and unreachable crossings. Preview, discard and undo changes.
- Find guides across two loops from intersection and collapse markers, preview individually and together, accept, undo, and discard stale proposals on edits. Keep the requested continuity and reject invalid sheets.

- Build a strip between two loops, a tube and a sheet with two openings. Check reversed loops, reordered inputs, same-loop guides, shared crossings, partial guides, linked edges, continuity, free edges, area, Stitch, draft reuse, editing, undo, save and replay. Reject crossed loops and guides through openings. Mark disconnected or ambiguous regions and recover by adding guides.

- Pick three adjacent edges in either direction, extend from either end, remove and undo a chain, change its continuity and edit a saved fit. Check multiple chains, locked markers, guide anchors on split edges, smoothing, draft updates, source references, save, replay and Stitch at 0.000001 mm.
- Check G0 creases, G1 tangent planes, G2 curvature, curved and straight edges, conflicting guides, missing or non-free edges, disconnected links, offsets and incompatible fitting methods.
- Link a rounded rim of an earlier fit in both directions and a curved three-edge chain with one transverse guide. Check G0, G1, G2, fixed endpoints, Stitch and replay. At a singular corner verify nonzero limiting curvature and reject divergent curvature for G2 while allowing a stable G1.
- Fit a tapered strip with three linked edges and an off-center G1 guide in either direction. Switch the chain between G0 and G1. Compare the grids, guide positions and normals. Check for folds at a concave planar return. Verify Stitch and replay with one guide and with four guides on a curved chain with rounded ends.
- Fit a three-edge chain with off-plane boundary picks and four transverse guides. Check both guide joins, G1 and G2 endpoint directions, two-point guides, preserved picks, Stitch and replay. After an incompatible direction, switch the chain to G0 and toggle preview. Verify the error clears and the new geometry validates.

- Fit boundary-to-guide and guide-to-guide lines through intermediate crossings, three guides at one point, and a triangle beside a pentagon. Check seams, G1 and G0, area, offsets, smoothing, reversed guides, retained draft panels, editing, stitching into a solid and repeatable save/replay. Reject loose ends, disconnected networks, missing picks and incompatible tangents.

- Create a guide network with the sole Fit Curved Surface tool. Open and replay earlier numbered guide operations, compare geometry, edit, undo and save under the current name.
- Reopen a point-only operation, edit its picks and tangency settings, check offset, deviation, invalid samples, noisy and wrapped scans, stitching and replay. Reject new point-only operations and incompatible edits.

- Fit a bowed cross-section extending beyond the rim, a flat strip, and an off-center guide with anchors between markers. Check the full seam, G1 normals, G0, sharp picks, reversed order, smooth and sharp rims, both offsets, smoothing, stitching and a single two-face body. Reject invalid guides and incompatible tangents.
- Compare draft and fresh geometry after moving a pick, inserting guides, changing G1, smoothing and offsets, undo, redo, timeline edit and replay. Check retained panel IDs, local intersections, cancellation, stale revisions, document isolation and blocked Apply until validation.
- Benchmark 1, 3 and 6 guides with a moving pick at 80% smoothing. Separate live updates, display and settled validation.
- Fit uneven strips and a curved grid in mixed order and directions. Check face count, free edges, every seam, tangency, overhangs, offsets, editing, stitching and replay.
- Reject unconnected crossings, invalid junction order and incompatible G1 tangents. Check red markers, disabled Apply, recovery and projected overlaps.
- Verify method selection, preview, switching to multiple guides, editing and repeatable save/replay, including commands without a method.
- Place side-to-side lines at markers and between them, including the closing span. Insert picks out of order across a scan gap, change sharpness, drag endpoints and split a boundary span.
- Cross guides through shared picks. Start at a point, finish at the boundary or use Enter at another point. Check selection, dragging, removal, local undo, Escape and document switching.
- Check straight and curved guides, guide influence, smoothing with and without fixed picks, shared junctions, both signed offsets and invalid input.
- Preview a 240° wrap with a smooth rim, six connected guides and a 0.5 mm normal offset. Verify all display edges and the radius at the middle of the sheet.
- Apply a valid hairpin despite a rapid normal change. Check the locations of crossing sheets, a collapsed span and a reversed offset. Correct a guide through the rejected preview and verify that stale highlights clear.
- Preview, cancel, apply, edit, stitch, undo, redo, save and replay. Compare native and web results.

# History

Curve network supports multiple boundaries, linked surface edges, partial guides, multi-way junctions and non-quad regions. Point fitting remains selectable for a single mesh-only boundary.

Replaces the numbered guide tool. Earlier point-only features retain their own editor and solver for replay. New fits require guides.
