# Name

Assign Surface

# Short Description

Fit a plane, cylinder or cone to a region, or mark it as unrecognized.

# Description

Select one region and choose its surface type. Check the fit error before applying.

# Scope

Mesh workspace, Regions.

# Intent

Specify the expected surface when automatic recognition is ambiguous.

# Inputs

One mesh and one region.

# Parameters

`mesh.assignSurface` takes `body` and optional `toleranceMm`. Provide `regions` with one ID and `surface` set to `plane`, `cylinder`, `cone` or `unknown`.

# Preview, results and effects

Preview the updated regions on the same mesh. Apply records `meshAssignSurface`. Cancel discards the preview.

# Topology and references

Preserve the mesh geometry and triangle order. Follow the [region selection and replay rules](../regions/spec.md#inputs).

# Errors

InvalidParameter for invalid selections, settings or fits. Preserve the committed mesh on failure.

# Test cases

Clear and restore a planar fit. Reject an impossible cone. Check spacing around the surface selector and Fit settings. Verify ribbon help, panel controls, timeline identity, editing, replay and save/open.

# History

Dedicated command for Assign Surface.
