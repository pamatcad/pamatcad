# Name

Position

# Short Description

Save and recall assembly positions.

# Description

Enter a name to save a position. To recall one, select the saved position and preview the result.

# Scope

Assembly pose.

# Intent

Save and recall assembly positions.

# Inputs

Choose a named position or capture the current pose.

# Parameters

`assembly.position` takes a nonempty `name` and optional `restore` feature ID. Omit `restore` to capture. Recall solves the target pose without checking an approach route.

Store independent placements and joint travel including winding.

# Preview, results and effects

Restore the requested pose after validating active constraints. No permanent lock.

# Topology and references

Follow the [assembly rules](../README.md).

# Errors

Reject stale references and unreachable poses.

# Test cases

Capture, move, restore, move again and test recall after changing a limit. Include the shared checks.

# History

Initial assembly implementation.
