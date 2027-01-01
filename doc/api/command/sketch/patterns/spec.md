# Name
Sketch patterns

# Short Description
Repeat sketch geometry in a grid, around a center, or along connected curves.

# Description
Use the three sketch Pattern tools to create linked copies. Double-click a pattern icon to edit its definition.

# Scope
Linked patterns of planar sketch points and curves, exposed by three separate sketch Tools: Grid Pattern, Circular Pattern and Along Line Pattern.

# Intent
Repeat selected geometry while retaining an editable pattern definition. Source edits regenerate owned copies; copies retain their geometry and allow individual construction overrides.

# Inputs
Geometry references belong to the same sketch; construction-axis references belong to its scene. Sources are nonempty points/curves, including required defining points, ellipse axes and spline helpers. Text outlines/frames must first be converted to ordinary geometry. Generated and projected curves may be referenced as sources through the API. Construction membership follows each source entity until explicitly set on a copy. Directions are nonzero straight sketch lines or construction axes projected onto the sketch plane and normalized. Reject axes perpendicular to the plane and parallel pairs of grid directions. Circular centers are points. Paths contain distinct curves forming one connected, unbranched open or closed chain; endpoint connectivity uses 1e-7 mm. Crossings do not connect a path. The first supplied curve determines traversal orientation (and the seam of a closed path); Reverse reverses traversal. Paths accept lines, arcs, circles, ellipses and fit/control splines.

# Parameters
`sketch.patterns.add({ sketch, parameters, preview? })` creates a definition; `sketch.patterns.update({ sketch, id, parameters, preview? })` replaces its parameters without changing its type or ID. SDK `patterns.get/all` read `state().patterns`. `sketch.remove` accepts the pattern ID. Lengths, angles and counts use existing formulas and stable dimension/parameter bindings. Numeric lengths/angles use mm/degrees; expression units follow the document. Counts are nonnegative integers specifying additional copies. Zero leaves the source unchanged and keeps the pattern editable. Positive distances exceed 1e-7 mm. At most 10,000 requested instances and 100,000 generated entities per pattern are allowed, validated before allocation.

- Grid: `type: grid`, `sources`, `mode: spacing|total`, `directions` (one or two). Each direction has exactly one of `line` or `axis` (an existing construction `AxisRef`), optional `reverse` (false), `mode: oneSided|twoSided`, `positive: {count,length}` and `negative` only for two sides. Each side has its own count. Spacing uses signed distances `i*length`; Total uses `i*length/count`. Cartesian products include the original origin only once.
- Circular: `type: circular`, `sources`, `center`, `mode: full|partial`, `count`, and `startAngle/endAngle` for partial mode. Full uses `360*i/(count+1)` for `i=1..count`. Partial uses evenly spaced inclusive start/end rotations relative to the original; decreasing angles rotate clockwise. Its span may not exceed one turn. One placement uses Start. End is optional below two copies and retained for later increases. Identity rotations reuse the original; repeated placements modulo a turn are emitted once. The preview reports actual generated count (e.g. count 3 over 0–90 degrees adds 2 copies). The source is never moved.
- Along Line: `type: alongLine`, `sources`, `path`, optional `reverse` (false), `mode: spacing|total`, `count`, `distance`, `orientation: keep|tangent`. Distances are `i*distance` or `i*distance/count` from the path start. Reject distances beyond the path; closed paths allow at most one lap and reuse the original at the seam. Keep translates by `P(s)-P(0)`. Tangent maps `p` to `P(s)+R(tangent(s)-tangent(0))*(p-P(0))`, preserving the source offset. At a join use the outgoing tangent, except the terminal open endpoint uses the incoming tangent. Undefined tangents reject Tangent mode only. Positions use exact kernel curves and numerical arc-length inversion, independently of display samples.

# Preview, results and effects
Return the pattern definition, generated mappings and actual generated instance count. Shared transactional previews, automatic/manual recompute, Finish/Cancel and replay apply. Pattern inputs, including formula dependencies, regenerate in dependency order; cycles fail atomically. Copies carry hidden fixed values and no independent freedom; source driving constraints/dimensions are not duplicated. Reject direct drag/transform/trim/spline edits, Fix, driving dimensions and line orientation on outputs. Geometric constraints can reference generated points and curves alongside editable geometry. The editable geometry follows regenerated outputs. Reject output-only relations and feedback into pattern inputs.

`sketch.construction` sets Normal or Construction on selected generated entities and their defining points within each copy. Store explicit values by instance key and source ID. Surviving overrides persist through regeneration and save/open. Removing a copy or source drops its overrides. New copies inherit the source. Spline helpers remain construction. Driven measurements and downstream regions remain available through the API.

Sources use normal sketch selection, including Shift and connected selection. Shared reference selectors pick directions, center and path without changing sources; single-reference picking returns to source selection, while the path selector toggles on/off for multiple picks. Formula fields occupy separate labeled rows. Pattern Apply/Cancel buttons remain visible outside the scrolling fields.

Clicking a pattern icon highlights inputs (including defining points/helpers, center/directions/path) and outputs in distinct semantic colors, without changing command operands. Click or Shift-click generated entities individually, before or during a constraint command. Double-click selects connected geometry within the same copy. Only double-clicking the icon opens its saved parameters. Icons remain visible independently of Constraints. Apply commits; Cancel/Escape discards the draft. Deleting a selected pattern removes all its outputs and preserves sources. Individual output deletion is rejected by the API. Pattern highlighting may temporarily expose hidden inputs without making them editable.

# Topology and references
Retain generated identities by pattern ID, instance key (signed grid coordinates or circular/path ordinal), and source entity ID. Parameter changes preserve surviving IDs and spline/ellipse helper ownership. New instances allocate monotonic IDs. Source removal, incompatible source topology, or removal of referenced outputs fails without changing state. Complete pattern deletion also protects dependent patterns/offsets/dimensions/constraints. Normal closed curves contribute exact sketch regions and downstream solids; construction curves do not.

# Errors
Use `INVALID_PARAMETER` for invalid selections/counts/units/distances, degenerate or disconnected inputs, limits, missing/cyclic references, output edits and referenced-output removal; `INVALID_STATE` for operations outside an editable sketch. Kernel evaluation failures use `KERNEL_FAILURE`. Failed operations publish no partial geometry or ID allocation.

# Test cases
- Preview and apply zero copies in all layouts. Change a formula from two copies to zero and back, including save/open and replay. Verify the source is unchanged, placement formulas survive and copies return. Reject negative, fractional and excessive counts.
- In Along Line, double-click a path curve to select its tangent chain without changing the sources. Click one curve to remove it.
- Canvas controls follow the preview and share formulas with the panel. Check grid spacing and total length on reversed and independent sides, inactive sides, full-circle count, signed partial angles and single placement, reversed and curved path travel, formula editing, cancellation and reopening.
- Grid: arbitrary oblique directions, one/two dimensions, independent sides, Spacing/Total, zero inactive sides, formula counts/lengths, exact positions and copy counts; construction axes on XY/XZ/YZ and tilted supports, mixed axis/line directions, axis dependencies and persistence; reject perpendicular/foreign/missing axes and both/neither reference forms; reject parallel/zero directions, invalid counts, distances and limits atomically.
- Circular: full and signed partial rotations, selected center movement, inclusive endpoints, count-one placement, original/closing-angle reuse, exact arc/ellipse/spline rotations and actual added count.
- Paths: shuffled/reversed connected spline–line–arc chains, curved arc-length spacing, Keep/Tangent offset placement, sharp joins, undefined tangents, closed circles/ellipses/splines, seam reuse, overrun, duplicates, branches and disconnected inputs.
- Ownership: reject every direct output mutation including defining points/helpers, spline joins/handle changes, driving dimensions, Fix, line orientation and individual deletion. Allow driven measurements and mixed constraint references. Verify source edits, dependency chains (including offsets), cycle rejection, missing-input protection and referenced-count-reduction failure.
- Persistence: stable surviving IDs, renamed formula bindings, scene parameters, cross-sketch dependencies, repeated recompute, preview/discard/commit, manual recompute, Finish/reopen/Cancel, public-command save/load and CLI replay in native/WASM.
- Shape regression: exact closed patterned profiles and extrusion volumes before/after source/pattern edits, unchanged unrelated geometry and repeatability. Overlapping circles in a nearly parallel two-direction grid must produce distinct exact regions, repeatable references and extrudable profiles.
- Editor: three separate Tools buttons and narrow panels; free source selection/Shift/connected selection, shared reference selectors with canvas/navigator axes, formulas, reverse/orientation/side modes, actual count; two directions with both sides and long formulas fit normal panel widths with pinned action buttons; distinct icon/input/output highlights including hidden helpers; individual and Shift selection, connected selection confined to one copy, both constraint pick orders, icon-only double-click editing, blocked output drags, pattern deletion, previews/cancellation and document switching.
- Constraint references: test all supported relations with a generated operand, changing spacing, source edits, constraint removal, protected outputs, dependent patterns, rejected cycles and output-only relations.
- Construction: toggle one curve or a connected slot in a two-sided grid. Check independent profiles and extrusion volume, source inheritance, explicit Normal and Construction, undo/redo, spacing changes, count reduction and regrowth, save/open, replay and repeated recomputation.

# History
2027-01-01: enabled individual output selection, geometric constraints with editable geometry and per-copy construction overrides for all three pattern types.

2026-11-29: implemented core/protocol/SDK support and three editor tools. Verified 11 native scenarios (including public-command replay), 10 WASM scenarios, 81 adjacent API cases, targeted Chrome pattern/selection checks, and the web build. Adjacent browser fixtures require expanding Display and awaiting the reopened sketch; the full editor suite was not run.

2026-11-29: corrected source selection to use normal sketch selection; reused reference selectors; added construction-axis directions, separate formula rows and fixed footer actions. Overlapping grids now distinguish intersection fragments without renaming unambiguous regions. Verified 23 native pattern/region cases, 21 WASM cases (two native replay cases excluded), 46 adjacent API cases, Chrome pattern and Revolve selector checks, and the web build.
