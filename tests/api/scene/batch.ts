import assert from "node:assert/strict";
import { test } from "node:test";
import { CoreError, WebSocketTransport } from "@pamatcad/sdk";
import { startCore } from "../../support/core.js";

test("WebSocket batches preserve order, individual errors and explicit stop without rollback",
  {skip: process.env.PAMATCAD_TEST_RUNTIME === "wasm"}, async t => {
    const {url, scene} = await startCore(t, "ordered-batch");
    const transport = await WebSocketTransport.connect(url);
    t.after(() => transport.close());
    const sketch = await scene.sketches.create(scene.construction.builtin.planes.xy);
    const missing = {method: "scene.timeline.status", params: {sceneId: "missing"}} as const;
    const state = {method: "sketch.state", params: {sketch: sketch.reference}} as const;
    const [first, error, skipped] = await transport.batch([
      {method: "sketch.primitives.add", params: {sketch: sketch.reference, primitive: {type: "rectangle", parameters: {from: [0, 0], to: [10, 5]}}}},
      missing, {method: "sketch.complete", params: {sketch: sketch.reference}},
    ], {stopOnError: true});
    assert.equal(first.status, "fulfilled");
    assert.equal(error.status, "rejected");
    assert.ok(error.reason instanceof CoreError && error.reason.details?.code === "NOT_FOUND");
    assert.equal(skipped.status, "rejected");
    assert.equal(skipped.reason.rpcCode, -32001);
    const [before, failure, after] = await transport.batch([state, missing, state]);
    assert.equal(before.status, "fulfilled");
    assert.equal(failure.status, "rejected");
    assert.deepEqual(before, after);
    assert.ok(before.value.entities.length > 1);
    assert.equal(before.value.sketch.completed, false);
    await sketch.complete();
    assert.equal((await scene.timeline.list()).length, 1);
    await assert.rejects(transport.batch([]), RangeError);
    await assert.rejects(transport.batch(Array(65).fill(state)), RangeError);
  });
