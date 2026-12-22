# Name

Remove Regions

# Short Description

Remove all regions from one mesh body while keeping its triangles and placement unchanged.

# Description

Select a mesh with regions. Check the number of regions and preview the mesh without region colors. Apply to remove the regions or Cancel to keep them.

# Scope

Mesh workspace, Regions.

# Intent

Clear existing regions before editing the mesh or generating new regions.

# Inputs

One mesh body in the active scope with inherited, generated or manually edited regions.

# Parameters

`mesh.removeRegions` takes `body`. A preselected region identifies its entire body.

# Preview, results and effects

The preview and result omit `regions` on the selected body. Preserve the display mode and all other bodies. Apply records `meshRemoveRegions` in the timeline.

# Topology and references

Preserve the body ID, vertex positions, triangle order and transform. Region selections on that body no longer resolve after removal.

# Errors

InvalidParameter for a solid, a missing mesh or a mesh without regions.

# Test cases

Check all region origins, a transformed mesh, a second mesh with regions, invalid inputs, preview isolation and cancellation. Verify the ribbon, body selection, region count, display colors, Apply, undo, redo, timeline editing, replay, save/open with and without checkpoints, and regeneration.

# History

Added body-wide region removal.
