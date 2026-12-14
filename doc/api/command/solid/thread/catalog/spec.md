# Name

Thread catalog

# Short Description

List the built-in thread families and suggested sizes.

# Description

Query the available family IDs, section forms, nominal size pairs and sources for [Thread](../spec.md).

# Scope

Read-only catalog query.

# Intent

Populate the family and size selectors.

# Inputs

An empty object. No scene is required.

# Parameters

None.

# Preview, results and effects

Returns `ThreadFamily[]`. Diameters and pitches are in millimeters, including those for inch series. Families with no size presets take dimensions directly.

# Topology and references

N/A for a read-only query.

# Errors

Unknown request fields are invalid.

# Test cases

Check the printing series includes diameter 8 mm and pitch 2.25 mm. Verify that every family has a unique ID and that presets have positive dimensions.

# History

Implemented `solid.thread.catalog` and `core.solid.threadCatalog()`.
