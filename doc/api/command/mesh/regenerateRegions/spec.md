# Name

Regenerate Selected

# Short Description

Rebuild only the selected regions. Keep the surrounding regions unchanged.

# Description

Select the regions to process together and adjust recognition or angle settings.

# Scope

Mesh workspace, Regions.

# Intent

Correct a local fit while retaining manual work elsewhere.

# Inputs

One mesh with at least one selected region.

# Parameters

`mesh.regenerateRegions` takes `body` and optional `toleranceMm`. Provide a nonempty `regions` list and the [generation settings](../regions/spec.md#parameters).

# Preview, results and effects

Preview the updated regions on the same mesh. Apply records `meshRegenerateRegions`. Cancel discards the preview.

# Topology and references

Preserve the mesh geometry and triangle order. Follow the [region selection and replay rules](../regions/spec.md#inputs).

# Errors

InvalidParameter for invalid selections, settings or fits. Preserve the committed mesh on failure.

# Test cases

Reject an empty selection. Check curved surface overrides, isolated regeneration and unchanged neighbors. Verify ribbon help, panel controls, timeline identity, editing, replay and save/open.

# History

Dedicated command for Regenerate Selected.
