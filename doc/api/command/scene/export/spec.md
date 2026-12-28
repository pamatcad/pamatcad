# Name

Export geometry

# Short Description

Write committed CAD solids or tessellated meshes to interchange files.

# Description

Export bodies and placed parts from the current scene as STEP, BREP, STL, OBJ, or 3MF.

## Scope

Read-only export of committed bodies at the current timeline position.

## Intent

Exchange solid geometry with CAD tools or send a tessellated mesh to downstream tools.

## Inputs

The scene and one scope. **All** includes every placed body, **Selected** includes the specified bodies and part occurrences, and **Visible** excludes hidden bodies and descendants of hidden occurrences. A part target includes its descendants. A body target with an occurrence identifies one placement. Without an occurrence it includes every placement of that body. Overlapping targets include each body occurrence once. Occurrence paths contain the instance IDs separated by `|`, with a leading `|`.

The existing optional `bodies` list selects flat body geometry and cannot be combined with a scope. STEP requests without scope or schema retain the legacy flat writer.

Scoped STEP and BREP exports skip meshes and require at least one solid. STL, OBJ, and 3MF tessellate every solid in scope and include the existing meshes.

## Parameters

- `mesh.surfaceDeviationMm` and `mesh.angularDeviationDegrees` accept length and angle formulas evaluated at export time.
- STEP accepts AP242 or AP214. Scoped exports default to AP242.
- BREP accepts text or binary encoding and defaults to text.
- STL accepts text or binary encoding and defaults to binary.
- STL, OBJ, and 3MF accept positive surface deviation in millimeters and angular deviation greater than 0° and at most 180°. Defaults are 0.1 mm and 12°. The editor offers Low poly (0.5 mm, 25°), Medium (0.1 mm, 12°), High (0.02 mm, 5°), and Custom.

## Preview, results and effects

Returns a file as bytes and a media type. The editor saves one file and remembers the last successfully exported mesh format. The Navigator uses the clicked row or its current multi-selection. Edit → Export adds the scope selector.

The Navigator offers Export Solid only on solids and parts containing solids. Edit → Export → Solid requires a placed solid in the scene. Both formats default to Selected when there is a selection and All otherwise. The solid export panel warns when the scope includes meshes and disables export when it contains no solids.

## Topology and references

STEP preserves part hierarchy and placements. BREP stores separate solids in one compound when multiple bodies are exported. Meshes are newly tessellated from the committed solids and use millimeter coordinates. OBJ and 3MF use distinct named objects. 3MF records the unit and requires closed, consistently oriented meshes.

## Errors

Return an error for an empty scope, missing target, incompatible format options, invalid deviation, or failed geometry conversion.

## Test cases

- Match the triangle count from Tessellate with the same parameterized precision and reject a length supplied in degrees.
- Round-trip both STEP schemas and both BREP encodings with multiple solids, checking volume and placement.
- Export a nested, repeated assembly using overlapping selected targets, exact occurrence targets, and hidden occurrences. Check exported placement, body count, and STEP assembly names.
- Read binary and text STL, indexed OBJ, and a 3MF package. Check body separation, millimeter coordinates, 3MF topology, repeatability, and greater refinement on curved geometry with tighter deviations.
- Open both Navigator commands on a body multi-selection, and both Edit → Export commands. Verify the scope selector, mesh controls, downloads, and format persistence.
- Check mesh-only scenes, mesh rows and mesh-only parts, mixed selections and nested parts. Verify the warning and availability after scope and visibility changes. Check the selection default and All with an active selection.
- Round-trip mixed STEP and BREP selections, reject missing targets and mesh-only scopes, and verify repeated mixed mesh exports include each solid and mesh once per placement.

## History

Extends the original STEP export with scopes, solid options, and dedicated mesh export.
