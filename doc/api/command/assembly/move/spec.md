# Name

Assembly Move

# Short Description

Move occurrences within the assembly’s remaining freedoms.

# Description

Select Parts and drag the arrows or rotation rings, or enter values. Choose a pivot and coordinate system. Check the collision setting before applying.

# Scope

Interactive placement.

# Intent

Move occurrences within the assembly’s remaining freedoms.

# Inputs

Select occurrences, pivot and Local, Parent or World basis.

# Parameters

`assembly.move` takes `paths`, three-component `translation` and `rotation` arrays, an optional `pivot` reference and `space` (`local` by default, `parent` or `world`). Rotate X, Y, Z in order around the chosen pivot, then translate. The default pivot is the first occurrence origin. Interactive translations on a fixed guide project onto its allowed directions.

For Move and Drive the API defaults to `reach: "exact"`. The editor selects `stopAtBoundary` initially, accepting partial travel at a limit, constraint or contact. For an exact request any unmet target rejects the command. The optional `collision` accepts `mode` (`stop` by default, `detect` or `off`) and a nonnegative `clearance` (default zero). See [solid interference](../interference/spec.md) for supported geometry.

# Preview, results and effects

Preview solved occurrence matrices. Capture records one action. Revert discards the preview.

# Topology and references

Follow the [assembly rules](../README.md).

# Errors

Reject grounded or unreachable exact targets and unverified blocking moves.

# Test cases

Test free and constrained translation and rotation, dragging, a different pivot, multiple Parts and a rotated parent. Check cancellation, collision stopping, tangent motion, reversal and undo. Move a slider diagonally in interactive mode and compare the projected travel to an exact rejection. Include the shared checks.

# History

Initial assembly implementation.
