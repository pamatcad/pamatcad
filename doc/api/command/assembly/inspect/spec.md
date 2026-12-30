# Name

Assembly inspection

# Short Description

Inspect current placements, joint coordinates and freedom.

# Description

Use `assembly.inspect` to read the current mechanism at the active timeline position without starting a move.

# Scope

Read-only assembly query.

# Intent

Inspect current placements, joint coordinates and freedom.

# Inputs

A scene at its current timeline position.

# Parameters

`assembly.inspect` takes `sceneId`.

The scene ID selects the document. Joint coordinates are keyed by the creating feature ID.

# Preview, results and effects

Return occurrence-local placements, joint frames in world coordinates, unwrapped coordinates and total instantaneous freedom. The result includes free rigid motion. A unilateral limit still allows motion away from the limit. No history entry.

# Topology and references

Follow the [assembly rules](../README.md).

# Errors

Report broken references and inconsistent constraints.

# Test cases

Query an empty assembly, then a linked mechanism before and after Drive. Verify no timeline changes and compare restored positions. Use the headless MCP CLI to place a 400 mm³ extruded Part on a slider, drive to 7 mm, save and reopen the same geometry, and query the stored coordinate and unchanged volume. Include the shared checks.

# History

Initial assembly implementation.
