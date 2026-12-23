# Name

Cut Surface by Plane

# Short Description

Split a sheet with a plane and keep both sides.

# Description

Select a surface and a construction plane or planar face. Move the plane to change the split.

# Scope

Surface workspace.

# Intent

Split a sheet with a plane and keep both sides.

# Inputs

One surface and a cutting plane intersecting its interior.

# Parameters

Pass `body` and `plane`. A plane reference or planar face is accepted. Keep both sides. The original body reference follows the first side and the additional sheets receive new references.

# Preview, results and effects

Preview shows the proposed bodies. Apply records one editable operation. Cancel discards the preview.

# Topology and references

Follow the [surface lifecycle](../../../surface.md). Retain surviving face references across edits.

# Errors

Invalid or ambiguous inputs and invalid geometry leave committed bodies and history unchanged.

# Test cases

Cut the extended trimmed sheet at X = 60 and 70 mm. Verify both pieces, hole ownership, area conservation and restitching. Reject tangent and missed cuts. Run the applicable [connected workflows](../../../surface.md#acceptance).

# History

Initial Surface command.
