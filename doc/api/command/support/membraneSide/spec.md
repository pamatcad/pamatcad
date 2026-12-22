# Name
Membrane Side Support

# Short Description
Brace a tall wall with a curved sheet that widens into a foot at the base.

# Description
Pick at least two points on the wall, moving steadily up or down. Select the contact faces or paint the mesh triangles. Keep XY as the base plane or choose another plane. Adjust **Base extension** to set how far the foot projects from the wall.

# Scope
3D → Support on one solid or mesh.

# Intent
Brace a tall wall against bending with a removable buttress.

# Inputs
Pick at least two ordered points on a wall of one solid or mesh. Select contact faces or paint triangles on that body. Picks must rise or fall in height throughout and may reach or cross the base.

# Parameters
`support.membraneSide` uses [bottom parameters](../membraneBottom/spec.md) with `baseExtension` (10 mm outward from the projection of the lowest contact, greater than the connection width), `endWidth` (5 mm across the outer end, at least the sheet thickness) and `flip` (off by default, reverses the projected wall normal) in place of `bottomExtension`.

# Preview, results and effects
Follow the wall and smoothly taper the outer boundary from the widened foot to the upper contact. Flip can correct reversed scan normals. A direction into a solid fails. Use the [bottom base and output rules](../membraneBottom/spec.md).

# Topology and references
Use the [bottom reference rules](../membraneBottom/spec.md).

# Errors
Use the [bottom validation rules](../membraneBottom/spec.md).

# Test cases
Check paired thickness and end width grips and the base extension dimension on the foot.

Verify straight and curved paths, selected faces and painted triangles, both separations and outputs, formulas, invalid input, unintended intersections, source preservation, base trimming on XY and rotated planes, watertightness, preview, edit, cancel, deterministic replay, CLI reopening and export. Check smooth outer taper, base extension, end width and flip.

Verify base cuts through the foot, branches, tabs and connection, multiple surviving bodies, preview, face references, mesh persistence and replay.

# History
Initial implementation.
