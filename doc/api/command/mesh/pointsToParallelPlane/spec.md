# Name

Points to Parallel Plane

# Short Description

Fit a plane parallel to a reference plane using one or more mesh points.

# Description

Select a reference plane and pick points on the mesh. The reference sets the angle. The average signed distance sets the offset. Click a marker to remove it.

# Scope

Mesh → Reconstruction.

# Intent

Recover a parallel surface even when only a small patch is accessible.

# Inputs

One construction or origin plane and finite sample coordinates in the active modeling frame.

# Parameters

`mesh.pointsToParallelPlane` takes `sceneId`, `reference` and `points` in millimetres.

# Preview, results and effects

Preview after the first pick. Apply creates one resizable construction plane centered on the sample centroid with the reference axes.

# Topology and references

Track the reference plane through timeline edits. Store sampled coordinates independently of the meshes.

# Errors

`NotFound` for missing or foreign planes. `InvalidParameter` for empty or nonfinite samples.

# Test cases

Verify single and noisy samples, orientation after reference edits, cancellation, preview, removal of samples, undo, editing, save/open, and the ribbon artwork.

# History

Initial implementation.
