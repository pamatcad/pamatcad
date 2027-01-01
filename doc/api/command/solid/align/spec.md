# Name

Align

# Short Description

Position bodies or Part instances using two geometric references.

# Description

Pick From on the moving object and To on the destination. Hover over a planar face to show crosshairs at its center and the centers of circular edges and arcs. Pick away from the markers to use the plane. Hover over an edge for endpoints and the midpoint diamond. Flip reverses the matched direction. Drag the copper ring or arrow for rotation or offset. Create copy keeps the originals.

# Scope

An editable rigid placement in the active parent. Align creates no joint or ongoing constraint.

# Intent

Align a group using stable references at the feature's input position.

# Inputs

Select distinct solid bodies owned by the active parent or direct child instances. A pick inside a nested component identifies its direct ancestor in that parent. Grounded components may be copied or used as targets. A shared definition edit affects every occurrence. The destination must stay fixed. With Create copy, the original can serve as the destination.

Each reference contains geometry and its occurrence path from the root. Use a vertex, finished sketch or construction point, curve endpoint, midpoint, percentage by arc length (0 to 100), circular edge or arc center, straight line, cylindrical axis, construction axis, planar face, datum plane or Part origin. For a planar face, `{type: "faceCenter", face}` selects its area centroid, accounting for holes even if the centroid falls outside the material.

# Parameters

`solid.align` takes sceneId, context (active occurrence path, default root), objects, from, to, mode, flip, rotation, offset, optional sourceDirection and targetDirection, optional rotationAxis and copy. Flags default to false. Signed angle and length formulas default to zero in document units. Numeric arguments use degrees and millimetres.

- Point to point preserves orientation by default. An explicit rotation axis permits twisting about the coincident point. Flip and offset require a direction match.
- Point and direction coincides the origins and matches their directions. Endpoints and midpoints use curve tangents. Circular centers use circle axes and face centers use face normals.
- Axis to axis makes lines collinear while preserving axial position.
- Plane to plane opposes the normals and removes the perpendicular separation while preserving in-plane position.
- Frame to frame matches the origin and all three axes. Flip turns the matched frame 180 degrees about target X before signed rotation and offset along target Z. Reject opposite handedness and secondary directions.
- For a Part or the assembly root, `{type: "datum", datum: "frame"}` selects the entire coordinate system. Use `point`, `x`, `y`, `z`, `xy`, `xz` or `yz` for one reference. Auto matches two whole frames with Frame to frame. Legacy origin picks retain their direction rule.
- Auto selects the plane or axis rule for two planes or axes, point and direction for two centers or frames, otherwise point to point.

Use the shortest rotation for undirected axes. Flip reverses the match. Two secondary references set zero rotation by projected directions or vectors to points. Apply rotation about the target direction and offset along it after matching.

# Preview, results and effects

Preview highlights the moving group, source and destination and shows the proposed placement. Cancel discards it. Apply creates one Align feature. Copies are independent bodies or linked Part instances.

# Topology and references

Preserve surviving body identities and faces. Bind supporting faces for edges and vertices. Re-evaluate geometry, formulas and occurrence placements on upstream edits and replay.

# Errors

Reject missing, stale or ambiguous references, incompatible geometry, invalid paths or ownership, grounded moves, degenerate directions and incomplete secondary pairs. Publish no partial placement.

# Test cases

- Align two frames differing by a quarter turn around Z. Verify origin-only alignment preserves orientation. Rotate around an offset hole and verify the Part origin travels with the solid. Check mirrored frames and save/reopen.

- Align vertices, edge endpoints, percentages, midpoints, sketch and datum points, circular centers and Part origins. Switch midpoints to point and direction without changing picks. Check same, opposite and oblique directions, signed twist and offset, secondary references and flip.
- Match parallel and perpendicular planes, straight lines and cylindrical axes. Verify shape bounds, volume, face survival and minimum translation.
- Move and copy multiple bodies and linked instances, including rotated and nested parents. Check grounding, fixed targets, invalid references, copy independence, preview isolation, editing, parameter changes, undo, repeatable replay, CLI and save/open.
- Pick markers and faces in the viewport. Check handles, cancel, copies, timeline editing, validation and retained selections.
- Hover over a rounded rectangle and pick its centroid and four arc centers. Check coincident centers, hole centers, plane picks away from markers and explicit plane mode. Align asymmetric face centroids, verify direction and placement after edits, save and replay, and reject curved faces.

# History

Initial implementation.
