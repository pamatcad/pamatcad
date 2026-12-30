# Name

Subassembly flexibility

# Short Description

Allow independent internal movement in a linked subassembly.

# Description

Select a subassembly and enable Flexible to move its children independently in this occurrence. Turn it off to keep their current relative positions.

# Scope

Occurrence-specific behaviour.

# Intent

Allow independent internal movement in a linked subassembly.

# Inputs

Choose a nested assembly occurrence.

# Parameters

`assembly.flexibility` takes `path` and a `flexible` flag. A rigid occurrence moves as a unit. A grounded child follows its parent even when flexible.

Rigid by default. Flexible exposes child motion at the selected path.

# Preview, results and effects

Keep shared geometry. Freezing preserves the current relative pose.

# Topology and references

Follow the [assembly rules](../README.md).

# Errors

Reject missing paths and invalid hierarchy.

# Test cases

Set two linked cylinders to 10 and 35 mm. Verify independent strokes, common geometry updates, local grounding and mirrored copies. Include the shared checks.

# History

Initial assembly implementation.
