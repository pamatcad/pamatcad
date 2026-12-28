# Name

Cutout

# Short Description

Select closed sketch regions to cut through the base panel. Keep cuts clear of bends.

# Description

## Scope

Uniform sheet metal with planar panels and straight cylindrical bends.

## Intent

Cut closed sketch regions through a panel.

## Inputs

Select one sheet and at least one sketch profile parallel to its base, within the sheet thickness.

## Parameters

Cut through the base thickness. Profiles may cut the outer boundary or produce internal loops. Reject a miss, a split or a change that removes different volumes from the folded and developed panels.

## Preview, results and effects

Preview and Apply evaluate the same geometry. Apply records a feature. Cancel discards the preview.

## Topology and references

The same profile cuts the panel and its blank. Preserve circular holes for export.

## Errors

Invalid selections and dimensions return INVALID_PARAMETER. Solid validation failures return KERNEL_FAILURE. A failure publishes no geometry.

## Test cases

A circular hole of radius 3 mm in 2 mm stock removes 18π mm³. For 1 mm sheet extruded in the negative direction the same hole removes 9π mm³. Cut an 8 mm square from a circular blank and preserve the inner and outer layers.

## History

Initial implementation.
