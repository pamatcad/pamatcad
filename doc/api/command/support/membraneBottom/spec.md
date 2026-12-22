# Name
Membrane Bottom Support

# Short Description
Support an overhang with a continuous sheet that widens at the base.

# Description
Pick at least two points in order along the underside of the overhang. Select the contact faces or paint the mesh triangles. Keep XY as the base plane or choose another plane. Set **Bottom extension** to control how far the foot widens on each side.

# Scope
3D → Support on one solid or mesh.

# Intent
Support an overhang with a removable sheet extending to the base.

# Inputs
Pick at least two distinct ordered points on one solid or mesh. Select contact faces or paint triangles on that body. Picks may reach or cross the base plane. Keep the side containing the picks, or the positive normal side if they straddle it. Bottom paths must project onto the base without folding back or collapsing to a point.

# Parameters
`support.membraneBottom` takes `body`, `points`, `surfaces` ([face or triangle selection](../branchedSlot/spec.md)), optional `basePlane` (XY by default, same references as [slot cutoff](../membraneSlot/spec.md)), `thickness` (2 mm), `bottomExtension` (3 mm per side, zero disables widening), [separation](../membraneSlot/spec.md) and `output` (solid by default or mesh). Lengths accept formulas.

# Preview, results and effects
Interpolate the points in order and fit contacts to selected surfaces. Project the sheet along the base normal and widen the foot at 45 degrees. Trim the complete support to the infinite base plane, including any parts of the foot, branches and connections beyond it. Check source clearance after trimming. The returned guide provides contact positions, outward directions and width axes. Curved contacts are sampled and mesh clearance checks are approximate. Preview leaves the model unchanged. Apply keeps each surviving solid as a separate solid or tessellated mesh.

# Topology and references
Store ordered XYZ picks, body, selected face references or triangle indices, base reference and settings. Repaint after mesh topology changes.

# Errors
InvalidParameter for missing or foreign selections, degenerate paths, invalid dimensions, insufficient clearance, unreachable contacts, intersections with the source or an empty result. Publish no partial result.

# Test cases
Check paired thickness grips, connection width guides and zero bottom extension in the viewport.

Verify straight and curved paths, selected faces and painted triangles, both separations and outputs, formulas, invalid input, unintended intersections, source preservation, base trimming on XY and rotated planes, watertightness, preview, edit, cancel, deterministic replay, CLI reopening and export. Check foot width, 45 degree slope and zero extension.

Verify base cuts through the foot, branches, tabs and connection, multiple surviving bodies, preview, face references, mesh persistence and replay.

# History
Initial implementation.
