# Name

Rigid group

# Short Description

Preserve relative placement while allowing common motion.

# Description

Select two or more Parts. Moving one moves the entire group. Ground one member to hold the group in place.

# Scope

Two or more distinct Part occurrences.

# Intent

Preserve relative placement while allowing common motion.

# Inputs

Select occurrences in the assembly.

# Parameters

`assembly.rigidGroup` takes `paths`, optional `name` and `suppressed`. Each path is a complete list of instance IDs. Suppression defaults to false.

Use current transforms. Grounding a member anchors the whole group.

# Preview, results and effects

Maintain relative placement through movement and release it on suppression.

# Topology and references

Follow the [assembly rules](../README.md).

# Errors

Reject duplicates, ancestor and descendant pairs and contradictory anchors.

# Test cases

Two free members have six common and zero internal freedoms. Move either member and check the other follows. Ground one and check movement is blocked. Include the shared checks.

# History

Initial assembly implementation.
