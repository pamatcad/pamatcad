import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { cpus } from "node:os";
import { test } from "node:test";
import type { BodyProxy, SolidBoolean, SplitBodyTool } from "@pamatcad/sdk";
import { startCore } from "../support/core.js";
import { block, near, volume } from "../support/extrude.js";

test("native parallel geometry: perforated plate, export and split", async t => {
  if (process.env.PAMATCAD_TEST_RUNTIME === "wasm") return t.skip("Native pool only");
  const {core, scene} = await startCore(t, "Perforated plate", "release");
  const main = await block(core, scene, 0, 10);
  const sketch = await scene.sketches.create(scene.construction.builtin.planes.xy);
  for (let x = 1; x <= 6; x++) for (let y = 1; y <= 6; y++)
    await sketch.primitives.add("circle", {center: [1.4*x, 1.4*y], diameter: 1});
  await sketch.complete();
  const tools = (await core.solid.extrude(await sketch.regions.all(), {
    start: {type: "offset", offset: -1}, length1: 12,
  })).newSolids;
  assert.equal(tools.length, 36);
  const cut: SolidBoolean = {main: main.ref, tools, mode: "cut"};
  const samples = {cut: [] as number[], proxy: [] as number[], remesh: [] as number[], stl: [] as number[], split: [] as number[]};
  const signature = (proxy: BodyProxy) => createHash("sha256")
    .update(JSON.stringify([proxy.faces, proxy.positions, proxy.normals, proxy.triangles])).digest("hex");
  let firstMesh: string | undefined;
  for (let i = 0; i < 24; i++) {
    const start = performance.now();
    const preview = await core.solid.boolean(cut, {preview: true});
    const built = performance.now();
    const proxy = await scene.getProxyFor(main.ref, {preview: true, revision: preview.revision});
    samples.proxy.push(performance.now() - built);
    samples.cut.push(built - start);
    assert.equal(proxy.faces.length, 42);
    const mesh = signature(proxy);
    firstMesh ??= mesh;
    assert.equal(mesh, firstMesh);
    await scene.discardPreview();
  }
  near(await volume(main.body), 1000);
  // Repeat the same preview with face seeding disabled to isolate tessellation.
  const {budgetBytes} = await scene.cache.breakdown();
  await scene.cache.configure(0);
  const uncached = await core.solid.boolean(cut, {preview: true});
  for (let i = 0; i < 24; i++) {
    const start = performance.now();
    const proxy = await scene.getProxyFor(main.ref, {preview: true, revision: uncached.revision});
    samples.remesh.push(performance.now() - start);
    assert.equal(signature(proxy), firstMesh);
  }
  await scene.discardPreview();
  await scene.cache.configure(budgetBytes);
  await core.solid.boolean(cut);
  const expected = 1000 - 90*Math.PI;
  near(await volume(main.body), expected);
  let stl: Uint8Array | undefined;
  for (let i = 0; i < 24; i++) {
    const start = performance.now();
    const {bytes} = await scene.export({format: "stl", mesh: {surfaceDeviationMm: 0.02, angularDeviationDegrees: 5}});
    samples.stl.push(performance.now() - start);
    stl ??= bytes;
    assert.deepEqual(bytes, stl);
  }
  const planes: SplitBodyTool[] = [];
  for (const offset of [2, 4, 6, 8]) {
    const plane = await scene.construction.create({type: "offsetPlane", support: scene.construction.builtin.planes.xy, offset});
    assert.ok("id" in plane);
    planes.push({type: "plane", plane: {sceneId: scene.id, id: plane.id}});
  }
  const split = {target: main.ref, tools: planes};
  for (let i = 0; i < 24; i++) {
    const start = performance.now();
    const preview = await core.solid.splitBody(split, {preview: true});
    samples.split.push(performance.now() - start);
    assert.equal(preview.newSolids.length, 4);
    for (const piece of preview.newSolidProperties) near(piece.volume.value, expected / 5);
    await scene.discardPreview();
  }
  near(await volume(main.body), expected);
  const feature = await core.solid.splitBody(split);
  const faces = await scene.features.faces(feature.id);
  assert.ok((await scene.timeline.recompute({scope: "active"})).every(result => result.success));
  assert.deepEqual(await scene.features.faces(feature.id), faces);
  for (const ref of [main.ref, ...feature.newSolids]) near(await volume(await scene.bodies.get(ref.id)), expected / 5);
  const timings = Object.fromEntries(Object.entries(samples).map(([name, values]) => {
    const sorted = values.slice(4).sort((a,b) => a-b);
    return [name, {median: (sorted[9]! + sorted[10]!) / 2, p95: sorted[18]}];
  }));
  const summary = {threads: process.env.PAMATCAD_THREADS ?? "auto", firstMesh, timings};
  t.diagnostic(JSON.stringify(summary));
  const path = `reports/performance/${new Date().toISOString().replace(/[:.]/g, "-")}-native-parallel.json`;
  await mkdir("reports/performance", {recursive: true});
  await writeFile(path, JSON.stringify({runtime: "native", build: "release", cpu: cpus()[0]?.model,
    warmups: 4, measured: 20, ...summary, samples}, null, 2) + "\n");
  console.log("Performance results:", path);
});
