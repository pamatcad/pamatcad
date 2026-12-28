# Name

Flat Pattern

# Short Description

Unfold the sheet to inspect the blank dimensions, bend lines and bend allowances.

# Description

## Scope

Uniform sheet metal with planar panels and straight cylindrical bends.

## Intent

Inspect the developed blank at the timeline cursor.

## Inputs

Select an active sheet body.

## Parameters

Report width, height, thickness, loops, circles, edges and bend centers in the original sketch coordinates. Lengths use mm. For an angle A in radians, inside radius R, thickness T and factor K, the developed bend width equals A × (R + K × T).

## Preview, results and effects

Read the active scene without changing bodies, selection or history.

## Topology and references

The bend center lies halfway across the allowance strip. The sign of the angle in degrees indicates the direction relative to the base normal. The folded body keeps its ID.

## Errors

Reject a missing document or an unavailable target.

## Test cases

Verify the 106.398229715 mm bracket, a four-wall tray, a round blank, an unchanged developed sketch bend, formula replay and the result after conversion and undo.

## History

Initial implementation.
