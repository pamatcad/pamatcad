import assert from "node:assert/strict";
import { test } from "node:test";
import type { Scene, SketchEntityRef } from "@pamatcad/sdk";
import { startCore } from "../../support/core.js";
import { near, volume } from "../../support/extrude.js";

// Reconstruct sketch-196 from "sketch linex" using independent endpoints,
// the original coincidences and the driven horizontal measurement.
async function wallProfile(scene: Scene) {
  const wall = await scene.parameters.add({ name: "gf_side_wall", unit: "mm", formula: "2.7" });
  const sketch = await scene.sketches.create(scene.construction.builtin.planes.xy);
  const corners: [number, number][] = [
    [0, 0], [-1.9, 1.9], [-1.9, 3.7], [-2.6, 4.4], [-2.7, 4.4],
    [-2.7, 34.2], [-3.25, 34.2], [-3.25, 0],
  ];
  const starts: SketchEntityRef[] = [], edges: SketchEntityRef[] = [];
  let previous = sketch.origin;
  for (const [i, from] of corners.entries()) {
    const line = await sketch.primitives.add("line", { from, to: corners[(i + 1) % corners.length]! });
    starts.push(line.points[0]!);
    edges.push(line.curves[0]!);
    if (i === 4) await sketch.constraints.add("vertical", { curves: line.curves });
    await sketch.constraints.add("coincident", { points: [previous, line.points[0]!] });
    previous = line.points[1]!;
  }
  await sketch.constraints.add("coincident", { points: [sketch.origin, previous] });
  await sketch.constraints.add("horizontal", { curves: [edges[7]!] });
  await sketch.constraints.add("vertical", { curves: [edges[6]!] });
  await sketch.constraints.add("parallel", { curves: [edges[2]!, edges[0]!] });
  const dim = sketch.dimensions;
  await dim.add("angle", { curves: [edges[0]!, edges[7]!], angleBranch: "reversedSupplementary", mode: "driving", value: 45 });
  await dim.add("verticalDistance", { points: [previous, starts[1]!], mode: "driving", value: 1.9 });
  await sketch.constraints.add("vertical", { curves: [edges[1]!] });
  await dim.add("verticalDistance", { points: [starts[1]!, starts[2]!], mode: "driving", value: 1.8 });
  const bevel = await dim.add("verticalDistance", { points: [starts[2]!, starts[3]!], mode: "driving", value: 0.7 });
  const offset = await dim.add("horizontalDistance", { points: [starts[3]!, previous], mode: "driven" });
  await dim.add("verticalDistance", { points: [previous, starts[3]!], mode: "driven" });
  await dim.add("distance", { points: [previous], line: edges[4]!, mode: "driving", value: "gf_side_wall" });
  await sketch.constraints.add("horizontal", { curves: [edges[5]!] });
  await dim.add("horizontalDistance", { points: [starts[7]!, previous], mode: "driving", value: 3.25 });
  await dim.add("distance", { curves: [edges[5]!, edges[7]!], mode: "driving", value: 34.2 });
  const d = `sketches[${sketch.id}]dimension[${offset.id}]`;
  const connector = await dim.add("verticalDistance", { points: [starts[3]!, starts[4]!], mode: "driving",
    value: `if(gf_side_wall < ${d} - 0.0001 mm, ${d} - gf_side_wall, if(gf_side_wall > ${d} + 0.0001 mm, 0 mm, 0.8 mm))` });
  return { sketch, wall, offset, connector, bevel, starts };
}

test("wall connector uses a driven threshold at equality and near collapse in both directions", async t => {
  const { scene } = await startCore(t, "conditional-wall");
  const { sketch, wall, offset, connector, bevel, starts } = await wallProfile(scene);
  for (const [width, drop] of [[2.6, 0.8], [1.8, 0.8], [2.5, 0.1], [2.5998, 0.0002],
    [2.59999, 0.8], [2.60001, 0.8], [2.6002, 0], [2.8, 0], [2.6, 0.8]] as const) {
    await scene.parameters.update(wall.id, { formula: String(width) });
    for (let pass = 0; pass < 2; pass++) {
      if (pass) await sketch.recompute();
      const state = await sketch.state();
      assert.equal(state.status.degreesOfFreedom, 0);
      near((await sketch.dimensions.get(offset.id)).computed.value, 2.6);
      near((await sketch.dimensions.get(connector.id)).computed.value, drop);
      const end = state.entities.find(e => e.reference.id === starts[4]!.id)!.geometry;
      assert.ok(end.type === "point");
      near(end.position[0], -width);
      near(end.position[1], 4.4 + drop);
    }
  }
  const before = await sketch.state();
  await assert.rejects(sketch.dimensions.update(connector.id, { value: 0 }), /Line endpoints must differ/);
  assert.deepEqual(await sketch.state(), before);

  // Move the threshold itself. The previous branch must change during the solve.
  await sketch.dimensions.update(bevel.id, { value: 0.85 });
  near((await sketch.dimensions.get(offset.id)).computed.value, 2.75);
  near((await sketch.dimensions.get(connector.id)).computed.value, 0.15);
  await scene.parameters.update(wall.id, { formula: "2.75" });
  near((await sketch.dimensions.get(connector.id)).computed.value, 0.8);
  assert.equal((await sketch.state()).status.degreesOfFreedom, 0);
});

test("conditional wall sweep and extrusion retain their volumes through branch changes and replay", async t => {
  const { core, scene } = await startCore(t, "conditional-wall-solids");
  const { sketch, wall } = await wallProfile(scene);
  await sketch.complete();
  const region = await sketch.regions.only();
  const spine = await scene.sketches.create(scene.construction.builtin.planes.xz);
  const path = await spine.primitives.add("line", { from: [0, 0], to: [0, 10] });
  await spine.complete();
  const sweep = await core.solid.sweep(region, { curves: [{ type: "sketch", curve: path.curves[0]! }] });
  const extrude = await core.solid.extrude(region, { length1: -5, mode: "newBody" });
  const { scene: reopened } = await core.scene.open((await scene.save()).file.base64);
  try {
    for (const [width, drop] of [[2.6, 0.8], [2.7, 0], [1.8, 0.8], [2.6, 0.8]] as const) {
      await reopened.parameters.update(wall.id, { formula: String(width) });
      // Integrate the four strips over the profile height.
      const area = 3.25 * 34.2 - 1.9 ** 2 / 2 - 1.9 * 1.8 - (1.9 + 2.6) * 0.7 / 2
        - (2.6 + width) * drop / 2 - width * (34.2 - 4.4 - drop);
      for (let pass = 0; pass < 2; pass++) {
        if (pass) await reopened.timeline.replay({ branch: "main", after: null });
        near(await volume(await reopened.bodies.get(sweep.newSolids[0]!.id)), area * 10, 1e-4);
        near(await volume(await reopened.bodies.get(extrude.newSolids[0]!.id)), area * 5, 1e-4);
      }
    }
  } finally { await reopened.close(); }
});

test("driven measurements switch interdependent branches during a solve, including exact equality", async t => {
  const { scene } = await startCore(t, "conditional-chain");
  const s = await scene.sketches.create(scene.construction.builtin.planes.xy);
  const points = [];
  for (const [name, x] of [["span", 8], ["rise", 4], ["output", 5]] as const) {
    const point = (await s.primitives.add("point", { position: [x, 0] })).points[0]!;
    const pair = [s.origin, point];
    await s.constraints.add("horizontal", { points: pair });
    await s.dimensions.add("horizontalDistance", { points: pair, name, mode: "driven" });
    points.push(pair);
  }
  const input = await s.dimensions.add("horizontalDistance", { points: points[0]!, mode: "driving", value: 8 });
  const mid = await s.dimensions.add("horizontalDistance", { points: points[1]!, mode: "driving",
    value: "if(span == 10 mm, 7 mm, if(span < 10 mm, span / 2, span * 2))" });
  const end = await s.dimensions.add("horizontalDistance", { points: points[2]!, mode: "driving",
    value: "if(rise > 6 mm and span >= 10 mm, rise * 3, rise + 1 mm)" });
  for (const [value, height, output] of [[12, 24, 72], [8, 4, 5], [10, 7, 21], [8, 4, 5]] as const) {
    await s.dimensions.update(input.id, { value });
    for (let pass = 0; pass < 2; pass++) {
      if (pass) await s.recompute();
      near((await s.dimensions.get(mid.id)).computed.value, height);
      near((await s.dimensions.get(end.id)).computed.value, output);
      assert.equal((await s.state()).status.degreesOfFreedom, 0);
    }
  }
});

test("oscillating conditions and impossible branch equations fail atomically", async t => {
  const { scene } = await startCore(t, "conditional-oscillation");
  const s = await scene.sketches.create(scene.construction.builtin.planes.xy);
  const point = (await s.primitives.add("point", { position: [8, 0] })).points[0]!;
  const points = [s.origin, point];
  await s.constraints.add("horizontal", { points });
  await s.dimensions.add("horizontalDistance", { points, mode: "driven", name: "measured" });
  const drive = await s.dimensions.add("horizontalDistance", { points, mode: "driving", value: 8 });
  const before = await s.state();
  await assert.rejects(s.dimensions.update(drive.id, { value: "if(measured < 10 mm, 12 mm, 8 mm)" }), /oscillat/i);
  assert.deepEqual(await s.state(), before);
  await assert.rejects(s.dimensions.update(drive.id, {
    value: "if(measured < 10 mm, measured + 1 mm, measured - 1 mm)",
  }), /conflict|solv|constraint/i);
  assert.deepEqual(await s.state(), before);
  near((await s.dimensions.update(drive.id, { value: 9 })).computed.value, 9);
});
