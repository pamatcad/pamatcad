# Name

Calibrate

# Short Description

Calibrate a mesh using one or more known distances.

# Description

Select a mesh and pick two points for each measurement. Each length starts at its measured value. Edit it in the view or the list. The mesh scales uniformly about its bounding box center by the average of the displayed ratios. Existing construction geometry stays in place.

# Scope

Mesh → Edit.

# Intent

Match external measurements.

# Inputs

One mesh body and one or more point pairs in scene coordinates.

# Parameters

`mesh.calibrate` takes `body` and `distances`. Each entry has `start` and `end` coordinates in millimetres and a positive `length` formula. The editor initializes it to the original distance. Each ratio is the target length divided by the original distance.

# Preview, results and effects

Scale uniformly about the center of the mesh bounds using the arithmetic mean of the ratios. Removing a row excludes that measurement.

# Topology and references

The points are fixed samples. Triangle order and region assignments are preserved.

# Errors

`InvalidParameter` for a non-mesh input, empty list, points at most 1e-10 mm apart, or nonpositive lengths.

# Test cases

Check initial scale, editing in both views, picking on a scaled preview, row removal, cancellation, timeline editing, undo, redo, replay, save/open and ribbon help. Ratios of 2 and 1 must give a scale of 1.5.

# History

Initial implementation.
