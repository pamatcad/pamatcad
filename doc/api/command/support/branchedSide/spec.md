# Name
Branched Side Support

# Short Description
Brace a wall with several removable branches on one foot.

# Description
Pick points in order up or down the wall. Select contact faces or paint triangles. Choose a base plane or keep XY. Spread branches across or along the path.

# Scope
3D → Support on one solid or mesh.

# Intent
Brace a tall wall against bending with a removable buttress.

# Inputs
Use the [membrane selections](../membraneSide/spec.md).

# Parameters
`support.branchedSide` uses [membrane parameters](../membraneSide/spec.md) with 1.2 mm default thickness and the [bottom branch settings](../branchedBottom/spec.md).

# Preview, results and effects
Use the [membrane profile](../membraneSide/spec.md). Split the sheet into smooth branches across the local contact path for perpendicular mode. Parallel mode repeats groups of fingers along the path. Fit only to selected surfaces.

# Topology and references
Use the [bottom reference rules](../membraneBottom/spec.md).

# Errors
Use the [bottom validation rules](../membraneBottom/spec.md).

# Test cases
Verify straight and curved paths, selected faces and painted triangles, both separations and outputs, formulas, invalid input, unintended intersections, source preservation, base trimming on XY and rotated planes, watertightness, preview, edit, cancel, deterministic replay, CLI reopening and export. Check smooth outer taper, base extension, end width and flip. Verify both branch directions, count, spacing and repeated parallel groups.

Verify base cuts through the foot, branches, tabs and connection, multiple surviving bodies, preview, face references, mesh persistence and replay.

# History
Initial implementation.
