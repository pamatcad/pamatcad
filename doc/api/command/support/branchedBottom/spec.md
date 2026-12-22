# Name
Branched Bottom Support

# Short Description
Spread the load under an overhang with branches that share a single base.

# Description
Pick at least two points in order along the underside of the overhang. Select the contact faces or paint the mesh triangles. Keep XY as the base plane or choose another plane. Under **Branch direction**, choose **Perpendicular** to spread contacts across the path or **Parallel** to space them along it.

# Scope
3D → Support on one solid or mesh.

# Intent
Support an overhang with a removable sheet extending to the base.

# Inputs
Use the [membrane selections](../membraneBottom/spec.md).

# Parameters
`support.branchedBottom` uses [membrane parameters](../membraneBottom/spec.md) with 1.2 mm default thickness and optional `branchDirection` (perpendicular by default or parallel), `branchCount` (3, integer from 2 to 32) and `branchSpacing` (3 mm between centres, greater than thickness).

# Preview, results and effects
Use the [membrane profile](../membraneBottom/spec.md). Split the sheet into smooth branches across the local contact path for perpendicular mode. Parallel mode repeats groups of fingers along the path. Fit only to selected surfaces. Each parallel group must fit in full. For parallel tabs, width may equal branch spacing, in which case adjacent tips touch within each group. Branch spacing sets the pitch within a group and tab spacing sets the distance between the last tab centre and the first centre of the next group.

# Topology and references
Use the [bottom reference rules](../membraneBottom/spec.md).

# Errors
Use the [bottom validation rules](../membraneBottom/spec.md).

# Test cases
Check paired thickness grips and branch spacing across and along the contact path, including a trimmed preview.

Verify straight and curved paths, selected faces and painted triangles, both separations and outputs, formulas, invalid input, unintended intersections, source preservation, base trimming on XY and rotated planes, watertightness, preview, edit, cancel, deterministic replay, CLI reopening and export. Check foot width, 45 degree slope and zero extension. Verify both branch directions, count, spacing and repeated parallel groups.

Verify base cuts through the foot, branches, tabs and connection, multiple surviving bodies, preview, face references, mesh persistence and replay.

Exercise parallel groups on a three-pick sloped underside, bends within the finger roots and tips, and touching tab widths.

# History
Initial implementation.
