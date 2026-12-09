import assert from "node:assert/strict";
import { test } from "node:test";
import { startCore } from "../../support/core.js";

test("undo and redo preserve sketch edits across two extrusions", async t => {
  const { core, scene } = await startCore(t, "Action history");
  const sketch = await scene.sketches.create(scene.construction.builtin.planes.xy);
  const rectangle = await sketch.primitives.add("rectangle", { from: [2, 2], to: [12, 12] });
  await sketch.dimensions.add("length", { line: rectangle.lines[0]!, value: 12, mode: "driving" });
  await sketch.dimensions.add("length", { line: rectangle.lines[1]!, value: 8, mode: "driving" });
  assert.equal((await scene.history.undo()).activeSketch!.id, sketch.id);
  assert.equal((await sketch.state()).dimensions.length, 1);
  await sketch.dimensions.add("length", { line: rectangle.lines[1]!, value: 6, mode: "driving" });
  assert.equal((await scene.history.status()).redo, null);

  const before = await sketch.state();
  const corner = before.entities.find(entity => entity.geometry.type === "point" && entity.reference.id !== sketch.origin.id)!;
  assert.equal(corner.geometry.type, "point");
  if (corner.geometry.type !== "point") throw new Error("Expected a rectangle corner");
  const [x, y] = corner.geometry.position;
  await sketch.gesture.begin();
  await sketch.drag(corner.reference, [x + 1, y + 1]);
  await sketch.drag(corner.reference, [x + 2, y + 1]);
  await sketch.gesture.finish();
  assert.notDeepEqual((await sketch.state()).entities, before.entities);
  await scene.history.undo();
  assert.deepEqual((await sketch.state()).entities, before.entities);
  assert.deepEqual((await sketch.state()).dimensions, before.dimensions);

  await sketch.complete();
  const profile = await sketch.regions.only();
  const first = await core.solid.extrude(profile, { length1: 5, mode: "newBody" });
  const firstBody = await scene.bodies.get(first.newSolids[0]!.id);
  const support = await first.faces.sideFaces1({ profile, edge: rectangle.lines[0]! }).only();
  const side = await scene.sketches.create(support);
  await side.primitives.add("rectangle", { from: [1, 1], to: [3, 3] });

  assert.equal((await scene.history.undo()).activeSketch!.id, side.id);
  assert.equal((await scene.history.undo()).activeSketch, null);
  const originalTimeline = await scene.timeline.list();
  assert.deepEqual(originalTimeline.map(entry => entry.type), ["sketch", "extrude"]);
  assert.deepEqual((await scene.bodies.all()).map(body => body.id), [firstBody.id]);

  const restored = await scene.history.redo();
  assert.equal(restored.activeSketch!.id, side.id);
  assert.deepEqual((await side.state()).sketch.plane, support);
  assert.equal((await side.state()).entities.filter(entity => entity.geometry.type === "line").length, 0);
  await side.primitives.add("rectangle", { from: [1, 1], to: [3, 3] });
  assert.equal((await scene.history.status()).redo, null);
  await side.complete();
  await core.solid.extrude(await side.regions.only(), { length1: 2, mode: "newBody" });
  assert.equal((await scene.bodies.all()).length, 2);

  for (let i = 0; i < 4; i++) await scene.history.undo();
  assert.equal((await scene.history.status()).activeSketch, null);
  assert.deepEqual(await scene.timeline.list(), originalTimeline);
  assert.deepEqual((await scene.bodies.all()).map(body => body.id), [firstBody.id]);
  assert.ok(Math.abs((await firstBody.properties()).volume.value - 360) < 1e-6);

  // The editor seeks to the feature's input state before applying an edit.
  await scene.timeline.seek(1);
  await core.solid.extrude(profile, { length1: 10, mode: "newBody" }, { editFeature: first.id });
  assert.equal((await scene.history.status()).undo, "Edit Extrude");
  assert.ok(Math.abs((await firstBody.properties()).volume.value - 720) < 1e-6);
  await scene.history.undo();
  assert.ok(Math.abs((await firstBody.properties()).volume.value - 360) < 1e-6);
  await scene.history.redo();
  assert.ok(Math.abs((await firstBody.properties()).volume.value - 720) < 1e-6);
});

test("action history retains the latest 100 actions and discards cancelled gestures", async t => {
  const { scene } = await startCore(t, "History capacity");
  const sketch = await scene.sketches.create(scene.construction.builtin.planes.xy);
  const item = await sketch.primitives.add("point", { position: [1, 2] });
  const before = await sketch.state();
  await sketch.gesture.begin();
  await sketch.drag(item.points[0]!, [3, 4]);
  await sketch.gesture.cancel();
  assert.deepEqual((await sketch.state()).entities, before.entities);

  for (let i = 0; i < 100; i++) await sketch.drag(item.points[0]!, [i + 2, 2]);
  for (let i = 0; i < 100; i++) assert.ok((await scene.history.status()).undo && await scene.history.undo());
  assert.equal((await scene.history.status()).undo, null);
  assert.equal((await scene.history.status()).activeSketch!.id, sketch.id);
  assert.deepEqual((await sketch.state()).entities, before.entities);
});

for (const change of ["unchanged", "moved", "move undone"] as const) {
  const expectation = change === "moved" ? "clears" : "preserves";
  test(`finishing a reopened sketch ${expectation} extrusion redo when ${change}`, async t => {
    const { core, scene } = await startCore(t, "Finish sketch with redo");
    const base = await scene.sketches.create(scene.construction.builtin.planes.xy);
    await base.primitives.add("rectangle", { from: [0, 0], to: [20, 20] });
    await base.complete();
    const profile = await base.regions.only();
    const first = await core.solid.extrude(profile, { length1: 5, mode: "newBody" });
    const top = await first.faces.endCap1({ profile }).only();
    const sketch = await scene.sketches.create(top);
    const rectangle = await sketch.primitives.add("rectangle", { from: [4, 4], to: [8, 8] });
    await sketch.complete();
    const second = await core.solid.extrude(await sketch.regions.only(), { length1: 2, mode: "newBody" });
    const originalTimeline = await scene.timeline.list();
    assert.equal((await scene.bodies.all()).length, 2);

    await scene.history.undo();
    assert.deepEqual(await scene.bodies.all(), first.newSolids);
    assert.equal((await scene.history.undo()).activeSketch?.id, sketch.id);
    assert.equal((await scene.history.status()).redo, "Finish sketch");
    const initial = await sketch.state();
    if (change !== "unchanged") {
      const corner = initial.entities.find(entity => entity.reference.id === rectangle.points[0]?.id)!;
      if (corner.geometry.type !== "point") throw new Error("Expected a rectangle corner");
      const [x, y] = corner.geometry.position;
      await sketch.gesture.begin();
      await sketch.drag(corner.reference, [x + 1, y + 1]);
      await sketch.gesture.finish();
      assert.notDeepEqual((await sketch.state()).entities, initial.entities);
      assert.equal((await scene.history.status()).redo, null);
      if (change === "move undone") {
        await scene.history.undo();
        assert.deepEqual((await sketch.state()).entities, initial.entities);
        assert.equal((await scene.history.status()).redo, "Move sketch geometry");
      }
    }

    await sketch.complete();
    const finished = await scene.history.status();
    assert.equal(finished.activeSketch, null);
    assert.equal(finished.undo, "Finish sketch");
    assert.deepEqual(await scene.bodies.all(), first.newSolids);
    if (change === "moved") {
      assert.equal(finished.redo, null);
    } else {
      assert.equal(finished.redo, "Extrude");
      await scene.history.redo();
      assert.deepEqual(await scene.timeline.list(), originalTimeline);
      assert.deepEqual(await scene.bodies.all(), [...first.newSolids, ...second.newSolids]);
      const restored = await scene.bodies.get(second.newSolids[0]!.id);
      assert.ok(Math.abs((await restored.properties()).volume.value - 32) < 1e-6);
    }
  });
}
