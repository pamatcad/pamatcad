# Name

Extrude

# Short Description

Extrude one or more curves into open sheets.

# Description

Select sketch curves, body edges, sketch regions or planar faces. Each hole adds an inner sheet. Each connected chain creates a sheet. Set the start, sides, limits and tapers in the panel or use the canvas handles. Closed contours stay uncapped.

# Scope

Surface workspace.

# Intent

Extrude one or more curves into open sheets.

# Inputs

Select one or more nonbranching open or closed chains in any order. Curves join at coincident endpoints. The first selection with a profile plane sets the default normal. Supply a direction when selecting only body edges.

# Parameters

Combine `profile.curves`, `regions` and `faces`. Optional `profile.reverse` reverses curve chains. For mixed inputs, `normalFrom` can prioritize the first `face` or `region` over sketch curves. An explicit XYZ `direction` overrides the normal. Pass `parameters` using [Extrude settings](../../solid/extrude/spec.md) without a Boolean mode. Start at the profile, an offset or a selected face. One side and Two sides allow independent signed lengths, To Object or Through All and taper angles strictly between −90° and 90°. Symmetric uses a total or half length. The legacy `distance` and optional `taper` specify a one-sided extrusion when `parameters` is absent.

Object limits use a common profile plane perpendicular to the extrusion direction. Through All reaches the furthest forward bound of the active part's sheets and solids. To Object selects a body or bounded face. Closest and Farthest use axial bounds. Touch stops at the first contact of the advancing chain. Intersect requires the entire chain on or in the object at the same distance. Resolve contact for each chain independently.

# Preview, results and effects

One set of offset, depth and taper handles drives every chain. Preview shows all sheets. Apply records one editable operation. Cancel discards the preview. Limits remain unchanged.

# Topology and references

Follow the [surface lifecycle](../../../surface.md). Retain surviving face references across edits. Join sides at the start, removing redundant seams and retaining taper creases.

# Errors

Invalid or ambiguous inputs and invalid geometry leave committed bodies and history unchanged.

# Test cases

- Mix a line, a region and an annular planar face. Check separate uncapped sheets, hole area, profile normal, editing and replay. Reject duplicate and nonplanar faces.

Extrude a line and a 40 × 20 mm rectangle by 60 mm. Check four walls, 7200 mm² and two open rims. Edit distance to 75 mm. Reject zero. Check three 10 mm lines at 20 mm for 600 mm², a rectangle and circle, independent 20 and 30 mm sides, 40 mm total and half symmetric lengths, offset 5 mm and a face start. Check signed direction, independent tapers, all four object limits, Through All on sheets and solids, formula edits, multiple handles and legacy replay. Reject an unreachable limit, branches and invalid groups atomically. Run the applicable [connected workflows](../../../surface.md#acceptance).

# History

Added region and planar face boundaries to the curve picker.

Added disconnected chains, shared Extrude controls, handles and object limits.
