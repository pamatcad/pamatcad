# Name

Joint

# Short Description

Define allowed relative motion between two occurrences.

# Description

Choose a motion type and two references. Place brings the frames together. As built uses the current pose. Enter limits only for the coordinates you want to restrict.

# Scope

Part kinematics.

# Intent

Define allowed relative motion between two occurrences.

# Inputs

Two distinct connectors A and B. Prefer moving A. Use B as the reference frame.

# Parameters

`assembly.joint` takes `a`, `b`, `type`, optional `placement` (`place` by default or `asBuilt`), `name`, `flip`, `rotation`, `offset`, `coordinates`, `maxSwing`, `collision` and `suppressed`. For each available coordinate use `initial` (default zero or the lock value), `min`, `max`, `home` (default initial) and `lock` as needed. Place applies a flip around X, then rotation and offset along Z. As built uses the current pose and B as the pivot, rejecting extra offsets or flips.

For movable joints, set the default Drive collision mode and nonnegative clearance with the same `collision` options as [Move](../move/spec.md). Without defaults use Stop at contact and zero clearance. Setting a default does not check the initial placement.

Place mates connector frames with optional flip, angle and offset. As built preserves the relative placement and uses the selected pivot. Rigid leaves no freedom. Revolute allows Rz, slider Z, cylindrical both, planar X/Y/Rz, ball three rotations, pin-slot X/Rz. Use independent limits, home, lock and initial values. Ball accepts an optional maximum swing angle from 0 to 180 degrees between the reference and moving Z axes. Twist around Z remains free unless limited. A zero cone locks X and Y tilt. Missing bounds are free. Preserve turn count.

# Preview, results and effects

Solve the connected mechanism. Report remaining freedoms and redundant relationships.

# Topology and references

Follow the [assembly rules](../README.md).

# Errors

Reject reversed limits, out-of-range values, unsupported axes, incompatible fixed placements, degenerate frames and inconsistent loops.

# Test cases

Create and edit a joint with collision defaults. Check selection, double-click, a per-Drive override, parameter rename, replay and reopening. Verify old joints use Stop at contact with zero clearance. Reject negative clearance.

Pick A and B on linked occurrences using the same face and edge markers as Align. Keep A visible while picking B. Check the preview, cancel, edit and marker cleanup.

Test a ball with 30 degree maximum swing, a 360 degree tilt request in both Move and Drive, free twist, a zero cone, invalid initial and home values, and a formula-driven cone. Test each kind, limits, flip, offsets, copying, rotating parent and multiple turns. A hinge at 90 degrees maps (100,0,0) to (0,100,0). A four-bar has one internal freedom. Test a slider-crank with crank 20 and rod 80 at 0, 90 and 180 degrees for slider X of 100, √6000 and 60. Test a direct 360 degree Move against a 110 degree hinge stop, a half turn and a full turn without stops. Check the turn count after reopen and confirm removing a referenced occurrence is rejected atomically. Include the shared checks.

# History

Initial assembly implementation.
