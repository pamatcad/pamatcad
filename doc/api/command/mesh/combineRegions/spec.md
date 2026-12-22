# Name

Combine Regions

# Short Description

Join adjacent regions into a single region.

# Description

Select two or more regions connected along mesh edges. Inspect the fit of their combined triangles.

# Scope

Mesh workspace, Regions.

# Intent

Treat neighboring patches of a single surface as one region.

# Inputs

One mesh and two or more edge-connected regions.

# Parameters

`mesh.combineRegions` takes `body` and optional `toleranceMm`. Provide `regions` with the IDs to combine.

# Preview, results and effects

Preview the updated regions on the same mesh. Apply records `meshCombineRegions`. Cancel discards the preview.

# Topology and references

Preserve the mesh geometry and triangle order. Follow the [region selection and replay rules](../regions/spec.md#inputs).

# Errors

InvalidParameter for invalid selections, settings or fits. Preserve the committed mesh on failure.

# Test cases

Combine two parts of one plane. Reject disconnected regions. Verify that a Combine preview cannot be applied as a Refit. Verify ribbon help, panel controls, timeline identity, editing, replay and save/open.

# History

Dedicated command for Combine Regions.
