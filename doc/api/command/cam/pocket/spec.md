# Name

Pocket

# Short Description

Clear closed planar regions with successive offsets, preserving islands.

# Description

## Scope

CAM for 2.5D XYZ milling.

## Intent

Clear closed planar regions with successive offsets, preserving islands.

## Inputs

Use a committed scene. Use planar faces or sketch regions. Specify positive stepover up to tool diameter, default 0.6 * tool.diameter, heights, entry, feed, allowances and maximum stepdown. Select original or remaining setup stock.

## Parameters

Offsets, allowances, stepdown and stepover retain length formulas, including `tool.diameter`. Ramp angle accepts angle formulas in degrees.

Use `scene.cam.pocket({ setup, operation })`. Share [height and entry rules](../contour/spec.md) with Contour. Omit holding tabs and set lead lengths to zero. A cutter must fit within the selected boundary after allowances.

## Preview, results and effects

Commit to document history independently of CAD feature order. Generate paths after saving a step.

## Topology and references

Keep document-local references. Do not modify CAD bodies.

## Errors

Report invalid inputs or unresolved references with INVALID_PARAMETER. Publish no partial export.

## Test cases

Verify the stepover expression survives a parameter rename and the generated moves remain identical after replacing that parameter with its value.

Check island survival, multiple depths, formula evaluation, cleanup with a smaller cutter, unreachable regions, invalid stepover and simulation at different playback speeds.

## History

Initial CAM implementation.
