# Name

Tessellate

# Short Description

Convert solid bodies into triangle meshes. Adjust precision to balance surface accuracy and polygon count. Optionally keep the original solids.

# Description

Select one or more solid bodies. Choose a precision preset or enter custom surface and angular deviations. Smaller deviations give curved surfaces more triangles. With Keep original body checked, the solids stay in the navigator. Use the eye icon to show them again.

# Scope
Create meshes from solids in the active modeling scope.

# Intent
Use solid geometry in mesh operations without exporting a file.

# Inputs
Select distinct solid bodies from the viewport or navigator.

# Parameters
Custom deviations retain length and angle formulas in the timeline. Numeric literals use mm and degrees.

Use the same precision as [Export Mesh](../../scene/export/spec.md). Choose Low poly (0.5 mm, 25°), Medium (default, 0.1 mm, 12°), High (0.02 mm, 5°) or Custom. Both deviations must be positive and the angle cannot exceed 180°. Keep original body is checked by default and applies to all selected solids.

# Preview, results and effects
Preview temporarily replaces the selected solids in the viewport. Apply creates one editable `mesh.tessellate` feature with one mesh per solid at its original placement. Keep original body hides the solids. Clearing it removes them at that timeline step. Cancel leaves the scene unchanged.

# Topology and references
Weld coincident vertices within each body. Preserve each source face and its surface type as an inherited [region](../regions/spec.md). Derive mesh identifiers from the feature and source body so editing the selection order keeps references stable. Store the exact triangles in the binary evaluation cache. Rebuild from source solids on replay or when the cache is missing or invalid.

# Errors
Return an invalid parameter error for empty, duplicate, foreign or non-solid inputs and invalid deviations. A failed conversion publishes no partial results.

# Test cases
Rename and change a precision parameter after reopening. Compare the closed mesh with STL export, replay twice, then restore the original precision.

Compare a curved solid at Low poly and High with mesh export. Check inherited planar and curved regions, repeatability, welded topology, multiple solids, placement, both retention modes, failed inputs, upstream edits, undo, redo, replay and reopening with and without checkpoints. Use outputs with Move, Simplify and Export.

Verify ribbon help, body selection, precision presets, custom input, preview, cancellation, visibility and timeline editing in the browser.

# History
Initial Tessellate command.
