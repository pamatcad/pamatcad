# Name

Save and open

# Short Description

Save an editable document and recover it across editor sessions.

# Description

Save writes a `.pamatcad` ZIP archive. Open restores its committed model, branches, references, and presentation.

## Scope

Core archive serialization/restoration, platform storage adapters, editor autosave, document file management, and the shared Home/modal store browser.

## Intent

Preserve editable sketches and modeling history, with matching-version evaluated geometry for fast restoration and command-based rebuilding after engine changes.

## Inputs

Save reads committed document state, excluding previews and unfinished sketch edits. Open accepts the same archive through the public API on native and WASM. Restore into an isolated scene before publishing; opening two copies must not couple them.

## Parameters

The archive contains `document.json` (schema/editor versions, engine fingerprint, parameters, feature definitions and branches), `sketches.json` (complete committed sketches), `scene.json` (evaluated scene/checkpoints and presentation), `references.json` (geometry identity mappings), `brep/` (OCCT geometry), and a newly generated `thumbnail.png`. JSON files use two-space indentation. Referenced assets must remain available from the archive. The current development format uses `formatVersion: 1` and evolves in place. Implement migrations only when preparing the next major version; earlier development formats are not converted automatically.

Limit optional uncompressed checkpoints, geometry and reference caches to the per-document budget (default 50 MiB, maximum 64 MiB in WebAssembly). Save a complete cache or omit it, retaining presentation and source data. Skip oversized caches before allocating their contents. Preserve the archive validation and total size limits.

Reuse evaluation only when editor version, engine fingerprint, and source fingerprint match and evaluation data validates. Otherwise rebuild from saved definitions with the current engine. A feature evaluation failure opens the document at the last successful checkpoint, retaining the complete timeline and editable definitions. Mark the feature Failed and its dependents Blocked; preserve these diagnostics across save/open until the affected features are reevaluated. Other branches rebuild independently. Unknown schema versions fail explicitly. Preserve formula bindings, implicit units, generated constraints, fixed values, support/projection fallback data, stable document-local IDs and allocation watermarks. Runtime caches and previews are not source data.

Storage is provided through a platform-agnostic adapter. Autosave uses the adapter's managed recovery location. Desktop recovery lives in an app-owned directory (`~/Library/Application Support/PamatCAD/documents/` on macOS); browser archives and their stable IDs live in IndexedDB. Autosaves never overwrite saved files. Destination selection and file management follow [Home and store browser](../../../../ui/index.md#home-and-store-browser) and the state-dependent [File menu](../../../../ui/top_menu.md). Browser Save stores a document in the selected store; Download is a separate export action.

## Preview, results and effects

Every archive includes a transparent 512 × 384 PNG thumbnail. The core uses the presentation's camera direction, up vector and projection, ignoring pan and zoom. Without a usable view, use the editor's isometric orientation. Center the projected geometry with a 5% margin on each side of the limiting dimension. Render visible committed instances with assigned or default materials, smooth CAD surfaces and visible edges. Show visible completed sketches when no bodies are visible. An empty view stays transparent.

Publish archives and their recent metadata only after successful writes. For documents without a saved destination, the editor requests autosave after completed features/edits and committed parameter/timeline mutations, serializing writes per document. After the first successful Save, including subsequent reopening, edits require manual Save and never create recovery copies. Failed/cancelled operations and previews do not autosave. A storage failure does not roll back a modeling commit.

New documents and web uploads use the autosave state until successfully saved to a chosen folder and filename. Retain the saved destination so subsequent Save updates the same file. On a successful save, remove the corresponding recovery archive and listing from disk or IndexedDB; coordinate queued writes so they cannot recreate the removed entry. Cancellation or failure retains recovery data and the previous destination. For a saved source file, Save as... follows the store browser's Preserve original file setting; never delete the source before the destination is successfully written or when source and destination are the same file. Rename changes the file in place and updates its document and recent-entry references.

Home separates Autosave and Recents from the Local/cloud storage tabs. Remove from recents clears only the listing; Delete removes the underlying file. Closing an autosaved document through File > Close... discards its recovery data and closes the document. File > Delete... on a saved document requires confirmation, deletes the file and its listings, and closes it only after successful deletion. Download leaves the stored source and document association unchanged.

## Topology and references

The current format stores semantic face definitions in document.json and evaluated bindings in scene.json; references.json retains the BREP slot headers. See [Face references](../../../../dev/face-references.md) for naming and the save/open/rebuild regression requirements.

Preserve body identities, creation order, face slots, lineage and feature-output references across restoration. Rebuilds validate references rather than rebinding ambiguous references silently. Stale/failed/repair branch state must not be labelled current solely because a file's versions match.

## Errors

Report unsupported schema, malformed/truncated archives, invalid source structure, missing files, storage quota/permission errors and write failures without replacing a live document or a previous valid save. Feature rebuilding errors remain visible in the opened timeline. Picker cancellation leaves saves and recents unchanged.

## Test cases

- Save and autosave with a zero or insufficient cache budget. Reopen older oversized caches, resave and reopen again. Check camera, imported sources, timeline cursor, branch state, stable references and shape equivalence. Small complete caches still restore without replay.

- Save a spline Sweep with generated face parts. A current, intact archive restores its checkpoints and semantic faces without replaying the Sweep. Compare forced replay against the restored solid.

- Reopen archives containing edge and vertex sketch projections after an engine change and without evaluation caches. Preserve linked projections and a repair-free timeline. Recover legacy references from checksum-validated matching-revision checkpoints; never infer identity from new numeric slots.

- Exercise the shared [face-reference regression cases](../../../../dev/face-references.md), including semantic geometry after reopen/rebuild and restored viewport selection.

- Save/open a parameter-driven scene with multiple extrusions and revolves, constrained sketches, dependent faces and branches. Compare volumes, bounds, topology references, parameters, constraints and solve state before/after matching-version restore and version/fingerprint-mismatch rebuild.
- Reopen sketches, edit dimensions/parameters, and verify constraints and downstream geometry remain correct through repeated save/open/replay cycles in native and WASM. Native and browser-produced archives share the public format.
- Rebuild an archive containing an unsupported folded Sweep: retain earlier bodies/sketches, all feature definitions and IDs, Failed/Blocked diagnostics and a cursor before the failure. Save/reopen with and without evaluated caches; repair the Sweep, advance through its dependents and verify geometry and cleared errors. Include failed first features, independent branches, repeated opening and a browser Upload/error-badge/Edit flow. Generate scenarios with public commands and alter only saved feature parameters to simulate definitions accepted by an earlier engine.
- Open two copies alongside existing scenes; preserve independent document-local IDs and allocate new entities without collisions or reuse of deleted IDs. Save historical views and unfinished tools without losing the committed head.
- Round-trip fixed geometry, construction-axis patterns and text frames; after opening, edit text size and pattern spacing, and verify fixed geometry, generated identities and rebuilt solids.
- Verify `formatVersion: 1` and required face metadata; reject other format versions and incomplete source metadata without conversion or changes to the live scene.
- Decode required PNG thumbnails for empty, sketch-only and solid scenes. Verify ZIP members, version/source checks, rebuilding without cached BREP, and corrupt/missing source rejection without partial publication.
- Save a colored Part and a translated linked copy. Verify material changes, instance visibility, camera orientation and perspective, fitting independent of pan and zoom, isometric fallback, and repeatable thumbnails across save/open. Check that the Home preview fills 90% of its limiting dimension within one percentage point.
- End-to-end browser and desktop checks exercise the [store-browser](../../../../ui/index.md#store-browser-checks) and [File menu](../../../../ui/top_menu.md#file-menu-checks) requirements, feature and parameter autosave, restart/reload recovery, complete autosave deletion, and saved-destination reuse. Verify successful-save cleanup with pending autosave writes, no new recovery after saved-file edits/reopening, retained dirty prompts and manual Save, and recovery retention on cancellation/failure.
- Check cancelled dialogs, failed writes, preview/failed-operation exclusion, ordered autosaves, stale/repair branches and continued editing after restoration. Run the native/WASM API suites, browser suite and desktop smoke suite.

## History

Implemented archive/SDK operations, native and IndexedDB storage adapters, editor autosave and Home recents. Verified native/WASM API suites, browser suite, desktop smoke, cross-runtime archive exchange, continued sketch editing, cache invalidation, and browser cancellation/quota recovery.

Feature rebuild failures now open at a valid repair checkpoint with the full timeline and persistent Failed/Blocked diagnostics. Verified the reported Sweep archive, empty-prefix recovery, independent branches, repeated save/open and repair: 441 native API tests, 39 WASM persistence/timeline tests (one native-only skip), and the browser File Open/error-badge/Edit flow.

Implemented the shared Home/open/save store browser, IndexedDB folders with existing-file migration, desktop filesystem browsing, state-dependent menus, file operations, store colors and cloud placeholders. Verified browser storage scenarios, native filesystem tests and desktop persistence smoke, plus 14 archive regressions in each native and WASM runtime.
