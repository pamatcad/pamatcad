# Name

Parts

# Short Description

Create a reusable Part and place linked instances in the assembly.

# Description

Select bodies, finished sketches or custom construction in New Part. Double-click a Part in the navigator to activate it and edit its shared geometry. Move with Create copy and Mirror make linked occurrences. Ground locks an occurrence in its parent.

# Scope

A Part owns modeling geometry in a local coordinate system. An instance places a definition inside the root or another Part.

# Intent

Create a reusable Part and place linked instances in the assembly.

# Inputs

Enter a name and select one or more objects owned by the active parent. Each instance has one parent definition or the document root.

# Parameters

Creation derives the local origin from the center of the input bounds in parent coordinates, using the defining point for an axis or plane. Its axes align with the parent. A Part has one shared definition. Each occurrence has a placement in its parent and its own grounded flag. A transfer records the source and destination occurrence paths so that later replay can preserve the world placement at the transfer boundary.

# Preview, results and effects

Creation groups the selected objects in one timeline entry, preserves their world positions and selects the Part while its parent stays active. Editing an earlier input recomputes the origin. Transfers apply at their timeline position. Geometry shared by a definition appears in each instance. Ground locks a placement.

# Topology and references

Preserve surviving body identities and references through timeline edits.

# Errors

Reject an empty selection, built-in datums, duplicate members, objects outside the active parent, recursive containment, missing Parts, immutable origin transfers and moves of grounded instances.

# Test cases

Move a 10 mm cube to Z=10, group it, and change the preceding Move to Z=15. Verify a Z=20 origin, a Z=15 bottom, placement of a rotated linked copy, and save/reopen. Exercise viewport picks, cancel, edit membership, grounding, activation and navigator ownership. Create nested Parts and multiple instances. Check the bounds of a sketch arc between its endpoints, mixed-member creation and restoration of removed members. Check ownership before and after transfer, independent placement, edit propagation, undo, replay and archive reopening.

# History

2026-12-10: Initial design.
