# Name

Shell

# Short Description

Hollow a solid. Remove faces to make openings or keep the entire exterior closed.

# Description

Choose **Solid → Edit → Shell** and select a body. Pick faces to remove or enable **Hollow without openings**. Set wall thickness and direction. Enable **Internal fillet** or **External fillet** to round wall intersections with a specified radius. Expand **Individual wall thickness** to override a retained wall.

# Scope

Edit one solid in place.

# Intent

Create open containers, through cavities or sealed hollow bodies.

# Inputs

Select one body. All faces must belong to it. Supply distinct removal faces for an open shell, or none for a sealed shell. Only retained faces can have thickness overrides, once per face. Tangent walls must have compatible offsets.

# Parameters

`core.solid.shell({ body, hollow, faces, direction, thickness, outsideThickness, corners, internalFillet, externalFillet, walls })` accepts positive length formulas greater than modeling tolerance. The editor starts at 2 mm. Direction defaults to `inside` (preserves exterior), or `outside` (preserves interior). For `both`, thickness is the inward distance and outsideThickness is required for the outward distance. Each optional walls entry contains face, thickness and, for both sides, outsideThickness. New shells use `sharp` joins. Editing preserves `rounded` joins from existing features. Hollow defaults to false.

Optional `internalFillet` and `externalFillet` are radius formulas, disabled by default. Each enabled radius overrides automatic corner joins on its side only. Fillets include wall-to-base intersections and leave the opening rim sharp. Radii can change local wall thickness at corners.

# Preview, results and effects

Preview leaves the input unchanged. Apply updates the selected body in one editable feature. Checking Hollow hides and temporarily excludes the removal selection. Unchecking restores it within the tool. Changing bodies clears all face picks.

# Topology and references

Keep the body identity, surviving wall references and opening rims. Name new walls from their source faces and rounded transitions from adjacent faces. Publish one repaired, validated solid with redundant boundaries merged.

For uniform inward shells at tangent fillets, planar openings can extend from the matching inner faces. Shared edges and corners in this fallback require perpendicular opening planes. The retained walls must form a single solid.

# Errors

Report a missing cavity separately when an inward offset returns a valid solid without removing volume.

InvalidParameter for inconsistent selections, nonpositive dimensions, collapsed offsets, or a requested fillet with no eligible edges. Missing references and kernel failures report a feature error without publishing partial output. Replay continues past failed features.

# Test cases

- Build a G1 loft from a 151 × 71 mm rounded rectangle (R21, Z 5) to a Ø63 mm circle (X 42, Z 78). Open both ends 3 mm inward. Check preview isolation, one solid, both rim areas, volume and replay.
- Check the rim thickness grip, wall overrides, and both opposing arrows on a sealed body. Verify linked viewport values, restored editing and cleanup on Cancel.

- On a 10 mm cube measure open, through and sealed volumes, inside, outside and two-sided offsets, independent bottom thicknesses and rounded transitions. Verify stable face selection and merged rims.
- Check preview isolation, Apply, parameter rename, editing, save/open and repeat replay with downstream references.
- Reject missing, foreign, repeated and conflicting faces, missing or invalid distances, excessive thickness and collapsed radii. Verify that a thinner wall works on the cylinder and that failed edits preserve the committed body.
- Verify ribbon, tooltip, viewport body and face picking, Hollow toggling, changing bodies, wall controls, Apply, Cancel and timeline editing in the browser.

- Measure internal, external and combined fillets on a box with a side opening. Check planar rim area, rounded corners on the opposite side, through openings and sealed cavities. Verify measured volumes for independent radii, preview isolation, failed edits, formula updates, face identity and replay.
- On the three-fillet box, remove the positive X end (Face 7), offset inward by 0.2 mm and round the cleaned inner wall intersections. Verify small radii, the rim and replay.
- On the same box, remove only the top plane (Face 5) at 0.1 mm inward. Preserve all three exterior fillets, verify the opening, volume and references after save and replay, and reject a collapsed radius without changing the solid.
- Remove the top and bottom planes (Faces 5 and 2) together in either order. Verify both rims, the through volume, unchanged exterior fillets and stable face references on edit, save and replay.
- Add one, two and three adjacent side openings to the through shell. Verify the shared edges and corners leave no strips, replay preserves the faces, and disconnected edits fail without changing the solid.
- On a cylindrical cup, fillet the circular base intersections and verify the opening area. Removing both ends leaves only seams and rims, so a fillet must report no eligible edges.
- Open both caps of the merged circular Sweep along the intersected fit splines. Reject a collapsed bore. At 0.2 mm inward, verify preview isolation, two continuous walls and two rims, their areas, volume and stable references after replay and reopening.
- In the editor, toggle each radius, check the open preview, apply a sealed two-sided shell and reopen it with both radii intact.

# History

Initial Shell operation.
