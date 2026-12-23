# Name

Extend

# Short Description

Continue a sheet past a free edge.

# Description

Pick a free edge and drag the distance handle or enter a length. Natural continues the surface. Straight moves the edge in one direction. Tangent follows the local slope along the edge.

# Scope

Surface workspace.

# Intent

Continue a sheet past a free edge.

# Inputs

Select one free edge of a surface. Shared edges and periodic seams are internal.

# Parameters

Pass `edge` as a construction curve of type `edge` and a positive `distance`. Choose a `mode`.

- `natural` (default) continues the underlying surface from a parameter boundary or a straight planar edge.
- `straight` translates the entire edge along the outward tangent at its middle. A closed circular rim uses its axis. Optionally set `direction` to a global or construction axis, straight sketch line or straight body edge. The direction is oriented outward when possible. Clear the pick to restore automatic direction.
- `tangent` extends by the specified length at each point, perpendicular to the edge in the adjoining face’s tangent plane.

# Preview, results and effects

Preview returns the proposed bodies and `extendHandle` with its origin on the new boundary and direction of travel. Apply records one editable operation. Cancel discards the preview.

# Topology and references

Follow the [surface lifecycle](../../../surface.md). Retain surviving face references across edits.

# Errors

Reject unsupported continuations, a direction outside Straight, collapsed extensions and invalid geometry. Leave bodies and history unchanged on failure.

# Test cases

Extend the right edge of a 100 × 60 mm sheet by 20 mm. Check area, hole preservation and edge selection after upstream edits. Reject shared edges. Compare all modes on a flat sheet and a cylinder. On a cylinder’s longitudinal edge, check Natural follows the arc while Tangent adds a flat strip. On revolved and extruded cones, check the constant radius of Straight and continued flare of Tangent, including after reversing normals. Reject a direction in the rim plane and extensions through the apex. Check a freeform boundary for tangent alignment and constant length. Exercise direction picks, clearing, degenerate directions, distance formulas, dragging, Escape, timeline edits, save and replay. Run the applicable [connected workflows](../../../surface.md#acceptance).

# History

Added the distance handle and Straight and Tangent modes. Earlier operations replay as Natural.
