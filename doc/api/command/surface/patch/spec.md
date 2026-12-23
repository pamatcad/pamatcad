# Name

Patch

# Short Description

Fill a closed boundary or shape a rectangular control grid.

# Description

Choose Boundary and pick connected edges or sketch curves around the opening. Use Grid to set a support plane, dimensions, control counts and degrees. Raise selected points with Edit Control Points.

# Scope

Surface workspace.

# Intent

Fill a closed boundary or shape a rectangular control grid.

# Inputs

Supply one closed chain, or a plane and positive width and height. Grid defaults to four points and degree three in both directions. Explicit weighted grids use positive weights in U-major order.

# Parameters

Supply exactly one of `boundary`, `grid` or `net`. Boundary accepts `continuity` (`g0`, `g1`, `g2`), adjacent `supports` for smooth joins and optional interior `points` in mm. A grid uses `plane`, `width`, `height`, `offset`, `u`, `v`, `degreeU` and `degreeV`. An explicit net uses the same counts and degrees plus `poles`, optional `weights`, `knotsU`, `knotsV`, `periodicU` and `periodicV`. Repeat knots for multiplicity. For periodic directions supply the full periodic knot sequence. The pole at `(i, j)` has index `i * v + j`.

# Preview, results and effects

Preview shows the proposed bodies. Apply records one editable operation. Cancel discards the preview.

# Topology and references

Follow the [surface lifecycle](../../../surface.md). Retain surviving face references across edits.

For G0 without interior points, prefer a planar face, then a ruled surface between opposite curves with straight sides or a four-sided B-spline. Check all four edges before accepting either nonplanar construction. Use constrained fitting for other loops and interior points.

# Errors

Report a failed fit, position, tangency or curvature check separately. Invalid or ambiguous inputs and invalid geometry leave committed bodies and history unchanged.

# Test cases

Check a planar loop, nonplanar loop, 4 × 4 lid, 8 × 6 saddle and weighted quarter cylinder. Reject broken loops, invalid weights and collapsed grids. Run the applicable [connected workflows](../../../surface.md#acceptance).

Unstitch the rounded end of a tapered extrusion. Patch its four edges in different selection orders, stitch to the original volume and rebuild after changing the taper. Check all four curved boundaries of a freeform opening.

# History

Initial Surface command.
