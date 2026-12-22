# Name

Refit Regions

# Short Description

Fit surfaces to the selected regions again without changing their boundaries.

# Description

Select one or more regions. Adjust the fit tolerance if needed and inspect the new results.

# Scope

Mesh workspace, Regions.

# Intent

Recalculate surface types and dimensions after a manual correction.

# Inputs

One mesh with one or more selected regions.

# Parameters

`mesh.refitRegions` takes `body` and optional `toleranceMm`. Provide the region IDs in `regions`.

# Preview, results and effects

Preview the updated regions on the same mesh. Apply records `meshRefitRegions`. Cancel discards the preview.

# Topology and references

Preserve the mesh geometry and triangle order. Follow the [region selection and replay rules](../regions/spec.md#inputs).

# Errors

InvalidParameter for invalid selections, settings or fits. Preserve the committed mesh on failure.

# Test cases

Check planar and rounded fits, unchanged memberships and a prior Combine preview with identical regions. Verify ribbon help, panel controls, timeline identity, editing, replay and save/open.

# History

Dedicated command for Refit Regions.
