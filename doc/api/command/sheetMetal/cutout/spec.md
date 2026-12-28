# Name

Cutout

# Short Description

Cut closed sketch regions through a panel or across developed bends.

# Description

## Scope

Uniform sheet metal with planar panels and straight cylindrical bends.

## Intent

Cut closed sketch regions through a panel.

## Inputs

Select one sheet and at least one sketch profile on a planar panel, within the sheet thickness.

## Parameters

While unfolded, a through cut can span developed bends and adjacent panels. Refold carries the cut into the folded sheet.

Through and Normal cut perpendicular to a planar support. Across bends maps the developed profile over cylindrical sections. A positive offset expands the profile and a negative offset shrinks it. Profiles may cut the outer boundary or produce internal loops. Reject a miss, a split or a planar cut that crosses a bend.

## Preview, results and effects

Preview and Apply evaluate the same geometry. Apply records a feature. Cancel discards the preview.

## Topology and references

The same profile cuts the panel and its blank. Preserve circular holes for export.

## Errors

Invalid selections and dimensions return INVALID_PARAMETER. Solid validation failures return KERNEL_FAILURE. A failure publishes no geometry.

## Test cases

Cut a slot across a developed bend and check the refolded sheet.

A circular hole of radius 3 mm in 2 mm stock removes 18π mm³. For 1 mm sheet extruded in the negative direction the same hole removes 9π mm³. Cut an 8 mm square from a circular blank and preserve the inner and outer layers.

## History

Initial implementation.
