# Sheet Metal

Choose Sheet Metal from the workbench picker. The ribbon wraps commands automatically and uses the existing overflow menus. Both Sheet Metal and CAM show a small development notice over the viewport.

## Create a bent part

1. Open Sheet Metal Rules. Select a metric, inch, supplier or user preset. Give an edited copy a name to save it. Each base stores the selected definition and its overrides. [Rule sources and units](../api/command/sheetMetal/rules/list/spec.md)
2. Choose New Sketch, draw the outside boundary and finish the sketch. Choose Base Flange, select the region, set the thickness direction and preview the result. Enter formulas to override the selected rule. [Base Flange](../api/command/sheetMetal/baseFlange/spec.md)
3. In Edge Flange, click a straight base edge to add or remove it. Select neighboring edges together for automatic corner trimming. Drag the length and angle handles or enter formulas in the viewport or panel. Position sets the bend start. Length reference sets the origin for the leg measurement. [Edge Flange](../api/command/sheetMetal/edgeFlange/spec.md)
4. Pick one or more straight sketch lines in Bend. Use Full width for a through fold, Sketch line for a tab between the endpoints, or Offsets to trim either end. Set dimensions under Bend parameters or expand an individual line to override them. Automatic folds the outside lines first. Manual uses the displayed order. [Bend](../api/command/sheetMetal/bend/spec.md)
5. Select closed regions on a planar panel. Choose Across bends to wrap the cut directly. To edit the developed sheet, use [Unfold](../api/command/sheetMetal/unfold/spec.md), pick a stationary face and develop the bends the profile crosses. Sketch on the developed sheet, apply Cutout and use [Refold](../api/command/sheetMetal/refold/spec.md). [Cutout](../api/command/sheetMetal/cutout/spec.md)
6. Inspect blank dimensions and signed bend allowances in Flat Pattern. Export DXF uses the same developed geometry. Choose inches or millimeters and include bend lines when requested by the fabricator. [Flat Pattern](../api/command/sheetMetal/flatPattern/spec.md), [Export DXF](../api/command/sheetMetal/exportDxf/spec.md)
7. To continue with general solid features, choose Convert to Solid. Undo or move the timeline back before the conversion to edit the sheet. [Convert to Solid](../api/command/sheetMetal/convertToSolid/spec.md)

## Selecting geometry

Use Sheet body to pick in the viewport or Navigator. A single eligible sheet is selected automatically. In Cutout, select a sketch or pick its closed regions. Shift adds or removes regions. In Unfold, leave All bends checked or clear it and pick curved faces. Refold uses the selected sheet’s open Unfold.

## Editor verification

Check the workbench menu at both display scales. Switch into Sheet Metal, CAM and Solid and check notice visibility. Open and dismiss the rules dialog. Start a sketch from Sheet Metal, complete a rectangle and verify the editor returns to the sheet. Preview and apply a base, add an edge flange and inspect its allowance and bend line. Check that the floating controls keep the Navigator toggle accessible.

## Developed edits

Cutout uses a planar support. Across bends maps the profile through the allowance. Normal cuts stay on the selected panel. Positive offset enlarges the opening. Hole, Slot and Punch use developed coordinates in document units. The API uses mm. Patterns copy an existing developed cut and exclude its seed. Refold accepts a subset of the open bends. Omit the selection to close all remaining bends.

Bend allowances and deductions use lengths. Table rows match material ID, stock thickness, inside radius, bend angle and tooling. Store the selected row with the operation for replay. Tooling limits are advisory.
