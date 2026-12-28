# Name

Bend

# Short Description

Fold an existing sheet along a straight sketch line. Choose which side stays fixed.

# Description

## Scope

Uniform sheet metal with planar panels and straight cylindrical bends.

## Intent

Fold an existing blank about a straight sketch line.

## Inputs

Select a completed line on the flat panel. Its extension must cross one continuous strip with two perpendicular ends. Keep the bend zone clear of openings.

## Parameters

The line centers the bend allowance. Choose a stationary side, reverse direction, angle and optional radius. The inside radius must be positive. The turning angle must be between 0 and 180 degrees.

## Preview, results and effects

Preview and Apply evaluate the same geometry. Apply records a feature. Cancel discards the preview.

## Topology and references

Earlier bends must lie on the fixed side. The stationary side stays fixed. Replace the allowance strip with a cylindrical section and rotate the moving panel. Retain the original blank.

## Errors

Invalid selections and dimensions return INVALID_PARAMETER. Solid validation failures return KERNEL_FAILURE. A failure publishes no geometry.

## Test cases

Bend a 100 × 50 mm blank at its center by 90°. Verify the developed outline is unchanged. Check invalid support, missing line and bend interference. Place a second bend at 75 mm with the first on the fixed side. Preserve the 100 × 50 blank. A 6 mm hole centered on the strip must block bending without creating a feature.

## History

Initial implementation.
