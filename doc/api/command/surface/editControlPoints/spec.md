# Name

Edit Control Points

# Short Description

Reshape a face by moving or weighting its control points.

# Description

Select a face and use the control net to pick points, rows, columns or a box. Drag a box to replace the selection, hold Shift to add or Alt to subtract. Escape cancels the drag. Move along XYZ or along each local face normal. Soft selection fades the displacement across the grid. Smooth selected points to relax bumps without changing weights. Convert the selected face to NURBS as needed. Retain its trim loops and holes. Lock points that influence a shared boundary and exclude points outside the visible trim. Refine a fully constrained grid where possible to expose editable interior points. Use Unstitch before independently changing an adjoining edge.

# Scope

Surface workspace.

# Intent

Reshape a face by moving or weighting its control points.

# Inputs

Select one face. Indices are zero based. Use finite displacements and positive weights. Refinement must preserve shape.

# Parameters

Read `surface.controlNet` for the input grid, `layout` and locked indices. The optional `inactive` subset identifies points with no influence inside the trim. Pass `face`, `layout` and `changes`. Each change identifies `u` and `v` plus optional signed offsets `x`, `y`, `z` and an absolute `weight`. Use `degreeU` or `degreeV` for degree elevation, or `insertU` or `insertV` for a normalized knot position strictly between 0 and 1. Refinement precedes any changes in the same request.

Each change can instead use a signed `normal` distance, measured along the oriented surface normal at the pole’s Greville parameters before movement. Optional `softSelection` accepts `radius` (1–64 grid steps) and `falloff` (`smooth` or `linear`). At grid distance d the linear influence is 1 − d / (radius + 1), clamped to zero. Smooth uses smoothstep. Follow editable U and V neighbours across periodic seams. Apply the strongest influence once, with explicit moves taking priority. Weights remain local.

Optional `smoothing` uses `strength` (0–100 percent), `passes` (1–64) and `preserveBoundary` (defaults to true). Each pass moves the specified points simultaneously toward their neighbours after displacement. Shared and inactive points stay fixed. The grid reports oriented unit `normals`, or zero at singular points where a normal move is unavailable.

# Preview, results and effects

Preview returns the proposed bodies and their evaluated `controlNet` for the selected face. Apply records one editable operation. Cancel discards the preview.

# Topology and references

Follow the [surface lifecycle](../../../surface.md). Retain surviving face references across edits.

# Errors

Invalid or ambiguous inputs and invalid geometry leave committed bodies and history unchanged.

# Test cases

Lift the four interior points of a uniform bicubic grid by 8 mm. Check center rise 4.5 mm and unchanged rim. Verify 5.76 mm rise with doubled interior weights. Exercise knot insertion, degree elevation, locked edges, incompatible nets and cancellation. Compare preview, applied and reopened geometry for a single point lifted out of plane. Allow in-plane changes that keep a flat face flat. Check a trimmed cylinder, a stitched cylinder and solids drilled through a lid or a curved wall. Verify that holes survive, shared edges stay fixed, and a point with no influence on the remaining face cannot be edited. Check that refinement shows the grid used by the edit, including when reopening a feature that moved a newly inserted point. Verify box replace, add, subtract, Clear, Escape, handle cancellation and changing settings without accumulating moves. Check both falloffs, overlapping selections, curved normals, periodic neighbours, locked and inactive points, smoothing passes, boundary preservation, unchanged weights, invalid settings, timeline edits and replay. Run the applicable [connected workflows](../../../surface.md#acceptance).

# History

Control point edits preserve trimming curves and show the evaluated grid.
