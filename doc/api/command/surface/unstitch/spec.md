# Name

Unstitch

# Short Description

Release shared edges or detach faces from a sheet or solid.

# Description

Choose Faces to detach a selection. Keep connected faces together releases only the perimeter of each selected group. Clear it to separate every selected face. Choose Edges to open only the shared edges you pick. Orange lines mark the seams to release. Check the resulting surface count before applying.

# Scope

Surface workspace.

# Intent

Release shared edges or detach faces from a sheet or solid.

# Inputs

Select distinct faces or shared edges of one editable surface or solid, including imported solids. Each selected edge must join two different faces.

# Parameters

Pass either `faces` with optional `keepConnected` or `edges` as edge references of the form `{type: "edge", edge}`. New editor commands start with grouping on. Omitting `keepConnected` preserves individual detachment. Groups follow shared edges, including around corners. A selection must open at least one seam.

# Preview, results and effects

Preview shows one surface per connected component. A cut can leave one connected surface with two coincident free edges. Geometry stays in place. Apply records one editable operation. Cancel discards the preview.

# Topology and references

Follow the [surface lifecycle](../../../surface.md). Retain surviving face references across edits.

# Errors

Invalid or ambiguous inputs and invalid geometry leave committed bodies and history unchanged.

# Test cases

Detach the lid from a box, including an imported box. Verify area, two surface bodies and restitching. Check adjoining and disconnected groups, individual detachment, reversal and undo. Open a single cube seam, adjacent seams, and a complete lid loop. Check the free edges, area, independent and retained joins, preview, timeline editing, save and replay. Release a fold in a three-panel sheet. Reject duplicate, free, mixed-body, mixed-mode and no-op selections. Verify both pickers, highlighting and counts in the editor. Run the applicable [connected workflows](../../../surface.md#acceptance).

# History

Added edge selection and connected face groups.
