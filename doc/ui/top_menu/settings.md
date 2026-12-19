# Settings

**File → Settings** opens a modal on web and desktop. The initial page is **General → Units**.

| Setting | Default | Choices |
| --- | --- | --- |
| Length | Millimeters | Millimeters, meters, inches, feet |
| Angle | Degrees | Degrees, radians |
| Weight | Grams | Grams, kilograms, pounds |

Save stores the defaults for future editor documents. Cancel or Escape discards the draft. Existing documents and reopened files keep their own units. Older files without a weight unit use grams. Weight is a document preference.

Search matches case-insensitive word prefixes in categories, section titles, control labels, and available choices. Each term must match in the context of the same setting. For example, `de un` finds **Default units**. Search expands matching sections and highlights the matches. Clearing search restores the prior view and keeps draft values.

**Reset all settings to defaults** restores the whole draft, including settings outside the current search. Save commits the reset. Cancel or Escape discards it.

## Keyboard shortcuts

Under **General → Keyboard shortcuts**, click a binding and press the new keys. Escape cancels recording. Clear removes the binding. Save applies changes across documents and restarts. Ctrl displays as Cmd on macOS. Keys use physical positions across keyboard layouts.

| Scope | Defaults |
| --- | --- |
| Global | Ctrl+O Open, Ctrl+S Save, Ctrl+W Close document, Ctrl+Z Undo, Ctrl+Shift+Z Redo, Ctrl+Space Formula autocomplete, Double Shift Command search, M Measure, H Fit isometric view |
| Solid | S Sketch, E Extrude, R Revolve, W Sweep, L Loft, F Fillet, O Offset Face |
| Sketch | R Rectangle, C Circle, T Text, P Project, V Vertical, H Horizontal, E Equal, L Line, D Dimension |

All other workspace ribbon tools start unassigned. Each workspace has one section. Solid & Sketch contains the shared Construction and Configuration bindings. Search by workspace, ribbon section or tool.

Workspace bindings override global bindings. A full-width line below the action shows global conflicts in red and workspace overrides in yellow. Unrelated workspaces can reuse keys. Disabled tools stay unavailable. System text shortcuts Ctrl+C, Ctrl+V and Ctrl+X are fixed. Browsers may intercept shortcuts such as Ctrl+W.

To record a double tap, press and release Shift, Ctrl, Alt (Option), Space or macOS Cmd twice within 350 ms. Double Ctrl and Double Cmd are distinct. Space retains its normal behavior in text fields and on focused buttons. System shortcuts can intercept these gestures.

Formula autocomplete works only in formula fields. Ctrl+Space keeps Control on macOS. Use a Ctrl or Alt combination, Shift+Space, a function key or a double modifier tap to preserve normal typing. Clearing the binding keeps automatic suggestions.

## Checks

- Verify M runs Measure in Solid, Solid Import Mesh starts unassigned and Sketch H overrides global Home. Check physical keys with Cyrillic input, Ctrl and Cmd, disabled tools, held keys, text editing, system clipboard shortcuts and document close.
- Check warnings for all affected workspaces as keys are assigned or cleared, including shared commands. At minimum desktop width, verify 11px warnings align with the action label and span the row 1px below the controls.
- Search by workspace and action, reject duplicate bindings, cancel recording, clear, reassign, save and reload. Check that Cancel discards a reset and Save commits it.
- Record and run each supported double tap. Verify global conflicts, workspace overrides, interrupted and slow taps, and clearing, rebinding and resetting Command search. Check double modifiers in formula fields and preserve space entry.
- Compare the list to every workspace ribbon section. Verify unassigned defaults, shortcuts for overflow tools, independent keys across workspaces, and conflicts with shared tools.
- Verify manual formula suggestions with Ctrl+Space, a reassigned shortcut after reload, and a cleared binding. Check that typing still offers suggestions and that the canvas ignores the formula shortcut.
- Open Settings from the File menu and verify the category tree, unit choices, and initial defaults. Change all three fields, cancel, and verify the saved defaults still appear. Repeat dismissal with Escape.
- Save feet, radians, and pounds. Verify the current document keeps its units and a new document uses the saved defaults. Reload the app and check that its initial document uses the same defaults.
- Save and reopen a document with custom units. Verify an older archive without a weight unit uses grams. Check explicit feet, implicit feet in formulas, mixed units, and the conversion to millimeters.
- Search for `dE Un` with the category and section collapsed. Check that they expand and the title prefixes are highlighted. Search for `fee` to match a choice in the Length control. Clear search and verify prior expansion and draft values. An unmatched search shows an empty state and Enter leaves the dialog open.
- Reset with a search active. Cancel and verify saved values survive. Reset again and Save. Verify that a new document uses the defaults.
