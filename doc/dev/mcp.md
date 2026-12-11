# Local MCP server

## Scope

Expose basic PamatCAD modeling commands over MCP stdio. The desktop editor and MCP use a single modeling host in UI mode.

## Intent

Let a local MCP client inspect and edit CAD documents through named tools with typed arguments and persistent geometry references.

## Inputs

Use `pamatcad mcp` as an MCP stdio server. Before connecting to the editor, the CLI handles initialization, ping, tool discovery, and invalid tool requests. The first valid tool call connects to the running editor or launches one on macOS and Linux, and launches the editor on Windows. Closing the connection leaves the editor and its open documents available for a later connection. An unbundled editor launched by the bridge remains hidden until connected; if startup times out, the bridge stops and reaps only a process it launched that acknowledged hidden startup. Older builds without this acknowledgement are never forcibly stopped. Use `pamatcad mcp --headless` for a standalone modeling session that exits when the connection closes.

## Parameters

The desktop bridge accepts `PAMATCAD_EDITOR_BIN` to choose the executable when launching an editor. On macOS and Linux it uses a private per-user Unix socket. Set `PAMATCAD_MCP_DIR` to a short, absolute private directory to isolate an editor instance. Model lengths use the document units. File tools accept paths on the server machine. Save creates a new file.

## Preview, results and effects

Every core API method appears in MCP discovery under its API name, with an input schema generated from its Rust request type. Call `solid.chamfer` for chamfers and use `solid.extrude` with `parameters.mode: "cut"` for a cut. The existing aliases remain available, including `list_scenes` and the path-based `open_document` and `save_document` tools. The server returns core results as structured JSON. In desktop mode, model changes refresh the timeline and viewport.

## Topology and references

Reuse scene, sketch, profile, body, and face references returned by the tools. The engine executes the same modeling requests used by the SDK.

## Errors

Invalid tool arguments or failed model operations return an MCP tool error, including the core error when available. Saving to an existing path returns an error.

## Test cases

- Negotiate MCP stdio, list the tools, create a scene and a rectangular sketch, finish the sketch, extrude it, check the volume, undo and redo the extrusion, then save and reopen the model.
- Reject invalid tool arguments and an existing save path. Preserve the existing file.
- Complete desktop MCP discovery and reject unknown tools and malformed arguments with an unavailable editor. Verify that only a valid call reaches the editor launcher.
- Launch the editor through the bridge, create and extrude a sketch over MCP, and verify that the editor can see the same scene and geometry.
- Concurrent bridge connections launch at most one editor. A startup timeout stops and reaps the launched child; successful startup and connections to existing editors leave them running.

## History

Initial tools use the native modeling host and stdio transport.

## Register a dev build in Codex

```sh
cargo build --locked -p pamatcad-host --bin pamatcad
codex mcp add pamatcad-dev -- "$PWD/target/debug/pamatcad" mcp --headless
```

For UI mode, build the editor and omit `--headless`. The bridge discovers the debug editor in the standard checkout layout. Set `PAMATCAD_EDITOR_BIN` when using a custom build location.

```sh
npm run desktop-ui -w @pamatcad/editor
cargo build --locked --manifest-path apps/editor/src-tauri/Cargo.toml --features tauri/custom-protocol
```

## Run the MCP tests

```sh
node --test tests/mcp.mjs
npm run desktop-ui -w @pamatcad/editor
cargo build --locked --manifest-path apps/editor/src-tauri/Cargo.toml \
  --target-dir apps/editor/src-tauri/target/mcp-smoke --features editor-smoke
PAMATCAD_EDITOR_BIN="$PWD/apps/editor/src-tauri/target/mcp-smoke/debug/pamatcad-editor" \
  PAMATCAD_TEST_MCP_EDITOR=1 node --test tests/mcp.mjs
```
