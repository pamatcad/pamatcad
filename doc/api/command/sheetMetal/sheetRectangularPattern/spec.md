# Name

Rectangular Pattern

# Short Description

Repeat a sheet opening in rows and columns.

# Description

## Scope

Folded or unfolded sheet metal.

## Intent

Repeat a sheet opening in rows and columns.

## Inputs

Select an active sheet. The zero-based seed indexes an earlier opening in creation order.

## Parameters

Use columns, rows and signed pitch [x, y]. Set rows or columns to 1 for a linear pattern. Include the seed in the total of 2 to 1000. Coordinates and lengths use the developed base frame in mm. Angles use degrees.

## Preview, results and effects

Preview the result immediately. Apply records one editable operation. Cancel discards the preview.

## Topology and references

Keep the same body. Carry the developed cut through Refold and DXF export.

## Errors

Reject invalid dimensions, missed cuts and disconnected stock. Publish no geometry on failure.

## Test cases

Repeat a hole in a 3 by 2 grid. Verify six holes including the seed.

## History

Initial implementation.
