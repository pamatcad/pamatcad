# Name

Unstitch

# Short Description

Detach faces from a sheet or solid.

# Description

Pick one or more faces to release their shared boundaries. Each remaining connected sheet stays together. This also works on imported solids.

# Scope

Surface workspace.

# Intent

Detach faces from a sheet or solid.

# Inputs

Select faces of one editable body with shared edges.

# Parameters

Pass `faces` from one body. A released face becomes an independent surface. Each remaining connected component is evaluated separately.

# Preview, results and effects

Preview shows the proposed bodies. Apply records one editable operation. Cancel discards the preview.

# Topology and references

Follow the [surface lifecycle](../../../surface.md). Retain surviving face references across edits.

# Errors

Invalid or ambiguous inputs and invalid geometry leave committed bodies and history unchanged.

# Test cases

Detach the lid from a box, including an imported box. Verify area, two surface bodies and restitching. Check adjoining faces, reversal and undo. Run the applicable [connected workflows](../../../surface.md#acceptance).

# History

Initial Surface command.
