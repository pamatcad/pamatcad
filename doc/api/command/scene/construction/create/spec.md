# Name

Construction geometry

# Short Description

Create reference planes, axes and points from existing geometry.

# Description

Each construction command has its own icon button and tooltip in the Construction ribbon section. Narrow windows use the shared ribbon overflow. Pick its inputs, adjust the formula or drag the viewport handle, then Apply. Select a plane and drag any dotted border to resize its display. Escape cancels the resize. Right-click a construction feature in the timeline to edit it.

# Scope
Planes, axes and points in the Construction ribbon section, with the same commands in the SDK and CLI.

# Intent
Create editable reference geometry for sketches and modeling features.

# Inputs
- Offset plane: plane or planar face.
- Plane at angle: straight sketch line, solid edge or axis. At 0°, a sketch line supplies its sketch plane; other lines use the plane containing the line closest to XY (XZ for vertical lines). An optional reference plane/planar face containing the line overrides this automatic default.
- Tangent plane: cylindrical face; angle rotates around its axis.
- Midplane and midpoint: finite straight line, perpendicular plane at its midpoint.
- Three-point plane: three distinct, noncollinear points.
- Plane/point at path: one curve, or an explicitly Shift-picked connected, unbranched chain. Never automatically expand a selection. Sketch curves include construction curves and splines. Solid edges are also accepted.
- Axis: circular curve, cylindrical face or circular planar cap; two distinct points; or point and perpendicular plane/planar face. Circular caps may have concentric circular boundaries; noncircular or nonconcentric boundaries are rejected. The `face` source accepts caps and cylinders; the `cylinder` source remains cylinder-only.
- Points may be sketch points, solid vertices or construction points. References must resolve uniquely in the same scene.

# Parameters
Signed offset, signed angle and path percentage use shared formula inputs and parameter references. Unitless formula text uses document units; numeric API lengths/angles use millimetres/degrees, as in other modeling commands. Percentage is dimensionless, from 0 to 100 inclusive, measured by true arc length. The first curve determines path direction; Reverse and a start marker make it explicit. Plane at path uses the tangent; a sharp join or undefined tangent is an error. Point at path remains valid there.

Construction angle handles allow positive and negative full rotations without the taper handle's ±85° limit.

# Preview, results and effects
Preview does not commit geometry. Apply creates one editable timeline feature and one reference object. Cancel discards the preview. Builtin XY/XZ/YZ planes are objects with fixed frames. Planes have light shading, stronger hover/selection and dotted borders. Dragging any of four borders changes only local display bounds; Escape restores them. Bounds use plane-local millimetres and stay fixed when zooming. Initial bounds are 2–18 on each axis for builtin planes and −10–10 for created planes. Bounds must be finite within ±1e9, with width and height at least 1e−6. Bounds persist across save/load, branch switches and rollback without geometry recomputation.

Each new plane, axis or point receives its tool name and a numbered suffix, starting at 1 per tool type across the document's branches. Existing names stay unchanged during edits, replay and save/load; previews do not consume numbers. Names use feature metadata and remain user-editable. Plane and axis captions render above geometry. Visible sketches show their points in 3D; while picking points these markers remain visible and selectable over bodies. Hidden sketches contribute no markers. An axis preview spans its selected body's projection along the axis, extending 20% beyond each end (at least 12 screen pixels); oblique views extend it further when needed to clear the body's screen silhouette.

Created axes remain visible and pickable through bodies after Apply. Their display spans intersected visible body bounds; this does not change the underlying infinite axis or the builtin origin axes.

# Topology and references
Construction objects use stable scene/object IDs; their feature is the producer in the dependency graph. Sketch, body, face, construction and formula inputs participate in selective recomputation, branching, move/delete warnings and parameter highlighting. Solid edge/vertex references bind to supporting semantic faces; missing or ambiguous geometry fails atomically. Display bounds are not geometric inputs. Current development save format remains version 1; no migration is introduced.

# Errors
InvalidParameter for unsupported input geometry, disconnected/branched paths, degenerate geometry, percentages outside the range, reference planes not containing the line, and ambiguous edge/vertex references. Missing referenced geometry is reported during recomputation with the last successful state retained.

# Test cases
- Plane through three points and Axis through two points show each picked point in the theme's Measure selection color through preview. Check hover, both themes, Apply and Cancel.
- Editor controls — check the four display grips and live size, signed offset arrow, graduated plane and tangent rings, and the linked formula fields. Drag both path tools along chains and closed solid rims, reverse the path, check endpoints and sharp corners, then verify timeline editing and cleanup.
- All eleven construction commands produce expected frames, axes or positions; positive/negative offsets and angles, explicit reference plane, and builtin plane frames.
- Circle/cylinder axes, cylindrical tangent plane, non-axis-aligned three-point plane, midpoint and perpendicular axis.
- Translated and tilted cylinders produce the same centerline from wall, cap and circular rim; upstream edits, replay and source-only save/load preserve it. Circular annular caps are accepted; noncircular/nonconcentric faces are rejected, and tangent planes reject planar caps.
- Automatic angle references for sketch lines, horizontal/oblique solid edges and vertical axes; explicit overrides, negative angles and full turns produce repeatable frames.
- All eleven tools get numbered names; numbering spans branches, preview and invalid requests consume no numbers, and edit/rename/replay/save/load preserve names.
- Arc and spline path percentages use arc length; explicit chains, reversed direction, endpoints and closed paths; disconnected/branched paths and sharp tangent joins fail appropriately.
- Preview/cancel isolation; editable features; custom plane supports a sketch and custom axis supports Revolve. Parameter edits rebuild consumers, unrelated features reuse checkpoints, branches become stale correctly.
- Custom axes drive repeated Revolve evaluations with stable volume; three-point planes support non-principal orientations. Editing a feature with a different operation is rejected atomically.
- Invalid/missing references and ambiguous solid references leave committed geometry intact. Replay is repeatable.
- Formula text respects centimetre/radian document units; numeric API inputs retain millimetre/degree units. Display-only edits leave modeling evaluation counts and timeline unchanged.
- Saved source and cached archives preserve definitions, IDs and four independent plane bounds; source-only replay recreates equivalent geometry. Rollback hides future objects while preserving display bounds.
- Editor: all eleven Construction buttons open their tools directly, with distinct SVGs and tooltips; selectors and formulas; Shift-only path chaining; Apply/Cancel/edit; shaded dotted planes, hover, four-border resize and Escape; sketch/revolve selection and save/reopen. Ribbon placement follows the [shared UI rules](../../../../../ui/index.md).
- Editor: drag construction angles beyond ±85° and through a full turn; Automatic reference can be overridden and restored. Pick visible-sketch points through an occluding body, hide/show them with the sketch, and create a three-point plane. Plane captions remain legible behind solids/planes. Select a cylinder wall, rim and cap; the centered preview extends beyond both body ends and its visible outline in orthographic and perspective views.
- After Apply, the generated centerline still spans the cylinder and can be picked through it, including where a builtin axis overlaps it.

# History
Implemented through the shared native/WASM API, editable timeline features, Construction ribbon tools, resizable scene planes and saved display bounds.
