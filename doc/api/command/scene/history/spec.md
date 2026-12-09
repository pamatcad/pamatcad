# Name

Undo and redo

# Short Description

Step backward or forward through document changes.

# Description

Use Edit or the timeline controls to restore earlier or later actions in the open document.

# Action history

## Scope

Action history for each open document, including model changes and sketch drafts.

## Intent

Undo and redo committed tool applications and edits in the order the user made them. Editing an Extrude is a separate action from creating it. Undoing Finish Sketch restores the editable draft so individual sketch changes remain accessible.

## Inputs

Undo, Redo and history status take an open scene. A sketch gesture takes an editable sketch and belongs to the session that began it. Pointer release finishes the gesture. Pointer cancellation restores its initial state.

## Parameters

Each document retains its most recent 100 actions across Undo and Redo for the current open session. New actions replace the previous redo path. While editing a sketch reopened by Undo, keep the pending Finish Sketch and later redo actions available for an unchanged finish. A draft edit replaces the local redo path. Finishing with changes discards the previous finish and its successors.

## Preview, results and effects

Status reports the next Undo and Redo labels and the active draft, if any. Undo and Redo return that same state after applying the action. An empty stack leaves the document as it is. A successful recorded action includes its resulting geometry and downstream diagnostics. Preview requests and timeline navigation do not consume entries.

If the draft matches the state before its redoable Finish Sketch action, clicking Finish Sketch reapplies that action and retains later Redo entries. Undoing all draft changes restores that match.

The editor exposes history in Edit, on the timeline after Show all, and through Command or Ctrl + Z and Command or Ctrl + Shift + Z. Text controls retain their own editing shortcuts. The timeline buttons are icon-only and highlighted while available.

## Topology and references

Restoring an action restores the original feature, body, sketch and entity references in that state, including the selected support of a restored face sketch. Gesture updates that move constraint-linked geometry are restored together.

## Errors

An open sketch gesture must finish or cancel before Undo or Redo. Requests that fail without publishing a change leave history intact. Feature diagnostics remain part of the restored model.

## Test cases

- Create a sketch and rectangle. Set width and height, undo height, and add a different height. Check that Redo is cleared. Drag the dimensioned rectangle, undo the drag, and verify both its original coordinates and its new dimensions. Finish and extrude.
- Sketch on a side of that body and draw a rectangle. Undo the rectangle and the sketch creation. Verify that only the first body and completed sketch remain. Redo once and verify that the empty side sketch is active on the same face. Draw a replacement rectangle, finish and extrude as a new body. Undo four times and check that only the first body and its sketch remain.
- Edit the first Extrude to a new depth. Verify that undo retains the feature ID and restores the original depth, and redo restores the new depth.
- Verify that multiple updates in one drag create one action, cancellation restores the pre-drag geometry, and the 101st action evicts the oldest entry.
- After extruding a rectangle on the first body's top face, undo the second Extrude and its Finish Sketch. Finish unchanged and redo the second Extrude, preserving its original feature ID and body. Repeat with a rectangle move and verify that finishing clears Redo. Repeat with a move followed by Undo and verify that finishing preserves Redo.
- In the editor, exercise the Edit actions, the timeline controls, and both shortcut modifiers. Check that Redo of sketch creation opens sketch mode again.

## History

Action history is stored in the core for both native and WASM sessions.
