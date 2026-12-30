# Name

Interference

# Short Description

Find intersections and clearance violations.

# Description

Check the entire assembly or choose Parts to check against the rest. Set a clearance to also find pairs closer than the required gap.

# Scope

Read-only solid inspection.

# Intent

Find intersections and clearance violations.

# Inputs

Check all closed solids, including hidden bodies, root geometry and linked copies. Meshes, sheets, sketches and construction are outside this solid-only check. Select one or more occurrences to check those occurrences and their descendants against all solids, including each other.

# Parameters

`assembly.interference` takes `sceneId`, optional `paths` and a nonnegative `clearance` formula, default zero. Numeric clearance is in millimetres. Include gaps up to clearance plus 0.0000001 mm.

# Preview, results and effects

Return each pair once, with full occurrence keys `a` and `b` (empty for root bodies), body IDs, closest world points, unsigned gap in millimetres and common volume in cubic millimetres. Positive volume indicates interference. A zero gap with zero common volume indicates contact. Never change geometry, selections or history.

Move and Drive use the same solid geometry. Off skips checks. Detect reports the first obstruction while continuing. Stop bounds the requested motion before penetration or loss of clearance. Bodies moving together are allowed. A touching pair can separate or move along a separating plane. Stop blocks an initial overlap if the pair would change its relative position. Use Detect for deliberate repositioning and recheck afterwards. Keep the last clear side of a moving contact bracket within 0.00001 mm for regular motion.

# Topology and references

Follow the [assembly rules](../README.md).

# Errors

Reject negative clearance, empty selection, duplicate paths and missing or solid-free paths. A failed geometry check or an unresolved motion interval must prevent a checked commit.

An exact-fit cylindrical shaft can rotate and translate axially in a straight bore. Check the entire swept cylinder against the housing and any other obstacles. Report unresolved persistent contact for unsupported surfaces once 16 contact intervals reach the spatial tolerance without proving separation.

For rotation about a fixed shaft axis at zero clearance, allow a shoulder or arm to slide on the housing face if all material outside the cylinder stays beyond the housing's axial span and the full cylinder clears the housing. Keep all other pair checks active.

# Test cases

Check coincident and linked 10 mm cubes with X separation 8, 10 and 10.5 mm for 200 cubic mm interference, touching and 0.5 mm clearance. Check selected against all, invalid scopes, negative and formula clearance, no history mutations and independent paths. Test a solid entirely inside another, and a solid in a cavity.

Cross a 0.1 mm wall in one long move with clear endpoints. Compare exact, Detect, Stop and a 2 mm clearance. Check preview isolation, undo, replay, initial overlap, sliding along a touching wall and reversing from contact. Verify simultaneous contact with two walls, including a mirrored copy. Rotate a radial arm through a full turn around an obstacle and verify intermediate contact even though the endpoint matches the starting pose. Drive the same hinge beyond its limit and return home. Include the shared checks.

Rotate an exact-fit 4 mm diameter shaft a full revolution inside a bore, then slide it axially. Verify a thin end stop still prevents tunnelling and the shaft can reverse.

Drive a shaft with an integral rectangular arm resting flush on a bored plate. Verify a full turn, reverse, Detect, positive clearance and a separate stop in the path of the arm. Check that real overlap cannot be skipped.

# History

Initial solid-only inspection, swept broad phase and adaptive refinement for Move and Drive. Motion bounds cover translation and regular arcs. Coupled mechanisms use solved intermediate poses and have no general interval certificate.
