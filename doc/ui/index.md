# UI definition

Closing a changed document requires confirmation. Closing the desktop app or its main window confirms once for all unsaved open documents; cancellation keeps them open. Clean documents close without a warning. Verify inactive dirty tabs, active tools, cancellation, confirmation and clean closes; web document-close behavior remains unchanged.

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

List open scenes. Each new document opens a tab. Highlight Home while its view is active; opening Home preserves document tabs. See [Home and store browser](#home-and-store-browser) and [Save and open](../api/command/scene/save/spec.md).

Opening a stored document that's already open activates its tab and preserves its in-progress edits. On web, uploading a file with the same name and contents as an open upload also activates its tab.

#### Home and store browser

The first row contains **New document** and **Open...** on desktop or **Upload...** on web. New document creates a document tab; desktop Open... opens a document through the store browser, and web Upload... selects a `.pamatcad` file from the device. An upload opens as an autosaved document until saved to a chosen folder and filename.

Below this row, one tabbed store browser combines Autosave, Recents, Local and added cloud stores. It supports two tab layouts:

- **Flat preview list:** Autosave and Recents, showing document names, thumbnails and modification dates. Selecting a preview reopens the document from its stored path or browser storage ID without another upload.
- **Tree and browser:** Local and cloud stores, with a folder tree occupying one quarter of the width on the left and the selected folder's browser occupying three quarters on the right.

**Autosave** lists recovery documents with **Download**, **Delete** and **Save as...** actions. Delete removes the recovery archive and its listing from disk or IndexedDB. Save as... opens the store browser in save mode. Only after a successful destination write, remove the source autosave from both the list and storage and associate the document with the saved file. Download exports a copy and retains the autosave. Autosaving stops after a successful Save; later edits require manual Save, including after reopening the saved file.

**Recents** uses the same preview-list layout, with **Download**, **Remove from recents**, **Delete** and **Save as...** actions. Remove from recents clears only the listing. Delete requires confirmation and removes the underlying file and its listing. Save as... opens the same save modal; preserving the original is controlled by its checkbox.

**Local** is the main storage: a virtual folder tree in IndexedDB on web, or the local filesystem starting in the user's home directory on desktop. Support browsing, creating, renaming and deleting folders and files, filtering and sorting. Folder rename preserves browser IDs and updates desktop recent/open-document paths. Folders have a Rename/Remove menu; confirm recursive removal. Keep scroll positions while navigating; show folder icons in the right pane and spacing before the file grid. Saving chooses a folder in the platform's Local store and a filename. Filter by name and sort files by name, modification date or byte size in either direction. New file creates a blank document and opens Save in the selected folder. Confirm overwrites and folder deletion, including all contents; reject conflicting rename destinations.

**Add a cloud store** is a button available only in Home; it shows an alert saying **not implemented**. Existing cloud placeholder tabs show **Coming soon** and have a right-click **Remove** menu. They cannot open or save files.

Home New document/Open/Upload and Back to editor look like buttons. Local has a toolbar above the right-hand folders/files pane: a vertical-ellipsis menu and Up icon at its left edge, then a right-aligned single-row filter textarea and Sort. The folder tree starts alongside the toolbar and spans the full browser height. The menu contains New folder, New file (outside Save), and on desktop a checked Show hidden files and folders item plus Show… → 3D files / All files radio choices. Show the path in small selectable text at the very bottom, below Save controls in modals. Folder icons have transparent interiors. File actions appear in a bottom-right vertical-ellipsis menu, also available on right-click and keyboard context-menu invocation. Reserve space so Modified never overlaps the menu control; do not show action rows or inline Delete folder controls. Use the same context-menu interaction for folders.

Desktop Local defaults to hiding hidden files/folders; the menu toggle exposes them. Always order the right pane as recognized 3D files, folders, then other files. 3D files mode (default) hides other files; All files includes them below folders. Apply the selected sort within each file group. Initially recognize only `.pamatcad`, with extensible format detection/readers. In All files mode, unsupported files have download/delete actions but cannot open as PamatCAD documents. Sort uses the shared dropdown chevron and matches the filter height. Extract embedded thumbnails in a separate worker process with bounded requests, independently of directory listing and storage writes; cache by path, modification time and size, including missing previews. Stop queued work and ignore late results after navigation. Thumbnail errors must not block browsing.

Each store has an editable color; Autosave defaults to pinkish and Local to green. Show a small dot in that color before the store name in store-browser tabs and before the filename in open document tabs. Document dots follow the document's current store, including after saving an autosave elsewhere. Persist color choices across reload/restart.

Show each file’s size beside its name in Local, Recents and Autosave. Keep the size visible when truncating long names. Omit unavailable sizes and sort them last.

Pin Local storage status below the scrolling folder tree. Show the selected volume's total and free space on desktop or the site's estimated quota and remaining space on web. For temporary browser storage, warn that the browser may delete files and offer **Enable persistent storage**. Show the result inline. If unavailable, recommend downloading important files. Keep the full path at the bottom, starting with `Local/` on web.

Use the same store browser in modals:

- **Open:** includes Autosave, Recents and storage tabs; choosing a document opens it.
- **Save / Save as:** includes storage destinations only, excluding Autosave and Recents. Choose a folder and specify a filename before saving; the cloud placeholder is not a destination. For a saved source file, Save as... includes a **Preserve original file** checkbox, checked by default: checked keeps the source file; unchecked deletes it only after successfully writing a different destination. This option does not apply to autosaves, which are always removed after a successful save. The open document becomes associated with the destination.

Cancellation or a failed write preserves the source document, autosave and existing saved files. Report storage errors without publishing a successful save or closing the document. See the [File menu](top_menu.md) for actions by document state.

#### Store-browser checks

- Verify file sizes on both platforms, including zero bytes and long names. Check **Largest first** and **Smallest first** across units and rounded ties, keeping folders alphabetical and file groups intact.
- Check the full path after nested navigation and renaming an ancestor. Scroll both panes and verify storage status stays visible. Check desktop capacity after navigation and web estimates, opt-in, denial, persistence and unavailable APIs. Status failures must not block browsing or saving.

- Verify file ellipsis/right-click menus expose identical actions, keyboard dismissal works, and Modified does not overlap the control. Verify folder Rename/Remove menus in both panes, collision rejection, and no inline Delete folder action. Folder navigation preserves tree scroll; folder renaming preserves IDs on web and updates open-document/recent paths on desktop.
- Desktop: verify hidden entries are initially absent and appear with the menu toggle; 3D files mode shows .pamatcad files above folders and hides other files; All files adds other files below folders. Verify the toolbar menu/submenu, keyboard access, bottom path, transparent folder icons, and the Sort chevron and height. Extract thumbnails for unindexed archives, reuse cached previews, invalidate changed files, tolerate invalid/missing/oversized previews, and navigate while previews are pending without stale updates.

- Verify Home highlighting and preserved document tabs, platform-specific first-row buttons, both tab layouts and the one-quarter/three-quarter split.
- Verify previews, dates, reopening without upload, autosave Download/Delete/Save as..., and cleanup on disk and IndexedDB only after a successful save. Pending autosave writes must not recreate a removed recovery entry.
- Reopen an open document through Home, the Open dialog and Upload. Verify its existing tab activates with edits intact. A same-name upload with different contents opens separately.
- Verify Recents Remove from recents leaves the file intact, Delete confirms before deleting it, and Save as... preserves or deletes a saved source according to its checkbox, checked by default. Autosaves are always removed after a successful save. Verify cancellation/failure and saving to the current destination without deleting it.
- Create, browse, filter, sort and delete folders/files in browser Local storage and the desktop filesystem; choose a folder and filename when saving. Verify persistence across reload/restart and migration of existing browser files into Local’s root without changing their IDs or contents.
- Verify modal tab inclusion/exclusion, hidden Add a cloud store in modals, its exact not implemented alert on Home, and removal of existing cloud placeholders without affecting Local.
- Verify editable store colors in both store-browser and document tabs, including persistence and destination changes. Verify web uploads enter Autosave, and cancellation, missing files, storage quota/permission errors and failed saves do not lose the source or a previous valid file.

#### Ribbon area

There are multiple ribbon configurations that can we switched with a selector on the left or the ribbon. Each ribbon is divided by sections, each sections has two rows of icons.

Solid's Create section uses icons without visible labels, ordered across the first row and then the second: New sketch and Extrude above Revolve. Keep the same ribbon height as Sketch; command names remain available through tooltips, accessible labels and overflow menus.

Construction has eleven direct icon buttons, one for each [plane, axis or point tool](../api/command/scene/construction/create/spec.md), with distinct SVGs and individual tooltips.

Configuration's Parameters button also uses an icon without a visible label; its expanded tooltip describes shared document parameters and shows a stylized parameter table.

The ribbon is a floating card at the upper left of the working area; the navigator begins below it. Preserve at least 32 px clearance from the view cube and its Home/align controls. The ribbon and its dropdowns must respect this space, including during resizing. Desktop minimum window dimensions stay unchanged.

When space is limited, cap the visible icon columns across sections, retaining leading commands in their original order. Trailing commands appear under the section caption dropdown. Stop at three columns; naturally smaller sections retain their natural size. If this still cannot fit, move whole sections, from right to left, into the tall More button. Its popup groups all commands by section. Growing the window restores the original order and full contents. Active and disabled states, tooltips, keyboard access and command behavior are identical in the ribbon and its dropdowns.

Workbench and overflow menus keep a 6px gap below the card. Shift them left when needed to preserve view-cube clearance; only place them below the protected area if there is not enough horizontal space.

Use [Command search](top_menu/settings.md#keyboard-shortcuts) (default Double Shift) to search enabled ribbon commands, including overflow. Solid, Surface, Mesh and 3D share results, with the current ribbon first. Region Display stays in Mesh. Sketch and CAM each search only their own ribbon. Regular shortcuts keep their existing scopes.

The pointer starts 10 px inside the popup’s top-left corner, adjusted to fit the window. Type a case-insensitive prefix to see commands with icons. Each sketch variant has its own row. Click a match or use ↑/↓ and Enter. Escape or moving the pointer outside the popup dismisses search without changing the active tool.

Verify Mesh can run Solid Extrude and Surface Extrude without switching workbenches. Check workspace labels and order for commands with the same name, a single result for Import Mesh and New sketch, icons for commands and variants, Mesh-only Region Display, and separate Sketch and CAM searches.

Verify Sketch `re` lists three rectangles followed by Remove, `circle` five circles and `ar` two arcs. Check placement at window edges, a stationary popup during hover, click and keyboard activation, dismissal, empty results, disabled and overflow commands, and workbench changes. Holding Shift, using it with other keys or mouse gestures, editing text and recording shortcuts must not open search.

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
    - [Import Mesh](../api/command/mesh/import/spec.md)
- Sketch - see [Sketches and sketch workbench](sketches.md)
  - Geometry
    - New sketch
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

Closing a saved document prompts only after committed changes or with an unfinished tool; use its current saved filename. Verify save/close without a prompt, later edits with a prompt, cancelled previews, failed writes, and renamed files.
