---
name: performance-optimization
description: Audit PamatCAD editor and core performance for redundant commands, discarded previews, repeated UI work, cache reuse and safe parallelism. Use for slow interactions, web versus desktop latency, IPC or cache reviews, and standalone checks for parallelization opportunities.
---

# Performance optimization

Review the requested interaction on the current checkout. For a full audit, run all checks below and report parallelism separately. For a parallelism-only request, trace the relevant dependencies and run that check independently. Keep an audit read-only unless implementation is requested and approved under `AGENTS.md`.

## Establish the baseline

- Reproduce the same document, view and input sequence. Separate tool open, selection, steady drag, release, Apply, Cancel and timeline edit. For a command family, list which public commands and modes actually ran.
- Follow one input from the tool through `apps/editor/src/runtime/transport.ts`, the worker or Tauri, the core and the viewport. Count logical calls, IPC messages, batch items, returned proxies and displayed previews separately. A log row can represent one item in a batch.
- Match replies to viewport submissions by document, interaction, body ID and revision. Count multi-body results individually. Separate rejected previews, superseded replies and unused results. A newer input arriving after dispatch does not prove that the original request was avoidable.
- Use [performance diagnostics and benchmarks](../../../doc/dev/performance.md) for timings. Compare like builds and workloads, separate cold and warm runs, and report median and p95. Distinguish core execution, round trips, UI work and frame intervals. Browser counts alone cannot establish Windows latency or GPU time.

## Check for redundant work

- Trace each repeated read to its consumer. Compare arguments, scene, revision and intervening mutations. Look for mirrored formula bindings, blur plus preview validation, per-item lookups for known IDs, and results immediately fetched again. For example, pass the status returned by `timeline.seek()` into `refresh`. Preserve recovery reads on failure.
- Validate selection before evaluating fields. In `formula-input.ts`, distinguish trusted numeric literals from typed expressions. Preserve rounding, units, signs and parameter dependencies. A valid field can still depend on changed values.
- Check for broad refreshes after narrow changes. A rename should update labels, history and autosave without rebuilding sketch proxies. Material, placement, visibility and support changes have different dependencies. Verify each separately.
- Separate pending controls from selection and tree rebuilds. Count handle layouts per frame. Check command logging for eager formatting and repeated DOM insertion while preserving order, timing, redaction and detached output.
- In `apps/editor/src/tools/`, check versions after awaits, before dispatch and before fallback reads. Keep one running preview and the newest pending input. Preserve intentional drag feedback, the final release value and Apply readiness. Only the owning tool should discard an existing preview, once, without clearing a newer tool's result.

## Check caching and invalidation

- Prefer an existing result or shared in-flight read before adding persistent storage. Define the owner, key, lifetime, memory bound, invalidation and retry behavior. Share parameter suggestions within a scene's binding pass. Refresh on later focus. Keep draft providers and independent SDK callers isolated.
- Identify what a hit actually saves. An unchanged payload can still require meshing, serialization and hashing. Inspect `src/core/src/batch.rs`, `engine.rs` and `sketch/mod.rs` for the early display digest check. Reuse only an equivalent evaluated snapshot. Local edit counters can repeat across undo and branches.
- Distinguish preview and committed geometry, region options, support frames, placements, text and dependencies. Keep a full lookup for uncertain cases such as working, projected, linked or intersection sketches. Compare cached results with fresh geometry after edits, undo/redo, branch switches, replay and reopen.

## Separate check for parallel optimization

1. Map sequential awaits and loops to their inputs, outputs, shared state and side effects. Identify the critical path after removing duplicate work. Check whether a caller already batches or overlaps the operations.
2. Classify each candidate and give a reason.

   | Classification | Decision |
   | --- | --- |
   | Batch independent reads | Reads share a stable snapshot and need no preceding result. Check same-turn grouping in `runtime/transport.ts` and bounded sketch-state reads in `tools/sketch-text.ts`. Preserve item order and individual errors. |
   | Overlap independent work | Identify distinct execution resources, such as a worker computing geometry while the editor prepares unrelated UI. Estimate the overlap after transfer, scheduling and memory costs. Bound concurrency and discard stale results. |
   | Keep ordered | Preserve mutations, seek before dependent reads, preview before its revision-specific proxies, gesture boundaries and cleanup. Dependent operations can share an ordered batch. |

3. Verify the execution model in `src/host/src/lib.rs`, `src/wasm/src/lib.rs` and `src/core/src/batch.rs`. The host serializes engine access and keeps OCCT shapes on its worker. Each WASM worker owns its engine. `Promise.all` can reduce round trips without running CAD operations simultaneously.
4. For each viable candidate, specify the dependency that permits overlap, concurrency limit, cancellation and failure behavior, and how to compare elapsed time against the serial path. If none qualify, name the limiting dependency.

## Verify and report

Rank findings by measured impact. Give the file and function, evidence, proposed change, correctness risk and verification scenario. Label estimates and untested platforms. Include a distinct parallelism verdict.

After approved changes, replay the same interactions and compare counts and timings. Use `tests/editor/tool-inputs.mjs`, `interactive-updates.mjs`, the affected tool suites and relevant API tests. Exercise delayed replies, rapid edits, cancellation, document switches and failure recovery. Check geometry, stable references and repeatability as well as responsiveness.
