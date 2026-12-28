# Name

Loft

# Short Description

Build a solid through closed planar profiles with optional sharp ends. Match points to control the twist, or select guide curves to shape the sides between profiles.

# Description

Choose **Solid → Create → Loft**. Pick regions or faces in order. Select a profile row to move it, remove it, or show its connection points. Drag a numbered point along the boundary to match a corner to any position on an edge. Shift-drag moves all free points on that profile together. A rail intersection stays fixed. Escape cancels the current drag. **Auto** restores automatic matching on the selected profile.

Set continuity on each profile row. **G0 · Position** passes through the profile and permits a crease. **G1 · Tangent** matches tangent planes through an interior profile. **G2 · Curvature** also matches curvature. At either end, G1 follows the profile normal and G2 matches a straight extension with zero lengthwise curvature. Both neighboring spans take part in an interior blend, so a turn can begin before that profile.

To continue an adjoining wall, choose **G1 Tangent to wall** or **G2 Curvature to wall** at either end. Pick the walls around the entire rim. Click a wall again to remove it.

Use **Add point** for a sharp first or last section. On a G1 or G2 profile, drag a tangent arrow or enter **Influence (%)**. The arrows on both sides of an interior profile share one value.

Choose **Add rail**, then pick the connected curves for that rail. Add a separate rail for each guide. Shift-click removes a curve from the active rail. When manual connections conflict with guides, **Use rail intersections** restores automatic matching on all profiles.

# Scope

Solid creation and Boolean modification from planar profiles with a single boundary.

# Intent

Control correspondence between sections, including a deliberate twist. Each consecutive pair defines a separate band. Ruled bands may meet at a crease. Each profile controls the adjoining spans.

# Inputs

Select at least two sections including at least one closed sketch region or planar body face. Either or both ends may be a sketch point, construction point or body vertex. Consecutive planes may tilt, including through 90°. For parallel profiles, select successive planes in order. A profile containing a hole is unsupported. Each reference must resolve in the feature's input scene.

Optional rails are open, connected, unbranched paths of sketch curves or body edges. Each path must pass through any tips and cross each profile boundary once, in section order. Either traversal direction works. Guide intersections must maintain their cyclic order around the profiles.

# Parameters

`sections` is an ordered array of objects containing `profile` and optional `points`. Each pair in `points` maps a shared correspondence parameter to a position around the section boundary. Both range from 0 inclusive to 1 exclusive. Each boundary edge spans an equal parameter interval. Points must retain cyclic order. Earlier documents with an integer `offset` retain their pairing. The kernel aligns winding, inserts matching splits for differing boundaries, and aligns a circle's automatic points to the first cornered section. A circle paired with a square receives four automatic points. `rails` accepts an array of construction paths.

For two automatically matched profiles, a circle follows the perimeter fractions of a smooth loop of tangent lines and circular arcs. Rails, explicit connections and corner offsets retain their own matching. Replay preserves previously saved equal divisions.

Use `{point: ConstructionPointInput}` for a sharp end without continuity, offsets or connection overrides. Vertex references use the [same fallback as Surface Loft](../../surface/loft/spec.md#topology-and-references). A regular G1 or G2 row accepts `strength`, a positive scalar percentage or formula, default 100. It changes tangent length while preserving continuity and rail intersections.

Each regular section accepts optional `continuity` of `g0` (default), `g1`, or `g2`. Earlier files retain their `smooth`, `start`, and `end` conditions. Wall modes store `start` or `end` with type `tangent` or `curvature` and a `faces` list. Switching to profile continuity removes the wall reference. A selected rail must satisfy the end condition where it meets the profile.

`mode` supports New body, Auto, Join, Cut and Intersect. The API defaults to New body. The editor initially selects Auto. Boolean modes accept an optional list of target bodies.

# Preview, results and effects

Preview returns a revision for retrieving body proxies and connection-point positions for each section. Apply commits the preview geometry as a new or edited timeline feature. Cancel discards the preview. Section and guide references persist through save, open and replay. A Loft can be copied by a feature pattern.

# Topology and references

In the default ruled mode, unguided seams connect corresponding points with straight segments. A guided seam follows the selected curve between its intersections, including between stations. Caps and side panels retain persistent face references through sewing, same-domain cleanup and result Booleans. Coplanar bands may share a single surviving face.

# Errors

Invalid profiles, plane order, disconnected or ambiguous rails, conflicting connections, impossible Boolean modes and self-intersecting geometry produce a diagnostic. A failed request publishes no geometry or timeline change.

# Test cases

- Select and clear wall supports at an end, change G1 to G2, edit influence, reopen and switch to profile continuity. Check incomplete wall sets and point ends.

- Check a cone and reversed cone with a guide, a double tip, a square pyramid, face ancestry after editing, and Join on a planar face. Reject tip-only, interior and conflicting tip inputs, invalid solids and rails missing a point. Check G1/G2 influence at 50%, 100% and 150%, named formulas, saved wall conditions, linked arrows, dragging, Apply, edit, save and replay.

- Loft the [offset duct](../shell/spec.md#test-cases) in both directions. Check that the automatic circle connections follow inlet edge lengths and an explicit corner offset retains equal divisions.
- Loft a circle through two stacked squares into an upright square. Set G2 on all four profiles and check that the seam starts bending between the stacked squares. Reopen and replay, then change only the upper square to G0.
- Compare a sketch endpoint with a straight cylindrical extension, and match an interior G2 profile with a straight rail. Switch a saved wall condition to profile-based continuity in the editor.

- Loft a 20 mm diameter circle into two centered 20 mm squares at heights 20 and 40 mm. Advance the last connection by one corner. A slice at 30 mm has side length 14.1421356 mm. Check preview reuse, persistent face keys, save/open, replay and timeline editing.
- Drag a square corner to the middle of an edge and verify the resulting seam, fixed neighbors, and save/reopen. Shift-drag the whole section by a quarter turn and reject crossed connections.
- Check matching numbers across three profiles. Pick a marker on another profile, verify the arrows follow its boundary, and keep the highlighted connection on the matching markers through zoom, drag and Escape. Rail intersections stay locked.
- Guide the same transition with four paths through the quarter-turn midpoints. The 30 mm slice has side length 20 mm. Exercise a partial rail set, conflicting manual matching, and a rail missing a section.
- Join a Loft starting at a planar body face to an explicit target and check the resulting volume.
- Loft aligned square sections in descending order. Confirm that coplanar side panels merge and that a feature pattern preserves volume. Reject a collapsed half-turn, nonmonotone ordering.
- Build a circle-to-square transition ending on a perpendicular square, with a guide and with a moved connection. Match a cylinder with G1 and G2, check their different blend volumes, reverse the ends, and replay the support selection. Reject a cap as support. Continue a spherical wall at its equator and compare each blend volume with the integral of the meridian. Match all four walls of a rectangular rim, diagnose an omitted wall, and join the solid.
- Check smooth interpolation with guides and reject incompatible rail tangents.
- Pick a region in the editor viewport, pick subsequent sections, change a connection using its handle, reorder and restore the profiles, add and remove a guide, apply, edit, pick a rail in the viewport, resolve a conflict, and cancel.

# History

Added editable wall pickers for both solid ends.

Implemented in the native and WebAssembly engines, JavaScript SDK, and editor.
