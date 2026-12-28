# Name

Refold

# Short Description

Restore the bend geometry with through cuts made on the developed sheet.

# Description

## Scope

Uniform sheet metal with cylindrical bends.

## Intent

Restore the bend geometry with through cuts made on the developed sheet.

## Inputs

Select the active Unfold on this sheet.

## Parameters

unfoldId identifies the open Unfold feature. Optional bends selects distinct zero-based open bend indices. Omit bends to close all remaining bends.

## Preview, results and effects

Preview and Apply use the same geometry. Apply records one editable operation. Flat Pattern retains the developed outline and bend lines.

## Topology and references

Keep the sheet body and original bend definitions. Between Unfold and Refold use sketches, Cutout, Hole, Slot, Punch, patterns and Mirror.

## Errors

Nested inner contours within a bend strip are unsupported. Invalid selections return INVALID_PARAMETER. Failed solid validation publishes no geometry.

## Test cases

Refold a rectangular slot and circular opening crossing a bend. Compare DXF and folded geometry after save and replay. Reject stale references.

## History

Initial implementation.
