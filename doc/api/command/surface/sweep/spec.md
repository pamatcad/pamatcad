# Name

Sweep

# Short Description

Carry a section along a path to form a sheet.

# Description

Pick the section curves first. Select a connected spine starting on the section plane. Check the orientation at bends before applying.

# Scope

Surface workspace.

# Intent

Carry a section along a path to form a sheet.

# Inputs

One connected section and one connected spine. The section must be positioned at the spine start.

# Parameters

Pass `profile` and `path`. Use `path.reverse` to swap ends. A single `guide` controls orientation, or set `fixed` to keep the starting direction. A positive `scale` changes the end size along an open path. The default is 1.

# Preview, results and effects

Preview shows the proposed bodies. Apply records one editable operation. Cancel discards the preview.

# Topology and references

Follow the [surface lifecycle](../../../surface.md). Retain surviving face references across edits.

# Errors

Invalid or ambiguous inputs and invalid geometry leave committed bodies and history unchanged.

# Test cases

Sweep a 15 mm circle around a 40 mm radius quarter bend and along a closed circle. Check open ends on the elbow and solid closure on the ring. Reject disconnected paths. Run the applicable [connected workflows](../../../surface.md#acceptance).

# History

Initial Surface command.
