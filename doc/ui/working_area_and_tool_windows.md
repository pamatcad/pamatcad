# Working area and tool windows

This documents describes general principles that should be used while implementing any new behaviour in working area, tool windows, popup-dialogs and navigation.

# Navigation

Middle-button drag pans the view. Shift + middle-button drag orbits around the current view target. The wheel zooms. Left-button interactions select and edit geometry or drag tool handles; right-click remains available for context actions. These controls apply in both camera projections and while editing a sketch or feature.

Dragging the view cube with the left button orbits around the current view target, including after the pointer leaves the cube. Clicking a face still aligns the view. Cube gestures do not pick or edit geometry behind the overlay.

Navigation must preserve geometry, selection, and active tool parameters, including an unfinished sketch drawing. Left-button editing must preserve the camera. Middle/right presses on handle labels must not change their values.

General → Viewport contains a global viewport size, default `10 m`, and Metric/Imperial grid base. Viewport size is a positive, parameter-free length formula and limits the larger visible dimension when zooming out. The grid follows the active sketch plane or world XY and remains anchored to its origin. Aim for 11 cells across the horizontal center, using the nearest 1, 2 or 5 decimal step in millimetres or inches. The count varies between steps. Grid snap uses the displayed spacing. Adapt camera depth and clipping to the configured size in both projection modes.

A compact, display-only scale bar at the bottom-left independently shows a rounded distance in the grid-base units. Aim for one twelfth of the viewport width, using the nearest 1, 2, 2.5, 5 or 7.5 decimal step. Its length varies between steps; in perspective it represents the scale at the view target.

Verify `666 ft`, arithmetic expressions, invalid values and parameter references, persistence and reset. In both projections and aspect ratios, zoom and pan a large model without clipping or a visible grid edge; check metric/imperial spacing, the scale bar's length and label, and grid snapping on origin and rotated sketch planes.

Verify cube dragging and face clicks, including active sketches, extrusion previews, pointer cancellation, geometry beneath the cube, and release outside its bounds. Verify panning, orbiting, and wheel zoom in orthographic and perspective views; left/Shift-left selection and point/handle dragging; and navigating during sketch drawing and an extrusion preview without changing the working geometry, parameters, or timeline.

# Waiting cursor

While an editor action, preview or geometry request is pending, show the native waiting cursor throughout the editor, including tool windows and dialogs. Keep it through mesh retrieval and overlapping requests; restore the current tool cursor and sketch badge when the work settles, including errors and cancellation. This feedback uses the existing interaction rules.

Verify preview-to-mesh transitions, commits, overlapping requests, failures and cancellation in web and desktop modes; idle sketch drawing and ordinary controls retain their cursors.

# The selection context

In Solid, double-click a solid edge to select its tangent chain. Shift-double-click adds it without duplicates. Follow both ends on the same body within 1° of tangency, stopping at sharp corners and ambiguous joins. Fillet and Chamfer add the chain to their existing picks.

If there is no active tool and user selects something in the working area (click to select, shift+click to add or remove from the current selection), the editor should keep this selection and present it to a tool should it activate. The tool then decides whether to use or discard the selection. For example, if a user selects a face and starts a fillet operation, the face becomes an input for a fillet, but if a current selection is an edge and user starts an extrude operation, the selection is discarded by the tool.

If a tool is active it should provide a filter of valid selection targets - bodies, faces, edges, meshes, mesh triangles etc. The filter may change dynamically - for example if a tool requires a plane and a mesh as inputs, the working area should react accordingly, dropping existing selection if needed.

# Drag and numeric inputs

Any numeric input, like angle and length, should be represented both as a numeric input and a draggable control in the working area (for example, a length is represented by a draggable arrow, and an angle with a rotational handle). Dragging the controls updates the preview, and dragging happens in discreet steps that are unit dependent:

- angle: fixed 5 degree increments, or P/36 radians
- length: increments change based on screen scale and unit. Increment is picked in a way that dragging half a screen takes around 25 steps, but the real steps is selected based on the unit in a way so the number is "round" - so 10, 2.5, 100, 1000, 50 and other 25 increments for millimeters and lengths above 10 inches, and 1/8, 1/16 etc for lengths less 10 inches.

Angle is a semi-translucent circle with a handle. A part of a circle representing the angle is non-transparent, indicating the current extent. There is also a small text in the center of the circle displaying the current angle, with units.

Length is a flat wide arrow. A dotted line with a current length, with units, connect the origin of the operation to the base of the arrow.  

The tool code should define attachment points for the controls; for example an Extrude operation defines the length arrows as starting from the center of a geometry being extruded, and a taper angle circle is located near the model.

Any dragging updates text input in a tool configuration window. Any text input changes value in a configuration window:

- if a value has been changed through interactive controls then the value is written to a text input with units (if the input is a formula) and the whole text is selected and keypress overrides the value
- if a value has been changed through user input, standard cursor-based editing rules apply

Preview updates are made in a best-effort manner - the first preview starts immediately with move and the second preview does not start unless the first is finished. 

Formula and selection edits invalidate Apply immediately. Preview evaluation starts immediately when idle. While evaluation or mesh retrieval is pending, retain only the newest input and start it as soon as that sequence finishes, without a timer delay. During continued handle changes, completed intermediate previews may update the view; typed edits, geometry or option changes, suspension, and cancellation invalidate pending display results. Only the latest validated input enables Apply. Apply sends the validated request and preserves camera position, target, projection and zoom. Handles remain usable after a modeling validation error so the value can be corrected.

# Tool configuration windows

Every tool configuration window should present all possible inputs and settings from the protocol definition. There may be additional styling and icons per user definition.

Tool windows move by their header and resize from any edge or corner, within the viewport. The minimum requested size is 280 × 140 px, limited by the available viewport. Fields scroll while the header and action buttons remain visible. Arrow keys move the focused title or resize from the focused bottom-right grip in 10 px steps.

The header collapse button uses the Navigator's icon and leaves only the header visible. Expanding restores the previous size. Each document retains its position, size, collapse state and draft inputs for the current session. Help → Reset UI clears these layout overrides for all open documents, restoring the default position, tool width (280 px for Sketch, 320 px for Extrude), automatic height and expanded state without changing draft inputs.

Use the Sketch panel as the layout reference for solid, construction and sketch tool settings:

- Group related settings under bold 12 px captions such as **Profiles**, **Side 1**, or **Direction 2**. Use light 1 px dividers (`--border`), 9 px section padding and 4 px between field rows. Put dependent fields directly below the option that reveals them. Show positive and negative side captions only when both sides are editable.
- Align 12 px labels on the left and controls on the right, with a 90 px label column and a 7 px gap. Use `--foreground-muted` (`#65727B`) for labels and captions and `--foreground` (`#39434B`) for values. Let the control column shrink at 280 px. Wrap long labels as needed and keep the picker and its clear button on the same row.
- Start standard fields, picker buttons and short option groups at 28 px high. Let formula fields grow for multiline values. Use `--field-background` and `--field-border` for standard controls. Use `--active-background` (`#E7F1F8`), `--accent-border` (`#6588A3`) and `--on-accent` (`#294F6D`) for active options and populated pickers. Use separate buttons for short sets of choices, with selected state conveyed through `aria-pressed`. Put longer lists in a dropdown.
- Keep the picker icon at the left, its clear action at the right, and any Reverse toggle beside the picker. Use the existing 16 px icon artwork inside a 28 px button. Keep Sketch Line type, Snap, Highlight and Display in their existing icon groups.
- In Sketch Text, use a 46 px label column for Font, Style and Size. Keep Import beside the font selector and Bold and Italic beside the style selector. Right-align the Size field and its value, with a field width of up to 112 px. Horizontal and Vertical use the same label color with the existing alignment controls.
- Keep Cancel on the left and the primary action on the right in the fixed footer. Use the shared tool action colors and a 31 px minimum action height. Keep validation messages with the relevant field or directly above the footer.

## Test cases

- Move and resize Sketch and Extrude using the header, edges, corners and keyboard; keep windows within a resized viewport, with scrollable fields and visible actions. Release outside the window and cancel pointer gestures without leaving dragging active.
- Collapse to the header, move while collapsed, expand, and switch documents; retain each document's layout and draft inputs, including sketch text and extrusion formulas.
- Reset UI with active and inactive drafts, including a collapsed window; restore default layouts in every document and retain inputs, geometry and timeline. Reopening a tool in the same document retains its layout until reset.
- At 280 px and the default width, check the most populated Extrude, Revolve, Sweep, Fillet and Construction states, all three Sketch patterns, and Sketch Text. Check that long selection names, wrapped labels and multiline formulas remain readable. Verify keyboard access, Reverse and Clear, conditional fields, and the saved values when reopening a feature for editing.
