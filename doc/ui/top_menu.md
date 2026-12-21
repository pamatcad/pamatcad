# Top menu definition

- File
  - New — creates a document in a new tab.
  - Open — opens the [store browser](index.md#home-and-store-browser) in an open-document modal.
  - Upload... — web only; selects a `.pamatcad` file from the device.
  - Download... — web only; downloads a `.pamatcad` copy of the active document, including its latest committed edits, whether autosaved or manually saved.
  - Document actions follow the above items and depend on the active document:
    - Autosave, on both platforms:
      - Save... — opens the store browser in save mode to choose a destination folder and filename.
      - Close... — discards the document and its autosave, then closes it.
    - Saved file:
      - Save — updates the current file without a destination prompt.
      - Save as... — opens the store browser in save mode.
      - Rename... — renames the file in its current folder.
      - Delete... — asks for confirmation, then deletes the file and closes it.
  - Settings - see [Settings](top_menu/settings.md)
- Edit
  - Undo and Redo — reverse or reapply the latest document action.
  - Import
    - [Solid…](../api/command/solid/import/spec.md) — adds STEP or BREP solids to the current document and embeds their source.
    - [Mesh…](../api/command/mesh/import/spec.md) — opens the same Import Mesh tool as Solid → Create and Mesh → Create.
  - Export
    - [Solid… and Mesh…](../api/command/scene/export/spec.md) — save all, selected, or visible bodies. The Navigator offers both commands for selected bodies and parts.
- Tools
  - [Export as webpage…](../dev/web-export.md) — publish a configurable document as a static website.
  - Capture screenshot — PNG at the display's native pixel density, with menus closed; browser download on web, Save As on desktop.
    - Full app — document tab bar through status bar, including docked panels.
    - Viewport with UI — viewport including tool dialogs, handles and navigation controls.
    - Viewport without UI — same view and visible scene content (including grid, axes, construction planes and sketch annotations), without dialogs, handles or navigation controls.
- Help
  - Performance diagnostics — compare request times, rectangle previews and viewport frame intervals. [Measurements and interpretation](../dev/performance.md#editor-diagnostics)
  - Reset UI - reset all saved UI data, including toolbar states, positions, dialog customizations etc
  - About - small dialog window with app version, occt version and a link to github

Ctrl/Cmd+O invokes Open; Ctrl/Cmd+S invokes Save... for an autosaved document and Save for a saved file. Document actions are unavailable without an active document. Save modals exclude Autosave and Recents; all store-browser modals omit Add a cloud store. Download does not change the document's storage association.

## File menu checks

- Verify action order, labels and availability for autosaved/saved documents on desktop and web, including shortcuts and the transition after a successful save.
- Verify destination selection, in-place Save/Rename, confirmed Delete, autosave discard on Close, and web Upload/Download. Cancellation or failure preserves the open document and existing files; download leaves its storage association unchanged.
- After an autosave fails for lack of space, download and reopen the copy. Verify it contains the latest edits and the previous autosave remains intact.
- Exercise the shared [store-browser checks](index.md#store-browser-checks).

## Screenshot checks

- Verify all three menu actions in web and native builds, including keyboard submenu navigation and About without navigation instructions.
- Decode saved PNGs at 1×, 2× and above 2× density; verify exact capture bounds, nonblank geometry, icons/text, tool dialogs and navigation controls in the appropriate modes.
- Capture during sketch editing and extrusion preview, retaining scrolled panels and checkbox state. Preserve camera, geometry, selection, input values and normal rendering after capture, cancellation or failure.
- Verify browser downloads, desktop PNG saving, Save As cancellation, and reported save errors. Floating output windows are outside the main-app capture.
