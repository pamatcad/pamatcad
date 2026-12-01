# Name

Save and open

# Short Description

Save an editable document and recover it across editor sessions.

# Description

Save writes a `.pamatcad` ZIP archive. Open restores its committed model, branches, references, and presentation.

## Scope

Core archive serialization/restoration, platform storage adapters, editor autosave, manual Open/Save, and Home recents.

## Intent

Preserve editable sketches and modeling history, with matching-version evaluated geometry for fast restoration and command-based rebuilding after engine changes.

## Inputs

Save reads committed document state, excluding previews and unfinished sketch edits. Open accepts the same archive through the public API on native and WASM. Restore into an isolated scene before publishing; opening two copies must not couple them.

## Parameters

The archive contains `document.json` (schema/editor versions, engine fingerprint, parameters, feature definitions and branches), `sketches.json` (complete committed sketches), `scene.json` (evaluated scene/checkpoints and presentation), `references.json` (geometry identity mappings), `brep/` (OCCT geometry), and a newly generated `thumbnail.png`. JSON files use two-space indentation. Referenced assets must remain available from the archive. The current development format uses `formatVersion: 1` and evolves in place. Implement migrations only when preparing the next major version; earlier development formats are not converted automatically.

Reuse evaluation only when editor version, engine fingerprint, and source fingerprint match and evaluation data validates. Otherwise rebuild from saved definitions with the current engine. Unknown schema versions fail explicitly. Preserve formula bindings, implicit units, generated constraints, fixed values, support/projection fallback data, stable document-local IDs and allocation watermarks. Runtime caches and previews are not source data.

Storage is provided through a platform-agnostic adapter. A save without a destination uses the adapter's managed recovery location. Desktop recovery lives in an app-owned directory (`~/Library/Application Support/PamatCAD/documents/` on macOS); browser archives and their stable IDs live in IndexedDB. Manual Save opens a native/browser picker, with browser download fallback. Autosaves never overwrite manual files.

## Preview, results and effects

Every archive includes a fitted PNG thumbnail, including empty and sketch-only scenes. Publish archives and their recent metadata only after successful writes. The editor requests autosave after completed features/edits and committed parameter/timeline mutations, serializing writes per document. Failed/cancelled operations and previews do not autosave. A storage failure does not roll back a modeling commit.

Home shows recent entries with name, thumbnail, modification date and Saved/Autosave status. Opening uses the stored path or browser ID without another upload. Remove on an autosave deletes its archive and recent entry. Manual entries offer Remove from recents, which removes only their listing; the saved archive remains. Home does not close document tabs.

## Topology and references

The current format stores semantic face definitions in document.json and evaluated bindings in scene.json; references.json retains the BREP slot headers. See [Face references](../../../../dev/face-references.md) for naming and the save/open/rebuild regression requirements.

Preserve body identities, creation order, face slots, lineage and feature-output references across restoration. Rebuilds validate references rather than rebinding ambiguous references silently. Stale/failed/repair branch state must not be labelled current solely because a file's versions match.

## Errors

Report unsupported schema, malformed/truncated archives, invalid source references, failed rebuilding, missing files, storage quota/permission errors and write failures without replacing a live document or a previous valid save. Picker cancellation leaves saves and recents unchanged.

## Test cases

- Exercise the shared [face-reference regression cases](../../../../dev/face-references.md), including semantic geometry after reopen/rebuild and restored viewport selection.

- Save/open a parameter-driven scene with multiple extrusions and revolves, constrained sketches, dependent faces and branches. Compare volumes, bounds, topology references, parameters, constraints and solve state before/after matching-version restore and version/fingerprint-mismatch rebuild.
- Reopen sketches, edit dimensions/parameters, and verify constraints and downstream geometry remain correct through repeated save/open/replay cycles in native and WASM. Native and browser-produced archives share the public format.
- Open two copies alongside existing scenes; preserve independent document-local IDs and allocate new entities without collisions or reuse of deleted IDs. Save historical views and unfinished tools without losing the committed head.
- Round-trip fixed geometry, construction-axis patterns and text frames; after opening, edit text size and pattern spacing, and verify fixed geometry, generated identities and rebuilt solids.
- Verify `formatVersion: 1` and required face metadata; reject other format versions and incomplete source metadata without conversion or changes to the live scene.
- Decode required PNG thumbnails for empty, sketch-only and solid scenes. Verify ZIP members, version/source checks, rebuilding without cached BREP, and corrupt/missing source rejection without partial publication.
- End-to-end browser and desktop checks exercise manual Open/Save, feature and parameter autosave, Home previews/dates/status, restart/reload recovery, reopening without upload, complete autosave deletion, and listing-only removal of manual files.
- Check cancelled dialogs, failed writes, preview/failed-operation exclusion, ordered autosaves, stale/repair branches and continued editing after restoration. Run the native/WASM API suites, browser suite and desktop smoke suite.

## History

Implemented archive/SDK operations, native and IndexedDB storage adapters, editor autosave and Home recents. Verified native/WASM API suites, browser suite, desktop smoke, cross-runtime archive exchange, continued sketch editing, cache invalidation, and browser cancellation/quota recovery.
