# Name

Read CAM state

# Short Description

Read ordered setups, operations and saved tool snapshots for a scene.

# Description

## Scope

CAM for 2.5D XYZ milling.

## Intent

Read ordered setups, operations and saved tool snapshots for a scene.

## Inputs

Use a committed scene. Supply sceneId. A library mismatch is a warning only. Check the linked tool and preset revision in the client. Never reload values on open, generation or export.

## Parameters

Use `scene.cam.state()`. The editor shares machines, tools and posts between documents via local storage. Operations retain their saved tool, preset and independent overrides. Updating from the library replaces the saved tool on the next operation save.

## Preview, results and effects

Return saved definitions without executing scripts.

## Topology and references

Keep document-local references. Do not modify CAD bodies.

## Errors

Report invalid inputs or unresolved references with INVALID_PARAMETER. Publish no partial export.

## Test cases

Save, reopen and undo edits. Update a shared tool in two documents. Both warn and keep their original feeds, including local overrides.

## History

Initial CAM implementation.
