# Name

Sheet information

# Short Description

Read panel frames and bend axes for sheet metal selection.

# Description

## Scope

Read-only sheet metal query.

## Intent

Identify the available bends and active Unfold without extracting contours.

## Inputs

An active sheet body.

## Parameters

Use the body reference.

## Preview, results and effects

Returns thickness, folded panel frames, bend data and axes, plus the active Unfold ID if present. Does not change the document.

## Topology and references

The rule stores resolved stock values. cutCount counts individual openings. openBends uses zero-based bend indices. parents lists the supporting panel of each bend. Axes follow bend order. The first panel is the base.

## Errors

An invalid or converted body returns INVALID_PARAMETER.

## Test cases

Compare frames and bends with Flat Pattern. Verify the active ID after Unfold and its absence after Refold. Check updated geometry after rule edits and replay.

## History

Initial implementation.
