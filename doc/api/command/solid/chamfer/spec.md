# Name

Chamfer

# Short Description

Bevel solid edges with an editable setback, angle or throat.

# Description

Open Solid → Edit → Chamfer, select the seed edges, and choose a sizing mode. Asymmetric modes highlight the reference face for each seed. Use **Flip side** to switch to the other face while keeping the dimensions. Preview shows the bevel across the tangent contours. Apply updates the selected bodies. Timeline Edit restores the selections, sides, and formulas.

# Scope

Chamfers on sharp edges of solid bodies. OCCT propagates each seed along its tangent contour. Each contour has one sizing definition.

# Intent

Create a planar or curved bevel with a constant sizing definition and persistent references.

# Inputs

Select one or more sharp body edges in the same scene. Each edge must be shared by two faces. Asymmetric modes use one seed per tangent contour. The core defaults to the adjacent face with the lexicographically smallest persistent face key. API callers can provide an adjacent `referenceFace` explicitly. Save both supporting faces and the chosen reference face for replay. Deduplicate identical picks and reject conflicting picks or stale and ambiguous references.

# Parameters

Length and angle fields accept document formulas and follow the shared unit rules. All lengths are finite and positive. The distance-angle mode requires an angle strictly between 0° and 180°.

| Type | Parameters |
| --- | --- |
| `equalDistance` | `distance` gives the setback on both faces. |
| `twoDistances` | `distance1` is measured on the reference face and `distance2` on the other face. |
| `distanceAngle` | `distance` and `angle` are relative to the reference face. |
| `constantThroat` | `throat` gives the perpendicular depth in a symmetric section. |
| `throatWithPenetration` | `offset` defines the inward offset of the reference face. `throat` must exceed `offset`. |

# Preview, results and effects

Use the shared Preview, Apply and edit lifecycle. Evaluate all selected bodies before publication and preserve body IDs. Failed previews and edits leave committed state intact. During replay, record feature failures and continue evaluating subsequent features.

# Topology and references

Track modified and surviving faces through OCCT history. Name generated bevel and corner faces from their supporting faces. Preserve this history through repair and same-domain unification. Each result must be one valid solid per affected body.

# Errors

Report invalid formulas, distances, selections and incompatible chamfer geometry without publishing partial output. Surface the feature error in the editor and timeline.

# Test cases

- Chamfer a vertical edge of a 10 × 10 × 10 mm box using each sizing mode. Check face count, the cross-section or removed volume, stable body identity, and a valid Preview and Apply. For the penetration mode, check the plane and offsets of the right-angle section.
- Reverse the reference face on an asymmetric box chamfer. Check that the bevel orientation reverses while material removal follows the corresponding setbacks. Reject a face that does not bound the seed.
- Chamfer a tangent contour from one seed and check that the bevel continues across the adjoining tangent segment.
- Exercise formula updates, edit rollback, generated and surviving face references, cached and cache-free reopen, forced replay, and public command replay. Check that a later independent feature evaluates after a failed chamfer.
- In the editor, select an edge, preview the automatic side, and flip it. Check the highlighted face, unchanged formulas, and restored side in timeline Edit. Edit and apply a constant-throat chamfer in the native editor.

# History

Initial solid Chamfer through the OCCT chamfer builder.
