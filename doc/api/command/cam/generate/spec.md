# Name

Generate toolpaths

# Short Description

Build a machine-independent motion program from the saved inputs for preview and stock removal.

# Description

## Scope

CAM for 2.5D XYZ milling.

## Intent

Build a machine-independent motion program from the saved inputs for preview and stock removal.

## Inputs

Use a committed scene. Supply setup and a list of step IDs in any order. An empty list selects all enabled steps. Resolve operations in setup order, including stock prerequisites. Use setup-local mm, mm/min and RPM. Include spindle and tool transitions, move purpose and elapsed time.

## Parameters

Use `scene.cam.generate({ setup, steps })`. Each path carries a tool snapshot, resolved preset, tool change flag, spindle settings and ordered moves. A zero feed denotes rapid motion. Curves are linearized. Model edges and stock sections use 0.005 mm deflection. Sketches use their sampled curves.

## Preview, results and effects

Read-only. Rebuild paths from saved definitions. Validate travel span, cutting reach, commanded velocities and expanded fixture bounding boxes. Actual machine position and holder geometry are unknown. Simulation displays discretized stock removal before posting. Time estimates omit operator actions.

## Topology and references

Keep document-local references. Do not modify CAD bodies.

## Errors

Report invalid inputs or unresolved references with INVALID_PARAMETER. Publish no partial export.

## Test cases

Generate twice, compare paths and depth levels, replay in CLI and WASM, verify bounds, fixture conflicts, cancellation, material removal, scrubbing and paused 1× initial state.

## History

Initial CAM implementation.
