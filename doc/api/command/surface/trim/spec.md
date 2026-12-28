# Name

Trim

# Short Description

Divide a surface with sketch curves or other surfaces and choose which regions to keep.

# Description

Select the surface, then add sketch curves or cutting surfaces. Click regions to remove or keep. Click again to undo a pick. Keep both sides creates a separate surface for every region. Cutters remain available.

# Scope

Surface workspace.

# Intent

Divide a surface with sketch curves or other surfaces and choose which regions to keep.

# Inputs

Select one target sheet and one or more cutters. Each sketch cutter is a connected open or closed chain on one planar sketch. Project it in both directions along the sketch normal without extending its ends. Cutters may meet each other to complete a split.

# Parameters

Pass the target `body` and a `cutters` array. Use `{type: "sketch", path}` or `{type: "surface", body}`. For `mode: "remove"` (default) or `"keep"`, supply `regions` as one XYZ point in mm inside each selected region. Use `"both"` without picks to retain all regions.

Legacy single-cutter inputs remain editable. With a closed planar `boundary`, set `inside` to keep the projected interior instead of the default exterior. With a surface `cutter`, supply `keep` as an XYZ point in mm inside the desired region.

# Preview, results and effects

The editor highlights the region under the pointer and dims discarded regions. Changing a cutter clears the picks. Apply records one editable operation. Cancel discards the preview.

# Topology and references

Follow the [surface lifecycle](../../../surface.md). Traverse existing seams within a region. Publish each retained region separately, preserve cutters and retain surviving face references across edits.

# Errors

Missed cuts, ambiguous picks, removing everything and invalid geometry leave committed bodies and history unchanged.

# Test cases

Trim a circular hole of radius 10 mm in a 100 × 60 mm sheet. Check inner wires and area. Repeat on a curved sheet and reject missed cuts. Run the applicable [connected workflows](../../../surface.md#acceptance).

Cross two open cutters on an offset sheet. Check four regions, mixed surface and sketch cutters, a T-junction, an arc, short and missed cuts, picks at seams and cuts, edits, undo and replay. Verify region toggles, cancellation and keeping both sides in the viewport.

# History

Added open sketch projections, mixed cutters and interactive selection of multiple regions.
