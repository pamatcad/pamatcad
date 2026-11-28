import assert from "node:assert/strict";
import { test } from "node:test";
import { startCore } from "../../support/core.js";
import { near } from "../../support/extrude.js";

test("solver failure has a readable message without claiming a diagnosed conflict", async t => {
  const { scene } = await startCore(t, "solver-failure-message");
  const s = await scene.sketches.create(scene.construction.builtin.planes.xy);
  const line = await s.primitives.add("line", { from: [0, 0], to: [10, 0] });
  await s.constraints.add("fix", { points: [line.points[0]!] });
  await s.constraints.add("horizontal", { curves: line.curves });
  const before = await s.state();
  await assert.rejects(s.dimensions.add("length", { line: line.curves[0], value: -10, mode: "driving" }), error => {
    assert.ok(error instanceof Error);
    assert.equal(error.message, "The solver could not find a valid sketch. Check the dimensions and constraints.");
    return true;
  });
  assert.deepEqual(await s.state(), before);
  const dimension = await s.dimensions.add("length", { line: line.curves[0], value: 20, mode: "driving" });
  near(dimension.computed.value, 20);
});

test("oversized dimension errors preserve the sketch and correction produces repeatable solid geometry", async t => {
  const { core, scene } = await startCore(t, "dimension-magnitude-recovery");
  await scene.parameters.add({ name: "width", unit: "mm", formula: "10" });
  const s = await scene.sketches.create(scene.construction.builtin.planes.xy);
  const rectangle = await s.primitives.add("rectangle", { from: [0, 0], to: [10, 10] });
  await s.constraints.add("coincident", { points: [rectangle.points[0]!, s.origin] });
  const width = await s.dimensions.add("length", { line: rectangle.lines[0], mode: "driving", value: "width" });
  await s.dimensions.add("length", { line: rectangle.lines[1], mode: "driving", value: 10 });
  const before = await s.state(), timeline = await scene.timeline.list();
  for (const value of [5e23, -5e23, "width + width + 5e23 + 100deg/100deg"]) {
    await assert.rejects(s.dimensions.update(width.id, { value }), error => {
      assert.ok(error instanceof Error);
      assert.match(error.message, /Dimension value is too large: -?5e23 mm/);
      assert.match(error.message, /Maximum magnitude: 100000000 mm/);
      assert.doesNotMatch(error.message, /residual|status \d|constraints conflict/);
      return true;
    });
    assert.deepEqual(await s.state(), before);
    assert.deepEqual(await scene.timeline.list(), timeline);
  }
  const value = "width + width" + " + 0".repeat(50) + " + 100deg/100deg";
  await s.dimensions.update(width.id, { value });
  near((await s.dimensions.get(width.id)).computed.value, 21);
  const geometry = (await s.state()).entities;
  await s.recompute();
  assert.deepEqual((await s.state()).entities, geometry);
  await s.complete();
  const feature = await core.solid.extrude(await s.regions.only(), { length1: 2 });
  const body = await scene.bodies.get(feature.newSolids[0]!.id);
  near((await body.properties()).volume.value, 420);
  const properties = await body.properties();
  await scene.timeline.replay({ branch: "main", after: null });
  assert.deepEqual(await body.properties(), properties);
});

test("numeric geometry, drag and transform limits reject excessive magnitudes atomically", async t => {
  const { scene } = await startCore(t, "geometry-magnitude-limits");
  const s = await scene.sketches.create(scene.construction.builtin.planes.xy);
  const line = await s.primitives.add("line", { from: [0, 0], to: [10, 0] });
  const before = await s.state();
  for (const value of [1e8 + 1, -1e8 - 1]) {
    await assert.rejects(s.primitives.add("point", { position: [value, 0] }), /Sketch coordinate is too large/);
    await assert.rejects(s.drag(line.points[1]!, [value, 0]), /Drag coordinate is too large/);
    await assert.rejects(s.transform({ entities: line.curves, translation: [value, 0] }), /Transform coordinate is too large/);
    await assert.rejects(s.transform({ entities: line.curves, angle: value }), /too large.*deg/);
    await assert.rejects(s.primitives.add("rectangle", { from: [0, 0], to: [2, 2], angle: value }), /Rectangle angle is too large/);
    assert.deepEqual(await s.state(), before);
  }
  await assert.rejects(s.primitives.add("circle", { center: [0, 0], diameter: 1e8 + 1 }), /Circle diameter is too large/);
  await assert.rejects(s.primitives.add("arc", { center: [0, 0], radius: 1e8 + 1, start: 0, end: 90 }), /Arc radius is too large/);
  await assert.rejects(s.primitives.add("ellipse", { center: [0, 0], major: 1e8 + 1, minor: 10 }), /Ellipse semiaxis is too large/);
  await assert.rejects(s.transform({ entities: line.curves, scale: 1e8 }), /too large/);
  await assert.rejects(s.primitives.add("line", { from: [-1e8, 0], to: [1e8, 0] }), /Line length is too large/);
  assert.deepEqual(await s.state(), before);
  for (const value of [-1e8, 1e8]) {
    const point = await s.primitives.add("point", { position: [value, 0], construction: true });
    const position = (await s.state()).entities.find(e => e.reference.id === point.id)!.geometry;
    assert.equal(position.type, "point");
    if (position.type === "point") assert.deepEqual(position.position, [value, 0]);
  }
  await s.settings({ autoRecompute: false });
  const manual = await s.state();
  await assert.rejects(s.drag(line.points[1]!, [1e8 + 1, 0]), /too large/);
  await assert.rejects(s.transform({ entities: line.curves, scale: 1e8 }), /too large/);
  assert.deepEqual(await s.state(), manual);
});

test("symbolic dimension results are bounded after solving dependent measurements", async t => {
  const { scene } = await startCore(t, "symbolic-magnitude-limits");
  const s = await scene.sketches.create(scene.construction.builtin.planes.xy);
  const a = await s.primitives.add("line", { from: [0, 0], to: [1e6, 0] });
  const b = await s.primitives.add("line", { from: [0, 10], to: [2e6, 10] });
  for (const line of [a, b]) {
    await s.constraints.add("fix", { points: [line.points[0]!] });
    await s.constraints.add("horizontal", { curves: line.curves });
  }
  const source = await s.dimensions.add("length", { line: a.curves[0], name: "span", value: 1e6, mode: "driving" });
  const target = await s.dimensions.add("length", { line: b.curves[0], value: "span * 2", mode: "driving" });
  assert.equal(target.parameters.mode, "driving");
  const before = await s.state();
  await assert.rejects(s.dimensions.update(source.id, { value: 6e7 }), /too large/);
  assert.deepEqual(await s.state(), before);
  await s.dimensions.update(source.id, { value: 2e6 });
  near((await s.dimensions.get(target.id)).computed.value, 4e6);
});

test("offset, fillet and text reject oversized formula and numeric inputs before changing geometry", async t => {
  const { scene } = await startCore(t, "tool-magnitude-limits");
  const s = await scene.sketches.create(scene.construction.builtin.planes.xy);
  const r = await s.primitives.add("rectangle", { from: [0, 0], to: [20, 10] });
  const before = await s.state();
  for (const value of [5e23, "5e23 mm"]) {
    await assert.rejects(s.modifyCurves([r.lines[0]!], { type: "offset", distance1: value }, { preview: true }), /too large/);
    await assert.rejects(s.modifyCurves(r.lines, { type: "fillet", radius: value }), /too large/);
    await assert.rejects(s.primitives.add("text", { text: "B", origin: [40, 0], size: value }), /too large/);
    assert.deepEqual(await s.state(), before);
  }
  await s.modifyCurves([r.lines[0]!], { type: "offset", distance1: 2 });
  near(((await s.state()).offsets[0]!.distance1 as { computed: { value: number } }).computed.value, 2);
});
