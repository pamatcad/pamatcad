# Name

Measure

# Short Description

Measure distances, angles, edge lengths and face areas.

# Description

In Solid → Tools → Measure, select points, edges or faces. Click a number in the tool window to copy it.
Circular arcs, full circles and cylindrical faces also show radius and diameter.

# Scope

Read point coordinates, edge lengths, face areas and surface types, radii, diameters, distances, and angles in the displayed workspace.

# Intent

Measure geometry without adding a feature or changing the document.

# Inputs

Select up to three construction points, completed sketch points, solid vertices, solid edges, or solid faces. The API accepts one item for its properties. Edges and vertices use the displayed body revision. The angle uses the middle selection as the corner. For an edge or face, provide the clicked location to resolve its angle point on the exact trimmed geometry.

# Parameters

`scene.measure` accepts a scene ID and an ordered array of geometry references with optional click positions in millimetres.

# Preview, results and effects

Return `radiusMm` only for circular edges and cylindrical faces, including trimmed geometry. Show the diameter as twice the unrounded radius.

Measure consecutive picks in selection order, 1–2 and 2–3. For each pair report the exact-geometry shortest distance, its endpoints, and the absolute X, Y, and Z differences between those endpoints. Also report the farthest endpoints and distance for finite straight edges and planar faces bounded by straight edges, paired with any supported polygonal shape or point. For a point paired with a circular edge, check the endpoints and the antipode of its planar projection within the arc trim. For a point paired with a curved face or a face bounded by curves, also check extrema on its boundary and within the face trim. A pair of points has a single distance. Report the longest distance as unavailable if the extrema solver cannot resolve it or the pairing is unsupported.

For three resolved points, report the 3D angle and its XY, XZ, and YZ projections. A projection with a collapsed ray is unavailable. The API returns millimetres, square millimetres, and degrees.

In the Solid ribbon, Tools → Measure opens a read-only panel. Display values in document units and copy the displayed numeric value on click. Highlight picked geometry and its selection rows in the tool’s orange selection accent. Draw shortest and distinct longest distances and the 3D angle in the viewport. Close or clear to remove annotations.

# Topology and references

Resolve the selected geometry at the displayed timeline position. Keep the document, previews, and timeline unchanged.

# Errors

Reject invalid item counts, references from another scene, stale edges or vertices, and unresolved faces.

# Test cases

- Measure box vertices across all three axes and at the same point. Verify the consecutive distance pairs and the angle projections, including a collapsed projection.
- Measure a mixed box edge, face, and vertex. Check exact lengths, areas, closest and farthest endpoints, and the three angles projected from the snapped pick locations. Check that no radius is returned and that the timeline and body revisions are unchanged.
- Measure a full circular edge from on and off its axis. Verify the circle length, both distances, the farthest endpoint and the radii of the rim and cylindrical wall. Reject stale references.
- Measure a trimmed circular arc with the antipode inside and outside the trim. Verify the arc length, radius, farthest endpoint and distance in both cases. Check that the partial cylindrical wall has the same radius.
- Pick a circular edge and a cylindrical face in the viewport. Verify the radius and diameter for each and copy the values.
- Measure a flat annulus from an off-axis and a coaxial point. Verify the farthest endpoint lies on the outer rim and reversing the input order reverses the endpoints. Check the inner cylindrical wall reports the hole radius.
- Measure a hemisphere from points above and below it. Verify the farthest interior point and the boundary maximum when the untrimmed sphere’s farthest point falls outside the face.
- Measure a toroidal face from an off-axis point and verify that the maximum lies on the opposite side of the outer circumference.
- Use the Tools section and its overflow menu. Pick a vertex, edge, and face in the viewport, copy a numeric result, and verify the orange highlights and that clearing or closing removes them and the viewport annotations.

# History

Initial read-only geometry query and Solid workbench tool.
