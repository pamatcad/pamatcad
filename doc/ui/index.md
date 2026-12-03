# UI definition

## UI structure

UI should look the same on desktop and in browser. Mobile UI is not supported. During initial load the app should display a loading screen.

See [Default palette and visual style](default_palette.md) for colors, typography, icons and control sizes.

## Tooltips

All controls in the Solid and Sketch ribbons and the Sketch and Extrude tool windows use shared custom tooltips, including disabled buttons, fields, selectors, and window movement, resize and collapse controls. Command controls use the documented Name; separate tools sharing one API command use their individual tool names; without command information, retain their existing tooltip or concise label, such as “New sketch”. Canvas dimension inputs remain tooltip-free.

Use the theme's graphite foreground as the tooltip background and its white background as text color: 12 px text, 18 px line height, 5 px vertical and 8 px horizontal padding, and 4 px corners, without animation. Show the name after 100 ms of hover; switching controls within 500 ms of a visible tooltip is immediate. Keyboard focus shows the name immediately.

At 500 ms total hover or focus time on the same control, retain the name and add its Short Description and optional `illustration.svg`. Restart this timer for each new control; controls without additional information remain compact. Expanded tooltips are at most 320 px wide, with the illustration on a white inset at its original aspect ratio. Place tooltips 6 px below the control (below both rows in ribbons), flip above when necessary, and keep 8 px from window edges. Expanded tooltips require at least 20 px from the left edge, including beside overflow menus.

The editor build reuses the [command documentation sources](../generation.md#additional-documentation) through the shared spec parser. `data-tooltip-command` identifies the documented command (for example `solid.extrude`); `data-tooltip` supplies the fallback label. Missing illustrations are omitted.

Keep the tooltip visible while its control has keyboard focus or the pointer is over the control or tooltip; allow 100 ms to cross the gap. Dismiss on keypress (including Escape), pointer press, scrolling, window resize or blur, or removal/hiding of the control. Preserve existing shortcuts and field error descriptions. Use `role="tooltip"` and `aria-describedby`, with no duplicate native tooltip.

Verify all four areas, disabled controls, 100/500 ms stages and immediate label switching, fallback labels and missing illustrations, cancellation before expansion, keyboard focus and Escape, expanded content near window edges, formula error descriptions, dynamically replaced variants, document switching, window collapse and resizing, and exclusion of canvas dimension inputs.

## Screen structure

### Header 

#### Top menu

File and Help. On OSX systems this should be the system top menu.

See [Top menu](top_menu.md) for full menu structure.

#### Tab bar

List open scenes. Each "new scene" opens a tab. Home lists recent documents with thumbnails, modification dates and Saved/Autosave labels. Entries reopen from their path or browser storage ID. Remove deletes an autosave completely; Remove from recents only hides a manual save. Home preserves open tabs. See [Save and open](../api/command/scene/save/spec.md).

#### Ribbon area

There are multiple ribbon configurations that can we switched with a selector on the left or the ribbon. Each ribbon is divided by sections, each sections has two rows of icons.

Solid's Create section uses icons without visible labels, ordered across the first row and then the second: New sketch and Extrude above Revolve. Keep the same ribbon height as Sketch; command names remain available through tooltips, accessible labels and overflow menus.

Construction has eleven direct icon buttons, one for each [plane, axis or point tool](../api/command/scene/construction/create/spec.md), with distinct SVGs and individual tooltips.

Configuration's Parameters button also uses an icon without a visible label; its expanded tooltip describes shared document parameters and shows a stylized parameter table.

The ribbon is a floating card at the upper left of the working area; the navigator begins below it. Preserve at least 32 px clearance from the view cube and its Home/align controls. The ribbon and its dropdowns must respect this space, including during resizing. Desktop minimum window dimensions stay unchanged.

When space is limited, cap the visible icon columns across sections, retaining leading commands in their original order. Trailing commands appear under the section caption dropdown. Stop at three columns; naturally smaller sections retain their natural size. If this still cannot fit, move whole sections, from right to left, into the tall More button. Its popup groups all commands by section. Growing the window restores the original order and full contents. Active and disabled states, tooltips, keyboard access and command behavior are identical in the ribbon and its dropdowns.

Ribbon popups keep a 6px gap below the card. Shift them left when needed to preserve view-cube clearance; only place them below the protected area if there is not enough horizontal space.

Overflow tooltips sit outside the command grid: to its left when there is room, otherwise below or above the popup.

Verify both collapse stages and one-pixel boundaries between them, restoration on expansion, gizmo clearance with the navigator open/collapsed/resized, and a consistent 6px popup gap within short windows. Execute hidden commands, preserve active tool state through resizing and Escape dismissal, and verify the workbench picker and all section menus with pointer and keyboard.

The workbench selector opens a grid of square icon-and-name tiles below the ribbon. Use two columns for up to four workbenches, three for five through nine, and continue with the ceiling of the square root of the count. Empty cells are not shown. The active workbench is highlighted. The picker is disabled while busy or without an open document.

Verify pointer selection, arrow-key navigation, Home/End, Enter/Space, Escape, outside click and Tab dismissal. Escape closes only the picker, preserving an active modeling tool. Selection restores focus to the selector; document changes and automatic workbench switches update its icon, name and selected tile. The popup stays within the window and closes when the window resizes.

Currently the sections, starting from ribbon configurations, are:

- Shared by all workbenches
  - Construction — [planes, axes and points](../api/command/scene/construction/create/spec.md)
  - Configuration
    - [Parameters](../api/command/scene/parameters/spec.md)
- Solid
  - Create
    - New sketch
    - Extrude
    - Revolve
- Sketch - see [Sketches and sketch workbench](sketches.md)
  - Geometry
    - Point
    - Line
    - Rectangle
    - Circle
    - Arc
    - Ellipse
    - Slot
    - Spline
    - Text
  - Constraints
    - Equal
    - Coincident
    - Fix
    - Concentric
    - Midpoint
    - Parallel
    - Perpendicular
    - Tangent
    - Horizontal
    - Vertical
    - Symmetric
    - Collinear
    - Point on curve
  - Tools
    - Dimension
    - Offset
    - Split
    - Rounding
    - Scale
    - Move
    - Project

### Working area

3D viewport of the current scene with a tabbed Navigator card fixed at the upper left, and a 3d view on the right. On the 3D view there are at least three overlays - a gizmo cube, axes and a home button in the top right, a current tool configuration in the pop-up just below the gizmo, and a misc switcher in the right bottom corner.

See [Scene browser](scene_browser.md) for more details.
See [Working area and tool window guidelines](working_area_and_tool_windows.md)
See [Interactive Extrude](extrude.md) for tool behavior and acceptance cases.

### Timeline

Current timeline display.

### Logs and JS console area

Tabbed logs windows. **Console** is an interactive js console, and **Command log** logs every command sent to the backend. **Log** reports timeline recomputation and retains the latest 10,000 lines per document. **Scene browser** displays current scene as a browseable tree view.

This block is collapsed by default, and can be popped out (and back) as a separate window, similar to Chrome dev console. To open console, click "Debug console" button.

See [Logs and console](logs_and_console.md) for more details.

### Status line

Thin line, displaying either current status or a progress bar for lengthy operations (e.g. timeline recalculation).

See [Status line](status_line.md) for more details.
