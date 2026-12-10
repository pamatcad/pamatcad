# Default palette and visual style

PamatCAD uses a compact, professional CAD interface with white surfaces, graphite details and restrained pastel colors. Steel represents geometry, sage selection, copper manipulation and blue UI actions. Sizes are logical CSS pixels at 100% UI scale.

## Surfaces

Keep the viewport, toolbars, sidebars, dialogs and input backgrounds white. Separate areas with spacing and thin borders.

| Element | Color |
| --- | --- |
| Main backgrounds | `#FFFFFF` |
| Primary text and ordinary icons | `#39434B` |
| Secondary text | `#65727B` |
| Panel separators | `#D9DEE2` |
| Input boundaries | `#87939C` |
| Neutral hover background | `#F2F5F7` |

## Semantic colors

Use pastel fills with darker companions for outlines, symbols and labels. Keep roles consistent across the viewport, scene tree, operation panels, icons and documentation illustrations.

| Role | Fill | Detail | Usage |
| --- | --- | --- | --- |
| Default geometry | `#CED3D5` | `#65727B` | Ordinary solid faces and edges |
| Active geometry | `#AEBEC3` | `#536974` | Geometry currently being edited |
| Sketch profiles | `#D8E6ED` | `#6588A3` | Flat sketch regions and live drawing previews |
| Selection | `#C0D8CC` | `#487561` | Picked solid faces, edges, bodies and points |
| Arrows and handles | `#DCB58C` | `#815A36` | Direction arrows and draggable controls |
| Primary buttons | `#C5DDF0` | `#294F6D` | Apply, Create, Save and similar actions |
| Construction | `#EDF1F3` | `#81909B` | Planes, boundaries, guides and points |
| Error | `#F5E4E6` | `#964650` | Error messages and symbols |
| Success | `#E7EFE8` | `#496D55` | Success messages and symbols |

- Geometry uses neutral lighting and restrained shading that preserves edges, holes and changes in surface direction.
- Active geometry identifies the editing context; a face on it can independently be selected.
- Sketch profiles use pale blue `#D8E6ED` at 38% opacity. Hover uses `#6588A3` at 25% with a 1.5px blue boundary; selection uses that fill at 55% with a 2px `#294F6D` boundary and takes priority over hover. Live drawing previews retain their stronger fill and dark blue boundary; solid selection remains sage.
- Sketch curves outside sketch editing retain their thin blue lines. Hover uses a 3px stroke blended halfway from `sketchEdge` to `sketchHighlight`; selection uses 3px `sketchHighlight` and takes priority. Use the solid-edge screen-space stroke renderer, preserve construction dashes and solid occlusion, and reuse strokes while hovering or selecting.
- Selection combines a sage face tint with a stronger boundary. Selected tree rows use `#E7F0EB` with text `#315C48`.
- Hover uses a thin outline or subtle background change; persistent selection has a stronger treatment.
- Manipulation uses copper. Direction controls may repeat it in arrow symbols and selected backgrounds.
- Construction planes have faint fills, dashed boundaries and outlined points. Keep essential boundaries and points visible even when fills are translucent.
- Construction planes use blue fill (`#8FBAD0`) and borders (`#527D95`). Datum axes use the border color with small name labels. Origin axes and labels use the gizmo colors. Axis strokes stay 2px normally, 3px on hover and 4px in dark selection color when selected, independent of zoom. The Construction icon is three plain axis lines, without a plane, arrows or letters.
- Errors and success pair color with symbols and text. Faulty geometry can use an error outline or hatch; success belongs in status feedback.

## Buttons and interactive states

Blue identifies primary actions, active tools, tabs and keyboard focus. Solid selection remains sage.

| State | Treatment |
| --- | --- |
| Primary button | Fill `#C5DDF0`, text `#294F6D`, border `#6588A3` |
| Hover | Fill `#B6D3E9` |
| Pressed | Fill `#A4C7E1` |
| Active toolbar tool | Fill `#E7F1F8`, dark blue label |
| Secondary button | White fill, graphite text, gray border |
| Keyboard focus | Subtle background highlight without a focus outline; retain ordinary field borders |
| Disabled | Dim content; no hover or pressed response |

Use one visually primary action per operation panel. Keep text dark on pastel fills.
The current toolbar tool keeps its blue active treatment while its activation button is disabled to prevent restarting it.
Inactive toolbar tools remain transparent and borderless, including when hovered or disabled. Only the active tool has a persistent background and border; keyboard focus remains visible.

## Typography

Use Inter with system UI fallbacks, sentence case, regular content, medium control labels and semibold headings.

| Usage | Size / line height | Weight |
| --- | --- | --- |
| Menus, tree items, field labels and input values | 13px / 20px | 400 |
| Buttons and toolbar labels | 13px / 20px | 500 |
| Panel and section titles | 14px / 20px | 600 |
| Dialog titles | 16px / 24px | 600 |
| Help text, units and status bar | 12px / 18px | 400 |
| Viewport dimensions and handle labels | 12px / 16px | 500 |
| Console and code | 12px / 18px | 400, monospace |

Keep essential text at least 12px. Use tabular numerals for dimensions, coordinates, timings and aligned numeric fields. Formula fields use the shared UI font; reserve monospace for code and technical output.

## Icons

Keep editable SVG assets in the existing icon directories. Use consistent proportions, viewing angles and lighting directions for geometry icons. New Sketch is a flat blue square and a pencil. Extrude uses steel sides, a sage top with a sage boundary, and a copper arrow with a darker outline.

Parameters uses a compact blue panel with steel sliders and a copper handle, on the same 32-unit canvas as Sketch and Extrude.

| Location | Visible icon | Typical control |
| --- | --- | --- |
| Scene tree, menus and status bar | 16 × 16px | 24–28px |
| Compact toolbar and viewport controls | 20 × 20px | 28–32px |
| Main modeling tools | 24 × 24px | 32–36px |
| Disclosure arrows and small indicators | 12–14px | At least 24 × 24px when clickable |

Use approximately 1.5px strokes for small icons and 1.75–2px for larger modeling icons; check at actual display size. Ordinary icons use graphite. Modeling icons reuse steel solids, sage selected regions and copper arrows. Label major tools and provide tooltips for compact icon-only controls.

## Spacing and shape

Use a 4px spacing scale: 4, 8, 12, 16 and 24px.

- Standard buttons and inputs: 32px high; tool-window and Settings controls: 28px minimum. Tree and menu rows start at 28px.
- Panel padding: 12–16px; related controls: 8px apart; sections: 16–24px apart.
- Icon-to-label spacing: 6–8px.
- Borders: 1px; control radius: 3px; floating panels and dialogs: 4px.
- Align panels and controls. Floating surfaces that use a shadow share the Navigator shadow: `0 5px 17px` at 3% foreground color. Preserve focus and selection indicators. Scale text and controls with UI scale.

## Viewport and user colors

Keep the viewport white. Prioritize the model, then interaction feedback, then construction information. Starting screen-space edge widths are 1px for ordinary edges, 1.5px for silhouettes and 2px for selection. Keep their apparent width stable during zoom.

Sketch geometry uses shared theme roles: unconstrained blue `#1565C0`, partially constrained teal `#007C91`, fully constrained black `#000000`, explicitly fixed purple `#7B3FB3`, and selected orange `#D55E00`. Selection overrides constraint colors, doubles line width (1px to 2px) and point size (7px to 14px), and draws above overlapping unselected geometry. New geometry without a DOF result uses the unconstrained color. Projected geometry uses `sketchProjected` (`#A00070`). Related geometry and constraints use `sketchRelated` (`#C47A42`) with 1.5px lines and 10.5px points; explicit selection takes priority. Construction curves retain their state colors and use 1px dots with 3px gaps, stable during zoom.

Sketch category highlighting uses the shared `geometryHighlight` role, bright green `#16A34A`; see [Highlight controls](sketches.md#tool-window).

Sketch dimension numbers use strong foreground `#111111` on the viewport background, at medium weight; extension lines and arrows use `sketchAnnotation` (`#819099`). Selecting or hovering a dimension colors its lines, arrows and number orange. Display and numeric edit fields use up to four decimal places, trimming trailing zeros; formulas and unchanged stored values retain full precision. Single-row dimension edit fields are 22px high. All formula fields use the adaptive width and multiline rules in [Parameters](../api/command/scene/parameters/spec.md#preview-results-and-effects); suggestions share the compact sketch-field typography without a shadow.

Default user colors are steel `#BAC5CD`, sage `#BDD1C3`, sand `#DEC8A5`, blue `#B5D0E6`, rose `#D8B9BB` and copper `#D7B391`. Allow arbitrary user colors. Preserve them during interaction; use temporary overlays, boundaries and contrasting halos for selection.

These guidelines define appearance for supported states; they do not introduce new editing modes or a color-assignment workflow.

## Verification

- Parameters, scene inspectors and timeline dialogs inherit shared shell, heading and backdrop styling; retain content-specific sizing and documented control dimensions. Verify theme changes affect every backdrop.

- Check the default palette, startup screen, menus, tool panels, status bar and detached console on white backgrounds.
- Confirm sage selection, steel previews and copper handles remain distinct from blue actions, including after a live theme round trip.
- Confirm sketch profiles have blue fills and boundaries, retain selection after theme changes, and inactive toolbar tools have no background or border.
- Use actual pointer hover and selection to verify region/axis contrast, selection priority, clearing, visibility and filter changes. Check constant stroke widths and legible axis names at multiple zoom levels; inspect a rendered comparison of normal, hovered and selected regions.
- Inspect New Sketch and Construction at their actual toolbar and tree sizes.
- Verify text and controls fit at supported desktop sizes, with no clipped fields or overlapping controls.
- Verify projected and related sketch geometry against white, construction dot spacing at multiple zoom levels and pixel ratios, dimension selection colors, and 12px text in 24px live and 22px dimension-edit fields.
- Preserve sketching, extrusion, selection, camera controls, document tabs, panel dragging and console docking.
- Target [4.5:1 text contrast](https://www.w3.org/WAI/WCAG22/Understanding/contrast-minimum.html) and [3:1 for essential control and state indicators](https://www.w3.org/WAI/WCAG22/Understanding/non-text-contrast.html). Verify actual rendering, including transparency and shading.

Pattern input emphasis uses `geometrySelected`; generated-output emphasis uses `sketchPatternOutput` (`#0072b2`). Clicking an output emphasizes only its owner icon.
