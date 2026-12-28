# Name

Export DXF

# Short Description

Export the flat outline and cutouts in millimeters or inches. Include bend lines if needed.

# Description

## Scope

Uniform sheet metal with planar panels and straight cylindrical bends.

## Intent

Download the current developed cutting contours.

## Inputs

Select a body with a valid flat pattern.

## Parameters

Write ASCII DXF in mm by default. Set inches for inch coordinates and matching drawing units. Enable bendLines for centerlines. Preserve full circles and sample other curved edges with 0.01 mm deflection.

## Preview, results and effects

Read the active scene without changing bodies, selection or history.

## Topology and references

Write CUT_OUTER and CUT_INNER contours. Keep optional BEND_UP and BEND_DOWN lines on separate layers. Coordinates use the base sketch origin.

## Errors

Reject a missing document or an unavailable target.

## Test cases

Verify unit headers, closed contours, analytic circles, optional bend lines in both directions and byte repeatability. Check inch conversion and a circular blank with an internal rectangle.

## History

Initial implementation.
