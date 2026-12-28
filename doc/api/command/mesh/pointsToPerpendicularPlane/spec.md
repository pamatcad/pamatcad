# Name

Points to Perpendicular Plane

# Short Description

Fit a plane perpendicular to one or two reference planes using mesh points.

# Description

Select a reference plane and pick at least two points to set the angle and position. With two mutually perpendicular references, one point sets the offset.

# Scope

Mesh → Reconstruction.

# Intent

Recover a plane square to one or two known surfaces.

# Inputs

One reference and two or more samples with a unique projected direction, or two mutually perpendicular references and one or more samples.

# Parameters

`mesh.pointsToPerpendicularPlane` takes `sceneId`, `references` and `points` in millimetres.

# Preview, results and effects

Fit a line to the projected samples for one reference. For two, cross their normals. Center the preview and resulting plane on the sample centroid.

# Topology and references

Track reference planes and keep samples independent of mesh changes.

# Errors

`NotFound` for missing or foreign planes. `InvalidParameter` for ambiguous samples, invalid counts or two references whose normals have an absolute dot product above 1e-8.

# Test cases

Check one and two references, noisy offsets, repeated samples, oblique and parallel pairs, dependency edges, preview, timeline editing, replay and ribbon help.

# History

Initial implementation.
