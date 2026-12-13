# Name

Intersect Sketch

# Short Description

Combine two planar views into a linked 3D sketch.

# Description

In Sketch → Tools choose Intersect Sketch. Pick two completed sketches or select connected curves in each. Preview the intersection, then Apply. Edit either source to update the result.

# Scope

A read-only spatial sketch with one open or closed path.

# Intent

Recover a spatial path from two planar projections for use in Sweep.

# Inputs

Select distinct completed sketches from the same scene on nonparallel planes. Each input must form one connected, unbranched path of lines, arcs, circles, ellipses or splines. Whole sketches exclude construction geometry. An explicit curve list must be nonempty and contain distinct curves belonging to its sketch.

# Parameters

`sketch.intersect` takes `first` and `second`, each with a `sketch` reference and optional `curves`. Standard `preview` and `editFeature` options apply. The editor defaults to hiding both sources after creation.

# Preview, results and effects

Intersect surfaces projected along each plane normal over the common range. Preview changes no geometry. Apply adds one Intersect Sketch feature, leaving both inputs intact. Cancel preserves visibility. Source edits rebuild the path and its dependents.

# Topology and references

Use the feature ID as the sketch ID with `sketch.getProxy`. Its spatial curves have world coordinates and no planar regions. Sweep resolves their references to kernel edges. Select the whole 3D sketch in the Navigator for a complete path, or pick individual edges in the viewport. Display points never define the path.

# Errors

Reject invalid selections, parallel planes, empty or ambiguous intersections, overlaps, branches, disconnected paths and self-intersections with `INVALID_PARAMETER`. Adjacent endpoints and a simple loop seam are valid. Failed creation leaves no feature.

# Test cases

- Intersect XY and XZ lines over a partial common range. Verify coordinates, individual selection, preview, Apply, a circular Sweep's volume, source editing, replay and save/open on native and WASM.
- Sweep a centred circle of radius 0.8518848239 mm from the start plane of the reported five-point XZ and nine-point XY fit-spline intersection. Verify preview, Apply, solid volume, two caps, one selectable wall and repeatable face references through replay and save/open on native and WASM.
- Combine a serpentine top view with a rising side spline. Check a multi-edge path that doubles back along the common axis, closed circles and ellipses, arcs, inclined planes and construction exclusion.
- Reject parallel planes, empty selections, mismatched references, disconnected and branched paths, coincident spans, disjoint ranges and self-crossing polylines and splines. Check atomic failure and recovery. Move a source endpoint to create a self-intersection, verify the timeline reports the failed feature, then repair it.
- Exercise Sketch → Tools, whole sketches and individual curves, preview, cancellation, visibility, undo/redo, editing and whole-path and individual-curve Sweep selection. Remove a source after Apply and verify that the derived geometry survives reopening. Removing the result hides it from queries until undo.

# History

Initial implementation.
