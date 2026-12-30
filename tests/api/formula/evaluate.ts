import assert from "node:assert/strict";
import { test } from "node:test";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { CoreError } from "@pamatcad/sdk";
import { startCore } from "../../support/core.js";
import { near } from "../../support/extrude.js";

test("explicit sketch context shares local formula syntax and rejects ambiguous or invalid contexts", async t => {
  const { core, scene } = await startCore(t, "formula-sketch-context");
  const sketch = await scene.sketches.create(scene.construction.builtin.planes.xy, { name: "profile" });
  const line = await sketch.primitives.add("line", { from: [0, 0], to: [10, 0] });
  const dimension = await sketch.dimensions.add("length", { line: line.curves[0], name: "width", mode: "driving", value: 10 });
  const options = { expectedDimension: "length", sketch } as const;
  for (const source of ["width", dimension.id, "dimension[width]", "sketches[profile]dimension[width]", `sketches[${sketch.id}]dimension[${dimension.id}]`]) {
    near((await scene.evaluateFormula(source + " / 2", options)).computed.value, 5);
  }
  await scene.parameters.add({ name: "width", formula: "20 mm", unit: "mm" });
  await assert.rejects(scene.evaluateFormula("width", options), /Ambiguous name/);
  near((await scene.evaluateFormula("dimension[width]", options)).computed.value, 10);
  near((await scene.evaluateFormula("parameters[width]", options)).computed.value, 20);
  const foreign = await core.scene.create("other-scene");
  for (const context of [{ sceneId: foreign.id, id: sketch.id }, { sceneId: scene.id, id: "missing" }]) {
    await assert.rejects(scene.evaluateFormula("1", { ...options, sketch: context }), /sketch does not exist/);
  }
});

test("evaluate an angle formula in scene units without creating a feature", async t => {
  const { core, scene } = await startCore(t, "evaluate-formula");
  assert.deepEqual(scene.units, { length: "mm", angle: "deg", weight: "g" });
  const angle = { expectedDimension: "angle" } as const;
  const result = await scene.evaluateFormula("90 / 2", angle);
  assert.deepEqual(result, {
    expression: "90 / 2", dimension: "angle", implicitUnit: "deg",
    computed: { value: 45, unit: "deg" },
  });

  const radians = await core.scene.create("radians", { length: "in", angle: "rad" });
  const rebound = await radians.evaluateFormula(result, angle);
  assert.equal(rebound.implicitUnit, "deg");
  assert.equal(rebound.computed.unit, "rad");
  near(rebound.computed.value, Math.PI / 4);

  const invalid = (e: unknown) => e instanceof CoreError && e.details?.code === "INVALID_PARAMETER";
  await assert.rejects(scene.evaluateFormula("2 mm", angle), invalid);
  await assert.rejects(scene.evaluateFormula("1 / 0", angle), invalid);
  assert.deepEqual(await scene.timeline.list(), []);
  assert.deepEqual(await radians.timeline.list(), []);
});

test("document units convert feet and preserve weight through archive reopen", async t => {
  const {core, scene: metric} = await startCore(t, "Metric defaults");
  const length = {expectedDimension: "length"} as const;
  near((await metric.evaluateFormula("2 ft", length)).computed.value, 609.6);
  near((await metric.evaluateFormula("1 ft + 2", length)).computed.value, 914.4);
  near((await metric.evaluateFormula("1 ft + 12 in", length)).computed.value, 609.6);
  const imperial = await core.scene.create("Custom defaults", {length: "ft", angle: "rad", weight: "lb"});
  const implicit = await imperial.evaluateFormula("1 / 2", length);
  assert.equal(implicit.implicitUnit, "ft");
  assert.equal(implicit.computed.unit, "ft");
  near(implicit.computed.value, 0.5);

  const archive = (await imperial.save()).file.base64;
  const {scene: reopened} = await core.scene.open(archive);
  assert.deepEqual(reopened.units, imperial.units);
  await reopened.close();

  const files = unzipSync(Buffer.from(archive, "base64"));
  const document = JSON.parse(strFromU8(files["document.json"]!));
  delete document.scene.units.weight;
  files["document.json"] = strToU8(JSON.stringify(document));
  delete files["scene.json"];
  const {scene: older} = await core.scene.open(Buffer.from(zipSync(files)).toString("base64"));
  assert.deepEqual(older.units, {length: "ft", angle: "rad", weight: "g"});
  await older.close();
  await imperial.close();
});

test("additive inference preserves the five requested multiplication and division examples", async t => {
  const { scene } = await startCore(t, "additive-examples");
  const length = { expectedDimension: "length" } as const;
  for (const [expression, expected] of [
    ["1 mm + 3mm * 6", 19],
    ["1mm + 3* 6", 19],
    ["1mm + 360deg/120deg", 4],
  ] as const) {
    await t.test(`${expression} = ${expected} mm`, async () => {
      const result = await scene.evaluateFormula(expression, length);
      near(result.computed.value, expected);
      assert.equal(result.expression, expression);
      assert.equal(result.implicitUnit, undefined);
    });
  }
  for (const expression of ["1mm + 3mm * 3 deg", "1mm + 360deg / 3"]) {
    await t.test(`${expression} = error`, async () => {
      await assert.rejects(scene.evaluateFormula(expression, length), /incompatible units/);
    });
  }
  assert.deepEqual(await scene.timeline.list(), []);
});

test("unitless addends inherit exact units across the complete additive group", async t => {
  const { core, scene } = await startCore(t, "additive-units");
  const length = { expectedDimension: "length" } as const;
  for (const [expression, expected] of [
    ["1 cm + 2 + 3", 60], ["2 + 1 cm + 3", 60], ["2 + 3 + 1 cm", 60],
    ["2 - 1 cm + 3", 40], ["-1 cm - 2 + 3", 0], ["-2 - 1 cm", -30],
    ["1 in + 2", 76.2], ["1 m - 0.5", 500], ["1 cm + 2 * 3", 70],
    ["(1 cm + 2) * 3", 90], ["1 mm + (2 + 3 cm)", 51],
    ["1 mm + 3 cm", 31], ["1 cm + 2 mm / 1 mm", 30],
    ["(1 cm + 5 mm) / 5 mm + 1 mm", 4], ["1 cm * 2 cm / 1 cm + 3", 50],
    ["1 mm + 360 deg / (2 rad)", 1 + Math.PI],
  ] as const) {
    near((await scene.evaluateFormula(expression, length)).computed.value, expected);
  }
  near((await scene.evaluateFormula("1 rad + 2", { expectedDimension: "angle" })).computed.value, 3 * 180 / Math.PI);
  const inches = await core.scene.create("destination-inches", { length: "in", angle: "rad" });
  const explicit = await scene.evaluateFormula("1 cm + 2", length);
  near((await inches.evaluateFormula(explicit, length)).computed.value, 30 / 25.4);
  const scalar = await scene.evaluateFormula("3 * 6", length);
  assert.equal(scalar.implicitUnit, "mm");
  near((await inches.evaluateFormula(scalar, length)).computed.value, 18 / 25.4);
  near((await inches.evaluateFormula("3 * 6", length)).computed.value, 18);
  near((await scene.evaluateFormula("360 deg / 120 deg", { expectedDimension: "scalar" })).computed.value, 3);
});

test("ambiguous exact-unit inference and invalid arithmetic fail without changing the scene", async t => {
  const { scene } = await startCore(t, "additive-errors");
  const length = { expectedDimension: "length" } as const;
  for (const expression of [
    "1 mm + 2 + 3 cm", "1 mm + 3 cm + 2", "2 + 1 mm + 3 cm",
    "2 + 3 cm + 1 mm", "3 cm + 1 mm + 2", "3 cm + 2 + 1 mm",
    "1 mm - 2 - 3 cm", "(1 mm + 3 cm) + 2",
  ]) {
    await assert.rejects(scene.evaluateFormula(expression, length), /ambiguous units/);
  }
  for (const expression of ["1 mm + 3 deg", "1 mm + 3 cm * 2 cm", "1 / 0", "1 mm + 2 / 0", "1e308 * 1e308"]) {
    await assert.rejects(scene.evaluateFormula(expression, length), e => e instanceof CoreError && e.details?.code === "INVALID_PARAMETER");
  }
  assert.deepEqual(await scene.timeline.list(), []);
});

test("modeling magnitudes are limited after unit conversion and final arithmetic", async t => {
  const { core, scene } = await startCore(t, "formula-magnitude-limits");
  for (const dimension of ["length", "angle"] as const) {
    const options = { expectedDimension: dimension };
    const units = dimension === "length" ? [["mm", 1], ["cm", 10], ["m", 1000], ["in", 25.4]] as const
      : [["deg", 1], ["rad", 180 / Math.PI]] as const;
    for (const [unit, factor] of units) for (const sign of [-1, 1]) {
      const expression = `${sign * 1e8 / factor} ${unit}`;
      near((await scene.evaluateFormula(expression, options)).computed.value, sign * 1e8, 1e-7);
      await assert.rejects(scene.evaluateFormula(`${sign * (1e8 + 1) / factor} ${unit}`, options), /too large.*Maximum magnitude: 100000000 (mm|deg)/);
    }
    for (const sign of [-1, 1]) {
      near((await scene.evaluateFormula(sign * 1e8, options)).computed.value, sign * 1e8);
      await assert.rejects(scene.evaluateFormula(sign * (1e8 + 1), options), /too large/);
    }
  }
  const metres = await core.scene.create("metres", { length: "m", angle: "rad" });
  const length = { expectedDimension: "length" } as const;
  near((await metres.evaluateFormula("100000", length)).computed.value, 100000);
  await assert.rejects(metres.evaluateFormula("100001", length), /too large.*mm/);
  const stored = await scene.evaluateFormula("100000000", length);
  near((await metres.evaluateFormula(stored, length)).computed.value, 100000);
  for (const expression of ["1e30 / 1e30 * 10 mm", "(1e23 mm - 1e23 mm) + 10 mm"]) {
    near((await scene.evaluateFormula(expression, length)).computed.value, 10);
  }
  near((await scene.evaluateFormula("7200 deg", { expectedDimension: "angle" })).computed.value, 7200);
  assert.equal((await scene.evaluateFormula("5e23", { expectedDimension: "scalar" })).computed.value, 5e23);
  assert.deepEqual(await scene.timeline.list(), []);
});

test("conditional formulas compare quantities and short-circuit logical expressions", async t => {
  const { scene } = await startCore(t, "conditional-formulas");
  const length = { expectedDimension: "length" } as const;
  for (const [source, expected] of [
    ["if(1 cm == 10 mm, 3, 5)", 3],
    ["if(1 != 1.000000000001, 3, 5)", 3],
    ["if(2 cm <= 2, 3, 5 cm)", 30],
    ["if(2 cm < 2, 1 cm, 5)", 50],
    ["if((1 + 2) * 2 >= 6 and not 3 > 4, 2 mm, 4 mm) + 1", 3],
    ["if(1 == 1 or 1 == 2 and 2 == 3, 3, 5)", 3],
    ["if((1 == 1 or 1 == 2) and 2 == 3, 3, 5)", 5],
    ["if(not (2 == 2 or 3 == 2), 3, 5)", 5],
    ["if(not -2 > 1, 3, 5)", 3],
    ["2 * if(2 > 3, 1 / 0, if(0 == 0, 3 mm, 1 mm / 0))", 6],
    ["if(0 != 0 and 1 / 0 > 0, 1, 2)", 2],
    ["if(0 == 0 or 1 / 0 > 0, 1, 2)", 1],
    ["if(if(1 < 2, 3, 4) == 3, 2, 4) cm", 20],
    ["if(1 == 0, 2, ".repeat(64) + "7" + ")".repeat(64), 7],
  ] as const) {
    const result = await scene.evaluateFormula(source, length);
    assert.equal(result.expression, source);
    near(result.computed.value, expected);
  }
  near((await scene.evaluateFormula("if(1 rad > 45 deg, 90 deg, 0)", { expectedDimension: "angle" })).computed.value, 90);
  for (const source of [
    "if(1, 2, 3)", "if(1 == 1, 2)", "if(1 == 1, 2, 3, 4)", "if(1 < 2 < 3, 2, 3)",
    "if(1 == 1 and 2, 2, 3)", "if(1 == 1, 2, missing)", "if(1 == 1, 2 mm, 3 deg)",
    "if(1 mm < 2 deg, 2, 3)", "if(1 mm + 1 cm < 2, 2, 3)", "if(1 == 1, 1 / 0, 2)",
    "if(1 != 1 or 1 / 0 == 1, 2, 3)", "if(1 == 1, 2 < 3, 3)", "1 == 1",
    "if(1 == 1 and2 == 2, 2, 3)", "if(1 == 1, 2, ".repeat(65) + "0" + ")".repeat(65),
  ]) {
    await assert.rejects(scene.evaluateFormula(source, length),
      e => e instanceof CoreError && e.details?.code === "INVALID_PARAMETER", source);
  }
});

test("conditional references survive keyword collisions, rename and removal in both branches", async t => {
  const { scene } = await startCore(t, "conditional-references");
  const params = scene.parameters;
  const count = await params.add({ name: "if", unit: "scalar", formula: "0" });
  const a = await params.add({ name: "and", unit: "mm", formula: "4" });
  const b = await params.add({ name: "not", unit: "mm", formula: "8" });
  const result = await params.add({ name: "output", unit: "mm",
    formula: "if(and < not and not if != 0, and, not / if)" });
  near(result.computed.value, 4);
  await assert.rejects(params.update(result.id, { formula: "if(if == 0, and, output)" }), /cycl/i);
  await params.update(count.id, { name: "count" });
  await params.update(a.id, { name: "first" });
  await params.update(b.id, { name: "second" });
  await params.remove(b.id, { replaceUsed: true });
  await params.update(count.id, { formula: "4" });
  const updated = (await  
  params.list()).parameters.find(p => p.id === result.id)!;
  assert.ok(typeof updated.formula === "object");
  assert.equal(updated.formula.expression, "if(first < (8 mm) and not count != 0, first, (8 mm) / count)");
  near(updated.computed.value, 2);
});

test("conditional sketch equations switch active derivatives and skip invalid arithmetic", async t => {
  const { scene } = await startCore(t, "conditional-sketch");
  const sketch = await scene.sketches.create(scene.construction.builtin.planes.xy);
  const rect = await sketch.primitives.add("rectangle", { from: [0, 0], to: [40, 20] });
  await sketch.constraints.add("coincident", { points: [rect.points[0]!, sketch.origin] });
  const width = await sketch.dimensions.add("length", { line: rect.lines[0]!, name: "width", value: 40, mode: "driving" });
  const height = await sketch.dimensions.add("length", { line: rect.lines[1]!, mode: "driving",
    value: "if(width > 0 or 1 / 0 > 1, if(width <= 50, width / 2, width / 3), 1 mm / 0)" });
  for (const value of [60, 30, 90, 40]) {
    await sketch.dimensions.update(width.id, { value });
    for (let i = 0; i < 2; i++) {
      await sketch.recompute();
      near((await sketch.dimensions.get(height.id)).computed.value, value <= 50 ? value / 2 : value / 3);
    }
  }
});
