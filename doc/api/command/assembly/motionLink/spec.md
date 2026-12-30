# Name

Motion Link

# Short Description

Couple the rotations of two revolute joints.

# Description

Choose a driver and a follower. Enter the number of follower turns per driver turn. Use a negative ratio for opposite directions. Add a phase angle to adjust the initial orientation.

# Scope

Persistent rotational coupling.

# Intent

Keep wheels synchronized across multiple turns and reversal.

# Inputs

Two distinct active revolute joints.

# Parameters

`assembly.motionLink` takes `driver` and `follower` joint IDs, a nonzero scalar `ratio` and an optional angle `phase` (default zero). Follower rotation equals driver rotation times ratio plus phase. Both values accept expressions. Optional `name` and `suppressed` follow Joint.

# Preview, results and effects

Keep angular winding. The relationship can be driven from either joint. Respect both joints' limits. Preview all affected occurrences.

# Topology and references

Follow the [assembly rules](../README.md).

# Errors

Reject missing or incompatible joints, zero ratios, cycles and impossible targets.

# Test cases

Test ratio expressions, changing driver, edit, suppress, resume, signed ratios, phase, back-driving, multi-turn drives, follower limits, redundant and cyclic input, wrong joint kinds, undo, replay, and one pitch of a guided track. Include the shared checks.

# History

Initial revolute coupling.
