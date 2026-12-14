# Name

Generate G-code

# Short Description

Run the selected JavaScript post on a generated program on explicit request.

# Description

## Scope

CAM for 2.5D XYZ milling.

## Intent

Run the selected JavaScript post on a generated program on explicit request.

## Inputs

Use a committed scene. Provide setup and step IDs, or an empty list for all enabled steps. Optionally supply source and override file splitting. Reject missing remaining-stock prerequisites. Generic GRBL splits on tool transitions by default. Restrict script memory, time and output. Return ordered files.

## Parameters

Use `scene.cam.generateGcode({ setup, steps, source, split })`. The built-in post uses millimetres and absolute coordinates. A custom JavaScript file defines `post(program)` and returns an array of unique `{ name, content }` text files. See [the motion program](../generate/spec.md) and [the bundled post](../../../../../src/core/src/cam/grbl.js). The v1 editor stores the post name and split flag in an optional leading JSON comment. QuickJS-NG uses a fresh runtime with a 64 MiB heap limit, a 256 KiB stack limit and a two-second interrupt deadline. Limit source to 512 KiB and serialized output to 16 MiB.

## Preview, results and effects

Read-only. Rebuild paths from saved definitions. The CLI reads a public request on stdin and supplies the reopened scene ID. Find setup IDs with `cam.state`.

```sh
echo '{"method":"cam.state","params":{}}' | pamatcad cam job.pamatcad
echo '{"method":"cam.generateGcode","params":{"setup":"s","steps":[]}}' | pamatcad cam job.pamatcad
```

Review output separately. Post scripts can change the simulated movements.

## Topology and references

Keep document-local references. Do not modify CAD bodies.

## Errors

Report invalid inputs or unresolved references with INVALID_PARAMETER. Publish no partial export.

## Test cases

Check A → B → A order, repeated tool, manual spindle, split setting, imported script, timeout, malformed output and native/WASM parity.

## History

Initial CAM implementation.
