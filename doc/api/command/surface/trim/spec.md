# Name

Trim

# Short Description

Keep part of a sheet after intersecting it with a cutter.

# Description

Choose a target and a cutting sheet or sketch boundary. Pick the region to keep. The cutter remains available.

# Scope

Surface workspace.

# Intent

Keep part of a sheet after intersecting it with a cutter.

# Inputs

Select one surface and a separate cutter. A closed planar boundary defines a trim region.

# Parameters

Pass the target `body`. With a closed planar `boundary`, set `inside` to keep the projected interior instead of the default exterior. With a surface `cutter`, supply `keep` as an XYZ point in mm inside the desired region.

# Preview, results and effects

Preview shows the proposed bodies. Apply records one editable operation. Cancel discards the preview.

# Topology and references

Follow the [surface lifecycle](../../../surface.md). Retain surviving face references across edits.

# Errors

Invalid or ambiguous inputs and invalid geometry leave committed bodies and history unchanged.

# Test cases

Trim a circular hole of radius 10 mm in a 100 × 60 mm sheet. Check inner wires and area. Repeat on a curved sheet and reject missed cuts. Run the applicable [connected workflows](../../../surface.md#acceptance).

# History

Initial Surface command.
