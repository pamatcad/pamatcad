# Name

Scale

# Short Description

Scale one mesh proportionally or independently along X, Y and Z.

# Description

Select a mesh and drag the diagonal handle or enter a multiplier. Choose Independent for separate X, Y and Z handles. World axes stay fixed. Mesh axes follow the mesh rotation. Existing construction geometry stays in place.

# Scope

Mesh → Edit.

# Intent

Resize a mesh about its bounding-box center.

# Inputs

One mesh in the active scope.

# Parameters

`mesh.scale` takes `body` and `multiplier`. Use one positive scalar formula for Proportional (default), or an object with positive `x`, `y` and `z` formulas for Independent. Only Independent accepts `coordinateSystem`, either `world` (default) or `mesh`.

# Preview, results and effects

Preview and Apply use the original bounds in the chosen coordinate system. The panel and viewport share the same multipliers. Dragging updates the preview. Cancel discards it.

# Topology and references

Preserve triangle order, body identity and regions. Recompute areas, boundary circles and surface fits after unequal scaling. A stretched cylinder that loses its circular section becomes a smooth region. Leave construction geometry unchanged.

# Errors

`InvalidParameter` for solids, missing bodies, nonpositive factors, incompatible coordinate systems or out-of-range coordinates.

# Test cases

Check unequal bounds, placement, formula input, preview, Apply, cancel, undo, editing, region measures, independent planes, replay, save/open and ribbon help. On a rotated mesh compare world and mesh axes, including repeated transforms. Test named axis formulas, parameter renaming and updates, missing or invalid values, one versus three handles, synchronized inputs, region area, preserved round cylinders and stretched cylinders.

# History

Added viewport handles and independent scaling along world or mesh axes.
