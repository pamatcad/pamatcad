# Name

Base Flange

# Short Description

Select a closed sketch region to create a sheet with the thickness set by its rule.

# Description

## Scope

Uniform sheet metal with planar panels and straight cylindrical bends.

## Intent

Create one sheet from a closed sketch region.

## Inputs

Use one closed sketch region and its inner loops. Open Sheet Metal Rules to set a default or choose a saved rule in Base Flange. An override on the base feature applies to all later operations for this body.

## Parameters

Supply a rule and optional overrides. Each length accepts a formula. Thickness, radius, relief width and relief depth must be positive. Gap must be nonnegative and K-factor must be between 0 and 1 inclusive. Positive and negative start on the sketch. Symmetric centers the thickness.

## Preview, results and effects

Preview and Apply evaluate the same geometry. Apply records a feature. Cancel discards the preview.

## Topology and references

The region drives the base. Sketch axes define developed coordinates. Store the rule snapshot with the feature and reevaluate its overrides on replay.

## Errors

Invalid selections and dimensions return INVALID_PARAMETER. Solid validation failures return KERNEL_FAILURE. A failure publishes no geometry.

## Test cases

Create an 80 × 50 mm rectangle with a 2 mm override. Verify 8000 mm³, preview isolation and rejection of negative thickness. Reopen, edit the thickness to 1 mm and check the new bend allowance. Check a 36 mm circular blank and a vendor rule override.

## History

Initial implementation.
