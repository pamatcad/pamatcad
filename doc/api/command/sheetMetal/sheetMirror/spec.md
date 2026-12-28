# Name

Mirror

# Short Description

Reflect one opening about a straight line.

# Description

## Scope

Folded or unfolded sheet metal.

## Intent

Reflect one opening about a straight line.

## Inputs

Select an active sheet. The zero-based seed indexes an earlier opening in creation order.

## Parameters

Use a point on the axis and its direction angle from the developed X axis. Coordinates and lengths use the developed base frame in mm. Angles use degrees.

## Preview, results and effects

Preview the result immediately. Apply records one editable operation. Cancel discards the preview.

## Topology and references

Keep the same body. Carry the developed cut through Refold and DXF export.

## Errors

Reject invalid dimensions, missed cuts and disconnected stock. Publish no geometry on failure.

## Test cases

Reflect a hole at (10, 10) about X = 60. Verify the copy at (110, 10).

## History

Initial implementation.
