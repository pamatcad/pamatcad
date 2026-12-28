import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import type { CamOperation, CamSetup, CamTool } from "@pamatcad/sdk";
import { startCore } from "../../support/core.js";
import { block, near } from "../../support/extrude.js";

async function job(t: TestContext) {
  const { core, scene } = await startCore(t, "CAM");
  const { ref, feature, profile } = await block(core, scene, 0, 10);
  const face = await feature.faces.endCap1({ profile }).only();
  const tool: CamTool = {
    id: "A",
    revision: "1",
    name: "End mill",
    diameter: 2,
    inches: false,
    flutes: 2,
    cuttingLength: 12,
    stickout: 18,
    shank: 3,
    centreCutting: true,
    presets: [
      { id: "p", name: "Test", rpm: 10000, surface: false, feed: 800, perTooth: false, plunge: 100, ramp: 250 },
    ],
  };
  const setup: CamSetup = {
    id: "s",
    name: "Setup",
    models: [ref.id],
    fixtures: [],
    side: 2,
    top: 0,
    bottom: 0,
    x: [1, 0, 0],
    z: [0, 0, 1],
    anchor: [0, 0, 1],
    workOffset: 54,
    machine: {
      id: "m",
      name: "XYZ",
      travel: [400, 400, 80],
      velocity: [3000, 3000, 1000],
      acceleration: [200, 200, 100],
      capacity: 1,
      variable: true,
      manual: false,
      minRpm: 100,
      maxRpm: 20000,
      delay: 0,
      post: "grbl",
      split: true,
    },
    tools: [tool, { ...tool, id: "B", diameter: 1 }],
  };
  await scene.cam.setup({ setup });
  const op: CamOperation = {
    id: "one",
    name: "Pocket",
    tool,
    preset: "p",
    overrides: { feed: 650 },
    geometry: [{ kind: "face", face }],
    side: "right",
    climb: true,
    reverse: false,
    remaining: false,
    radial: 0,
    axial: 0,
    top: { reference: "stockTop", offset: "0" },
    bottom: { reference: "geometry", offset: "-3" },
    clearance: { reference: "stockTop", offset: "5" },
    retract: { reference: "stockTop", offset: "3" },
    feedHeight: { reference: "stockTop", offset: "1" },
    stepdown: "2",
    stepover: "0.6 * tool.diameter",
    entry: "plunge",
    rampAngle: 5,
    leadIn: 0,
    leadOut: 0,
    tabs: [],
  };
  const query = { setup: setup.id, steps: [] as string[] };
  return { core, scene, cam: scene.cam, op, setup, query, profile };
}

test("CAM face pocket, saved snapshot, undo and repeatable paths", async (t) => {
  const { core, scene, cam, op, setup, query } = await job(t);
  await cam.pocket({ setup: "s", operation: op });
  const program = await cam.generate(query);
  const path = program.paths[0]!;
  assert.equal(path.preset.feed, 650);
  assert.deepEqual(program.frame.origin, [-2, -2, 10]);
  const cuts = path.moves.filter((m) => m.purpose === "cut");
  assert.deepEqual([...new Set(cuts.map((m) => m.to[2]))], [-2, -3]);
  near(Math.min(...cuts.map((m) => m.to[0])), 3);
  near(Math.max(...cuts.map((m) => m.to[0])), 11);
  await scene.history.undo();
  assert.equal((await cam.state()).groups[0]!.steps.length, 0);
  await scene.history.redo();
  setup.tools[0]!.presets[0]!.feed = 900;
  await cam.setup({ setup });
  assert.deepEqual(await cam.generate(query), program);
  const opened = await core.scene.open((await scene.save()).file.base64);
  assert.deepEqual((await opened.scene.cam.generate(query)).paths[0]!.moves, path.moves);
  await cam.pocket({ setup: "s", operation: { ...op, stepover: "0" } });
  await assert.rejects(cam.generate(query), /Stepover/);
});

test("CAM contour tabs, machining order, split files and bounded posts", async (t) => {
  const { cam, op, setup, query, profile } = await job(t);
  for (const [id, index] of [
    ["one", 0],
    ["two", 1],
    ["three", 0],
  ] as const) {
    await cam.contour({
      setup: "s",
      operation: {
        ...op,
        id,
        tool: setup.tools[index]!,
        geometry: [{ kind: "region", region: profile }],
        bottom: { reference: "stockTop", offset: "-3" },
        tabs: [{ position: 0.3, width: 2, height: 0.5 }],
      },
    });
  }
  query.steps = ["three", "two", "one"];
  const program = await cam.generate(query);
  assert.deepEqual(
    program.paths.map((p) => p.id),
    ["one", "two", "three"],
  );
  assert.ok(program.paths[0]!.moves.some((m) => m.purpose === "cut" && m.to[2] === -2.5));
  const files = await cam.generateGcode(query);
  assert.equal(files.length, 3);
  assert.match(files[0]!.content, /G21.*G90/);
  assert.match(files[0]!.content, /M3 S10000/);
  assert.match(files[0]!.content, /M5\nM30/);
  assert.equal((await cam.generateGcode({ ...query, split: false })).length, 1);
  assert.deepEqual(
    await cam.generateGcode({ ...query, source: 'function post(p){return [{name:"test.nc",content:p.units}]}' }),
    [{ name: "test.nc", content: "mm" }],
  );
  await assert.rejects(cam.generateGcode({ ...query, source: "function post(){return []}" }));
  await assert.rejects(cam.generateGcode({ ...query, source: "function post(){while(true){}}" }));
});

test("CAM setup isolation, remaining stock, solid stock, entry and fixtures", async (t) => {
  const { core, scene, cam, op, setup, query } = await job(t);
  const a = { ...op, entry: "ramp" as const };
  await cam.pocket({ setup: "s", operation: a });
  const first = await cam.generate(query);
  assert.ok(first.paths[0]!.moves.some((m) => m.purpose === "ramp"));
  await cam.pocket({ setup: "s", operation: { ...op, id: "rest", remaining: true } });
  await assert.rejects(cam.generate({ ...query, steps: ["rest"] }), /earlier steps/);
  const rest = await cam.generate(query);
  assert.ok(rest.paths[1]!.moves.length < rest.paths[0]!.moves.length);
  const second = { ...setup, id: "second", x: [-1, 0, 0] as [number, number, number], stock: setup.models[0] };
  await cam.setup({ setup: second });
  await cam.pocket({ setup: "second", operation: { ...op, remaining: true, entry: "helix", stepover: "1 mm" } });
  const helix = await cam.generate({ setup: "second", steps: [] });
  assert.ok(helix.paths[0]!.moves.some((m) => m.purpose === "ramp"));
  assert.deepEqual(helix.frame.origin, [10, 10, 10]);
  assert.deepEqual(await cam.generate(query), rest);
  const sketch = await scene.sketches.create(scene.construction.builtin.planes.xy);
  await sketch.primitives.add("rectangle", { from: [12, 0], to: [18, 10] });
  await sketch.complete();
  const fixture = (await core.solid.extrude(await sketch.regions.only(), { length1: 12 })).newSolids[0]!;
  await cam.setup({ setup: { ...setup, fixtures: [{ body: fixture.id, radial: 3, axial: 1 }] } });
  await assert.rejects(cam.generate(query), /fixture clearance/);
});

test("CAM fixed manual spindle, inch cutter, open chain and reversed offset", async (t) => {
  const { scene, cam, op, setup, query } = await job(t);
  const s = await scene.sketches.create(scene.construction.builtin.planes.xy);
  const line = await s.primitives.add("line", { from: [0, 1], to: [9, 1] });
  await s.complete();
  const tool = { ...op.tool, inches: true, diameter: 0.125 };
  await cam.setup({
    setup: { ...setup, machine: { ...setup.machine, manual: true, variable: false, maxRpm: 12500 } },
  });
  const operation: CamOperation = {
    ...op,
    tool,
    geometry: [{ kind: "curve", curve: line.curves[0]! }],
    bottom: { reference: "stockTop", offset: "-1" },
  };
  await cam.contour({ setup: "s", operation });
  const right = (await cam.generate(query)).paths[0]!;
  near(right.diameter, 3.175);
  assert.equal(right.spindle.rpm, 12500);
  assert.doesNotMatch((await cam.generateGcode(query))[0]!.content, /M[35]\b/);
  await cam.contour({ setup: "s", operation: { ...operation, side: "left" } });
  const left = (await cam.generate(query)).paths[0]!;
  near(left.moves[0]!.to[1] - right.moves[0]!.to[1], 3.175);
});

test(
  "CAM CLI reads a real saved document and replays the SDK request",
  { skip: process.env.PAMATCAD_TEST_RUNTIME === "wasm" },
  async (t) => {
    const { scene, cam, op, query } = await job(t);
    await cam.pocket({ setup: "s", operation: op });
    const { mkdtemp, writeFile, rm } = await import("node:fs/promises");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const { execFileSync } = await import("node:child_process");
    const dir = await mkdtemp(join(tmpdir(), "cam-replay-"));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const archive = join(dir, "test.pamatcad");
    await writeFile(archive, Buffer.from((await scene.save()).file.base64, "base64"));
    const value = execFileSync("target/debug/pamatcad", ["cam", archive], {
      input: JSON.stringify({ method: "cam.generateGcode", params: query }),
      encoding: "utf8",
    });
    assert.deepEqual(JSON.parse(value).value, await cam.generateGcode(query));
  },
);

test("CAM islands, sequence edits and rest machining with a smaller tool", async (t) => {
  const { scene, cam, op, setup, query } = await job(t);
  const sketch = await scene.sketches.create(scene.construction.builtin.planes.xy);
  await sketch.primitives.add("rectangle", { from: [0, 0], to: [10, 10] });
  await sketch.primitives.add("rectangle", { from: [4, 4], to: [6, 6] });
  await sketch.complete();
  const region = (await scene.sketches.getProxy(sketch.id)).regions!.find((r) => r.holes.length === 1)!.region;
  const pocket: CamOperation = {
    ...op,
    bottom: { reference: "stockTop", offset: "-1" },
    geometry: [{ kind: "region", region }],
  };
  await cam.pocket({ setup: "s", operation: pocket });
  await cam.pocket({
    setup: "s",
    operation: { ...pocket, tool: setup.tools[1]!, remaining: true, id: "cleanup" },
  });
  const paths = (await cam.generate(query)).paths;
  assert.ok(paths[1]!.moves.length > 0);
  for (const path of paths)
    for (const move of path.moves.filter((m) => m.purpose === "cut")) {
      const [x, y] = move.to;
      assert.ok(Math.hypot(Math.max(0, 6 - x, x - 8), Math.max(0, 6 - y, y - 8)) >= path.diameter / 2 - 0.01);
    }
  await cam.edit({ setup: "s", action: "move", step: "cleanup", value: "0" });
  assert.equal((await cam.state()).groups[0]!.steps[0]!.operation.id, "cleanup");
  await cam.edit({ setup: "s", action: "suppress", step: "cleanup", value: "true" });
  assert.equal((await cam.generate(query)).paths.length, 1);
});

test("CAM setup and cutter formulas survive reopening, renaming and replacing a parameter", async t => {
  const {core, scene, setup, op, query} = await job(t);
  const size = await scene.parameters.add({name:"allowance", unit:"mm", formula:2});
  const cutter = {...op.tool, diameter:"allowance", inches:true, shank:"allowance + 1 mm"};
  await scene.cam.setup({setup:{...setup, side:"allowance", tools:[cutter]}});
  await scene.cam.pocket({setup:setup.id, operation:{...op, tool:cutter, stepdown:"allowance",
    stepover:"0.6 * tool.diameter", rampAngle:"10 deg / 2"}});
  const initial = await scene.cam.generate(query);
  near(initial.paths[0]!.diameter, 2);
  const {scene: opened} = await core.scene.open((await scene.save()).file.base64);
  await opened.parameters.update(size.id,{name:"stock_margin", formula:1});
  const program = await opened.cam.generate(query);
  near(program.paths[0]!.diameter, 1);
  assert.deepEqual(program.frame.origin, [-1,-1,10]);
  const operation = (await opened.cam.state()).groups[0]!.steps[0]!.operation;
  assert.ok(typeof operation.stepdown === "object" && typeof operation.stepover === "object");
  assert.equal(operation.stepdown.expression, "stock_margin");
  assert.equal(operation.stepover.expression, "0.6 * tool.diameter");
  near(operation.stepover.computed.value, 0.6);
  await assert.rejects(opened.parameters.remove(size.id), /used/);
  await opened.parameters.remove(size.id, {replaceUsed:true});
  assert.deepEqual((await opened.cam.generate(query)).paths[0]!.moves, program.paths[0]!.moves);
});
