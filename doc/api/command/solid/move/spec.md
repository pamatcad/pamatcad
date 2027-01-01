# Name

Move

# Short Description

Translate and rotate bodies, sketches or Part instances around a selected pivot.

# Description

Select a body or Part instance and choose a pivot. Drag the handles or enter translation and rotation values. Enable Create copy to keep the original. Timeline Edit restores the original inputs.

# Scope

An editable rigid placement in the active coordinate system.

# Intent

Translate and rotate bodies, sketches or Part instances around a selected pivot.

# Inputs

Choose objects, optional pivot and Copy. Enter X, Y and Z translation and rotation formulas.

# Parameters

For Part moves, `space` chooses the first selected instance's Local axes, its Parent axes or World axes at the feature input. New editor moves start in Local. An omitted space preserves Parent behavior. The `context` path selects the parent occurrence for nested moves. An optional `pivotReference` selects a point by occurrence path. Changing the pivot leaves the chosen axes intact. The Part's origin travels with its geometry.

Translation uses document length units and rotation uses document angle units. Each of the six fields accepts a formula and defaults to zero. The default pivot is the first selected Part’s origin for a Part move and the active coordinate origin for bodies or sketches. A picked construction point, sketch point or body vertex remains a reference.

# Preview, results and effects

Apply X, Y and Z rotations around the pivot in order, then translate. Edit restores the original inputs. A copied instance links to its definition.

# Topology and references

Preserve surviving body identities, names and numbers through timeline edits. A solid copy gets the next document-wide body number. Removing a body leaves its number reserved.

# Errors

Reject missing references, grounded instance moves and construction geometry.

# Test cases

Copy a named solid across the single-digit ID boundary. Check numbers and placement after edit, removal, undo, redo, replay and reopening with and without saved numbers.

Move a rotated Part along local X. Compare Parent and World inside a rotated parent. Rotate around a different occurrence's origin and verify the resulting placement, linked copies, gizmo axes and timeline replay.

Move a body by +2 mm, edit the original value, and verify recompute and reopening. Rotate a copied body 90° about a picked vertex, translate it by 2 mm and check its bounds. Use a copied sketch in a downstream extrusion. Check cancellation, selected instances, formula persistence and grounding.

Drag the XY grip to negative X and Y, leaving Z unchanged. Check that the pivot enables reference picking, each arrow selects its rotation ring, and a negative quarter turn agrees with the panel. Verify an inline formula survives incomplete input and cancelling a drag restores its value.

# History

2026-12-10: Initial design.
