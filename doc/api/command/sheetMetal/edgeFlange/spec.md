# Name

Edge Flange

# Short Description

Select straight edges and set the flange length and angle. Adjacent flanges can share a miter.

# Description

## Scope

Uniform sheet metal with planar panels and straight cylindrical bends.

## Intent

Add one or more walls with straight bends.

## Inputs

Use distinct straight base edges returned by the flat pattern. Each endpoint pair must identify a unique free edge on replay.

## Parameters

Optional calculation selects a direct allowance, a deduction or a stored bend table row. Allowance equals twice the outside setback minus the deduction. Tables match material ID, thickness, inside radius, turning angle and tooling. Table lengths use mm and angles use degrees.

Override the rule K-factor for the feature or each selected edge from 0 to 1.

Length and angle accept formulas. Use the outside, inside or tangent length reference. Placement sets the setback from the outside radius, inside radius or zero respectively. For turning angle A in radians and setback radius R, the setback is R × tan(A/2). The tangent leg must be positive. Choose direction, inside radius, gap and nonnegative offsets.

Automatic miter trims adjacent walls at convex corners using the corner bisector and gap. A shared round cutout is centered where the two base tangents meet. Set `cornerExtension` to a positive length for its radius, zero for Tangent, or omit it to use the rule. Rectangular, round and no end relief apply to unshared ends.

## Preview, results and effects

Preview and Apply evaluate the same geometry. Apply records a feature. Cancel discards the preview.

## Topology and references

Each edge adds a planar panel and a cylindrical bend. Store endpoint positions in scene coordinates and resolve in the support plane. Missing edges require reselection.

## Errors

Invalid selections and dimensions return INVALID_PARAMETER. Solid validation failures return KERNEL_FAILURE. A failure publishes no geometry.

## Test cases

Compare two allowances with different K-factors.

Check a 30 mm outside flange on an 80 mm base and reject a 2 mm leg with R = T = 2 mm. Check a four-wall tray, automatic corner clearance, a partial reversed 60° flange with round relief, a tangent reference and a repeated selection.

## History

Initial implementation.
