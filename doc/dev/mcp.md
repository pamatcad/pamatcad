# Local MCP server

## Scope

Desktop and headless MCP share the same modeling commands, validation, execution and history. Desktop sessions use the editor's modeling host. `--headless` bypasses editor interaction entirely and runs without visual delays or approval prompts.

## Intent

Let a local MCP client inspect and edit CAD documents through named tools with typed arguments and persistent geometry references.

## Inputs

Use `pamatcad mcp` as an MCP stdio server. Before connecting to the editor, the CLI handles initialization, ping, tool discovery, and invalid tool requests. The first valid tool call connects to the running editor or launches one on macOS and Linux, and launches the editor on Windows. Closing the connection leaves the editor and its open documents available for a later connection. An unbundled editor launched by the bridge remains hidden until connected; if startup times out, the bridge stops and reaps only a process it launched that acknowledged hidden startup. Older builds without this acknowledgement are never forcibly stopped. Use `pamatcad mcp --headless` for a standalone modeling session that exits when the connection closes.

## Parameters

The desktop bridge accepts `PAMATCAD_EDITOR_BIN` to choose the executable when launching an editor. On macOS and Linux it uses a private per-user Unix socket. Set `PAMATCAD_MCP_DIR` to a short, absolute private directory to isolate an editor instance. Model lengths use the document units. File tools accept paths on the server machine. Save creates a new file.

## Preview, results and effects

Every core API method appears in MCP discovery under its API name, with an input schema generated from its Rust request type. Call `solid.chamfer` for chamfers and use `solid.extrude` with `parameters.mode: "cut"` for a cut. The existing aliases remain available, including `list_scenes` and the path-based `open_document` and `save_document` tools. The server returns core results as structured JSON. In desktop mode, model changes refresh the timeline and viewport.

### Desktop interaction

The panel below the Navigator shows the connected client, activity, mode, pause and stop controls. Each connection starts in **Interactive**. Queries need no approval. Use `editor.set_activity` before each logical feature to describe its intent and dimensions. Use `editor.get_selection` to read the user's picks. Temporary agent highlights leave that selection intact.

All modes refresh the viewport, Navigator and timeline. Interactive uses a one-second delay by default. The panel offers 0.25, 1, 2 and 5 seconds and remembers the choice.

| Mode | What the editor shows | When the command runs |
| --- | --- | --- |
| Autonomous | Committed changes and activity only. No agent highlights, tool windows or previews. | Immediately, without presentation delays. |
| Interactive (default) | Highlighted inputs, the existing tool window with read-only parameters and a preview where supported. | Automatically after a configurable viewing delay. |
| Step by step | Highlighted inputs and an editable tool window. Changes to parameters or geometry selections update the preview. | **Apply** submits the reviewed command. **Reject** discards it. |

**Review.** The host sends the proposed operation before execution. The editor loads it in the existing tool window and uses its normal preview. For commands without a matching window, use **Confirm step** or **Reject step** in the MCP panel. Rejection leaves completed work intact and the session open. The agent must not retry the rejected step.

**Execution.** Apply returns the reviewed inputs to the host. The host keeps the original command, scene and feature target, validates the request and commits once. Unchanged proposals use the original inputs. When edited, the normal result also includes `reviewedInputs` for feature parameters and selections or `reviewedSketch` for the sketch state. Use these values when planning subsequent steps.

**Sketches.** Both visual modes show the selected support and sketch construction, including geometry, constraints and dimensions. Step by step reviews the assembled draft once at `sketch.complete`. Apply finishes the sketch and Reject cancels the draft. Both return to the modeling view.

**Session controls.** Pause holds the pending proposal at a safe point. Resume continues in the selected mode. Switching to Step by step requires approval for the next uncommitted feature. Apply or reject pending edits before switching to automatic execution. Stop clears pending work, previews and highlights and blocks further changes from this connection. An operation already executing in the core runs to completion.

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
- Check desktop-only discovery, session names, face selection, pause/resume, stop, cancellation, and disconnect while waiting. Review a whole sketch once, then approve its extrusion separately. Verify visual refresh between steps, temporary input highlights and final volume.
- Reject an undo and check that the extrusion remains, with the same volume. Verify that a different operation can still be approved in that session.
- Reject edited inputs that switch documents, target a different feature or turn a commit into a preview.
- Build a 40 × 40 mm square, extrude 10 mm and [shell](../api/command/solid/shell/spec.md) inward from the top with 2 mm walls and a 2 mm internal fillet. Compare geometry and the three timeline entries across all desktop modes and headless execution with unchanged inputs.
- In Interactive, verify the profile and top face highlights, read-only windows, previews and automatic progression. Preserve an independent user selection. In Autonomous, verify that presentation is skipped.
- In Step by step, review the assembled sketch once. Change the extrusion from 10 to 15 mm. Verify the preview, one commit, a volume of 24,000 mm³ before shelling and the corrected length in the agent response.
- Clear the opening selection, check that Apply is disabled and reject the shell. Reject a sketch and check that its draft is gone. Verify unchanged geometry and history. Check pause, resume, mode switches with pending edits, stop and disconnect for lost edits, stale previews or unintended commits.

## History

Initial tools use the native modeling host and stdio transport. Desktop sessions support selection, live previews and editable feature review.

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
