# Name

Drive

# Short Description

Set joint coordinates and solve the mechanism.

# Description

Pick a joint. Drag its arrows or rings, enter values or return home. Choose Stop at boundary to accept a partial movement when the requested pose is unreachable.

# Scope

Joint coordinate motion.

# Intent

Set one or more joint coordinates in one timeline operation.

# Inputs

Choose a joint and its permitted motions. Directions are local to the joint, including its placement adjustment. For ball joints apply rotations in the order Rx, Ry, Rz.

# Parameters

`assembly.drive` takes a `joint` feature ID and either a nonempty `coordinates` object (lengths x, y, z and angles rx, ry, rz), or an available `axis` with exactly one of `distance`, `angle` or `home: true`. Use `home: true` alone to return all unlocked coordinates home. Motion policy follows [Move](../move/spec.md). Omitted `collision` uses the selected joint’s defaults. A Drive override replaces them for that movement. Keep the chosen settings on recorded Drives.

For a ball joint, optional `adjustTilt` names the editable tilt (`rx` or `ry`) in `coordinates`. With Stop at boundary, limit this tilt to the swing cone while preserving the other tilt and twist whenever feasible. The editor records the last tilt changed by typing, sliding or dragging. Changing twist or hovering leaves this choice intact. Exact still rejects unreachable targets.

Use a signed length or unwrapped angle, or return home. Exact rejects unmet targets. Stop at boundary accepts a reachable partial pose.

# Preview, results and effects

After any individual tilt adjustment, interpolate the coordinates together from the committed pose. Stop the entire motion at the first boundary. Return achieved coordinates and limiting condition. Keep permanent limits active.

Check the swept volume including end faces and clearance. A conservative envelope can establish separation for shafts, sliders, balls, slot pins, linked wheels and guided links. Reuse a clear interval only for the same body pair, joint, collision settings and unchanged document within the preview. Keep checking other bodies and use the general sweep whenever clearance is uncertain.

# Topology and references

Follow the [assembly rules](../README.md).

# Errors

Reject missing joint, locked axis, wrong units, impossible or unresolved exact movement.

# Test cases

Drive an inclined cylindrical joint with combined travel and rotation. Verify the transformed body, simultaneous preview, cancellation, common stop fraction, all-axis home, editing, parameter changes, undo, save and replay. Reject empty, mixed, locked or unavailable targets. Check a compound ball motion against the swing cone even when both endpoints are valid.

With a 35 degree cone, set rotation to 90, Tilt 1 to 25 and Tilt 2 to 30. Only Tilt 2 should stop at the boundary. Reverse the tilt order, change twist, switch controls and check formulas, cancellation, Apply, undo and replay. Test both narrow and wide cones, turns with valid endpoints, and synchronized Drive without `adjustTilt`.

Show all unlocked motions as matching fields, sliders and viewport handles. Check hover, drag, formulas, real limits, unrestricted turns, flipped and rotated frames, a translated planar pivot and a tilted ball. Verify that changing one field preserves other edits, including when editing a legacy Drive.

Show one type icon per unsuppressed joint at its reference origin. Verify 38% opacity at rest, full opacity on hover or selection and a blue selection outline. Pick a marker before and after opening Drive. Double-click a movable joint to open Drive with that joint selected. Rigid and locked joints stay visible and cannot start Drive. Check tracking during camera and Part movement, cancel, document switching and reopen.

Use the standard Joint selector to change or clear the selection. Pick from the viewport or Navigator and check the available coordinates. Clearing must reset the preview and disable Apply. Editing a Drive must restore its joint and coordinate.

Drive a hinge with a 110 degree limit to 120. Test a physical stop at 73 degrees and a 100 degree target. A half-turn with clear endpoints must detect an intermediate obstruction. Reverse immediately after a stop. Include the shared checks.

Slide and spin a shaft through a bore with radial clearance. Extend and reverse previews, increase clearance and check a thin end stop. Check that an eccentric cylinder can still strike a wall between clear endpoints.

Check a sliding rectangular shaft, a centered ball and a round pin with simultaneous travel and spin. Include tight clearances, off-center geometry, an obstacle at the end of the slot, a blocked follower and adjacent shoes at a handoff. Compare independent and repeated previews with committed movement.

Drive an eccentric arm past a roller on a separate fixed axle. Increasing clearance must invalidate a clear preview and find the earlier stop. Check the first contact during a half-turn.

Check that a slider preview moves the same solid, sketch and point displays together. Verify cancel restores the pose and Apply refreshes the document before autosave.

On the [tracked assembly](../guidedChain/spec.md), grow, shorten and reverse previews without changing the committed pose. Insert a stop after a clear preview, switch between Off, Detect and Stop, then check that extending a clear prefix finds the obstruction and Apply matches the stopped preview. Benchmark independent and incremental previews and matching commits in the opt-in performance suite.

# History

Initial assembly implementation.
