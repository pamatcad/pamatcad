# Name

Move

# Short Description

Move or rotate selected mesh bodies around a pivot. Enable Create copy to keep the originals.

# Description

Pick mesh bodies and optionally a pivot. Use the handles or enter translation and rotation values. Create copy keeps the originals.

# Scope
Move or copy one or more mesh bodies.

# Intent
Adjust mesh placement independently of import.

# Inputs
Mesh bodies in the active scope and an optional pivot.

# Parameters
Use the shared rigid Move controls with translation and rotation formulas and optional copy.

# Preview, results and effects
Preview is temporary. Apply records one mesh.move operation. Editing restores the entered values.

# Topology and references
Preserve triangle connectivity and share source assets between copies.

# Errors
Reject missing targets, solid targets and invalid placement values.

# Test cases
Hover over Move in the Mesh ribbon and verify the expanded tooltip shows the command description and illustration.

Move one body from a multi-object import, copy and rotate about a pivot, edit translation and verify geometry through replay and reopening. Export the moved mesh as OBJ and verify the source survives cancellation.

Pick a shared vertex on a triangulated panel and verify the Move gizmo uses its original mesh coordinates.

# History
Initial Mesh workspace.
