# Name
Fit Geometry

# Short Description
Fit editable sketch curves to saved cross-sections.

# Description
Edit a sketch on a [Cross Section](../../mesh/crossSections/spec.md) or a coplanar support. Choose all contours, one contour or two endpoints along a contour. Check the deviation and apply the fit.

# Scope
Sketch workspace, one undoable edit.

# Intent
Recover editable profiles while retaining the original section for comparison.

# Inputs
An active planar sketch and a coplanar construction section. Contour and vertex indices start at zero in the API and one in the editor. On a closed contour an interval follows the stored order and can wrap through the seam.

# Parameters
Auto fits connected lines, arcs and circles. Explicit modes fit a line, arc, circle, ellipse or spline. Circles and ellipses require closed contours. Splines interpolate the selected samples. Tolerance must be positive, with 0.05 mm as the editor default. Horizontal, vertical and tangent constraints are enabled by default. Fix locks the result and skips those constraints. Optional reference dimensions measure fitted sizes.

# Preview, results and effects
Preview shows the curve types, counts and maximum deviation at section vertices. This value does not bound the error between samples. Apply creates ordinary sketch geometry. Finish the sketch to use its closed profiles.

# Topology and references
Section samples stay outside the solver. Fitted entities are independent of later contour changes. A sketch supported by the section still follows its plane.

# Errors
Incompatible sources, invalid selections, degenerate and out-of-tolerance fits return `InvalidParameter`. Failed fits and solver errors leave the sketch unchanged.

# Test cases
- Fit open intervals, closed contours, holes, circles, arcs, ellipses and splines. Check a noisy straight span, preview isolation, error limits, constraints, dimensions, Fix, cancellation, editing, undo and stale or noncoplanar selections.
- Section a curved bracket, fit its profile and extrude. Verify shape, deterministic replay, save/open and browser workflow.

# History
Initial section fitting.
