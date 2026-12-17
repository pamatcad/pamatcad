# Name

Parallel Planes

# Short Description

Fit parallel construction planes to groups of points on one or more meshes. Every point has equal weight.

# Description

Pick three points spread across a flat surface. Choose Add new plane and pick at least one point on the next surface. Select a row to edit its points. Other markers dim. Each pick refines the shared angle while each plane stays centered on its own points. Apply creates planes you can sketch on, independent of the meshes.

# Scope
Mesh → Reconstruction. Create construction geometry in the document or active part.

# Intent
Recover parallel surfaces at different heights from scanned or triangulated geometry.

# Inputs
Pick anywhere on visible mesh triangles. Save only XYZ coordinates in millimetres in the active modeling frame.

# Parameters
`mesh.parallelPlanes` accepts `sceneId` and an ordered `planes` array. Each group has a distinct positive integer `key` and a nonempty `points` array. At least one group needs three points. Preview can show one group. Apply requires at least two.

# Preview, results and effects
Start with Plane 1. Add new plane selects the new row. Click a marker to remove it, use Undo for the last point or Remove all points to clear the active row. Use × to delete a row. Empty rows prevent Apply. Cancel discards all changes.

Translucent previews allow picking through them. Refit after every change, minimizing the sum of squared perpendicular distances to the assigned planes. Center each group separately and use the smallest eigenvector of the combined scatter matrix as the common normal. A single sample fixes a plane's offset without influencing the angle.

# Topology and references
One editable timeline feature produces a resizable construction plane per group. Keep each key across edits to preserve sketch and part references. The source meshes can move or be deleted independently.

# Errors
InvalidParameter for missing groups or samples, invalid keys, nonfinite coordinates or an ambiguous joint normal.

# Test cases
- Check 3 + 1 picks, offsets, unequal sample counts, noisy surfaces, exact shared normals, repeatability, invalid keys, empty groups, insufficient and collinear samples.
- Check the ribbon description and illustration, framed buttons, multi-mesh picking, row selection and removal, inactive markers, undo, clear, cancel and editing.
- Check preview isolation, history, source deletion, stable remaining references, dependencies, sketch extrusion, part transfer and placement, replay, display bounds and save/load.

# History
Initial joint plane reconstruction.
