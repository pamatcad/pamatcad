# Name

Contour

# Short Description

Mill a planar chain with a flat end mill.

# Description

## Scope

CAM for 2.5D XYZ milling.

## Intent

Mill a planar chain with a flat end mill.

## Inputs

Use a committed scene. Select connected model edges, a face boundary, sketch curves or regions. Choose left, right or centre, traversal, tabs, leads, heights, entry, stepdown, allowances and original or remaining stock. Save a local tool and preset snapshot with overrides.

## Parameters

Allowances, offsets, stepdown, leads and tab sizes retain length formulas. Ramp angle accepts angle formulas in degrees. Operation lengths can reference `tool.diameter`.

Use `scene.cam.contour({ setup, operation })`. Specify positive maximum stepdown, nonnegative radial and axial allowances, and height offsets as length formulas. Use plunge on centre-cutting tools, a ramp from 0.1° to 45°, or a helix fitting a closed boundary. Tabs use fractional chain positions, width and height in mm. Keep tabs away from entry and use plunge.

## Preview, results and effects

Commit to document history independently of CAD feature order. Generate paths after saving a step.

## Topology and references

Keep document-local references. Do not modify CAD bodies.

## Errors

Report invalid inputs or unresolved references with INVALID_PARAMETER. Publish no partial export.

## Test cases

Open and closed profiles, flip side, reverse, tabs, invalid depths, plunge, ramp and helix, fixture clearance, stock after tabs and stale input.

## History

Initial CAM implementation.
