# Name

Split Region

# Short Description

Paint part of a region to separate it into a new region.

# Description

Select a region, paint the triangles to split off and erase any unwanted strokes.

# Scope

Mesh workspace, Regions.

# Intent

Isolate triangles that belong to a different surface.

# Inputs

One mesh, one source region and a nonempty proper subset of its triangles.

# Parameters

`mesh.splitRegion` takes `body` and optional `toleranceMm`. Provide `regions` with one ID and `triangles` with the painted indices.

# Preview, results and effects

Preview the updated regions on the same mesh. Apply records `meshSplitRegion`. Cancel discards the preview.

# Topology and references

Preserve the mesh geometry and triangle order. Follow the [region selection and replay rules](../regions/spec.md#inputs).

# Errors

InvalidParameter for invalid selections, settings or fits. Preserve the committed mesh on failure.

# Test cases

Check partial and full-region selections, painting, erasing, clearing paint and refitting both regions. Verify ribbon help, panel controls, timeline identity, editing, replay and save/open.

# History

Dedicated command for Split Region.
