# Name
Solid patterns

# Short Description
Repeat bodies or selected timeline features in a rectangular array, around an axis, or along a path.

# Description
Choose Rectangular Pattern, Circular Pattern or Line Pattern in Solids → Edit. Choose Bodies or Timeline features at the top, then select sources and set placement parameters. Count is the number of additional copies. Zero keeps the editable pattern without changing the source geometry.

# Scope
One editable solid modeling operation per pattern.

# Intent
Repeat the evaluated shape at each placement. Editing the sources regenerates the pattern.

# Inputs
Select distinct existing bodies, or earlier features whose command declares `supportsPatterns`. Extrude, Revolve and Sweep opt in. Multiple features apply in timeline order. Directions and rotation axes accept the existing Revolve axis selections. Line uses a connected sketch-curve or body-edge path.

# Parameters
`core.solid.pattern({sceneId, source, layout, autoJoin?}, {preview?, editFeature?})` creates, previews or edits a pattern. Source selects `bodies` by body reference or `features` by timeline ID. Layout is `rectangular`, `circular` or `line`.

**Auto-join results** (`autoJoin`, default `false`) is available only for Bodies. Join copies that overlap or share a face with each other or selected sources. Each connected group forms one solid. Edge or point contact leaves bodies separate. Unselected bodies and contacts solely between originals are ignored.

Use the [sketch pattern](../../sketch/patterns/spec.md) count, spacing, total, side, reverse, full/partial angle and seam conventions. Rectangular directions are resolved in 3D; Circular rotates about the selected axis. Line translates from the path start or also rotates to follow its tangent. Counts, distances and angles accept formulas. Limit each pattern to 10,000 placements and 100,000 copied solids.

# Preview, results and effects
Body copies produce separate bodies by default. Joined groups retain the oldest participating source or create a body if the group contains only copies. Feature copies use each original evaluated tool solid and its effective New Body, Join, Cut or Intersect mode, respecting its target selection. A bounded extent retains its evaluated shape at each placement. Apply the repeated tools together for each Boolean feature against bodies at the pattern’s position in the timeline, including for Intersect. Preview and commit use the same evaluation.

# Topology and references
Follow the [solid operation output rule](../../../../dev/command.md#solid-operation-output). Retain the pattern entry and surviving output identities through parameter edits, source recompute and replay.

# Errors
Reject unsupported features, invalid selections, degenerate layouts, excessive counts and failed Boolean operations atomically.

# Test cases
- Check Auto-join results in all three layouts, off by default, hidden and rejected for feature sources. Verify preview, Apply, edits, zero copies, CLI replay, save/open, face references, seam cleanup and union volume on native and WASM. Cover overlap, face and edge contact, coincident copies, multiple sources, disconnected copy groups, isolated copies and unrelated intersecting bodies.
- Preview and apply zero copies in all layouts. Change a formula from two copies to zero and back, including save/open and replay. Verify the source is unchanged, placement formulas survive and copies return. Reject negative, fractional and excessive counts.
- Editor grips follow the selected bodies or features. Check two directions and both sides, zero counts, reverse, spacing and total, path travel, full-circle count, signed partial angles, single placement, shared formulas, clearing references, cancel and timeline editing.
- Reuse a matching preview on creation or edit. Check that edits preserve surviving body IDs and replay downstream changes. Changing inputs or document revision, or discarding the preview, requires a fresh evaluation.
- Copy bodies in one and two directions; check additional counts, signed positions, independent bodies and surviving IDs after edits.
- Repeat a joined boss and a cut on a plate; check volume, target identity, explicit targets and Auto's resolved mode. Check New Body, Intersect and mixed feature order.
- Repeat connected Join features and check copied face identities through replay and save/open. Reject a later Join bridging an earlier disconnected copy or adding no material.
- Edit Join spacing between touching and overlapping boss copies. Check union volume, including intersecting cylindrical faces, and face references after replay.
- Join repeated tiles along a continuous coplanar wall. Check that the wall is one selectable face without edges at tile boundaries, its real corner edges remain, and the result preserves volume and face references through preview, Apply, replay and save/open on native and WASM.
- Check full and partial rotations, line spacing, Keep/Tangent and closed-path seam reuse.
- Verify capability discovery, ineligible sources, preview/cancel, timeline editing, deterministic native/WASM evaluation and public-command save/open and CLI replay.
- Reopen a Full Circular Pattern whose saved sketch axis is missing. Show the circular timeline icon, open Edit with a replacement-axis message and keep Apply disabled until a valid preview. Verify repair keeps the feature ID.

# History
2026-12-06: implemented the three layouts, body and feature sources, command capability metadata, timeline editing, and native and browser execution.

2026-12-07: shared Boolean cleanup removes sub-tolerance breaks in straight tile boundaries and preserves wall face references.

## Body placement commands

- `core.solid.move(sceneId, bodies, {pivot?, translation, rotation, copy?}, execution?)` applies a rigid transform with XYZ translation and rotation formulas. The default pivot is the origin. Move preserves body IDs unless Copy is enabled. Its preview returns the resolved matrix so the viewport can reuse the body’s mesh and edges.
- `core.solid.mirror(sceneId, source, plane, execution?)` reflects bodies or supported feature tools across a construction plane or planar face. Mirrored features retain their Boolean modes and targets.
- Move and Mirror have separate timeline entries. Older saved transform patterns still replay and can be edited with the dedicated commands.

### Placement verification

Compare the Move preview matrix applied to the source vertices with the exact preview and committed vertices. Verify undo, moved and copied body identities, Mirror’s reflected bounds and volume, and cached and cache-free reopen. Replay and edit a legacy transform pattern through the dedicated command.
