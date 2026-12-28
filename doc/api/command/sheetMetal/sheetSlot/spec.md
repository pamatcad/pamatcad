# Name

Slot

# Short Description

Cut a straight slot with semicircular ends.

# Description

## Scope

Folded or unfolded sheet metal.

## Intent

Cut a straight slot with semicircular ends.

## Inputs

Select an active sheet.

## Parameters

Use center, overall length, width and angle. Coordinates and lengths use the developed base frame in mm. Angles use degrees.

## Preview, results and effects

Preview the result immediately. Apply records one editable operation. Cancel discards the preview.

## Topology and references

Keep the same body. Carry the developed cut through Refold and DXF export.

## Errors

Reject invalid dimensions, missed cuts and disconnected stock. Publish no geometry on failure.

## Test cases

Cut a 12 by 4 mm slot at 30 degrees and replay.

## History

Initial implementation.
