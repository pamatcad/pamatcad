# Roadmap

## Sketch solver and proxy performance (deferred)

Start with repeated dragging in the 100-slot scenario, measuring whole-sketch preparation, changed-component solving and degree-of-freedom (DOF) analysis separately. Use those measurements to choose the implementation order. Keep performance scenarios in the [opt-in suite](dev/performance.md).

1. Retain the compiled equation graph between edits. Update parameter values during dragging; rebuild affected mappings, equations and component partitions when geometry, constraints or dependencies change.
2. Reduce DOF-analysis overhead. Reuse buffers and structural information, and handle simple cases directly. Preserve detection of rank changes at singular configurations; do not blindly reuse previous DOF values.
3. Reduce copying and allocation during live updates. Share immutable data and copy only modified state while preserving transactional edits and preview isolation. Include bookkeeping for fixed text outlines.
4. Optimize large connected components. Profile PlaneGCS diagnosis separately from solving; investigate Jacobian sparsity and reusable solver preparation. Cover both independent slots and slots connected by constraints; component caching alone does not address one large connected system.

Investigate full-region/proxy reconstruction separately. The measured text's first full proxy still took about 286 ms after glyph caching; faster solving alone will not remove that cost. See the [glyph-cache comparison](dev/performance-glyph-cache.md).

## M5 - web apps

Goal: user should be able to take a save file and product a web app to configure a product

- demo: planetary gearbox generator
- demo: cycloidal drive gearbox generator
- demo: harmonic drive gearbox generator
- process: "save as web page" from editor
- process: "compile web page" from cli
- settings: changeable parameters and descriptions, what export formats are supported, what can be exproted
- website (link to pamatcad.com)

- plugins as cad tools
  - cad tool: gear generator

- object properties
- boolean operations
- timeline improvements with lost geometry, branched timelines with lost geometry
- better move and scale
- mcp
- good positioning for size + angle handles
- stl / 3mf export
- step export
- step import
- chamfers
- body split

To move to github:
- settings
  - keyboard shortcuts (per workbench + global)
  - themes
  - sketch dimension precision
  - navigation controls
- icons in tool windows - to object, on sided, two sided, through all + popovers
- 3d sketches
- global tool invocation (like Fusion S, double shift)
- skill: performance check
- tangent chain selectors for most of the operations
- g2 fillets