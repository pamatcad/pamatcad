# Name

Loft

# Short Description

Build a solid through two or more closed profiles on parallel planes. Match points to control the twist, or select guide curves to shape the sides between profiles.

# Description

Choose **Solid → Create → Loft**. Pick regions or faces in order. Select a profile row to move it, remove it, or show its connection points. Drag a numbered point along the boundary to match a corner to any position on an edge. Shift-drag moves all free points on that profile together. A rail intersection stays fixed. Escape cancels the current drag. **Auto** restores automatic matching on the selected profile.

Choose **Add rail**, then pick the connected curves for that rail. Add a separate rail for each guide. Shift-click removes a curve from the active rail. When manual connections conflict with guides, **Use rail intersections** restores automatic matching on all profiles.

# Scope

Solid creation and Boolean modification from single-boundary profiles on parallel planes.

# Intent

Control correspondence between sections, including a deliberate twist. Each consecutive pair defines a separate band. The bands may meet at a crease.

# Inputs

Select at least two closed regions of completed sketches or planar body faces. Their planes must be distinct and progress along a common normal in selection order. A profile containing a hole is unsupported. Each reference must resolve in the feature's input scene.

Optional rails are open, connected, unbranched paths of sketch curves or body edges. Each path must cross each profile plane once, on its boundary, in section order. Either traversal direction works. Guide intersections must maintain their cyclic order around the profiles.

# Parameters

`sections` is an ordered array of objects containing `profile` and optional `points`. Each pair in `points` maps a shared correspondence parameter to a position around the section boundary. Both range from 0 inclusive to 1 exclusive. Each boundary edge spans an equal parameter interval. Points must retain cyclic order. Earlier documents with an integer `offset` retain their pairing. The kernel aligns winding, inserts matching splits for differing boundaries, and aligns a circle's automatic points to the first cornered section. A circle paired with a square receives four automatic points. `rails` accepts an array of construction paths.

`mode` supports New body, Auto, Join, Cut and Intersect. The API defaults to New body. The editor initially selects Auto. Boolean modes accept an optional list of target bodies.

# Preview, results and effects

Preview returns a revision for retrieving body proxies and connection-point positions for each section. Apply commits the preview geometry as a new or edited timeline feature. Cancel discards the preview. Section and guide references persist through save, open and replay. A Loft can be copied by a feature pattern.

# Topology and references

Unguided seams connect corresponding points with straight segments. A guided seam follows the selected curve between its intersections, including between stations. Caps and side panels retain persistent face references through sewing, same-domain cleanup and result Booleans. Coplanar bands may share a single surviving face.

# Errors

Invalid profiles, plane order, disconnected or ambiguous rails, conflicting connections, impossible Boolean modes and self-intersecting geometry produce a diagnostic. A failed request publishes no geometry or timeline change.

# Test cases

- Loft a 20 mm diameter circle into two centered 20 mm squares at heights 20 and 40 mm. Advance the last connection by one corner. A slice at 30 mm has side length 14.1421356 mm. Check preview reuse, persistent face keys, save/open, replay and timeline editing.
- Drag a square corner to the middle of an edge and verify the resulting seam, fixed neighbors, and save/reopen. Shift-drag the whole section by a quarter turn and reject crossed connections.
- Guide the same transition with four paths through the quarter-turn midpoints. The 30 mm slice has side length 20 mm. Exercise a partial rail set, conflicting manual matching, and a rail missing a section.
- Join a Loft starting at a planar body face to an explicit target and check the resulting volume.
- Loft aligned square sections in descending order. Confirm that coplanar side panels merge and that a feature pattern preserves volume. Reject a collapsed half-turn, a nonparallel profile and nonmonotone ordering.
- Pick a region in the editor viewport, pick subsequent sections, change a connection using its handle, reorder and restore the profiles, add and remove a guide, apply, edit, pick a rail in the viewport, resolve a conflict, and cancel.

# History

Implemented in the native and WebAssembly engines, JavaScript SDK, and editor.
