# Name

Loft

# Short Description

Connect successive open or closed sections.

# Description

Pick profiles in order. Click a curve to start a section and Shift-click to add or remove curves in that row. Reorder or reverse sections and choose G0, G1 or G2. At a free edge, G1 follows the adjoining face and G2 also matches its curvature. On a shared edge, pick the face to follow. Drag numbered connections to adjust matching. Shift-drag moves free points together. Auto restores automatic matching. Add separate rails to guide the surface.

# Scope

Surface workspace.

# Intent

Connect successive open or closed sections.

# Inputs

Use at least two connected sections, all open or all closed. Each section is a sketch region, planar face with one boundary, or chain of sketch curves or body edges. Rails must cross each section once in order.

# Parameters

Each row of `sections` accepts `profile` or `curves` with optional `reverse`. Set `continuity` to `g0` (default), `g1` or `g2`. Connection `points` and `rails` follow [Loft matching](../../solid/loft/spec.md#parameters). Open sections retain both endpoints at 0 and 1. For two parallel straight body edges without rails, connection points or explicit directions, pair corresponding ends automatically. Keep the resolved directions for editing and replay. Reverse section overrides this pairing. Rail intersections stay fixed. G0 fixes position only. At a G1 or G2 end made of body edges, a free edge uses its only adjoining face. For shared edges, supply the chosen face at the corresponding index of `supports`, using `null` for automatic entries. When travel has no component across a single supported boundary, an unguided blend extends outward from that boundary. Sketch and profile ends use the profile normal or projected travel for a straight line. Interior conditions join the neighboring loft spans. The legacy `smooth` setting remains readable.

# Preview, results and effects

Preview shows the uncapped surface and connection points. Apply records one editable operation. Cancel discards the preview.

# Topology and references

Follow the [surface lifecycle](../../../surface.md). Retain surviving face references across edits.

# Errors

Invalid or ambiguous inputs and invalid geometry leave committed bodies and history unchanged.

# Test cases

Loft two open lines and coaxial circles of radii 10 and 15 mm spaced 30 mm apart. Check the ruled frustum and a smooth transition. Check tilted faces, multiple sections, G0/G1/G2, reordering, free and fixed connections, drag, reversal, and multiple rails. Reject incompatible sections, crossed connections and ambiguous rails. Bridge a 90° cylindrical opening and measure end tangents and curvature, including reversed edges and different conditions at each end. Check a multi-edge boundary, a mixed sketch and edge chain, and a shared edge with either support. Reject missing or unrelated supports. Unstitch a 10 mm cube and delete the top and one side. Loft between the exposed parallel upright edges in either order. Check automatic matching, manual reversal, a flat 100 mm² G0 side, an outward G1 blend tangent to both walls and G2 with zero normal curvature at both walls. Verify preview, Apply, edit, save and replay. Compare preview, edit, save and replay with legacy sections. Run the applicable [connected workflows](../../../surface.md#acceptance).

# History

Surface Loft shares Solid Loft’s profile matching, continuity and rail controls. Open sections keep both endpoints fixed.
