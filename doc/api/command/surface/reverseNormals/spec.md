# Name

Reverse Normals

# Short Description

Flip the front and back of a connected sheet.

# Description

Pick a sheet and check its normal direction in the preview. Apply to flip the whole sheet.

# Scope

Surface workspace.

# Intent

Flip the front and back of a connected sheet.

# Inputs

One open surface body.

# Parameters

Pass the sheet `body`. The outline and surface area stay fixed. The preview arrow shows the resulting normal.

# Preview, results and effects

Preview shows the proposed bodies. Apply records one editable operation. Cancel discards the preview.

# Topology and references

Follow the [surface lifecycle](../../../surface.md). Retain surviving face references across edits.

# Errors

Invalid or ambiguous inputs and invalid geometry leave committed bodies and history unchanged.

# Test cases

Reverse twice. Check opposite normals, unchanged area, holes and boundaries, and reject solids. Run the applicable [connected workflows](../../../surface.md#acceptance).

# History

Initial Surface command.
