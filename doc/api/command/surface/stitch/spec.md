# Name

Stitch

# Short Description

Join matching sheet edges and form solids wherever the result closes.

# Description

Select adjoining sheets. Inspect the remaining free edges and the number of solids in the preview. Increase tolerance only when the gap is intentional.

# Scope

Surface workspace.

# Intent

Join matching sheet edges and form solids wherever the result closes.

# Inputs

Select distinct surface bodies and a positive tolerance in document units. The default is 0.000001 mm.

# Parameters

Pass `bodies` and optional `tolerance`. Select sheets belonging to one connected result. Check the preview for gaps before changing the tolerance.

# Preview, results and effects

Preview shows the proposed bodies. Apply records one editable operation. Cancel discards the preview.

# Topology and references

Follow the [surface lifecycle](../../../surface.md). Retain surviving face references across edits.

# Errors

Invalid or ambiguous inputs and invalid geometry leave committed bodies and history unchanged.

# Test cases

Stitch five then six box faces. Check partial closure, disconnected components, near and excessive gaps, duplicate sheets, triple edges and reversed normals. Run the applicable [connected workflows](../../../surface.md#acceptance).

Stitch a short sheet with an S-shaped free edge to a larger sheet. Check that both bends remain visible and pickable, the edge stays free and its measured length is unchanged after Stitch and replay.

# History

Initial Surface command.
