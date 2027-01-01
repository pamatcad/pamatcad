# Export as webpage

## Scope

Tools → Export as webpage… and CLI publication of a static HTML configurator. No timeline operation or server-side CAD service.

## Intent

Share a configurable copy of a committed model. The site contains extractable model data, including history and other branches. Download settings and branch choices govern the page controls only.

## Inputs

Use the editor snapshot or an existing archive and a version 1 JSON config. Load or save config in the dialog. Parameter and branch identifiers are document-local IDs. The dialog shows the available items.

```sh
pamatcad export-web part.pamatcad --config part.web.json --output site
pamatcad export-web part.pamatcad --config part.web.json --output site.zip
pamatcad export-web part.pamatcad --config part.web.json --single-file --output part.html
pamatcad export-web part.pamatcad --config part.web.json --output site \
  --html custom.html --css custom.css --css-mode append
```

## Parameters

```json
{
  "version": 1,
  "title": "Plate",
  "description": "Choose the plate dimensions.",
  "parameters": [
    {"id":"parameter-1","label":"Width","min":10,"max":100,"default":40},
    {"id":"parameter-2","label":"Thickness","values":[2,4,6],"default":4}
  ],
  "branches": {"allowed":["main"],"default":"main"},
  "downloads": {"document":false}
}
```

Use a nonblank title, plain text description, and zero or more distinct independent parameters. Labels are optional. Each default must be in the inclusive numeric range or the unique, nonempty numeric list. Units come from the parameter. Omit branches to fix the saved active branch, or list distinct allowed branches including the default. Only multiple choices show a selector.

Optional `html` and `css` fields hold UTF-8 file contents. Each CLI flag overrides its corresponding JSON field. `cssMode` accepts `append` (default) or `replace` and requires CSS. Append places the supplied rules after the default stylesheet. Replace uses only the supplied stylesheet.

Custom HTML replaces `index.html` verbatim. Download the default HTML and CSS from **Customization** in the export dialog. Keep the viewer's element IDs, heading, forms, dialog templates and references to `./viewer.js` and `./viewer.css` to retain its functionality. Supply any additional linked assets separately. Only publish trusted templates and styles. Scripts in a template run on the published site's origin.

## Preview, results and effects

Review the [redistribution and rebuilding notes](../../THIRD_PARTY_NOTICES.md#redistribution-and-rebuilding) before publishing the WASM runtime.

- **Hosting on your website** (default) produces a directory or ZIP. Serve the extracted files over HTTP(S).
- **Standalone HTML** (`--single-file`) embeds the compressed website, including WASM and licenses, in one large file. Open it directly in a browser. Keep any extra images, fonts or scripts in custom templates self-contained for offline use. The editor remembers the choice with the document. The CLI only uses the switch, regardless of the filename.

Update applies numbers together. Reset restores published defaults. The optional document download saves the configured copy. Solid and mesh exports use [existing formats and scopes](../api/command/scene/export/spec.md). Visibility changes only affect the view and Visible scope.

The editor remembers the last successfully exported or saved JSON configuration in document presentation data. Save the document to carry it between sessions. Cancel leaves it untouched.

The page shows an interactive binary preview while WASM loads. IndexedDB stores the last successful configuration, matching preview, visibility and camera in one record per publication path. Reset removes the record and restores published defaults. Changed document or configuration data invalidates the record. Browser storage is optional.

Standalone saves are scoped to the file path where local browser storage is available.

## Topology and references

Reuse document references and distinguish repeated part occurrences. Publishing leaves the model geometry, parameters and active branch unchanged.

## Errors

Reject invalid config, missing runtime and invalid initial geometry. Keep the last working result on failed updates. CLI output must be a new file or a new or empty directory.

## Test cases

- Verify the linked PamatCAD credit and generator metadata use the build version in the default hosted and standalone pages. Keep custom HTML verbatim.
- Check editor and CLI single-file output directly over `file://` with networking disabled. Verify custom markup and styles, regeneration, downloads, per-file storage, Reset, mode persistence, destination controls and explicit switch handling.
- Publish a generated parameterized model through the editor and CLI. Check JSON round trip, ZIP and directory, assets under a subpath, numeric ranges and lists, branches, visibility, reset, invalid combinations, document download and source isolation.
- Compare exported geometry across native and WASM, including individual and all or visible body exports. Reject unknown IDs, calculated inputs, bad defaults and conflicting outputs.
- Exercise existing solid and mesh dialogs and native menu integration.
- Hide both branch settings for a single branch. Reopen Customization collapsed with its saved files and CSS mode intact. Verify unchecked document downloads leave no button even with CSS that displays hidden buttons.
- Run the browser test on the extracted web release. Use its generated document and config with each packaged CLI. Check the viewer manifest against the tested export and verify the model, preview, WASM and license files.
- Download defaults, import, clear and restore custom files with JSON and document settings. Check verbatim HTML, CSS order, replacement, CLI overrides, invalid inputs, runtime checksums and a working customized viewer across ZIP and directory outputs.
- Reopen the publishing dialog and a saved copy. Check configuration persistence and Cancel. Delay WASM on first and repeat visits, compare preview geometry, exercise the eye, Home, icon buttons, dialog padding, configuration failures, Reset, republishing and unavailable storage.

## History

HTML and assets export, followed by standalone HTML.
