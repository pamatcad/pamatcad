import assert from "node:assert/strict";
import { test } from "node:test";
import { startCore } from "../../support/core.js";
import { near, rectangle, volume } from "../../support/extrude.js";
import type { ExtrudeParameters } from "@pamatcad/sdk";

test("extrude a 10 × 10 mm square by the formula 20/ 2", async t => {
  const { core, scene } = await startCore(t, "formula-extrude");
  const { profile } = await rectangle(scene);
  const options = { length1: "20/ 2" };
  const before = await scene.timeline.list();
  const preview = await core.solid.extrude(profile, options, { preview: true });
  near(preview.newSolidProperties[0]!.volume.value, 1000);
  assert.deepEqual(await scene.timeline.list(), before);

  const feature = await core.solid.extrude(profile, options);
  assert.deepEqual(feature.operation.parameters.length1, {
    expression: "20/ 2", dimension: "length", implicitUnit: "mm",
    computed: { value: 10, unit: "mm" },
  });
  assert.deepEqual(preview.operation.parameters, feature.operation.parameters);
  assert.equal(feature.newSolids.length, 1);
  const body = await scene.bodies.get(feature.newSolids[0]!.id);
  near(await volume(body), 1000);
  const cap = await feature.faces.endCap1({ profile }).only();
  near((await body.faces.properties(cap)).centroid[2], 10);
});

test("oversized extrusion inputs fail before preview or commit and recover after correction", async t => {
  const { core, scene } = await startCore(t, "extrude-magnitude-limits");
  const { profile } = await rectangle(scene);
  const timeline = await scene.timeline.list(), bodies = await scene.bodies.revisions();
  const invalid: ExtrudeParameters[] = [
    { length1: 5e23 }, { length1: "5e23 mm" },
    { length1: 2, start: { type: "offset", offset: -5e23 } },
    { length1: 2, taperAngle1: 5e23 },
  ];
  for (const input of invalid) for (const preview of [true, false]) {
    await assert.rejects(core.solid.extrude(profile, input, { preview }), /too large.*Maximum magnitude: 100000000/);
    assert.deepEqual(await scene.timeline.list(), timeline);
    assert.deepEqual(await scene.bodies.revisions(), bodies);
  }
  const preview = await core.solid.extrude(profile, { length1: "1e30 / 1e30 * 2 mm" }, { preview: true });
  near(preview.newSolidProperties[0]!.volume.value, 200);
  const feature = await core.solid.extrude(profile, { length1: "1e30 / 1e30 * 2 mm" });
  const body = await scene.bodies.get(feature.newSolids[0]!.id);
  near(await volume(body), 200);
  await scene.timeline.replay({ branch: "main", after: null });
  near(await volume(body), 200);
});

test("width1 + 3 + 3 + 5 - 1 - 1 drives extrusion preview, parameter updates and repeatable shapes", async t => {
  const { core, scene } = await startCore(t, "inferred-formula-extrude");
  const width = await scene.parameters.add({ name: "width1", unit: "mm", formula: "10" });
  const expression = "width1 + 3 + 3 + 5 - 1 - 1";
  near((await scene.evaluateFormula(expression, { expectedDimension: "length" })).computed.value, 19);
  const { profile } = await rectangle(scene);
  const before = await scene.timeline.list();
  const preview = await core.solid.extrude(profile, { length1: expression }, { preview: true });
  near(preview.newSolidProperties[0]!.volume.value, 1900);
  assert.deepEqual(await scene.timeline.list(), before);
  const feature = await core.solid.extrude(profile, { length1: expression });
  assert.deepEqual(feature.operation.parameters, preview.operation.parameters);
  const body = await scene.bodies.get(feature.newSolids[0]!.id);
  const cap = await feature.faces.endCap1({ profile }).only();
  near(await volume(body), 1900);
  near((await body.faces.properties(cap)).centroid[2], 19);
  await scene.parameters.update(width.id, { formula: "12" });
  near(await volume(body), 2100);
  near((await body.faces.properties(cap)).centroid[2], 21);
  const properties = await body.properties();
  await scene.timeline.replay({ branch: "main", after: null });
  assert.deepEqual(await body.properties(), properties);
  assert.deepEqual((await scene.timeline.recompute({ scope: "active" }))[0]!.evaluated, []);
  assert.deepEqual(await body.properties(), properties);
  const parameters = await scene.parameters.list();
  await assert.rejects(scene.parameters.update(width.id, { formula: "1 mm + 2 + 3 cm" }), /ambiguous units/);
  assert.deepEqual(await scene.parameters.list(), parameters);
  assert.deepEqual(await body.properties(), properties);
});

test("conditional extrusion switches branches after save, reopen and replay", async t => {
  const { core, scene } = await startCore(t, "conditional-extrude");
  const count = await scene.parameters.add({ name: "count", unit: "scalar", formula: "0" });
  const depth = await scene.parameters.add({ name: "depth", unit: "mm", formula: "10" });
  const { profile } = await rectangle(scene);
  const options = { length1: "if(count == 0, 3 mm, depth / count)" };
  const preview = await core.solid.extrude(profile, options, { preview: true });
  near(preview.newSolidProperties[0]!.volume.value, 300);
  const feature = await core.solid.extrude(profile, options);
  assert.deepEqual(feature.operation.parameters, preview.operation.parameters);
  const id = feature.newSolids[0]!.id;
  near(await volume(await scene.bodies.get(id)), 300);
  await scene.parameters.update(depth.id, { name: "width", formula: "12" });
  const file = (await scene.save()).file.base64;
  const { scene: reopened } = await core.scene.open(file);
  const body = await reopened.bodies.get(id);
  for (const [formula, expected] of [["2", 600], ["0", 300]] as const) {
    await reopened.parameters.update(count.id, { formula });
    near(await volume(body), expected);
    await reopened.timeline.replay({ branch: "main", after: null });
    near(await volume(body), expected);
    assert.deepEqual((await reopened.timeline.recompute({ scope: "active" }))[0]!.evaluated, []);
  }
  await reopened.close();
});
