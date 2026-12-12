# Name

Edit CAM sequence

# Short Description

Reorder, suppress, rename, duplicate or remove an operation or setup.

# Description

## Scope

CAM for 2.5D XYZ milling.

## Intent

Reorder, suppress, rename, duplicate or remove an operation or setup.

## Inputs

Use a committed scene. Supply setup and optional step IDs, an action and its value. Preserve tool snapshots. Removing or reordering a step changes subsequent remaining stock.

## Parameters

Use `scene.cam.edit({ setup, step, action, value })`. Omit step to edit a setup. Supply a string containing the new name, duplicate ID, zero-based destination index or suppression flag. Removal accepts an empty string.

## Preview, results and effects

Commit to document history independently of CAD feature order. Generate paths after saving a step.

## Topology and references

Keep document-local references. Do not modify CAD bodies.

## Errors

Report invalid inputs or unresolved references with INVALID_PARAMETER. Publish no partial export.

## Test cases

Reorder and suppress a pocket. Check undo, redo, duplication and cross-setup isolation.

## History

Initial CAM implementation.
