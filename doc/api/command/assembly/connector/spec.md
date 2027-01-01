# Name

Joint origin

# Short Description

Save a connector for multiple assembly relationships.

# Description

Pick the origin, then choose optional Z and X references on the same Part. Give the frame a name to use it in a joint or constraint.

# Scope

Reusable occurrence-local coordinate system.

# Intent

Save a connector for multiple assembly relationships.

# Inputs

Pick a frame or reference geometry, optionally with a primary and secondary direction.

# Parameters

`assembly.connector` takes a nonempty `name`, an `origin` reference and optional `z` and `x` direction references. Use `{connector: featureId}` to reuse it. All references belong to a single occurrence.

Store origin and a normalized Z axis. Project X perpendicular to Z, derive Y by the right-hand rule.

# Preview, results and effects

Show the resolved frame and re-evaluate dependents on edit.

# Topology and references

Follow the [assembly rules](../README.md).

# Errors

Reject coincident defining points, parallel axes and unresolved picks.

# Test cases

Pick an origin using Align's face, hole and edge markers. Verify the selected origin remains visible while setting directions and disappears on cancel.

Check rotated datum, edge center, cylindrical face, planar face, flipped orientation, invalid axes and reuse after reopening. Include the shared checks.

# History

Initial assembly implementation.
