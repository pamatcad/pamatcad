# Name

Extend

# Short Description

Continue a sheet along free edges or a whole boundary loop.

# Description

Pick connected free edges or select Entire loop and pick one edge. Drag the distance handle, enter a length or use To Object to follow a target contour. Natural continues the surface. Straight moves the edge in one direction. Tangent follows the local slope along the edge.

# Scope

Surface workspace.

# Intent

Continue a sheet along free edges or a whole boundary loop.

# Inputs

Select a connected chain of free edges on one surface, in any order. Entire loop follows the outer rim or hole containing the picked edge. Shared edges and periodic seams are internal.

# Parameters

Pass one `edge` or an array of `edges` as construction curves of type `edge`. Set `entireLoop: true` with a single seed. Choose one extent.

- Distance takes a positive `distance` formula shared by all selected edges.
- To Object takes a `target` with one `plane`, bounded `face` or `body` reference. Follow the first continuous intersection spanning the extension. The target surface or solid stays unchanged.

Choose a `mode`.

- `natural` (default) continues the underlying surface from a parameter boundary or a straight or circular planar edge.
- `straight` translates the entire edge along the outward tangent at its middle. A closed circular rim uses its axis. Optionally set `direction` to a global or construction axis, straight sketch line or straight body edge. The direction is oriented outward when possible. Clear the pick to restore automatic direction.
- `tangent` extends by the specified length at each point, perpendicular to the edge in the adjoining face’s tangent plane.

# Preview, results and effects

Preview returns the proposed bodies and resolved source edge IDs in `extendEdges`. Distance also returns one `extendHandle` on the first selected edge’s extension. Join adjacent extensions before sewing, mitering planar corners. Apply records one editable operation. Cancel discards the preview.

# Topology and references

Follow the [surface lifecycle](../../../surface.md). Retain surviving face references across edits.

# Errors

Reject disconnected or branching picks, incomplete target intersections, open or overlapping corners, unsupported continuations, a direction outside Straight, collapsed extensions and invalid geometry. Identify a missed edge in `extendEdges`. Leave bodies and history unchanged on failure.

# Test cases

Extend adjacent and reordered edges and a full outer rim on a perforated sheet. Grow a rectangular control grid and extend an inner circle to a cylindrical wall. Check miter area, hole preservation, inner loops, all modes and a shared handle. Reject disconnected, repeated, mixed-body and shared edges and collapsing miters. Check a multi-face rim against an offset plane, a tilted face, a curved surface and a solid with near and far intersections. Reject missed and partial targets and conflicting extents. Verify preview, target preservation, editing, upstream changes, replay, serial equivalence and legacy single-edge files. Check the loop toggle, target pickers and hidden distance handle in the editor.

Extend the right edge of a 100 × 60 mm sheet by 20 mm. Check area, hole preservation and edge selection after upstream edits. Reject shared edges. Compare all modes on a flat sheet and a cylinder. On a cylinder’s longitudinal edge, check Natural follows the arc while Tangent adds a flat strip. On revolved and extruded cones, check the constant radius of Straight and continued flare of Tangent, including after reversing normals. Reject a direction in the rim plane and extensions through the apex. Check a freeform boundary for tangent alignment and constant length. Exercise direction picks, clearing, degenerate directions, distance formulas, dragging, Escape, timeline edits, save and replay. Run the applicable [connected workflows](../../../surface.md#acceptance).

# History

Added connected chains, entire boundary loops and To Object.

Added the distance handle and Straight and Tangent modes. Earlier operations replay as Natural.
