import assert from "node:assert/strict";
import { test } from "node:test";
import { startCore } from "../../support/core.js";
import { near } from "../../support/extrude.js";
import { mkdtemp, readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Core, WebSocketTransport, type Transport, type Method, type Parameters } from "@pamatcad/sdk";
test("sketch regions include nested holes and preserve exact circular boundaries", async (t) => {
  const { core, scene } = await startCore(t, "sketch-holes");
  const sketch = await scene.sketches.create(scene.construction.builtin.planes.xy);
  await sketch.primitives.add("rectangle", { from: [0, 0], to: [20, 20] });
  await sketch.primitives.add("circle", { center: [10, 10], diameter: 10 });
  await sketch.complete();
  const proxy = await sketch.getProxy();
  assert.equal(proxy.regions.length, 2);
  const annulus = proxy.regions.find(r => r.holes.length === 1)!;
  assert.ok(annulus);
  const feature = await core.solid.extrude(annulus.region, { length1: 10 });
  const body = await scene.bodies.get(feature.newSolids[0]!.id);
  near((await body.properties()).volume.value, (400 - Math.PI * 25) * 10);
});
test("a constrained slot extrudes exact semicircles and excludes its construction axis", async (t) => {
  const { core, scene } = await startCore(t, "slot-profile");
  const sketch = await scene.sketches.create(scene.construction.builtin.planes.xz);
  await sketch.primitives.add("slot", { from: [0, 0], to: [20, 0], radius: 5 });
  await sketch.complete();
  const profile = await sketch.regions.only();
  const feature = await core.solid.extrude(profile, { length1: 10 });
  const body = await scene.bodies.get(feature.newSolids[0]!.id);
  near((await body.properties()).volume.value, (200 + Math.PI * 25) * 10);
  assert.equal((await feature.faces.sideFaces1({ profile }).all()).length, 4);
});
test("an ellipse creates an exact extrudable region", async (t) => {
  const { core, scene } = await startCore(t, "ellipse-profile");
  const sketch = await scene.sketches.create(scene.construction.builtin.planes.yz);
  await sketch.primitives.add("ellipse", { center: [0, 0], major: 10, minor: 5, angle: 30 });
  await sketch.complete();
  const feature = await core.solid.extrude(await sketch.regions.only(), { length1: 10 });
  const body = await scene.bodies.get(feature.newSolids[0]!.id);
  near((await body.properties()).volume.value, Math.PI * 500);
});
test("intersecting rectangles produce three bounded regions without altering their source lines", async (t) => {
  const { scene } = await startCore(t, "intersecting-profiles");
  const sketch = await scene.sketches.create(scene.construction.builtin.planes.xy);
  await sketch.primitives.add("rectangle", { from: [0, 0], to: [10, 10] });
  await sketch.primitives.add("rectangle", { from: [5, 5], to: [15, 15] });
  await sketch.complete();
  assert.equal((await sketch.regions.all()).length, 3);
  assert.equal((await sketch.state()).entities.filter(e => e.geometry.type === "line").length, 8);
});

for (const fit of [false, true]) test(`self-intersecting ${fit ? "fit" : "control"} splines retain both bow-tie regions`, async t => {
  const { core, scene } = await startCore(t, "spline-bow-tie");
  const sketch = await scene.sketches.create(scene.construction.builtin.planes.xy);
  const spline = await sketch.primitives.add("spline", {
    points: [[0, 0], [20, 20], [0, 20], [20, 0]], degree: fit ? 3 : 1, fit, closed: true,
  });
  const entities = (await sketch.state()).entities;
  const proxy = await sketch.getProxy();
  assert.equal(proxy.regions.length, 2);
  assert.equal(new Set(proxy.regions.map(r => r.region.id)).size, 2);
  assert.deepEqual((await sketch.state()).entities, entities);
  for (let i = 0; i < 3; i++) {
    await sketch.recompute();
    assert.deepEqual(await sketch.getProxy(), proxy);
  }
  await sketch.construction([spline.curves[0]!], true);
  assert.equal((await sketch.getProxy()).regions.length, 0);
  await sketch.construction([spline.curves[0]!], false);
  assert.deepEqual(await sketch.getProxy(), proxy);
  await sketch.complete();
  await sketch.edit();
  assert.deepEqual((await sketch.state()).entities, entities);
  assert.deepEqual(await sketch.getProxy(), proxy);
  await sketch.complete(); await scene.timeline.seek((await scene.timeline.status()).head);
  const volumes: number[] = [];
  for (const { region } of proxy.regions) {
    const feature = await core.solid.extrude(region, { length1: 2 });
    const body = await scene.bodies.get(feature.newSolids[0]!.id);
    volumes.push((await body.properties()).volume.value);
    const sideFaces = await feature.faces.sideFaces1({ profile: region }).all();
    assert.ok(sideFaces.length > 0);
    assert.deepEqual(await feature.faces.sideFaces1({ profile: region, edge: spline.curves[0] }).all(), sideFaces);
  }
  assert.ok(volumes.every(v => v > 0));
  near(volumes[0]!, volumes[1]!);
  if (!fit) volumes.forEach(v => near(v, 200));
  const simple = await scene.sketches.create(scene.construction.builtin.planes.xy);
  const ordinary = await simple.primitives.add("spline", {
    points: [[0, 0], [20, 0], [20, 20], [0, 20]], degree: fit ? 3 : 1, fit, closed: true,
  });
  await simple.complete();
  const [region] = (await simple.getProxy()).regions;
  assert.equal((await simple.regions.all()).length, 1);
  assert.ok(region!.region.id === `region/${ordinary.id}:1` || region!.region.id === `region/${ordinary.id}:-1`);
});

test("an open cubic spline retains its exact self-intersection loop and adjoining closed region", async t => {
  const { core, scene } = await startCore(t, "open-spline-loop");
  const sketch = await scene.sketches.create(scene.construction.builtin.planes.yz);
  const spline = await sketch.primitives.add("spline", { points: [[0, 0], [30, 40], [-10, 40], [20, 0]] });
  // Cubic Bezier: x=90t-210t²+140t³, y=120t-120t².
  // Integrate (x dy-y dx)/2 between the two crossing parameters.
  const a = (7 - Math.sqrt(21)) / 14, b = (7 + Math.sqrt(21)) / 14;
  const integral = (t: number) => 2400*t**3 - 4200*t**4 + 1680*t**5;
  const loopArea = integral(b) - integral(a);
  assert.equal((await sketch.getProxy()).regions.length, 1);
  await sketch.primitives.add("line", { from: [20, 0], to: [0, 0] });
  const proxy = await sketch.getProxy();
  assert.equal(proxy.regions.length, 2);
  await sketch.complete();
  const bodies = [];
  for (const { region } of proxy.regions) {
    const feature = await core.solid.extrude(region, { length1: 3 });
    bodies.push(await scene.bodies.get(feature.newSolids[0]!.id));
    assert.ok((await feature.faces.sideFaces1({ profile: region, edge: spline.curves[0] }).all()).length > 0);
  }
  const volumes = await Promise.all(bodies.map(async b => (await b.properties()).volume.value));
  volumes.sort((a, b) => a - b);
  near(volumes[0]!, loopArea * 3);
  near(volumes[1]!, (120 + loopArea) * 3);
  await sketch.edit();
  await sketch.transform({ entities: (await sketch.state()).entities.filter(e => !e.construction && e.geometry.type !== "point").map(e => e.reference), scale: 2, angle: 25, translation: [5, 7] });
  assert.deepEqual((await sketch.getProxy()).regions.map(r => r.region), proxy.regions.map(r => r.region));
  await sketch.complete(); await scene.timeline.seek((await scene.timeline.status()).head);
  const scaled = await Promise.all(bodies.map(async b => (await b.properties()).volume.value));
  scaled.sort((a, b) => a - b);
  scaled.forEach((v, i) => near(v, volumes[i]! * 4));
});

test("one spline retains three equally oriented lobes with distinct source-fragment references", async t => {
  const { core, scene } = await startCore(t, "spline-three-lobes");
  const sketch = await scene.sketches.create(scene.construction.builtin.planes.xz);
  await sketch.primitives.add("spline", {
    points: [[0, 0], [10, 0], [5, 10], [0, 0], [-5, 10], [-10, 0], [0, 0], [-5, -10], [5, -10]], degree: 1, closed: true,
  });
  const proxy = await sketch.getProxy();
  assert.equal(proxy.regions.length, 3);
  assert.equal(new Set(proxy.regions.map(r => r.region.id)).size, 3);
  await sketch.recompute();
  assert.deepEqual(await sketch.getProxy(), proxy);
  await sketch.complete();
  for (const { region } of proxy.regions) {
    const feature = await core.solid.extrude(region, { length1: 2 });
    near((await (await scene.bodies.get(feature.newSolids[0]!.id)).properties()).volume.value, 100);
  }
});

test("a five-crossing control spline retains all six exact star regions", async t => {
  const { core, scene } = await startCore(t, "spline-star");
  const sketch = await scene.sketches.create(scene.construction.builtin.planes.xy);
  await sketch.primitives.add("spline", {
    points: [0, 2, 4, 1, 3].map(i => [10*Math.cos(i*2*Math.PI/5), 10*Math.sin(i*2*Math.PI/5)]), degree: 1, closed: true,
  });
  const proxy = await sketch.getProxy();
  assert.equal(proxy.regions.length, 6);
  assert.equal(new Set(proxy.regions.map(r => r.region.id)).size, 6);
  await sketch.complete();
  const volumes = [];
  for (const { region } of proxy.regions) {
    const feature = await core.solid.extrude(region, { length1: 1 });
    volumes.push((await (await scene.bodies.get(feature.newSolids[0]!.id)).properties()).volume.value);
  }
  const r = 10 / ((1 + Math.sqrt(5)) / 2)**2;
  const tipArea = r*Math.sin(Math.PI/5)*(10-r*Math.cos(Math.PI/5));
  volumes.sort((a, b) => a - b);
  volumes.slice(0, 5).forEach(v => near(v, tipArea));
  near(volumes[5]!, 5*r*r*Math.sin(2*Math.PI/5)/2);
});

test("self-intersecting spline regions and exact solids replay captured public commands", { skip: process.env.PAMATCAD_TEST_RUNTIME === "wasm" }, async t => {
  const commands: { jsonrpc: "2.0"; id: number; method: Method; params: Parameters<Method> }[] = [];
  const responses: unknown[] = [];
  const { url } = await startCore(t, "spline-regions-replay");
  const transport = await WebSocketTransport.connect(url); t.after(() => transport.close());
  const recording: Transport = { async request(method, params) {
    commands.push(JSON.parse(JSON.stringify({ jsonrpc: "2.0", id: commands.length + 1, method, params })));
    const response = await transport.request(method, params); responses.push(response); return response;
  }, close() { transport.close(); } };
  const core = new Core(recording), scene = await core.scene.create("Spline regions");
  const sketch = await scene.sketches.create(scene.construction.builtin.planes.xy);
  await sketch.primitives.add("spline", { points: [[0, 0], [30, 40], [-10, 40], [20, 0]] });
  await sketch.primitives.add("line", { from: [20, 0], to: [0, 0] });
  await sketch.complete();
  const regions = await sketch.regions.all(); assert.equal(regions.length, 2);
  for (const profile of regions) {
    const result = await core.solid.extrude(profile, { length1: 3 });
    await (await scene.bodies.get(result.newSolids[0]!.id)).properties();
  }
  const directory = await mkdtemp(join(tmpdir(), "pamatcad-spline-regions-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const file = join(directory, "spline-regions.jsonl");
  await writeFile(file, commands.map(command => JSON.stringify(command)).join("\n"));
  const replay = await startCore(t, "spline-regions-replay"), target = await WebSocketTransport.connect(replay.url);
  t.after(() => target.close());
  const actual = [];
  for (const line of (await readFile(file, "utf8")).split("\n")) {
    const command = JSON.parse(line) as typeof commands[number];
    actual.push(await target.request(command.method, command.params));
  }
  assert.deepEqual(actual, responses);
});
