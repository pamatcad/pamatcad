# Name

Fit Flat Surface

# Short Description

Project a mesh boundary onto a fitted plane or a plane parallel to a reference.

# Description

Pick points in order. The third closes the loop. Click a segment to insert a point. Drag to move, click to remove or double-click a boundary point to switch between smooth and sharp. Two consecutive sharp points form a straight edge. Optionally pick a plane or planar face to set the orientation.

# Scope

Mesh → Reconstruction. Creates one surface body.

# Intent

Reconstruct a flat face from a sampled outline.

# Inputs

An ordered `boundary` of at least three mesh samples, each with a 3D `position` and optional `sharp` flag. Use `parallelTo` for a construction plane or planar face. The plane passes through the sample centroid before offset.

# Parameters

Signed `offset` shifts the plane along its normal before projecting the loop. The default is zero.

# Preview, results and effects

Preview the translucent surface and edit points through it. Apply adds a timeline feature. Cancel discards the preview.

# Topology and references

Mesh samples are stored as coordinates. The optional reference remains linked. The boundary lies on the resulting plane.

# Errors

Use a simple loop with distinct points. Avoid collinear samples or a projection that collapses the boundary.

# Test cases

- Check closure, insertion, sharp corners, dragging, undo and cancellation.
- Apply, edit and replay the fitted sheet. Stitch it to matching walls.
- Check the fitted plane, parallel reference and both offset signs.

# History

Initial implementation.
