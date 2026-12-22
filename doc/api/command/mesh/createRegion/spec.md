# Name

Create Region

# Short Description

Paint triangles to create a region, even on a mesh without regions.

# Description

Select a mesh and paint the triangles that should belong to the new region.

# Scope

Mesh workspace, Regions.

# Intent

Define a region manually when automatic detection misses it.

# Inputs

One mesh with or without existing regions.

# Parameters

`mesh.createRegion` takes `body` and optional `toleranceMm`. Provide a nonempty `triangles` list.

# Preview, results and effects

Preview the updated regions on the same mesh. Apply records `meshCreateRegion`. Cancel discards the preview.

# Topology and references

Preserve the mesh geometry and triangle order. Follow the [region selection and replay rules](../regions/spec.md#inputs).

# Errors

InvalidParameter for invalid selections, settings or fits. Preserve the committed mesh on failure.

# Test cases

Create a region from painted triangles. Check a mesh without regions, existing regions and invalid indices. Verify ribbon help, panel controls, timeline identity, editing, replay and save/open.

# History

Dedicated command for Create Region.
