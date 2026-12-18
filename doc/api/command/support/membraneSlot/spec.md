# Name
Membrane Slot Support

# Short Description
Fill a hole or bridge a slot with a removable membrane.

# Description
Pick at least three points around the opening at the desired support level. Spread them across both walls. The first point locks the body until all points are removed.

# Scope
3D → Support. Experimental mesh generation on a solid or mesh.

# Intent
Brace long walls while keeping the support easy to separate.

# Inputs
One body in the active scope and finite XYZ surface samples in millimetres defining a unique least-squares plane. The samples should surround empty space in one opening. The section must form closed contours. An open slot needs opposing walls.

# Parameters
`support.membraneSlot` takes `body`, `points`, optional `thickness` (2 mm) and `separation`. All lengths are positive formulas. Connection width measures the reach from wall to full-thickness support (2 mm).
- `thinPlane` (default) tapers symmetrically to 0.4 mm at the wall by default. A cubic blend across the connection width levels out at both ends.
- `tabs` uses full-height tabs of width 1 mm at 5 mm centre spacing by default. Width must be less than spacing.

# Preview, results and effects
Section the source at the fitted plane. Follow an enclosed opening or bound an open slot by the sampled span. Preview leaves the source visible. Apply creates one separate mesh. Cancel discards the preview.

# Topology and references
Store body reference and sample coordinates. Rebuild a closed, consistently wound mesh on replay. The planar section approximates the wall over the thickness of the support.

# Errors
InvalidParameter for ambiguous planes, unsuitable sections, insufficient clearance or invalid dimensions. No partial result.

# Test cases
Exercise rectangular and round holes, an open slot, tilted and irregular mesh sections, cubic thickness samples across thin rims, tabs, dimensions and formula evaluation, rim samples, wrong bodies, floating regions, collinear samples and insufficient clearance. Verify pick locking, clearing, preview isolation, editing, cancellation, history, deterministic replay, cached and cache-free reopening through the CLI server and 3MF export.

# History
Initial experiment.
