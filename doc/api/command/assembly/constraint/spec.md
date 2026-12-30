# Name

Constrain

# Short Description

Keep selected geometry in the specified relative position.

# Description

Select a relationship and the indicated geometry. Preview the resulting placement before applying. Flip changes the direction of compatible references.

# Scope

Persistent geometric relationships between Part occurrences and root references.

# Intent

Remove only the freedoms required to keep a geometric condition true.

# Inputs

Select A and B, plus C and D where indicated. Use the infinite supports of lines, cylinders and planes. A circle center provides both a point and an axis. A frame provides its origin, Z axis or XY plane, as appropriate. For Distance and Symmetry, frame and center picks denote points.

# Parameters

`assembly.constraint` accepts a type, references, optional name and suppression. Length offsets default to zero in mm. Angles are in degrees. Expressions use scene units. Positive gaps follow B's normal or axis, or the selected plane's normal if paired with a point or line. Flip reverses the requested axis or normal alignment. Lock rotation aligns the secondary X directions. Both switches default off.

| Type | Geometry and behaviour |
|---|---|
| Coincident | Two points coincide. |
| Point on line, point on plane | A point lies on B's line or at the signed offset from B's plane. |
| Line in plane | A line runs parallel to B's plane at the signed offset. |
| Coaxial | Two axes align with free slide. Allow flip and rotation lock. |
| Mate, flush | Oppose or match plane normals at a signed offset. Allow flip. |
| Parallel, perpendicular | Align directions or make them orthogonal. A line parallel to a plane is perpendicular to its normal. For a line perpendicular to a plane, match the normal. Flip applies when matching directions. |
| Angle | Require an included angle from 0 to 180 between two directions. A plane supplies its normal. |
| Distance | Use nonnegative shortest separation between points, a point and a line, or two parallel lines. With a plane use signed offset and keep a second plane or line parallel. Zero distance keeps all applicable coincidence conditions. |
| Orientation | Match frame orientation without restricting position. Flip turns about B's X. |
| Insert | Match two axes and seat their origins at the signed offset. Optional C and D select perpendicular seat planes on A and B respectively. Allow flip and rotation lock. |
| Profile center | Align two circles, planar face centers or frames at the signed offset. Allow flip and rotation lock. |
| Midpoint | A point stays midway between points B and C. |
| Symmetry | Reflect B about plane C onto A. Match points, axes or planes of the same kind. |
| Width | Center parallel tab planes A and B between parallel wall planes C and D. Apply signed offset along C's normal. The tab must fit. |

For Distance use either an exact `offset` or one or both of `minDistance` and `maxDistance`. For Angle use an exact `angle` or one or both of `minAngle` and `maxAngle`. Omitted limits allow the full physical range on that side. Preserve the current value in range, otherwise use the closest boundary. Equal bounds lock the value. A one-sided stop still permits reversal and does not remove a degree of freedom.

Move and Drive check intermediate values even when collision detection is disabled. Check the nearest approach of a direct translation and turning points of single-axis angular motion. For coupled and compound trajectories the intermediate checks are numerical. Reject sweeps requiring more than 4096 angular intervals of 15 degrees in a single request.

# Preview, results and effects

Solve all active relationships. Keep unrestricted slide and rotation available. Suppression removes the relationship from the solve.

# Topology and references

Follow the [assembly rules](../README.md).

# Errors

Return InvalidParameter for missing, extra or incompatible picks, irrelevant settings, invalid dimensions, a nonperpendicular seat, degenerate widths, impossible fit or conflicting constraints. Reject the operation atomically.

# Test cases

- Check each type against root datums in preview. Verify translations, directions, degrees of freedom, projected and signed gaps, nonzero and zero distances, line and plane combinations, a 0, 60, 90 and 180 degree angle, and an initially opposed direction. A 0.001 mm point distance or 0.001 degree included angle must preserve the same freedoms as a larger interior value.
- Constrain a 10 mm block coaxially, leaving two freedoms. Add a seat to leave spin. Lock spin to remove the last freedom. Check a compatible duplicate, a conflicting gap, formula offset, edit, suppress, undo, redo, replay and save/open with and without cached geometry. Verify unchanged volume and solved placement.
- Seat a shaft with separate planes, reject missing and skew seat picks. Check flip and rotation lock. A 10 mm tab in a 30 mm channel leaves 10 mm gaps. Check offset, reversed normals, duplicate planes, nonparallel walls and impossible fit.
- Select a midpoint between two references and reflect a point, axis and plane about a third plane. Check extra and missing references, wrong units, invalid limits and incompatible selections. Include the shared checks.
- Check minimum, maximum, interior, locked and reversed angle and distance ranges. Reject mixing exact and limited inputs. Update and rename a parameter that controls a stop. Move into the stop and reverse, and reject an exact target beyond it.
- Move a point from Z = -10 to +30 past a root point with a 5 mm minimum distance. Reject the exact translation and stop at -5 in partial mode. With an included-angle stop of 90 degrees, reject a full turn and stop at the first quarter turn. Check direct Move, a driven hinge, reversed travel, and clear endpoints with collision checks off.

# History

Initial implementation.
