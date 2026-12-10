# Name

Split Body

# Short Description

Divide one solid using planes or faces and keep every piece.

# Description

Open Solid → Edit → Split Body. Pick a body and one or more cutting tools. Preview shows the resulting bodies and Apply commits them.

# Scope

Construction planes, planar faces, and curved faces may be mixed in one split. Planar tools use the full supporting plane. Curved faces use their existing shape and extend along that surface when they need more coverage across the original target.

# Intent

Partition all material in the target into separate solids while preserving the geometry of each cut.

# Inputs

Select one target solid and at least one distinct cutting tool in the same scene. A tool is a construction plane or a single body face.

# Parameters

None.

# Preview, results and effects

Preview and Apply keep every resulting solid. The largest piece keeps the target body ID. Equal-volume pieces are ordered by centroid and bounds. Source bodies used only as cutters stay unchanged. Repair, validate, and optimize faces within each piece while preserving the split between pieces.

# Topology and references

Preserve surviving source-face references and name new cut faces by cutter and output piece. Re-evaluate the feature and its references during replay.

# Errors

Report missing or ambiguous inputs and cutters that fail to divide the target. An invalid result leaves the pre-feature state intact. During replay, record feature failures and continue evaluating subsequent features.

# Test cases

- Split a 10 mm cube with two perpendicular construction planes offset by 5 mm. Preview and Apply four 250 mm³ bodies, retain the original body ID on one, and verify inherited and newly named faces and their references through cache-free replay. Edit one cutter and verify the feature and surviving body IDs persist.
- Split a 10 mm cube with the planar face of a smaller body whose face ends outside the target footprint. Verify the supporting plane cuts across the cube and the source body stays unchanged. Combine that face with a construction plane in the same operation.
- Extrude a wavy spline boundary from z = 0 to z = 5 next to a 10 mm cube. Use its curved side as a cutting tool. Verify the source face stops at the cube midpoint and the curved cut extends up to z = 10. Keep both pieces, conserve 1,000 mm³, preserve the source body, and verify cut face references through cache-free replay. Add a plane at z = 5 and verify the wave still extends through the upper half to produce four pieces.
- Tangent and missed plane cuts return an error without adding a feature or changing committed bodies. Replay a saved feature with a broken cutter and verify a later independent feature still evaluates.
- In the editor, verify the expanded Split Body ribbon tooltip shows the illustration. Pick a body and two construction planes, inspect the four-piece preview, apply, and reopen the same selections through timeline Edit.

# History

Initial Split Body command through OCCT Splitter.
