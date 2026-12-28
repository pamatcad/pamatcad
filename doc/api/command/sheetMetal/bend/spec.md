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

Select a completed line on the flat panel. Its extension must cross one continuous strip. Each end must follow a straight boundary or meet a square tab shoulder. Diagonal lines are supported. Keep the bend zone clear of openings.

## Parameters

Optional calculation selects a direct allowance, a deduction or a stored bend table row. Allowance equals twice the outside setback minus the deduction. Tables match material ID, thickness, inside radius, turning angle and tooling. Table lengths use mm and angles use degrees.

Select a line and optional additional lines. Override entries follow selection order. Automatic processes lines farthest from the group center first. Manual uses selection order. Override angle, radius, reverse, stationary side and K-factor per line. K-factor ranges from 0 to 1 and defaults to the sheet rule. Full width extends to the boundaries. Segment uses sketch endpoints. Offsets trim from each boundary in sketch direction. Partial bends separate the tab to its free edge and relieve its root.

Line position places the sketch at the stationary tangent (Start), allowance midpoint (Center, default) or moving tangent (End). Auto keeps earlier panels fixed and prefers the wider stock at a centered tab shoulder. Otherwise it defaults to Left when either side works. Choose Left or Right to override. Reverse changes the fold direction. Set the angle and optional radius. The inside radius must be positive. The turning angle must be between 0 and 180 degrees.

## Preview, results and effects

Pick straight sketch lines. Drag the angle handle or enter a formula. Preview and Apply evaluate the same geometry. Apply records a feature. Cancel discards the preview.

## Topology and references

Earlier features stay fixed by default. Enable movePanels to carry earlier panels lying entirely on the moving side. A parallel fold within this feature may move with the next panel. The stationary side stays fixed. Replace the allowance strip with a cylindrical section and rotate the moving panel. Free edges retain the original outline. At a square shoulder, From rule uses a rectangular slot with the sheet relief dimensions. Rectangular and Round accept width and depth overrides. Depth extends beyond the stationary tangent. Tear leaves an existing shoulder uncut. Inside intact stock it uses a 0.0001 mm separation slit with no added depth. None rejects shoulders requiring relief.

## Errors

Invalid selections and dimensions return INVALID_PARAMETER. Solid validation failures return KERNEL_FAILURE. A failure publishes no geometry.

## Test cases

Check automatic and manual ordering on three parallel lines. Fold two parallel lines with opposing angles and different K-factors. Reject overlapping strips and invalid overrides. Check segment and offset tabs with rectangular, round and tear relief, preview, replay and DXF.

Bend a 100 × 50 mm blank at its center by 90°. Verify the developed outline is unchanged. Check invalid support, missing line and bend interference. Place a second bend at 75 mm with the first on the fixed side. Preserve the 100 × 50 blank. Fold a diagonal corner opposite two flanges and verify the blank, stationary walls and DXF on replay. A 6 mm hole centered on the strip must block bending without creating a feature. Check all three line positions, tab reliefs, and matching DXF on replay.

## History

Initial implementation.
