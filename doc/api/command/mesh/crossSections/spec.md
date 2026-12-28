# Name
Cross Sections

# Short Description
Intersect a mesh with one or more planes and keep the contours in Construction.

# Description
Select a mesh and a construction plane or planar face. Set an offset for one section, repeat parallel planes at a signed spacing, or rotate the starting plane around a picked line or construction axis. Start a sketch on a saved section to use [Fit Geometry](../../sketch/fitGeometry/spec.md).

# Scope
Mesh → Reconstruction. One editable timeline feature.

# Intent
Keep measured cross-sections as reusable sketch references.

# Inputs
One mesh body and a plane or planar face in the scene. Radial requires either two distinct points on the starting plane (`axisPoints`, two local UV pairs in mm) or a construction axis lying in that plane (`axis`).

# Parameters
Use single, parallel or radial mode. Offset defaults to zero. Parallel and radial require 2–256 sections including the first. Parallel requires nonzero spacing. Radial uses a nonzero angular step with total span below 180 degrees. Radial startAngle rotates the entire fan from the support orientation and defaults to zero. Parallel symmetric centers the stack on offset and defaults to false. Lengths and angles accept formulas.

# Preview, results and effects
New editor sections default to XY through the mesh bounds center. Interactive radial axes start centered with draggable endpoints. Distribute across mesh places cuts at equal interval midpoints. Drag the normal arrow to set offset, the second parallel arrow to set spacing, or the two arcs to rotate the fan and change the angle step. Escape restores the expression at drag start. Select an origin or construction axis in the viewport or tree, or choose Define by two points. For two points, click twice on the starting plane, including outside the mesh. Preview the direction on pointer motion and drag either endpoint to edit it. Offset moves the plane and both points together. For a construction axis, align the offset to the axis and reject incompatible directions.

Preview outlines without changing the mesh. Preview returns all frames, omitting contours on missed cuts. Highlight misses in red and keep draggable guides available. Disable Apply until all cuts succeed. Apply creates individually visible construction planes with ordered contours in local coordinates. A repeated endpoint closes a contour. Open paths stay open.

# Topology and references
Each plane retains its feature and ordinal identity on edits. Rebuild from upstream inputs. A coplanar patch contributes its boundary once.

# Errors
Reject missing references. Invalid mode parameters or committing any plane without a usable intersection return `InvalidParameter`. Failed edits publish nothing.

# Test cases
- Check single, parallel and radial sections, transformed meshes, coplanar triangles, open and disjoint contours, holes and empty cuts. Check preview, undo, edits, invalid settings, parameter changes, part ownership, save, CLI replay and repeatability.
- Test partial preview and rejected commits, symmetric even and odd stacks, start angle formulas, default centering, distribution and interactive axes on displaced meshes.
- Verify viewport dragging in all modes, recovery from empty cuts, Escape, timeline editing, visibility and sketching. Pick a displaced axis on YZ at 10 mm, adjust both endpoints and offset, and reopen. Check changing and clearing origin and construction axes, coincident points, exclusive axis inputs and construction axis compatibility.

# History
Initial persistent sections.
