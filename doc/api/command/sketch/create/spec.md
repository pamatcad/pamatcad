# Name
New sketch

# Short Description
Create a sketch on a plane or planar face. Draw and constrain profiles for solid operations.

# Description
Choose a construction plane or planar face, draw geometry, and finish the sketch to use its closed profiles in operations such as Extrude or Revolve. See [Sketches](../../../../ui/sketches.md) for the editor workflow.

# Scope
Planar sketch creation. The shared [sketch specification](../edit/spec.md) defines geometry and editing behavior.

# Intent
Establish the plane for a new sketch.

# Inputs
See [sketch inputs](../edit/spec.md#inputs).

# Parameters
See the [sketch specification](../edit/spec.md#parameters) and [editor workflow](../../../../ui/sketches.md).

# Preview, results and effects
See [sketch lifecycle](../edit/spec.md#preview-results-and-effects).

# Topology and references
See [sketch references](../edit/spec.md#topology-and-references).

# Errors
See [sketch errors](../edit/spec.md#errors).

# Test cases
- In Solid's Create section, New sketch retains its accessible name and opens sketch creation. Its expanded tooltip shows the description and plane-to-profile illustration.
- New sketch also leads Mesh’s Create and Sketch’s Geometry sections. Verify the same icon, help and availability, no nested creation, and return to the starting workbench after Finish or Cancel.
- Retain the [sketch creation and editing cases](../edit/spec.md#test-cases).

# History
Added command help and an illustration for the existing New sketch action.
