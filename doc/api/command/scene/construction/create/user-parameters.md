Click a tool directly in the **Construction** ribbon section; hover its icon for the tool name. Geometry selectors use the viewport or Navigator; the numeric field accepts formulas and named parameters.

| Tool | Pick | Value |
| --- | --- | --- |
| Offset plane | Plane or planar face | Signed distance |
| Plane at angle | Straight line or axis | Signed angle; Automatic uses the sketch plane or the plane closest to XY containing the line (XZ for vertical lines). Reference plane optionally overrides it. |
| Tangent plane | Cylindrical face | Angle around its axis |
| Midplane | Finite straight line | Perpendicular plane through the midpoint |
| Plane through three points | Three noncollinear points | — |
| Plane at path | Curve or explicit connected chain | 0–100% of arc length; normal follows the tangent |
| Axis through circle / cylinder | Circle, circular arc/edge, cylindrical face or circular planar cap | — |
| Axis through two points | Two distinct points | — |
| Axis perpendicular to plane | Point and plane/planar face | — |
| Midpoint | Finite straight line | — |
| Point at path | Curve or explicit connected chain | 0–100% of arc length |

For paths, a normal click selects one curve. **Shift-click** explicitly adds or removes connected curves. Reverse changes the start; the preview marks it. Branches and disconnected chains are rejected. At a sharp corner, Point at path works but Plane at path needs another percentage.

Offset and angle tools have thin drag handles and synchronized formula fields; angle handles allow positive and negative full rotations. Apply creates one timeline feature with a numbered name, such as **Offset plane 1** or **Midpoint 1**; Cancel discards the preview. Right-click the feature to edit it later. Referenced geometry and parameter changes update dependent construction objects and their consumers.

Points from visible sketches appear in 3D and remain selectable over bodies while a point selector is active. Plane captions stay readable over geometry. Axis previews extend beyond both ends of the selected body; created axes remain visible and pickable through bodies after Apply.

Select a plane and drag any dotted border to change its visible size. Escape restores the previous size. Resizing changes display bounds only, without adding a feature or recalculating geometry. Bounds are retained through rollback, branch changes and save/load.
