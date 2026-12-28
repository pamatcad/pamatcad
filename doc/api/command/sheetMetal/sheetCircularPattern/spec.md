# Name

Circular Pattern

# Short Description

Rotate copies of an opening around a point.

# Description

## Scope

Folded or unfolded sheet metal.

## Intent

Rotate copies of an opening around a point.

## Inputs

Select an active sheet. The zero-based seed indexes an earlier opening in creation order.

## Parameters

Use center, count including the seed (2 to 1000) and signed step angle. Coordinates and lengths use the developed base frame in mm. Angles use degrees.

## Preview, results and effects

Preview the result immediately. Apply records one editable operation. Cancel discards the preview.

## Topology and references

Keep the same body. Carry the developed cut through Refold and DXF export.

## Errors

Reject invalid dimensions, missed cuts and disconnected stock. Publish no geometry on failure.

## Test cases

Repeat a hole four times including the seed with a 90 degree step. Verify three new holes.

## History

Initial implementation.
