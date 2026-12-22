# Name

Reassign Triangles

# Short Description

Move painted triangles into an existing region.

# Description

Select the destination region first, then paint triangles from other regions.

# Scope

Mesh workspace, Regions.

# Intent

Correct a misplaced boundary without creating another region.

# Inputs

One mesh and one destination region.

# Parameters

`mesh.reassignTriangles` takes `body` and optional `toleranceMm`. Provide `regions` with one destination ID and `triangles` with the indices to move.

# Preview, results and effects

Preview the updated regions on the same mesh. Apply records `meshReassignTriangles`. Cancel discards the preview.

# Topology and references

Preserve the mesh geometry and triangle order. Follow the [region selection and replay rules](../regions/spec.md#inputs).

# Errors

InvalidParameter for invalid selections, settings or fits. Preserve the committed mesh on failure.

# Test cases

Check the destination, emptied source regions, invalid picks and clearing paint. Verify ribbon help, panel controls, timeline identity, editing, replay and save/open.

# History

Dedicated command for Reassign Triangles.
