# Name

Points to Plane

# Short Description

Fit an independent construction plane through points picked on one or more meshes.

# Description

Click anywhere on a mesh triangle to add a point. Pick three points that form a triangle, then add more to refine the fit. Click a marker to remove it or use Undo to remove the last point. Apply creates a plane you can sketch on. Moving or removing the meshes leaves the plane in place.

# Scope
Mesh → Reconstruction. The result is construction geometry in the active part or document.

# Intent
Recover a flat reference from sampled surfaces, including noisy scans.

# Inputs
Pick visible mesh surfaces without vertex snapping. Store only coordinates in the active modeling frame. Mesh identity, triangle indices and mesh placement are not inputs.

# Parameters
`mesh.pointsToPlane` takes `sceneId` and an ordered `points` array of at least three finite XYZ positions in millimetres. Each sample has equal weight.

# Preview, results and effects
Show a point count and Remove all points. Undo removes the most recently added remaining point. Markers take priority over triangle hits. The translucent preview ignores clicks. Refit after each change and hide the plane and disable Apply until the fit is unique.

The plane passes through the centroid and minimizes squared perpendicular distances. Apply creates one editable Points to Plane feature. Cancel discards the draft. Editing restores the saved samples.

# Topology and references
One resizable construction plane with a stable reference for sketches, modeling and part transfer. Samples create no mesh dependencies or separate construction objects.

# Errors
InvalidParameter for insufficient, nonfinite, collinear or otherwise ambiguous samples.

# Test cases
- Check exact tilted and vertical planes, noisy samples, deterministic frames, insufficient, repeated, collinear and ambiguous inputs, and preview isolation.
- Verify the Mesh ribbon description and illustration. Pick triangle interiors across meshes, add through the preview, remove individual markers, undo, clear, cancel, apply and edit.
- Check independent planes after changing or removing source meshes, history, sketch support, part transfer, replay and save/load with fitted display bounds.

# History
Initial reconstruction tool.
