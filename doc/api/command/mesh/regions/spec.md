# Name

Regions

# Short Description

Detect regions on a mesh by surface type, inspect dimensions and correct individual regions without changing the mesh.

# Description

Select a mesh and use Generate to find planes, cylinders, cones and rounded rims. Angular segmentation separates faces at sharp edges. Switch between normal, region and surface colors. Select regions to inspect their fit, combine neighbors or refit a region. Paint triangles to split, create or extend a region.

# Scope

The combined command supports earlier timelines. The Mesh ribbon uses dedicated commands for each action on an indexed mesh. No solid or surface bodies are created.

# Intent

Identify candidate surfaces for reconstruction while retaining unresolved regions for manual correction.

# Inputs

Select one mesh in the active scope, including open meshes. Triangle numbers are zero-based in the input proxy. Positive region IDs refer to that mesh at the feature input. Selections must be distinct and current. The engine records `inputKey` for selections to check triangle order, connectivity and region membership on replay.

# Parameters

Region commands retain length formulas for `toleranceMm` and angle formulas for `angleDegrees` and `smoothnessAngleDegrees` where supported.

`mesh.regions` takes `body` and an `action`.

- `generate` replaces all regions, or only the supplied `regions`. Method `geometric` (default) fits connected regions. Recognition `conservative` (default) protects coarse polygonal detail. `aggressive` accepts coarser arcs. Method `angular` joins edge neighbors up to `angleDegrees` (default 30, range 0–180). `minTriangles` defaults to 2, minimum 1. Smaller regions remain unresolved.
- **Curved surface detection** (`detectCurvedSurfaces`, off by default) extends geometric generation and selected regeneration. Join narrow strips across changes in triangle density, test rounded corners for a sphere and retain smooth blends when no surface fits within tolerance. The option is independent of recognition mode.
- With detection enabled, clear any of these optional overrides to restore Auto. They control segmentation and leave analytic fit tolerance unchanged.
  - **Smoothness angle** (`smoothnessAngleDegrees`, 0–90°) limits the turn between neighboring facets of a smooth blend. Auto uses 20° for smooth regions and the recognition mode for fitted strips.
  - **Curvature tolerance** (`curvatureTolerancePercent`, 0–100%) limits the relative difference between neighboring patches' estimated bending per unit length. Auto uses the existing shape and continuity checks without an additional percentage limit.
  - **Merge sensitivity** (`mergeSensitivity`, 0–100, Auto 50) controls how readily fragments of different sizes join. Higher values allow more size variation and isolated irregular facets. Zero disables merging unverified smooth fragments.
- `combine` joins two or more edge-connected regions. `split` separates a proper painted subset of one region. `create` makes a region from the painted `triangles`. `reassign` moves painted triangles to one target region.
- `assign` refits one region using `surface` set to `plane`, `cylinder`, `cone` or `unknown`. `refit` repeats automatic fitting on the selection.
- Optional positive finite `toleranceMm` limits vertex fitting error. Automatic tolerance accounts for mesh coordinate precision and scale. Explicit fits require adequate samples and must meet tolerance.

# Preview, results and effects

Preview displays tentative regions. Apply updates the same mesh and Cancel discards changes. Inspect triangle counts, area, fitted surface, circular boundaries, maximum and RMS vertex errors and fit confidence. Display mode is independent of geometry.

Geometric segmentation separates tangent rounds from flats and cylindrical walls. For a toroidal rim, `radius` measures the major radius and `minorRadius` measures the round. Connected, smoothly varying patches without a verified analytic fit can form one `smooth` region with no fitted dimensions.

# Topology and references

The mesh proxy returns `regions.triangleRegions` with one region ID per triangle and `regions.items` with the region records. Preserve triangle order, positions and untouched regions. Move and Copy preserve membership and transform fitted geometry. Topology changes such as Simplify invalidate regions. Regenerate from the input on replay. Reject stale manual picks when input topology or region membership changes.

# Errors

InvalidParameter for invalid bodies, settings, selections, disconnected combinations or impossible fits. Unrecognized regions are valid. Failed edits leave the committed scene unchanged.

# Test cases

- Rename a shared angle parameter after reopening and verify the updated expression and fitted regions on replay.
- Open an earlier project, verify region membership and replay, then save and reopen with the new command names.
- Generate on imported STL, OBJ and 3MF and on tessellations. Verify planar boxes, holes, partial and full cylinders, cones, countersinks, circular arcs, polygonal ambiguity in both modes, angular boundaries, unknowns, tolerance and repeated runs.
- Round circular holes, slot ends and intersecting edges. Check rim radii, adjacent flats, walls, smooth corner patches, faceted boundaries, placement, refitting and repeatability on tessellated and reimported meshes.
- Compare curved detection on and off for subdivided, uneven rounds and spherical corners. Verify geometric modes, adjacent flats, sharp boundaries, selected regeneration, preview, timeline editing, save and replay.
- Check each override independently, valid ranges, invalid combinations, clearing to Auto, document angle units and preservation through preview, edit, save and replay.
- Check every correction, isolated regeneration, invalid inputs, stale selections, preview isolation, placement, copy, simplification, edit, undo, redo, replay and save/open with and without checkpoints. Use standard API and CLI save files.
- In the editor verify Mesh ribbon, color modes, region picking, properties, painting, cancel, apply and timeline editing.
- Reopen combined entries with the matching dedicated tool. Check that editing preserves the feature ID and rejects a different tool.

# History

Initial region detection and correction.

Renamed mesh operations and selection fields. Existing projects migrate on open.
