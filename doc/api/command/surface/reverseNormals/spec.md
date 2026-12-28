# Name

Reverse Normals

# Short Description

Reverse selected sheets or align their front sides across shared edges.

# Description

Use Reverse selected to flip every picked surface. Use Make consistent to follow one reference surface across a fold. Flip entire group switches the result to the opposite side. Orange arrows show which surfaces will flip.

# Scope

Surface workspace.

# Intent

Reverse selected sheets or align their front sides across shared edges.

# Inputs

Select distinct open surface bodies in the active part. Reverse selected accepts disconnected sheets. Make consistent requires at least two sheets connected by shared boundary segments within the default Stitch tolerance (0.000001 mm). A shared vertex alone does not connect sheets.

# Parameters

Pass `bodies` or the legacy single `body`. The default `mode` is `reverse`. In `consistent` mode, `reference` defaults to the first selected body. Opposite traversal of each shared edge defines consistency. Set `flip` to true to invert the aligned group.

# Preview, results and effects

Arrows show resulting normals. Only flipped sheets appear in `affectedSurfaces`. The editor disables Apply when all sheets already agree. Apply records one editable operation. Cancel discards the preview.

# Topology and references

Follow the [surface lifecycle](../../../surface.md). Keep bodies separate, preserving IDs, face references, trims and area.

# Errors

Reject solids, duplicate picks, an unselected reference, disconnected groups in consistent mode, nonmanifold edges and conflicting orientations without changing the model.

# Test cases

Reverse twice. Check opposite normals, unchanged area, holes and boundaries, and reject solids. Check independent flips, flat and folded chains, partial and circular seams, imported geometry, choice of reference, group inversion, already consistent sheets and unselected neighbors. Reject invalid selections, corner contact and ambiguous seams. Compare preview, Apply, timeline edits, save and replay. Check editor counts and arrows in both modes. Run the applicable [connected workflows](../../../surface.md#acceptance).

# History

Added multi-selection and consistent orientation. Single-sheet operations remain supported.
