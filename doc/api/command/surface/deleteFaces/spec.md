# Name

Delete Faces

# Short Description

Remove selected faces and leave their boundaries open.

# Description

In Surface, select faces with Shift-click and press Delete or Backspace. Choose Delete Faces under Edit for a preview. Edit the timeline entry to change the selection.

# Scope

Editable sheets and solids, including imported geometry.

# Intent

Remove faces without extending their neighbors or filling gaps.

# Inputs

Select distinct faces from one or more bodies in the active part.

# Parameters

Pass `sceneId` and a nonempty `faces` array.

# Preview, results and effects

One deletion creates one operation. Each remaining connected component stays together. An empty body disappears. Undo restores the original bodies.

# Topology and references

Follow the [surface lifecycle](../../../surface.md). Preserve surviving faces and keep untouched bodies unchanged.

# Errors

Empty, duplicate, unavailable or ambiguous selections fail atomically.

# Test cases

Delete a box lid, check the opening, reselect a surviving face, patch and restitch. Delete adjacent and opposite faces, split a sheet, remove the last face and mix sheets and imported solids in a single action. Check keyboard deletion, preview, cancel, timeline edit, undo, redo, save and replay. Reject invalid selections.

# History

Added independent face deletion in Surface.
