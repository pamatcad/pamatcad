# Name

Sheet Metal Rules

# Short Description

Browse read-only rules for a new sheet.

# Description

## Scope

Uniform sheet metal with planar panels and straight cylindrical bends.

## Intent

Browse read-only rules for a new sheet.

## Inputs

Query an open scene by sceneId.

## Parameters

System units are mm. Each rule has a versioned ID, name, source, thickness, inside radius, K-factor, corner gap, relief width and relief depth. The optional materialId links a system material to the base body. Explicit body assignments take priority. A missing or unknown materialId uses the document default.

The editor defaults to 1 mm mild steel. Each material has metric and inch stock. Gauge thickness depends on material. [UniPunch gauge chart](https://unipunch.com/support/charts/metal-gauges/)

| Material | Assumed inside radius for thickness T | K-factor |
|---|---|---|
| Mild steel | T | 0.43 |
| 5052-H32 aluminum | 1.5T | 0.40 |
| 304 stainless steel | 2T | 0.45 |

These are air bending estimates. PamatCAD uses the soft, medium and hard material bands for aluminum, mild steel and stainless respectively. Relief width is T and depth is T plus inside radius. Corner gap is 0.2 mm or 0.010 in. Verify the radius and K-factor with the fabricator. [K-factor chart](https://www.angleroller.com/wp-content/uploads/2024/02/Generic-K-factor-Chart.pdf)

The supplier group uses published values for the listed stock and die. Generic examples under Unspecified material use R = T and K = 0.4. [SendCutSend bending data](https://sendcutsend.com/bending-calculator/)

Sheet Metal Rules saves a named copy in the local user library and remembers the default choice. A Base Flange retains its rule snapshot and any dimension or K-factor override. Edit the base feature to change an existing sheet and recalculate later features. Reopening a saved part on another machine uses the stored definition.

Automatic miters use `cornerExtensionFactor` times the effective sheet thickness. System rules and saved rules without this setting default to 0.5. Zero selects Tangent. An explicit flange extension takes precedence.

## Preview, results and effects

Read the active scene without changing bodies, selection or history.

## Topology and references

Rule IDs identify the preset revision. Local defaults affect future selections.

## Errors

A missing scene returns NOT_FOUND.

## Test cases

Check metric and inch examples, supplier attribution, immutable presets, a user copy and a rule snapshot after reopening.

## History

Initial implementation.
