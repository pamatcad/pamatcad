# Name

Chamfer

# Short Description

Bevel selected solid edges by distance, angle, or throat.

# Description

Open Solid → Edit → Chamfer, select the edges, and choose a sizing mode. Double-click an edge to add its tangent chain. Asymmetric modes highlight the reference faces. **Flip side** reverses the reference face for every selected edge while keeping the dimensions. Timeline Edit restores the selections, edge scope, sides, and formulas.

# Scope

Chamfers on sharp edges of solid bodies. Selected-edge chamfers stop where selected and unselected edges meet. Tangent-chain chamfers size the full contour from its seed.

# Intent

Create a planar or curved bevel with a constant sizing definition and persistent references.

# Inputs

Select one or more sharp body edges in the same scene. Each edge must be shared by two faces. An asymmetric tangent-chain chamfer accepts one seed per contour. The core defaults to the adjacent face with the lexicographically smallest persistent face key. API callers can provide an adjacent `referenceFace` explicitly. Save both supporting faces and the chosen reference face for replay. Deduplicate identical picks and reject conflicting picks or stale and ambiguous references. The API and saved features use tangent-chain behavior when `edgeScope` is absent.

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

- Double-click a slot rim and verify Preview and Apply use four explicit edges without duplicates. Repeat a double-click after Flip side and retain the reference face. When editing a tangent-chain chamfer, keep one seed per contour.

- Drag a distance and an angle in the viewport. Check synchronized formulas, the active grips for each sizing mode, and reversal of both distance controls on Flip side. Reopen and cancel to check handle cleanup.

- Chamfer a vertical edge of a 10 × 10 × 10 mm box using each sizing mode. Check face count, the cross-section or removed volume, stable body identity, and a valid Preview and Apply. For the penetration mode, check the plane and offsets of the right-angle section.
- Reverse the reference face on an asymmetric box chamfer. Check that the bevel orientation reverses while material removal follows the corresponding setbacks. Reject a face that does not bound the seed.
- Chamfer a tangent contour from one seed and check that the bevel continues across the adjoining tangent segment.
- Chamfer one and then two adjacent edges of a slot rim in selected-edge mode. Check that the unselected edges survive, compare the removed material with the full contour, and replay the selected scope after reopening. Verify that asymmetric modes accept adjacent selected edges.
- Chamfer a straight edge that joins a fillet with constant throat. Check the sharp stop and the equivalent equal setback on the right-angle faces.
- Fillet one edge of a 10 mm cube at radius 2 mm. Chamfer the adjoining straight edge with distances 2.5/1 mm, distance 3 mm at 45°, and throat 2 mm with penetration offset 1 mm. Verify section dimensions, the exact endpoint, preserved unselected arc, and Preview, Apply and cache-free replay. Reject a throat equal to its offset. With the straight edge and arc both selected, verify the straight and curved bevel meet at the tangent junction without a stop face when their setbacks match and the radial setback is less than the fillet radius.
- Apply a 1.5 mm constant throat to the straight edge between two 1 mm-radius fillet arcs. Check that the bevel stops at both ends, keeps both arcs, removes the expected triangular prism, and replays from a cache-free archive.
- Apply a 2 mm constant throat to the straight side and top edges on either side of an unselected fillet arc. Check that the arc survives, the two cuts remove the expected volume including their overlap, and replay preserves the result.
- Apply a 2 mm constant throat to only a quarter-circle edge at the end of a 1 mm convex fillet. Check the cone apex, retained neighboring edges, removed volume and cache-free replay.
- Chamfer the end contour of a box with three connected 1 mm fillets using an equal 1 mm setback. Check both cone apices in Preview, the removed volume and cone faces after Apply, and repeatability after cache-free reopen and replay.
- Exercise formula updates, edit rollback, generated and surviving face references, cached and cache-free reopen, forced replay, and public command replay. Check that a later independent feature evaluates after a failed chamfer.
- In the editor, select two edges in an asymmetric mode. Check that one Flip side button reverses both highlighted faces, keeps the formulas, and restores the saved side in timeline Edit. Edit and apply a constant-throat chamfer in the native editor.

# History

Initial solid Chamfer through the OCCT chamfer builder.
