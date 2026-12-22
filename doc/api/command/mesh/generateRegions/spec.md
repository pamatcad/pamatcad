# Name

Generate Regions

# Short Description

Detect regions on a mesh by surface type. Choose geometric recognition or split at sharp edges.

# Description

Select a mesh to replace all of its regions. Inspect fitted surfaces in the preview before applying.

# Scope

Mesh workspace, Regions.

# Intent

Find candidate surfaces for reconstruction across the whole mesh.

# Inputs

One mesh, including a mesh without regions.

# Parameters

`mesh.generateRegions` takes `body` and optional `toleranceMm`. Use the [generation settings](../regions/spec.md#parameters) for geometric or angular segmentation. The whole mesh is processed.

# Preview, results and effects

Preview the updated regions on the same mesh. Apply records `meshGenerateRegions`. Cancel discards the preview.

# Topology and references

Preserve the mesh geometry and triangle order. Follow the [region selection and replay rules](../regions/spec.md#inputs).

# Errors

InvalidParameter for invalid selections, settings or fits. Preserve the committed mesh on failure.

# Test cases

Verify recognition, angular segmentation, curved surface controls, previews and edits on imported and tessellated meshes. Verify ribbon help, panel controls, timeline identity, editing, replay and save/open.

# History

Dedicated command for Generate Regions.
