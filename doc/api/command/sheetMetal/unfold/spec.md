# Name

Unfold

# Short Description

Develop selected bends while keeping one panel fixed.

# Description

## Scope

Uniform sheet metal with cylindrical bends.

## Intent

Develop selected bends while keeping one panel fixed.

## Inputs

Select a folded sheet and a stationary panel. Pick a flat skin in the viewport or choose the panel from the list.

## Parameters

Omit bends for all bends or supply distinct zero-based bend indices in flat pattern order. Stationary panel 0 is the base. Other panels follow bend order starting at 1.

## Preview, results and effects

Preview and Apply use the same geometry. Apply records one editable operation. Flat Pattern retains the developed outline and bend lines.

## Topology and references

Keep the sheet body and original bend definitions. Between Unfold and Refold use sketches, Cutout, Hole, Slot, Punch, patterns and Mirror.

## Errors

Invalid selections return INVALID_PARAMETER. Failed solid validation publishes no geometry.

## Test cases

Develop one of two bends, then both. Repeat with adjacent mitered flanges. Check panel position, cut across a tangent, reject nested unfolding and replay.

## History

Initial implementation.
