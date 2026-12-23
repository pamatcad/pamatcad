# Name

Move Faces

# Short Description

Translate or rotate faces around a pivot. Moving a face detaches it from unselected neighbors. Create copy keeps the originals.

# Description

Shift-click to select several faces. Drag the arrows, plane handles or rotation rings, or enter values. Moving faces detaches them from unselected neighbors and leaves an opening. Choose Create copy to keep the originals.

# Scope

Surface workspace. Editable sheets and solids in the active part, including imported geometry.

# Intent

Reposition faces together without stretching their neighbors.

# Inputs

Select distinct faces from one or more bodies. Optionally pick a pivot.

# Parameters

Pass `sceneId`, `faces`, `translation` and `rotation`, with optional `pivot` and `copy` (default false). Use [Move](../../solid/move/spec.md#parameters) units, formulas and pivot references. Rotate around X, Y and Z in order, then translate. One pivot applies to all selections.

# Preview, results and effects

Preview shows the moving faces and the remaining geometry. Apply records one editable Move Faces entry. Cancel restores the original geometry. Create copy leaves the source unchanged.

# Topology and references

Keep joined faces together on each side of the selection. Preserve complete bodies and their identities when moving all faces. Separate disconnected pieces and follow the [surface lifecycle](../../../surface.md).

# Errors

Reject empty, duplicate, ambiguous or unavailable faces and invalid pivots or formulas without modifying the model.

# Test cases

Move a cube lid and verify both the opening and the moved face. Move adjacent and opposite faces, all faces, and faces from multiple bodies. Copy joined faces from an imported solid, rotate 90° around a picked vertex and translate. Check area, bounds, volume, surviving references and unchanged sources. Check formula edits, Shift-selection, gizmo drag, Create copy, preview, Cancel, timeline edit, undo, redo, save and replay. Reject invalid selections, missing pivots and unresolved formulas.

# History

Added rigid face placement in Surface.
