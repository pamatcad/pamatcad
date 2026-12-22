# Name
Branched Slot Support

# Short Description
Brace an opening with a sheet that branches out to meet the walls at several heights.

# Description
Pick at least three points around the opening to set the plane of the central sheet. Use **Walls** to select solid faces or **Paint triangles** to mark mesh contacts. Use **Erase triangles** to remove unwanted selections. **Branch spacing** sets the distance between adjacent contacts on each wall.

# Scope
3D → Support. Experimental planar bracing on one solid or mesh.

# Intent
Brace an opening with a continuous membrane and distribute removable attachment sheets over the selected wall height.

# Inputs
Use the [membrane sampling rules](../membraneSlot/spec.md). Supply `surfaces` as `{faces: FaceRef[]}` for a solid or `{triangles: number[]}` for a mesh. Select wall regions crossing the fitted section.

# Parameters
`support.branchedSlot` takes `body`, `points`, `surfaces`, optional `thickness` (1.2 mm for the membrane and each branch), `branchSpacing` (3 mm centre to centre along the plane normal) and the [same separation, output and optional cutoff plane settings](../membraneSlot/spec.md). Branch spacing must exceed thickness.

# Preview, results and effects
Curve sheets from the central membrane into parallel contacts at the fitted plane and at each spacing interval that fits above and below it. Follow the selected walls around corners at each contact height, including when the fitted plane is tilted relative to the walls. Leave unselected spans clear. Preview and Apply leave the source intact. Apply adds a separate BRep solid or its tessellated mesh. Apply the [membrane cutoff rules](../membraneSlot/spec.md) to the complete branched support.

For an open slot, follow a connected chain of selected walls and close it across the mouth when it encloses the sample centroid. Otherwise use the sampled span.

Use the [mesh fallback](../membraneSlot/spec.md) for open section chains. Map only painted wall intervals at each contact height onto the approximate boundary.

# Topology and references
Store the sampled coordinates and bound faces or zero-based source triangle indices. Repaint after changing mesh topology. Store and resolve the optional cutoff reference as for a membrane.

# Errors
Reject invalid or empty selections, unreachable walls and invalid dimensions without committing geometry. Apply the membrane cutoff validation rules.

# Test cases
Check that the branch spacing grip follows the fitted plane normal and the edited value survives reopening.

Exercise broken scan sections, pick order and crossed picks, 5% expansion, warnings, painted contacts, both outputs and replay. Verify intact sections stay exact and selection errors remain blocking.

Verify both outputs, editor defaults, omitted output, output changes, solid volume, smooth faces, STEP round trips, downstream Booleans and mesh agreement.

Check the full central sheet, curved splits, parallel contacts and their thickness at each height. Verify narrow slots, selected flat and curved walls, painting and erasing, foreign and missing references, changed spacing, off-centre and tilted planes and both separations. Check connected, watertight geometry, preview, edit, replay, persistence and export on solid and mesh sources.

With uneven pick heights, check contacts on every selected wall in either selection order. Check that the contacts follow inclined mesh walls at both edges of each tip and omit unselected walls.

Reconstruct the reported 13-edge open slot with a 15 mm extrusion, seven uneven picks and five adjacent walls. Verify that the two walls at the clipped corner share a contact edge at all five heights, including after replay. Disconnected opposing walls retain the sampled span.

Exercise the cutoff cases in the [membrane test cases](../membraneSlot/spec.md). Verify the cutoff trims both central sheet and branches.

# History
Initial experiment. Optional cutoff plane implemented for solid and mesh outputs.
