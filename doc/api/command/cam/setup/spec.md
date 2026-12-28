# Name

Save setup

# Short Description

Create or edit a setup with a machine, tools, stock and fixtures.

# Description

## Scope

CAM for 2.5D XYZ milling.

## Intent

Create or edit a setup with a machine, tools, stock and fixtures.

## Inputs

Use a committed scene. Pick model bodies, X and Z directions, a box anchor and independent side, top and bottom padding or a stock solid. Fixture allowances are nonnegative. Use millimetres and a right-handed frame. Setup edits preserve ordered steps.

## Parameters

Machine travel, tool dimensions, stock padding and fixture allowances retain length formulas. Bare lengths use mm except cutter diameter, which uses the selected tool unit. Library expressions bind to parameters in the receiving document.

Use `scene.cam.setup({ setup })`. Reusing an ID edits that setup. Anchor coordinates are fractions 0, 0.5 or 1 along each setup axis, with at least one extreme. Supply travel in mm, velocity in mm/min and acceleration in mm/s² for X, Y and Z. Specify one mounted tool and G54 through G59. A setup can reference multiple tools.

## Preview, results and effects

Commit to document history independently of CAD feature order. The setup owns its stock history. Display fixtures in translucent yellow.

## Topology and references

Keep document-local references. Do not modify CAD bodies.

## Errors

Report invalid inputs or unresolved references with INVALID_PARAMETER. Publish no partial export.

## Test cases

Change a shared padding and cutter parameter after reopening. Check stock origin, tool diameter and the removal warning.

Two independent setups, solid and box stock, reversed axes, corner/centre zero, translucent fixtures, setup rename, missing targets and invalid axes.

## History

Initial CAM implementation.
