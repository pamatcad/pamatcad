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

### Desktop interaction

The panel below the Navigator shows the connected client and current operation. Interactive shows inputs and renders each change. Step by step waits for confirmation before each feature, grouping a sketch from creation or edit through completion or cancellation. Queries need no approval. Autonomous skips visual waits. Pause takes effect between operations. Stop rejects further changes from that connection and keeps completed work.

Use `editor.set_activity` before a feature to describe the intended result. Use `editor.get_selection` for current references, `editor.get_messages` for queued instructions or `editor.wait_for_input` to wait for them. Each message includes the selection at Send. Sending a correction during review rejects the pending operation. Replan before retrying.

For direct delivery, open **Link Codex thread** in a Codex connection and paste the ID of the conversation loaded in the local [Codex app server](https://developers.openai.com/codex/app-server/). Send starts an idle turn or steers the active turn. During review or an input wait, the message goes through the pending MCP call. Without a link, messages queue until the agent checks or proposes another change. A queued correction blocks that change.

The editor uses `$CODEX_HOME/app-server-control/app-server-control.sock` on Unix (default home `~/.codex`). Set `PAMATCAD_CODEX_SOCKET` on the editor for another socket, or `PAMATCAD_CODEX_PORT` for a loopback WebSocket server on any platform. The target server must host the same thread. A standalone client without a shared app server uses the MCP queue.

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

- Check desktop-only discovery, session names, selection snapshots, pause/resume, adjustment, stop, cancellation, and disconnect while waiting. Review a whole sketch once, then approve its extrusion separately. Verify visual refresh between steps, temporary input highlights and final volume.
- Check Codex idle and running delivery, unavailable threads and failed delivery without sending test messages to a live agent.

## History

Initial tools use the native modeling host and stdio transport. Desktop sessions support feature review, selection, messaging and linked Codex threads.

## Register a dev build in Codex

```sh
cargo build --locked -p pamatcad-host --bin pamatcad
codex mcp add pamatcad-dev -- "$PWD/target/debug/pamatcad" mcp --headless
```

For UI mode, build the editor and omit `--headless`. Allow sufficient client tool timeout for manual approvals. The bridge discovers the debug editor in the standard checkout layout. Set `PAMATCAD_EDITOR_BIN` when using a custom build location.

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
