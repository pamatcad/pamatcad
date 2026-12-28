# Name

Patch

# Short Description

Fill a closed boundary or shape a rectangular control grid.

# Description

Choose Boundary and pick a closed loop. Select a reported gap to highlight its edges and inspect the distance. Set each edge to G0 for position, G1 for tangency or G2 for curvature. Add points or guide curves for the patch to pass through. Use Grid to set a support plane, dimensions, control counts and degrees. Raise selected points with Edit Control Points.

# Scope

Surface workspace.

# Intent

Fill a closed boundary or shape a rectangular control grid.

# Inputs

Supply one closed chain, or a plane and positive width and height. Grid defaults to four points and degree three in both directions. Explicit weighted grids use positive weights in U-major order.

# Parameters

Supply exactly one of `boundary`, `grid` or `net`. Boundary accepts one `conditions` entry per input curve in selection order. Each entry has `continuity` (`g0`, `g1` or `g2`) and optional adjacent `support`. G1 and G2 require a body edge. Use its only adjacent face automatically or specify one for a shared edge. Legacy `continuity` and `supports` remain available when `conditions` is absent.

Optional `interiorPoints` reference sketch points, construction points or vertices. `points` accepts XYZ triples in mm. Each `guides` entry is a connected chain of sketch curves or body edges. Points lie inside the patch. Guides may meet the rim and must stay on the trimmed face. They constrain position without splitting the patch.

A grid uses `plane`, `width`, `height`, `offset`, `u`, `v`, `degreeU` and `degreeV`. An explicit net uses the same counts and degrees plus `poles`, optional `weights`, `knotsU`, `knotsV`, `periodicU` and `periodicV`. Repeat knots for multiplicity. For periodic directions supply the full periodic knot sequence. The pole at `(i, j)` has index `i * v + j`.

# Preview, results and effects

Preview shows the proposed bodies. Apply records one editable operation. Cancel discards the preview.

# Topology and references

Follow the [surface lifecycle](../../../surface.md). Retain surviving face references across edits.

For G0 without interior constraints, prefer a planar face, then a ruled surface between opposite curves with straight sides or a four-sided B-spline. Check all four edges before accepting either nonplanar construction. Use constrained fitting for other loops and interior constraints. Check interior points and sample each guide span on the finished face within 0.000001 mm. Check fitted G1 joins within 0.0001 radians and fitted G2 normal curvatures within 0.0001 per mm.

If a G0 fit without interior constraints fails on more than four edges, try a single panel with four composite sides for polynomial curves up to degree three. Preserve the individual boundary segments and check each against the panel within 0.000001 mm.

# Errors

Report a failed fit, position, tangency or curvature check separately. Boundary errors can include `patchIssues` with zero-based edge indices in input order. For an open chain, measure the 3D distance between its ends. For several chains, show possible joins as candidates. Report branches, open ends at branches, separate loops, support errors and continuity errors separately. Distances use mm in the API and document units in the editor. The path tolerance remains 0.0000001 mm. No gap is healed automatically. Invalid or ambiguous inputs and invalid geometry leave committed bodies and history unchanged.

# Test cases

Check a planar loop, nonplanar loop, 4 × 4 lid, 8 × 6 saddle and weighted quarter cylinder. Reject broken loops, invalid weights and collapsed grids. Run the applicable [connected workflows](../../../surface.md#acceptance).

Unstitch the rounded end of a tapered extrusion. Patch its four edges in different selection orders, stitch to the original volume and rebuild after changing the taper. Check all four curved boundaries of a freeform opening.

Fill a nonplanar opening in a stitched ring of G0 sheets. Verify a single face, stitch every inner edge and replay with only the outer rim free.

- Check endpoint distances for one gap, several possible gaps, tiny gaps and reordered picks. Identify branches and separate loops. Select a mismatch, close the boundary and verify that the marks clear before Apply and after Cancel.
- Mix G0, G1 and G2 around a trimmed opening. Reorder and reverse the loop, check support selection, stitch and replay. Reject ambiguous, unrelated and missing supports.
- Raise a planar loop with a sketch point, construction point, vertex or curved guide. Cross a reversed two-segment guide with a second guide at the same height. Check the finished face, edits and replay. Reject exterior points, disconnected guides and conflicting heights without changing history.
- Check individual and bulk edge settings, guide and point selection, Apply, Cancel and timeline editing in the editor.

# History

Added boundary diagnostics and gap measurements before Apply.

Added per-edge continuity and referenced interior constraints to Boundary Patch.
