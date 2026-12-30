# Name

Formula

# Short Description

Wrapper for formulas like "parameter1 + 2.5 * (1mm)"

# Description

A formula calculates a length or an angle. The field supplies the expected dimension. A numeric argument is a length in millimetres or an angle in degrees. A string accepts decimals, arithmetic (`+`, `-`, `*`, `/`), parentheses, and units (`mm`, `cm`, `m`, `in`, `ft`, `deg`, `rad`). Addition and subtraction require matching dimensions. A dimensionless final result takes the scene unit for the field.

Scenes default to `{ length: "mm", angle: "deg" }`. To select other units, pass them to `core.scene.create(name, { length: "in", angle: "rad" })`. For example, `"2"` in a length field then means two inches, while `"2 cm"` has the same physical length in either scene.

`scene.evaluateFormula(expression, { expectedDimension })` returns the expression, its dimension, and a computed quantity in scene units. A unitless result also records its `implicitUnit`. Passing that result back uses the recorded unit and reevaluates the expression. Extrude preview and commit keep the same data with the feature. Numeric extrusion arguments retain their numeric representation.

`scene.evaluateFormula` accepts optional `sketch` context for local dimension references. The sketch must belong to the requested scene. Saved formulas retain their implicit units and stable bindings in both direct evaluation and sketch equations.

## Conditional formulas

`if(condition, when_true, when_false)` selects a numeric result. For example, `if(width > 100 mm and height <= 50 mm, 5 mm, 3 mm)`. Calls can nest and participate in arithmetic. Parentheses, `if` calls and `not` share a limit of 64 nesting levels.

Use `==`, `!=`, `<`, `<=`, `>` or `>=` to compare two quantities. Equality is exact after unit conversion. Arithmetic binds first, then comparisons, `not`, `and`, and finally `or`. Parentheses override precedence. Conditions require comparisons, and cannot be used as numbers. Write two comparisons with `and` for a range.

Comparison operands and the two result branches each follow the unit rules for addition. A unitless value inherits the other value's unambiguous unit. Incompatible dimensions and ambiguous units are errors. Both branches are checked and their references tracked, but only the selected branch is evaluated. Logical operators short-circuit, so `if(count == 0, 0 mm, width / count)` is safe at zero.

In a sketch, conditions may use driven measurements. The selected branch must agree with the final geometry. Its arithmetic remains symbolic during solving. If no consistent branch is found, the edit fails without changing the sketch.

## Test cases

- In a default scene, evaluating `"90 / 2"` as an angle returns 45 deg and leaves the timeline empty. The same expression saved with an implicit degree unit retains that angle in a radian scene. An explicit length used as an angle or division by zero raises `INVALID_PARAMETER`.
- Check all comparisons, unit conversion and inference, precedence, grouping, the nesting limit, short-circuiting and division by zero. Reject missing arguments, numeric conditions and chained comparisons. Reject unknown references, cycles and incompatible units even in inactive branches.
- Verify autocomplete, parameter rename and removal in conditions and both branches, including names shared with keywords. Switch branches in a symbolic sketch equation and a 10 × 10 mm extrusion. Verify preview, volume, repeated recomputation, replay and save/reopen on native and WASM.
- Reconstruct the eight-edge wall profile. Drive its connector from the measured 2.6 mm offset with a ±0.0001 mm band. Cross the threshold in both directions and move it to 2.75 mm by changing the bevel. Check the diagonal, vertical and horizontal cases, near-zero lengths, full constraint, sweep and extrusion volumes, reopening and replay. A true zero-length edge still fails atomically.
- Change a driven measurement across an exact threshold during solving. Check nested and interdependent conditions, selected-branch arithmetic, repeated recomputation and rollback for oscillating or impossible conditions.
