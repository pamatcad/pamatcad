# Name
Membrane Slot Support

# Short Description
Brace a hole or slot with a single removable sheet spanning the opening.

# Description
Pick at least three points around the opening to set the support plane. For an open slot, pick points on both walls along the span you want to brace. Clear all points to switch bodies.

# Scope
3D → Support. Experimental support generation on a solid or mesh.

# Intent
Brace long walls while keeping the support easy to separate.

# Inputs
One body in the active scope and finite XYZ surface samples in millimetres defining a unique least-squares plane. The samples should surround empty space in one opening. Solid sections must form closed contours. An open slot needs opposing walls.

# Parameters
`support.membraneSlot` takes `body`, `points`, optional `thickness` (2 mm), `separation` and `output`. New editor operations default to `solid`. Omitted output in API calls and older documents means `mesh`. An optional `cutoffPlane` selects one construction plane (`{type:"plane", plane: PlaneRef}`), planar solid face (`{type:"face", face: FaceRef}`) or mesh polygon (`{type:"triangle", body: BodyRef, triangle: number}`, zero-based triangle index) in the active scene. All lengths are positive formulas. Connection width measures the reach from wall to full-thickness support (2 mm).
- `thinPlane` (default) tapers symmetrically to 0.4 mm at the wall by default. A cubic blend across the connection width levels out at both ends.
- `tabs` uses full-height tabs of width 1 mm at 5 mm centre spacing by default. Width must be less than spacing.

# Preview, results and effects
Section the source at the fitted plane. Follow an enclosed opening or bound an open slot by the sampled span. When bounding an open slot in a solid, preserve the longitudinal sample extent and include the actual wall sections corresponding to off-plane picks in the transverse bounds. Preview leaves the source visible. Apply creates a separate BRep solid or its tessellated mesh. Cancel discards the preview. If a cutoff is selected, intersect the generated support with the infinite half-space containing more opening samples. Count samples farther than 0.00005 mm from the plane on either side; ignore samples within that tolerance of the plane. Reevaluate the vote on every preview and replay. A cutoff that removes nothing leaves the support unchanged; the source body is never trimmed.

If a mesh section has open chains, interpolate a closed spline through the picks projected onto the fitted plane. Use pick order if valid, otherwise try angular order about their centroid. Expand the boundary 5% about the centroid and warn in preview and the operation result. Reject an unusable outline. Other failures and solid sources do not trigger this fallback.

# Topology and references
Store body reference, sample coordinates, output choice and optional cutoff reference. Resolve the cutoff against current input geometry; reselect mesh triangles after changing mesh topology. Regenerate the solid on replay. Mesh sources and sampled curves approximate the wall.

# Errors
InvalidParameter for ambiguous planes, unsuitable sections, insufficient clearance or invalid dimensions. Reject tied votes (including all samples on the plane), nonplanar faces, degenerate or missing triangles, foreign or missing cutoff references, and a cutoff leaving no solid or disconnected solids. No partial result.

# Test cases
Check paired thickness and thin-plane grips, inline formulas and recovery after invalid input. Switch to tabs, drag the width grip and verify spacing guides and cleanup.

Verify tabs on every sampled wall of a nonparallel open slot with uneven pick heights, including a cutoff face that retains the upper portion of a wall. Compare clipped and unclipped wall contacts using both outputs.

Exercise broken scan sections, pick order and crossed picks, 5% expansion, warnings, painted contacts, both outputs and replay. Verify intact sections stay exact and selection errors remain blocking.

Verify both outputs, editor defaults, omitted output, output changes, solid volume, smooth faces, STEP round trips, downstream Booleans and mesh agreement.

Exercise rectangular and round holes, an open slot, tilted and irregular mesh sections, cubic thickness samples across thin rims, tabs, dimensions and formula evaluation, rim samples, wrong bodies, floating regions, collinear samples and insufficient clearance. Verify pick locking, clearing, preview isolation, editing, cancellation, history, deterministic replay, cached and cache-free reopening through the CLI server and 3MF export.

For each support command, compare uncut and clipped geometry for both output types, both majority sides, plane-normal reversal, samples on the plane, tie and all-on-plane votes, a nonintersecting cutoff, empty and disconnected results, curved faces, and invalid references. Exercise construction planes, planar faces and mesh triangles (including placed meshes), source preservation, preview, clear, edit and deterministic replay.

# History
Initial experiment. Optional cutoff plane implemented for solid and mesh outputs.
