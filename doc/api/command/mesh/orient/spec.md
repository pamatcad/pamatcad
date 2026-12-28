# Name

Orient

# Short Description

Orient a mesh using three perpendicular planes.

# Description

Select a mesh, then assign its XY, XZ and YZ planes. The mesh rotates around their intersection. Flip X or Z to change direction. Y follows to keep the result right-handed. Optionally move the intersection to the origin or create transformed copies of the three planes and hide the originals.

# Scope

Mesh → Edit.

# Intent

Align measured references to world axes.

# Inputs

One mesh and three mutually perpendicular construction planes.

# Parameters

`mesh.orient` takes `body` and three plane references `xy`, `xz` and `yz`. All options default to false. The YZ and XY normals define X and Z. Y follows from Z cross X. `flipX` and `flipZ` reverse their axis and Y. `moveToOrigin` moves the common point to the origin. `copyConstruction` creates three transformed planes and hides their sources in the editor.

# Preview, results and effects

Preview the rigid placement and optional copies. Existing geometry stays in place.

# Topology and references

Plane references remain live. Copies use stable identifiers owned by Orient.

# Errors

`InvalidParameter` for a non-mesh input or a pair of plane normals whose absolute dot product exceeds 1e-8. Missing planes return `NotFound`.

# Test cases

Verify the rotation, pivot, translation, invalid references, plane copies, source visibility, undo, redo, editing, replay, save/open and ribbon help.

# History

Initial implementation.
