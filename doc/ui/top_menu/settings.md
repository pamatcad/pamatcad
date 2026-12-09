# Settings

**File → Settings** opens a modal on web and desktop. The left pane shows the two-level **General → Units** tree. The right pane shows **Default units**.

| Setting | Default | Choices |
| --- | --- | --- |
| Length | Millimeters | Millimeters, meters, inches, feet |
| Angle | Degrees | Degrees, radians |
| Weight | Grams | Grams, kilograms, pounds |

Save stores the defaults for future editor documents. Cancel or Escape discards the draft. Existing documents and reopened files keep their own units. Older files without a weight unit use grams. Weight is a document preference.

Search matches case-insensitive word prefixes in categories, section titles, control labels, and available choices. Each term must match in the context of the same setting. For example, `de un` finds **Default units**. Search expands matching sections and highlights the matches. Clearing search restores the prior view and keeps draft values.

**Reset all settings to defaults** restores the whole draft, including settings outside the current search. Save commits the reset. Cancel or Escape discards it.

## Checks

- Open Settings from the File menu and verify the category tree, unit choices, and initial defaults. Change all three fields, cancel, and verify the saved defaults still appear. Repeat dismissal with Escape.
- Save feet, radians, and pounds. Verify the current document keeps its units and a new document uses the saved defaults. Reload the app and check that its initial document uses the same defaults.
- Save and reopen a document with custom units. Verify an older archive without a weight unit uses grams. Check explicit feet, implicit feet in formulas, mixed units, and the conversion to millimeters.
- Search for `dE Un` with the category and section collapsed. Check that they expand and the title prefixes are highlighted. Search for `fee` to match a choice in the Length control. Clear search and verify prior expansion and draft values. An unmatched search shows an empty state and Enter leaves the dialog open.
- Reset with a search active. Cancel and verify saved values survive. Reset again and Save. Verify that a new document uses the defaults.
