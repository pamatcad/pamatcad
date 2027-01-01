# Performance testing

## Editor diagnostics

**Help → Performance diagnostics** runs five warm-ups and 100 measured passes per test. Keep the window visible. Compare the same document, view, pixel dimensions and display refresh rate. Close stops the run. Results stay local.

- Worker message and desktop Tauri invoke measure small round trips. Parameters list includes the editor transport and core. Native core only runs the same query inside Rust. The console script also crosses the console worker boundary.
- Rectangle preview uses a temporary XY sketch. The total includes creating the preview, reading state and geometry together, and building a detached sketch display. It excludes user input, command logging and drawing.
- Frame interval measures animation callbacks while redrawing the current viewport. Preparation and submission measure CPU time. Neither measures GPU completion.

For a Windows comparison, manually run [the release workflow](../../.github/workflows/tag-release.yml) with `windows-x64` and **Include experimental transport diagnostics** checked. Install the setup executable from `pamatcad-windows-x64`. Only builds with the `transport-probes` Cargo feature add a one-connection loopback WebSocket ping and, on Windows, a WebView2 message ping. These probes cannot execute CAD commands.

After building the web editor, use `PAMATCAD_EDITOR_TEST=diagnostics npm run test:editor:web` or `PAMATCAD_EDITOR_TEST=diagnostics npm run test:editor:desktop` to check the report, rerun, cancellation and document preservation. The desktop check enables the optional probes.

## Document cache

Performance settings apply a separate cache limit to each document (0–512 MiB, default 50). Zero disables optional saved checkpoints and evicts unpinned resident shapes. Live shapes also share the engine budget. Active shapes, undo backing and source data are retained. The web archive cache is capped at 64 MiB. The editor checks for cleanup every 30 seconds by default (1–3600 seconds), skipping busy intervals. Save and autosave also collect unused entries.

Use `core.performance(undefined, {cacheMiB: 50})` to set the budget or `core.performance(undefined, {collectCache: true})` for one cleanup. These options leave the CPU policy unchanged.

## Scenario benchmarks

Native geometry shares one OCCT pool per process. General → Performance defaults to multithreading with two spare logical CPUs. The caller counts toward the limit. Disabling multithreading or reserving all CPUs gives serial geometry. `PAMATCAD_THREADS` sets an optional positive integer ceiling at launch. WASM uses one thread.

Read `core.performance` with `{}` or set `{"settings":{"multithreading":true,"spareThreads":2}}` between operations. The SDK equivalent is `core.performance({multithreading:true,spareThreads:2})`. The response includes the logical CPU count, launch ceiling and effective geometry threads. The desktop editor saves preferences locally. Server changes apply to all clients of that process.

`npm run test:performance -- --test-name-pattern="native parallel geometry|15-letter|100 slots"` measures a 36-hole plate, text and a mostly cached sketch. The plate case separates Boolean cut, preview proxy, full remesh with face seeding disabled, STL export and four-plane split. Compare the mesh signature across runs. Timings are in milliseconds.

Performance scenarios live in `tests/performance/`, outside the ordinary API and editor suites. They run only when explicitly requested for performance testing or optimization. Normal feature implementation does not require running them or collecting before/after timings.

```sh
npm run test:performance
npm run test:performance -- --runtime wasm
npm run test:performance -- --test-name-pattern="100 slots"
npm run test:performance -- --solver-profile --test-name-pattern="100 slots"
npm run test:performance -- --geometry-profile --test-name-pattern="15-letter|100 slots"
```

The dedicated command builds the selected runtime and runs scenarios sequentially. Native uses the release core over WebSocket; WASM uses the production module in Node. These measure SDK round trips, excluding browser worker transfer and viewport rendering. Normal `npm test`, SDK and editor test commands do not discover this suite.

The initial scenarios drag a slot midpoint in sketches containing 10 or 100 disjoint slots, and drag a text block containing hundreds of outline curves. Setup and compilation are excluded from timings. Each scenario records the first interaction, three warm-up interactions, then 20 measured interactions. Drag, state retrieval, geometry-only proxy retrieval, the live API cycle, final full proxy retrieval and the complete cycle including that final read are measured separately; results contain raw samples, median and p95, geometry counts, runtime/build, machine and Git revision metadata.

A separate 10-slot scenario connects all radii with equality constraints to exercise a single coupled component. Profiling also checks the expected component counts; ordinary API regressions check independent geometry and DOF without timing thresholds.

The text-creation scenario measures `PerformanceTest` (15 letters, bundled Roboto, 10 mm) in fresh scenes, recording creation, first proxy and repeated unchanged proxy separately under `creationResults`. Scene setup/cleanup and validation are outside the timed intervals. Solver profiling checks that dragging one of 100 independent slots reuses the other 99 components; connected slots remain one solve.

The glyph-cache scenario creates `text so long and so on and so forth`, then changes it to `text so forth and so on and so long` at 10 mm. Both must retain 39 regions. Each performance scenario starts a fresh engine, including a separate WASM module instance: the first creation has a cold glyph cache; subsequent scenes reuse it. Reports distinguish first creation, warmed creation, content editing, and first/repeated full proxies. Native geometry profiling also records `glyphCacheHits`, `glyphCacheMisses` and `overlapGroups`; overlapping groups still undergo joint normalization. These scenarios remain opt-in.

See the [glyph-cache measurements](performance-glyph-cache.md) for the controlled before/after comparison and validation results.

JSON results are saved under `reports/performance/`; their paths are printed by the suite. Compare the same scenario, runtime, build and machine. Sketch scenarios have no timing pass/fail thresholds; the suite checks that operations succeed, drag targets are reached and regions remain valid. Set explicit budgets when undertaking performance work, using these baselines. Do not silently update budgets to accept a regression.

`--test-name-pattern="Tracked Drive"` times the 36-shoe track with collision stopping enabled. It compares independent 30° previews, a single 360° preview, a drag to 360° in 15° steps, and 24 further 30° previews with matching Apply calls. Each series reports the first sample and the median and p95 of the last 20.

`--test-name-pattern="taper saved"` measures the [overlapping-circle extrusion case](../api/command/solid/extrude/spec.md) at +5°, +10° and −5°, four times each. Each operation has a 5-second deadline enforced outside its worker, including when WASM blocks synchronously. Positive tapers must retain their reference volumes; the currently unsupported inward corner must return an atomic trimming error. Setup is excluded; results record the first and subsequent calls in order.

`--test-name-pattern="taper validation"` compares a 21 mm circle with its intersection with a 20 × 20 mm square, extruded 15 mm at 0°, +5°, +10° and −5°. Controls cover two sides, YZ orientation, an annulus, a closed fit spline and natural cone termination. Four warm-ups precede 20 measured previews; reports separate construction/validation, display meshing and total time, and verify preview/commit volume agreement and unchanged committed state.

`--test-name-pattern="fillet saved"` measures the programmatic slot and hole scenarios with ordinary, touching and partial-rim selections. Four warm-ups precede 20 measured previews; reports separate `solid.fillet`, display meshing and commit time. Shape regressions verify sharp stops and persistent faces separately from timing.

Set `PAMATCAD_PROXY_PROFILE=1` on a native host to log matches, mesh seeds, faces actually reused, and full remesh fallbacks. Use a zero cache budget for a full-mesh comparison.

`--test-name-pattern="sweep cleanup"` measures partial/full inverted circular sweeps, a normal rounded path and a valid large-section overlap. Four warm-ups precede 20 measured previews or rejections; construction, display proxy and total times are separate. It checks volume, face count and unchanged committed state. After `npm run build:web`, run `node tests/performance/sweep-browser.mjs` for the same scenarios through the browser worker. Reports are written to `reports/performance/`; browser results include worker transport but exclude viewport drawing.

Native diagnostics can record Sweep phase timings with `PAMATCAD_SWEEP_PROFILE=1`. The overlap cleanup total includes its partition time. `PAMATCAD_ARCHIVE_PROFILE=1` reports checkpoint restoration or rebuilding time after archive parsing, plus a reason when the evaluated cache is rejected.

`npm run test:performance -- --sweep-benchmark` tests serial, 2, 4 and 8 threads where available. Native Sweep and Coil solid intersection checks share one validation work limit across pool workers. The benchmark uses a fresh host per case and records unfinished requests separately. Set `PAMATCAD_COIL_FULL_VALIDATION=1` for the benchmark-only full-check comparison.

Coil encloses a centered, constant built-in section in a disk of radius `b`, including a 0.00001 mm margin. For an ideal circular helix of radius `R > b` and pitch `p`, the angular half-window is `a = asin(b/R)`. The clearance test requires `p(1 − a/π) > 2b`.

The fitted walls must also pass a full-length check. Spline control hulls exclude distant spans. Within overlapping spans, section chords and forward motion must lie in disjoint cones. The caps must separate from the adjacent walls. Any uncertainty retains the full intersection check. Section, topology and volume validation still run. With `PAMATCAD_SWEEP_PROFILE=1`, see `coil-fit` for cost and `PAMATCAD_COIL_CHECK` for the fitted result.

`--solver-profile` adds native slot-drag stage timings and component sizes to the report (first interaction, warm-ups, then samples). Diagnosis includes PlaneGCS initialization; solve includes applying its result. Jacobian and entity/total DOF are separate. Profiling is opt-in, adds measurement overhead, and excludes response serialization from the internal solver total. Direct native callers can enable the same JSON stderr events with `PAMATCAD_SKETCH_PROFILE=1`.

2026-11-24 optimization measurements: on the same machine, warmed WASM 15-letter creation fell from 428 to 217 ms, repeated unchanged proxies from 100 to 2 ms, and 100-slot drag solving from 26 to 12 ms. The long-text geometry-only proxy measured 9 ms (20 ms for drag/state/live proxy); its final full proxy still cost 165 ms. A fresh full proxy after 15-letter creation cost 130 ms versus 100 ms before batching, so the improvement applies to creation and live/repeated reads, not fresh full-region reconstruction. The focused final report is `reports/performance/2026-11-24T17-22-52-100Z-wasm-sketch.json`; the native report is `reports/performance/2026-11-24T17-21-50-775Z-native-sketch.json`. An earlier final WASM run was affected by heavy macOS indexing load and should not be compared directly with the baseline.

`--geometry-profile` records native text setup/outlines/normalization, OCCT intersection/face construction/boundary sampling, and region-group reuse. Profiling adds overhead and remains separate from unprofiled WASM request measurements. Independent-slot scenarios verify that only the changed group rebuilds after the initial full proxy. See [Text and region optimization report](performance-text-regions.md) for the controlled first-proxy comparison and the correction to the earlier attribution.
