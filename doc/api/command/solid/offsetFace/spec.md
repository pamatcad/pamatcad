# Name

Offset Face

# Short Description

Move selected faces along their outward normals by a signed distance. Positive adds material and narrows holes. Negative removes material and widens holes.

# Description

Choose **Solid → Edit → Offset Face**. Click each face to include it. Click a selected face again to remove it. Enter a distance or a length formula such as `wall_thickness / 2` and apply the preview.

# Scope

Edit one or more existing solids. All selected faces share one distance.

# Intent

Change a wall position or hole diameter while adjoining faces extend or trim to meet the offset surface.

# Inputs

Select at least one body face. Faces may belong to different bodies. Repeated selections of the same face count once.

# Parameters

`solid.offsetFace({ faces, distance })` accepts persistent face references and a signed length formula in document units. The magnitude must exceed modeling tolerance.

# Preview, results and effects

Preview shows the affected bodies. Apply records one editable timeline feature. Parameter changes and replay reevaluate its distance.

# Topology and references

Each body keeps its identity. Surviving faces retain their source references through trimming and same-domain cleanup.

# Errors

A missing face, invalid expression, collapsed radius, or offset that cannot form a valid solid rejects the operation for every selected body.

# Test cases

- Offset the top and side of a box together. Verify preview isolation, signed dimensions, stable face references, parameter edits and save/open replay.
- Offset a hole wall in both directions. Check volume and reject a distance that reaches or exceeds its radius.
- Offset faces on two bodies. Verify one feature updates both and a failed edit preserves both.
- Open the editor tool before the pattern buttons, check its illustration, select faces, enter a formula, apply and edit the timeline entry.

# History

Available in the native and WebAssembly engines, editor and JavaScript SDK.
