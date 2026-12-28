# Name

Convert to Solid

# Short Description

Keep the folded shape for solid modeling. This ends sheet metal editing and flat pattern export.

# Description

## Scope

Uniform sheet metal with planar panels and straight cylindrical bends.

## Intent

Continue editing a folded part with solid tools.

## Inputs

Select one existing sheet body.

## Parameters

Use the current folded geometry.

## Preview, results and effects

Apply records the conversion in the timeline and preserves the current folded shape.

## Topology and references

Preserve the solid ID and volume. Later sheet commands and developed geometry require a timeline position before conversion.

## Errors

Invalid selections and dimensions return INVALID_PARAMETER. Solid validation failures return KERNEL_FAILURE. A failure publishes no geometry.

## Test cases

Check volume and identity before and after conversion. Reject flat pattern queries after conversion and restore them when moving the cursor before conversion.

## History

Initial implementation.
