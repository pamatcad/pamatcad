# Name

Simplify Mesh

# Short Description

Reduce the polygon count of one mesh body. Choose Adaptive to preserve surface detail or Uniform for more evenly sized triangles.

# Description

Choose a target count. Adaptive favors detail in curved areas. Uniform favors more evenly sized triangles. Boundary and sharp edge protection or a deviation limit may keep the count above the target.

# Scope
One mesh body with more than 100 triangles.

# Intent
Reduce scan complexity while retaining the original import for editing.

# Inputs
Select a mesh body from the scene or navigator.

# Parameters
The target defaults to half the current count, clamped to the greater of 100 or 1% rounded up. Preserve boundaries and sharp edges (45 degrees) by default. Optionally limit estimated deviation in mm, optimize vertex positions or prune isolated fragments.

# Preview, results and effects
Preview replaces the selected geometry temporarily. Apply updates that body with one editable mesh.simplify feature. Diagnostics compare open edges, non-manifold edges and edge-connected components.

# Topology and references
Retain placement and body identity. Vertex indices can change. Simplification does not repair input defects or guarantee watertight output.

# Errors
Reject missing bodies, solids, invalid settings and outputs below the minimum.

# Test cases
Hover over Simplify Mesh in the Mesh ribbon and verify the expanded tooltip shows the command description and illustration.

Simplify one moved mesh, cancel, apply, undo, redo, edit, replay and reopen. Check count bounds, protected boundaries, diagnostics on non-manifold input, retention of disconnected fragments without pruning, and that other bodies and original import remain unchanged.

# History
Initial Simplify Mesh command.
