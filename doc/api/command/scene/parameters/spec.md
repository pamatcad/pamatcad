# Name

Parameters

# Short Description

Define and edit parameters that are shared throughout the document.

# Description

Configuration → Parameters is available in every workbench. Define named values once and reference them directly, for example `wall_thickness * 2 + 1 mm`.

## Scope

Document parameters, formula bindings, dependency tracking, and a shared ribbon dialog.

## Intent

Drive sketches and solid features from reusable, unit-aware inputs without tying those inputs to geometry.

## Inputs

Parameters are shared across branches and separate between documents. Names are unique and match `^[a-z_][a-z0-9_]*$`: lowercase ASCII letters or underscore first, then lowercase letters, digits, or underscores. Formulas may use constants and other document parameters; sketch measurements are not parameter sources. Existing sketch-dimension references remain supported in feature formulas. A newly entered sketch formula with a name shared by a local dimension and a parameter is ambiguous and must use an explicit dimension reference or a distinct parameter name. Previously bound references retain their meaning. Unit suffixes keep their meaning, including when a parameter has a unit's name.

## Parameters

An optional `unit` on `scene.evaluateFormula` sets the implicit and display unit for that evaluation. It must match `expectedDimension`. Removal previews include affected CAM setups and operations in `cam`.

Each parameter has a stable ID, name, unit, formula, and computed value. The SDK exposes `scene.parameters.list`, `preview`, `apply`, `add`, `update`, and `remove`; batches use `scene.parameters.change` with the inspected revision. Supported units are mm, cm, m, in, deg, rad, and scalar (shown as unitless). Bare numbers in a parameter formula use its selected unit. Explicit units retain their physical meaning. Reject cycles, missing inputs, incompatible dimensions, division by zero, and nonfinite results. Renaming preserves bindings and updates displayed references.

Addition and subtraction infer an exact unit for unitless terms within each complete additive group. If the unit-bearing terms all use the same unit, assign that unit to every unitless term regardless of operand order; if their units differ, reject the ambiguous inference. Explicit quantities of compatible dimensions still convert normally when no unitless term needs inference. Parentheses define separate groups. Multiplication/division retain their unit powers: scalar factors preserve a quantity’s unit, equal dimensions divide to a unitless ratio, and incompatible unit powers cannot be added. An entirely unitless result uses the destination’s existing implicit-unit rules. Parameter references supply their declared unit; sketch-dimension references supply their computed/display unit. Apply these rules in the shared parser for direct evaluation, parameters, sketch equations, offsets, text, and solid features.

Computed lengths and coordinate magnitudes must not exceed 100,000,000 mm (100 km); angles must not exceed 100,000,000 degrees in magnitude. The limits are inclusive and checked after conversion to mm/degrees. Apply them to final values, including numeric API inputs; finite constants and unitless values can exceed these limits when arithmetic produces an allowed result. Errors identify the value and maximum magnitude in base units. These guardrails do not guarantee solver convergence below the limits.

## Preview, results and effects

The dialog previews computed values without changing the document. Apply commits the draft together; Cancel discards it. Active sketch editing permits parameter changes, refreshes the working geometry, and preserves uncommitted sketch edits. Cancelling that sketch does not undo already-applied parameter changes. Other open tools, including Extrude, lock parameter editing.

Use shared outline-free focus highlights. The action footer has 16px above its separator and 16px between the separator and Cancel/Apply; status-bar styles apply only to the application footer.
The unit selector uses the same 34px field height on desktop and web, with the shared chevron and native selection/keyboard behavior.

Formula fields in Parameters, Extrude, and Sketch offer parameter-name completion at the caret, including uncommitted parameters in the dialog. Suggestions show name, computed value when available, and unit; typing filters by substring. Arrow keys navigate, Enter or Tab inserts the selected name, and Escape dismisses suggestions without applying or cancelling the surrounding tool. Clicking a suggestion preserves field focus. Completion replaces only the current token or selection and ignores unit suffixes, numeric literals, and existing qualified references. Ctrl+Space opens the available names. Completion remains specific to the current document and refreshes after parameter changes.

All formula editors (Parameters, Extrude, and Sketch) grow and shrink with the expression. Width in character units is `max(12, 3 × longest referenced parameter name length, min(expression length + 2, 40))`, limited by available screen space. Reserve one row per 40 characters (1–40: one, 41–80: two), with additional visual wrapping if space is constrained; wrapping never changes the stored expression. Preserve existing Enter/Tab/Escape behavior, caret selection, and dimension-reference insertion. Autocomplete uses compact 12px text, content-sized width, a small radius, and no shadow.

Apply recalculates each dependent branch through its end, preserving the active branch and every cursor. Evaluate the active branch first. Reuse identical evaluated prefixes across branches and unchanged geometry within each branch. Show results in the timeline and Log. Parameter definitions are document inputs, not additional timeline entries. Parameter dependencies appear in the read-only dependency viewer. Highlight marks direct and indirect consumers on the active timeline, including dependencies through other parameters.

Removing an unused parameter needs no usage warning. Removing a used parameter requires confirmation listing its current value and affected parameters/features across branches, including the working sketch. Replace only references to that parameter with its current value in explicit units, preserving the surrounding expression and numeric precision. The inspected document revision must still match at Apply. Failed edits publish neither changed parameters nor partial geometry.

## Topology and references

Parameter references bind to IDs. Renames and numerical replacement on removal must not change unrelated references, unit suffixes, scientific notation, or part of another name. Existing `parameters[name]` references remain readable for compatibility. Stale branch results keep the parameter values from their successful evaluation until recomputed. Up-to-date branches immediately receive current parameters, including unused inputs, without rebuilding geometry. Command replay uses the same public API format.

## Errors

InvalidParameter for invalid names, formulas, units, or cycles. NotFound for unknown parameter IDs. InvalidState for stale revisions, unconfirmed removal of a used parameter, or changes during a solid-tool preview. Reject new active-branch feature failures and preserve the previous parameter table, working sketch, and evaluated scene on rejection. Inactive feature failures mark their branch as needing repair and do not prevent other branches from updating.

## Test cases

- Verify explicit input units, CAM removal warnings and replacement of a referenced parameter after reopening.
- Accept the positive/negative length and angle limits, reject values immediately beyond them in mm/cm/m/in/deg/rad and numeric inputs, and retain finite scalar arithmetic, large ratios/cancellation and multi-turn angles. Parameter errors include the computed value and limit, preserve the table and dependent geometry, and recover after correction. Exercise native and WASM.

- Exact arithmetic examples: `1 mm + 3 mm * 6` → 19 mm; `1 mm + 3 * 6` → 19 mm; `1 mm + 360 deg / 120 deg` → 4 mm; reject `1 mm + 3 mm * 3 deg` and `1 mm + 360 deg / 3`.
- With `width1 = 10 mm`, `width1 + 3 + 3 + 5 - 1 - 1` evaluates to 19 mm. Extruding a 10 × 10 mm profile gives 1900 mm³; changing `width1` to 12 mm gives 2100 mm³, preserved by replay.
- Verify inherited cm/in/rad units, unit-bearing terms in every additive position, subtraction/unary signs, scalar parameter and canceled-ratio operands, multiplication precedence, and parenthesis boundaries. Reject mixed-unit inference such as `1 mm + 2 + 3 cm` in all orders; preserve explicit compatible conversions and ordinary dimension errors, zero division, and nonfinite rejection.
- Verify inferred-unit formulas in parameter dependencies, same-sketch symbolic measurement equations, linked offsets, text size, and extrusion. Check source updates, stable bindings, preview/commit agreement, shape dimensions/volume, repeat recomputation, command replay, and native/WASM parity. Invalid updates preserve geometry and parameter state. Stored expressions retain their text and explicit-unit inference is independent of the receiving document’s units.

- Add, update, rename, and remove parameters in length, angle, and scalar units; check conversions, implicit units, chained formulas, and stable references after renaming or name reuse. Reject duplicate/invalid names, unavailable inputs, cycles, sketch-measurement sources, incompatible units, and division by zero atomically.
- Drive sketch dimensions, linked offsets, text size, and extrusion formulas. Compare shape volumes and positions after changes; unchanged/independent features retain revisions and repeat recalculation evaluates no features. Verify graph edges, direct/indirect consumers, and document isolation.
- Change a shared parameter repeatedly with active and inactive cursors at zero, intermediate positions and the end. Verify automatic updates through each dependent head, a single evaluation of shared geometry, unchanged independent revisions, and no stale warnings on updated paths. Check volumes and revisions after switching, cache eviction, save/open, manual recalculation and replay. Fail an inactive cut, verify successful siblings and shared diagnostics, then repair it by changing the parameter. Reject new active failures atomically.
- Removal warns about all parameter/feature users and a working sketch; requires confirmation and the current revision. Substitute explicit-unit values with parentheses while preserving other terms, similarly named parameters, and geometry across branches. Invalid batches and new active-branch failures leave parameters and geometry unchanged.
- Parameter changes while creating or editing a sketch preserve draft geometry and update dimensions. Sketch Cancel restores committed geometry evaluated with the new parameters; Finish commits the draft. Invalid updates preserve both. Solid previews reject parameter changes.
- Replay recorded public parameter/model commands in a fresh core and compare values, references, graph, and shape properties.
- Validate lowercase/underscore names and all digits after the first character; reject uppercase, whitespace, punctuation, Unicode, and numeric starts on add/rename. Exercise bare references across parameter chains, dimensions, offsets, text, and extrusion; preserve qualified references and bindings through renames, removal, branch recomputation, and replay. Reject ambiguous new local-dimension references while preserving existing bindings; verify unit-name parameters and scientific literals are not rewritten as references.
- Browser completion checks cover Parameters (including draft names), Extrude, sketch drawing/dimension fields and tool formulas, substring filtering, caret/selection replacement, pointer acceptance, arrow/Enter/Tab/Escape, no accidental tool submission/cancellation, unit/exponent suppression, refreshed names, and document isolation. The dialog uses the shared tooltip instance inside its modal layer; returning to a tool preserves its tooltips.
- Browser formula layout checks cover 40/41/80/81-character boundaries, longest referenced name (excluding unused names, unit suffixes and exponent tokens), growth and shrinking, saved formulas, drag values, compact popup dimensions, caret/selection and keyboard behavior in multiline fields, dimension-reference insertion, and bounded placement near viewport edges.
- Browser tests cover the shared Configuration section in Solid and Sketch, visible table columns at desktop width, dialog preview/Apply/Cancel, unit and formula errors, renaming, removal warnings, timeline highlighting, document isolation, editable parameters during sketching, and locked editing during Extrude.

## History

Document parameter inputs and their shared Configuration dialog.
