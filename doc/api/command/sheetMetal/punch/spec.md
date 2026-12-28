# Name

Punch

# Short Description

Remove material with a standard planar punch profile.

# Description

## Scope

Folded or unfolded sheet metal.

## Intent

Remove material with a standard planar punch profile.

## Inputs

Select an active sheet.

## Parameters

Use center, shape, width, height, radius and angle. For a circle or hexagon the width is the outside diameter. For a keyhole use the head diameter, total height and neck radius. Obround ends use half the shorter dimension. Coordinates and lengths use the developed base frame in mm. Angles use degrees.

## Preview, results and effects

Preview the result immediately. Apply records one editable operation. Cancel discards the preview.

## Topology and references

Keep the same body. Carry the developed cut through Refold and DXF export.

## Errors

Reject invalid dimensions, missed cuts and disconnected stock. Publish no geometry on failure.

## Test cases

Replay circle, rectangle, rounded rectangle, obround, hexagon and keyhole. Compare DXF before and after replay.

## History

Initial implementation.
