# Name

Hole

# Short Description

Cut a circular opening through sheet stock.

# Description

## Scope

Folded or unfolded sheet metal.

## Intent

Cut a circular opening through sheet stock.

## Inputs

Select an active sheet.

## Parameters

Use center and diameter. Coordinates and lengths use the developed base frame in mm. Angles use degrees.

## Preview, results and effects

Preview the result immediately. Apply records one editable operation. Cancel discards the preview.

## Topology and references

Keep the same body. Carry the developed cut through Refold and DXF export.

## Errors

Reject invalid dimensions, missed cuts and disconnected stock. Publish no geometry on failure.

## Test cases

A 4 mm diameter hole removes 4π mm³ from 1 mm flat stock.

## History

Initial implementation.
