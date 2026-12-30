# Name

Drive

# Short Description

Set one joint coordinate and solve the mechanism.

# Description

Choose a joint and a coordinate. Enter a target or return home. Choose Stop at boundary to accept a partial movement when the requested value is unreachable.

# Scope

Joint coordinate motion.

# Intent

Set one joint coordinate and solve the mechanism.

# Inputs

Choose a joint and a permitted coordinate.

# Parameters

`assembly.drive` takes a `joint` feature ID, an available `axis` and exactly one of `distance`, `angle` or `home: true`. Motion policy follows [Move](../move/spec.md).

Use a signed length or unwrapped angle, or return home. Exact rejects unmet targets. Stop at boundary accepts a reachable partial pose.

# Preview, results and effects

Return achieved coordinate and limiting condition. Keep permanent limits active.

# Topology and references

Follow the [assembly rules](../README.md).

# Errors

Reject missing joint, locked axis, wrong units, impossible or unresolved exact movement.

# Test cases

Drive a hinge with a 110 degree limit to 120. Test a physical stop at 73 degrees and a 100 degree target. A half-turn with clear endpoints must detect an intermediate obstruction. Reverse immediately after a stop. Include the shared checks.

Drive an eccentric arm past a roller on a separate fixed axle. Increasing clearance must invalidate a clear preview and find the earlier stop. Check the first contact during a half-turn.

Check that a slider preview moves the same solid, sketch and point displays together. Verify cancel restores the pose and Apply refreshes the document before autosave.

On the [tracked assembly](../guidedChain/spec.md), grow, shorten and reverse previews without changing the committed pose. Insert a stop after a clear preview, switch between Off, Detect and Stop, then check that extending a clear prefix finds the obstruction and Apply matches the stopped preview. Benchmark independent and incremental previews and matching commits in the opt-in performance suite.

# History

Initial assembly implementation.
