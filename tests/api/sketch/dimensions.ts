import assert from "node:assert/strict";
import { test } from "node:test";
import { startCore } from "../../support/core.js";
import { near } from "../../support/extrude.js";

test("saved dimension units survive add, update, repeated solving and extrusion", async t => {
  const { core, scene } = await startCore(t, "saved-dimension-units");
  const inches = await core.scene.create("inch-formulas", { length: "in", angle: "rad" });
  const saved = await inches.evaluateFormula("2", { expectedDimension: "length" });
  const sketch = await scene.sketches.create(scene.construction.builtin.planes.xy);
  const rectangle = await sketch.primitives.add("rectangle", { from: [0, 0], to: [50.8, 25.4] });
  const width = await sketch.dimensions.add("length", { line: rectangle.lines[0], value: saved, mode: "driving" });
  await sketch.dimensions.add("length", { line: rectangle.lines[1], value: 25.4, mode: "driving" });
  near(width.computed.value, 50.8);
  const next = await inches.evaluateFormula("3", { expectedDimension: "length" });
  near((await sketch.dimensions.update(width.id, { value: next })).computed.value, 76.2);
  const before = await sketch.state();
  const wrong = await inches.evaluateFormula("1", { expectedDimension: "angle" });
  await assert.rejects(sketch.dimensions.update(width.id, { value: wrong }), /different dimension/);
  await assert.rejects(sketch.dimensions.update(width.id, { value: { ...saved, implicitUnit: "deg" } }), /different dimension/);
  assert.deepEqual(await sketch.state(), before);
  for (let i = 0; i < 3; i++) {
    await sketch.recompute();
    near((await sketch.dimensions.get(width.id)).computed.value, 76.2);
    assert.deepEqual((await sketch.state()).entities, before.entities);
  }
  await sketch.complete();
  const solid = await core.solid.extrude(await sketch.regions.only(), { length1: 10 });
  near((await (await scene.bodies.get(solid.newSolids[0]!.id)).properties()).volume.value, 76.2 * 25.4 * 10);
  const angular = await scene.sketches.create(scene.construction.builtin.planes.xy);
  const arc = await angular.primitives.add("arc", { center: [0, 0], radius: 10, start: 0, end: 60 });
  const radian = await inches.evaluateFormula("1", { expectedDimension: "angle" });
  const span = await angular.dimensions.add("angle", { curve: arc.curves[0], mode: "driving", value: radian });
  for (let i = 0; i < 3; i++) {
    await angular.recompute();
    near((await angular.dimensions.get(span.id)).computed.value, 180 / Math.PI);
  }
});

test("incoming dimension bindings survive renames and reject missing and foreign references", async t => {
  const { core, scene } = await startCore(t, "saved-dimension-bindings");
  const parameter = await scene.parameters.add({ name: "width", unit: "mm", formula: "12 mm" });
  const saved = await scene.evaluateFormula("width", { expectedDimension: "length" });
  await scene.parameters.update(parameter.id, { name: "span" });
  const sketch = await scene.sketches.create(scene.construction.builtin.planes.xy, { name: "profile" });
  const a = await sketch.primitives.add("line", { from: [0, 0], to: [12, 0] });
  const width = await sketch.dimensions.add("length", { line: a.curves[0], value: saved, name: "width", mode: "driving" });
  near(width.computed.value, 12);
  const local = await scene.evaluateFormula("dimension[width] / 2", { expectedDimension: "length", sketch });
  await sketch.dimensions.update(width.id, { name: "breadth" });
  const b = await sketch.primitives.add("line", { from: [0, 5], to: [6, 5] });
  const half = await sketch.dimensions.add("length", { line: b.curves[0], value: local, mode: "driving" });
  near(half.computed.value, 6);
  await scene.parameters.update(parameter.id, { formula: "20 mm" });
  near((await sketch.dimensions.get(width.id)).computed.value, 20);
  near((await sketch.dimensions.get(half.id)).computed.value, 10);
  const before = await sketch.state();
  const foreign = await core.scene.create("foreign");
  for (const reference of [
    { ...local, references: local.references!.map(r => "dimension" in r ? { ...r, dimension: { ...r.dimension, sceneId: foreign.id } } : r) },
    { ...local, references: local.references!.map(r => "dimension" in r ? { ...r, dimension: { ...r.dimension, id: "missing" } } : r) },
  ]) {
    await assert.rejects(sketch.dimensions.update(half.id, { value: reference }), /unavailable|removed/);
    assert.deepEqual(await sketch.state(), before);
  }
  for (let i = 0; i < 3; i++) { await sketch.recompute(); assert.deepEqual((await sketch.state()).entities, before.entities); }
});

test("saved local measurement bindings remain symbolic in simultaneous equations", async t => {
  const { scene } = await startCore(t, "saved-simultaneous-dimensions");
  const sketch = await scene.sketches.create(scene.construction.builtin.planes.xy);
  const ab = await sketch.primitives.add("line", { from: [0, 0], to: [90, 0] });
  await sketch.constraints.add("fix", { curves: ab.curves });
  const c = (await sketch.primitives.add("point", { position: [20, 0] })).points[0]!;
  const d = (await sketch.primitives.add("point", { position: [70, 0] })).points[0]!;
  for (const point of [c, d]) await sketch.constraints.add("pointOnCurve", { points: [point], curves: ab.curves });
  const db = await sketch.dimensions.add("distance", { points: [d, ab.points[1]!], mode: "driven", name: "remaining" });
  const saved = await scene.evaluateFormula("dimension[remaining]", { expectedDimension: "length", sketch });
  await sketch.dimensions.update(db.id, { name: "tail" });
  const ac = await sketch.dimensions.add("distance", { points: [ab.points[0]!, c], mode: "driving", value: saved });
  const cd = await sketch.dimensions.add("distance", { points: [c, d], mode: "driving", value: ac.id });
  for (let i = 0; i < 3; i++) {
    await sketch.recompute();
    for (const id of [db.id, ac.id, cd.id]) near((await sketch.dimensions.get(id)).computed.value, 30);
  }
});
test("sketch dimensions solve a rectangle and retain independent line identities", async (t) => {
  const { core, scene } = await startCore(t, "dimensioned-rectangle");
  const sketch = await scene.sketches.create(scene.construction.builtin.planes.xy, { name: "plate" });
  const rectangle = await sketch.primitives.add("rectangle", { from: [0, 0], to: [40, 25] });
  await sketch.constraints.add("coincident", { points: [rectangle.points[0]!, sketch.origin] });
  const width = await sketch.dimensions.add("length", { line: rectangle.lines[0]!, name: "width", value: "40 mm", mode: "driving" });
  const height = await sketch.dimensions.add("length", { line: rectangle.lines[1]!, name: "height", value: "dimension[width] / 2", mode: "driving" });
  near(height.computed.value, 20);
  assert.equal((await sketch.state()).status.degreesOfFreedom, 0);
  await sketch.dimensions.update(width.id, { value: "60 mm", name: "breadth" });
  near((await sketch.dimensions.get(height.id)).computed.value, 30);
  assert.equal((await sketch.dimensions.findByName("breadth")).id, width.id);
  await assert.rejects(sketch.dimensions.remove(width.id), /referenced/);
  await sketch.complete();
  assert.equal((await scene.sketches.findByName("plate")).id, sketch.id);
  const region = await sketch.regions.only();
  const feature = await core.solid.extrude(region, { length1: 10 });
  const body = await scene.bodies.get(feature.newSolids[0]!.id);
  near((await body.properties()).volume.value, 18000);
  await sketch.edit();
  await sketch.dimensions.update(width.id, { value: "80 mm" });
  await sketch.complete(); await scene.timeline.seek((await scene.timeline.status()).head);
  near((await body.properties()).volume.value, 32000);
  assert.equal((await scene.timeline.list()).length, 2);
  const state = await sketch.state();
  assert.deepEqual(state.entities.filter(e => e.geometry.type === "line").map(e => e.reference.id).sort(), rectangle.lines.map(l => l.id).sort());
});
test("document formulas bind renamed dimensions and recompute dependent extrusions", async (t) => {
  const { core, scene } = await startCore(t, "document-dimensions");
  const sketch = await scene.sketches.create(scene.construction.builtin.planes.xy, { name: "main" });
  const rectangle = await sketch.primitives.add("rectangle", { from: [0, 0], to: [10, 10] });
  const width = await sketch.dimensions.add("length", { line: rectangle.lines[0]!, name: "width", mode: "driving", value: 10 });
  await sketch.dimensions.add("length", { line: rectangle.lines[1]!, mode: "driving", value: 10 });
  await sketch.complete();
  near((await scene.evaluateFormula("sketches[main]dimension[width] / 2", { expectedDimension: "length" })).computed.value, 5);
  const feature = await core.solid.extrude(await sketch.regions.only(), { length1: "sketches[main]dimension[width]" });
  const body = await scene.bodies.get(feature.newSolids[0]!.id);
  near((await body.properties()).volume.value, 1000);
  await sketch.edit();
  await sketch.dimensions.update(width.id, { name: "breadth", value: 20 });
  await sketch.complete(); await scene.timeline.seek((await scene.timeline.status()).head);
  near((await body.properties()).volume.value, 4000);
});
test("driven measurements participate in simultaneous equal-third equations", async (t) => {
  const { scene } = await startCore(t, "driven-thirds");
  const sketch = await scene.sketches.create(scene.construction.builtin.planes.xy);
  const ab = await sketch.primitives.add("line", { from: [0, 0], to: [90, 0] });
  await sketch.constraints.add("fix", { curves: [ab.curves[0]!] });
  const c = (await sketch.primitives.add("point", { position: [20, 0] })).points[0]!;
  const d = (await sketch.primitives.add("point", { position: [70, 0] })).points[0]!;
  await sketch.constraints.add("pointOnCurve", { points: [c], curves: [ab.curves[0]!] });
  await sketch.constraints.add("pointOnCurve", { points: [d], curves: [ab.curves[0]!] });
  const db = await sketch.dimensions.add("distance", { points: [d, ab.points[1]!], mode: "driven" });
  const ac = await sketch.dimensions.add("distance", { points: [ab.points[0]!, c], mode: "driving", value: db.id });
  const cd = await sketch.dimensions.add("distance", { points: [c, d], mode: "driving", value: ac.id });
  near(cd.computed.value, 30);
  near((await sketch.dimensions.get(db.id)).computed.value, 30);
  near((await sketch.dimensions.get(ac.id)).computed.value, 30);
  assert.equal((await sketch.recompute()).degreesOfFreedom, 0);
});
test("redundant dimensions become driven and conflicting edits are atomic", async (t) => {
  const { scene } = await startCore(t, "dimension-conflicts");
  const sketch = await scene.sketches.create(scene.construction.builtin.planes.xy);
  const line = await sketch.primitives.add("line", { from: [0, 0], to: [10, 0] });
  const length = await sketch.dimensions.add("length", { line: line.curves[0]!, value: 10, mode: "driving" });
  const redundant = await sketch.dimensions.add("length", { line: line.curves[0]!, value: 10, mode: "driving" });
  assert.equal(redundant.parameters.mode, "driven");
  const before = await sketch.state();
  await assert.rejects(sketch.dimensions.add("length", { line: line.curves[0]!, value: 20, mode: "driving" }), /^CoreError: Sketch constraints conflict\. Change or remove a conflicting dimension or constraint\.$/);
  assert.deepEqual(await sketch.state(), before);
  await sketch.dimensions.update(length.id, { value: 15 });
  near((await sketch.dimensions.get(redundant.id)).computed.value, 15);
});
test("sketch cancellation restores a completed sketch without another timeline entry", async (t) => {
  const { scene } = await startCore(t, "sketch-cancel");
  const sketch = await scene.sketches.create(scene.construction.builtin.planes.xy);
  const circle = await sketch.primitives.add("circle", { center: [0, 0], diameter: 20 });
  await sketch.complete();
  const before = await sketch.state();
  await sketch.edit();
  await sketch.drag(circle.points[0]!, [30, 40]);
  await sketch.cancel();
  assert.deepEqual(await sketch.state(), before);
  assert.equal((await scene.timeline.list()).length, 1);
  await sketch.edit();
  await sketch.complete(); await scene.timeline.seek((await scene.timeline.status()).head);
  assert.equal((await scene.timeline.list()).length, 1);
});
test("cross-sketch references survive renaming, recompute dependents and reject cycles", async (t) => {
  const { core, scene } = await startCore(t, "cross-sketch-dimensions");
  const a = await scene.sketches.create(scene.construction.builtin.planes.xy, { name: "source" });
  const line = await a.primitives.add("line", { from: [0, 0], to: [10, 0] });
  const width = await a.dimensions.add("length", { line: line.curves[0], name: "width", mode: "driving", value: 10 });
  await a.complete();
  const b = await scene.sketches.create(scene.construction.builtin.planes.xy, { name: "target" });
  const circle = await b.primitives.add("circle", { center: [0, 0], diameter: 10 });
  const radius = await b.dimensions.add("radius", { curve: circle.curves[0], name: "radius", mode: "driving", value: "sketches[source]dimension[width] / 2" });
  await b.complete();
  const feature = await core.solid.extrude(await b.regions.only(), { length1: 1 });
  const body = await scene.bodies.get(feature.newSolids[0]!.id);
  await a.edit();
  await a.settings({ name: "renamed" });
  await a.dimensions.update(width.id, { name: "span", value: 20 });
  await a.complete(); await scene.timeline.seek((await scene.timeline.status()).head);
  near((await b.dimensions.get(radius.id)).computed.value, 10);
  near((await body.properties()).volume.value, Math.PI * 100);
  await a.edit();
  const before = await a.state();
  await assert.rejects(a.dimensions.update(width.id, { value: "sketches[target]dimension[radius]" }), /cycle/);
  assert.deepEqual(await a.state(), before);
  await assert.rejects(a.dimensions.remove(width.id), /referenced/);
  await a.cancel();
});
test("deleting a dimension referenced by a solid feature fails before changing the working sketch", async (t) => {
  const { core, scene } = await startCore(t, "feature-dimension-deletion");
  const sketch = await scene.sketches.create(scene.construction.builtin.planes.xy, { name: "profile" });
  const rectangle = await sketch.primitives.add("rectangle", { from: [0, 0], to: [10, 10] });
  const width = await sketch.dimensions.add("length", { line: rectangle.curves[0], name: "width", mode: "driving", value: 10 });
  await sketch.complete();
  await core.solid.extrude(await sketch.regions.only(), { length1: "sketches[profile]dimension[width]" });
  await sketch.edit();
  const before = await sketch.state();
  await assert.rejects(sketch.dimensions.remove(width.id), /referenced/);
  assert.deepEqual(await sketch.state(), before);
});
