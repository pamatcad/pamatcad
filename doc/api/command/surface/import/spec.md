# Name

Import

# Short Description

Read open surfaces from STEP or BREP.

# Description

Select a file containing free faces or open shells. Imported sheets remain available for modeling.

# Scope

Surface workspace.

# Intent

Read open surfaces from STEP or BREP.

# Inputs

Supply embedded STEP or BREP bytes and a filename.

# Parameters

Pass `filename` with a `.step`, `.stp`, `.brep` or `.brp` suffix and `base64` file contents. For an existing solid, use Import Solid and select faces with Unstitch.

# Preview, results and effects

Import stores the source in the document. Open faces and shells appear as surfaces. Valid closed shells become solids.

# Topology and references

Follow the [surface lifecycle](../../../surface.md). Retain surviving face references across edits.

# Errors

Invalid or ambiguous inputs and invalid geometry leave committed bodies and history unchanged.

# Test cases

Round-trip a trimmed sheet, a NURBS face and an assembly with open and closed geometry. Check placements, missing files and rebuild. Run the applicable [connected workflows](../../../surface.md#acceptance).

# History

Initial Surface command.
