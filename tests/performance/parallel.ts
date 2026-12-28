import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { cpus } from "node:os";
import { test } from "node:test";
import type { BodyProxy, MembraneBottom, MembraneSide, MembraneSlot, SolidBoolean, SplitBodyTool } from "@pamatcad/sdk";
import { startCore } from "../support/core.js";
import { block, near, rectangle, volume } from "../support/extrude.js";

test("native parallel geometry: perforated plate, export and split", async t => {
  if (process.env.PAMATCAD_TEST_RUNTIME === "wasm") return t.skip("Native pool only");
  const {core, scene} = await startCore(t, "Perforated plate", "release");
  const policy = await core.performance();
  assert.equal(policy.threads, Math.max(1, Math.min(policy.ceiling, policy.logicalCpus - 2)));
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
  const summary = {policy, threads: process.env.PAMATCAD_THREADS ?? "auto", firstMesh, timings};
  t.diagnostic(JSON.stringify(summary));
  const path = `reports/performance/${new Date().toISOString().replace(/[:.]/g, "-")}-native-parallel.json`;
  await mkdir("reports/performance", {recursive: true});
  await writeFile(path, JSON.stringify({runtime: "native", build: "release", cpu: cpus()[0]?.model,
    warmups: 4, measured: 20, ...summary, samples}, null, 2) + "\n");
  console.log("Performance results:", path);
});

test("native parallel supports: side, bottom, slot and painted wall", async t => {
  if (process.env.PAMATCAD_TEST_RUNTIME === "wasm") return t.skip("Native pool only");
  const {core, scene} = await startCore(t, "Support previews", "release");
  const policy = await core.performance();
  const outer = await rectangle(scene, [-20,-22], [20,22]);
  const body = (await core.solid.extrude(outer.profile, {
    start: {type:"offset", offset:12}, length1:24,
  })).newSolids[0]!;
  const opening = await rectangle(scene, [-10,-15], [10,15]);
  await core.solid.extrude(opening.profile, {mode:"cut", length1:36});
  const proxy = await scene.getProxyFor(body);
  const facesAt = (axis: number, coordinate: number) => proxy.faces.filter(f =>
    proxy.triangles.slice(3*f.firstTriangle, 3*(f.firstTriangle+f.triangleCount))
      .every(i => proxy.positions[3*i+axis] === coordinate)).map(f => f.face);
  const side: MembraneSide = {body, surfaces:{faces:facesAt(0,20)}, points:[[20,0,13],[20,0,35]]};
  const bottom: MembraneBottom = {body, surfaces:{faces:facesAt(2,12)}, points:[[-12,-18,12],[12,-18,12]]};
  const slot: MembraneSlot = {body, output:"solid",
    points:[[-10,-12,24],[10,-12,24],[10,0,24],[10,12,24],[-10,12,24]]};
  const walls = {faces:[...facesAt(0,-10), ...facesAt(0,10)]};
  const tabs = {type:"tabs", spacing:2.5} as const;

  // A regular painted wall exercises both contact rays and mesh clearance.
  const grid = 64, obj = ["o Wall"];
  for (let z=0; z<=grid; z++) for (let y=0; y<=grid; y++)
    obj.push(`v 0 ${y/4-8} ${2+z/2}`);
  for (let z=0; z<grid; z++) for (let y=0; y<grid; y++) {
    const i = 1+z*(grid+1)+y;
    obj.push(`f ${i} ${i+1} ${i+grid+2} ${i+grid+1}`);
  }
  const mesh = (await core.mesh.import({sceneId:scene.id, filename:"wall.obj", format:"obj",
    base64:Buffer.from(obj.join("\n")).toString("base64")})).newMeshes![0]!;
  const triangles = Array.from({length:2*grid*grid}, (_,i)=>i);
  const painted: MembraneSide = {body:mesh, points:[[0,0,4],[0,0,30]], surfaces:{triangles}};
  const preview = {preview:true} as const;
  const cutoffPlane = {type:"plane", plane:scene.construction.builtin.planes.yz} as const;
  const gap = {triangles:triangles.filter(i => i<24*2*grid || i>=40*2*grid)};
  for (const multithreading of [false,true]) {
    await core.performance({...policy.settings,multithreading});
    await assert.rejects(core.support.membraneSide({...painted,surfaces:gap},preview),
      /Select continuous contact surfaces along each tip/);
  }
  const cases = {
    membraneSide: () => core.support.membraneSide({...side,separation:tabs},preview),
    branchedSide: () => core.support.branchedSide(side,preview),
    membraneBottom: () => core.support.membraneBottom(bottom,preview),
    branchedBottom: () => core.support.branchedBottom({...bottom,branchSpacing:2},preview),
    membraneSlot: () => core.support.membraneSlot({...slot,separation:tabs,cutoffPlane},preview),
    branchedSlot: () => core.support.branchedSlot({...slot,surfaces:walls,branchSpacing:2},preview),
    paintedSide: () => core.support.membraneSide(painted,preview),
  };
  const results = [];
  for (const [name, run] of Object.entries(cases)) {
    let reference: string | undefined;
    for (const multithreading of [false,true]) {
      const {threads} = await core.performance({...policy.settings,multithreading});
      assert.equal(threads, multithreading ? policy.threads : 1);
      const samples = [];
      for (let i=0; i<24; i++) {
        const start = performance.now();
        const result = await run();
        samples.push(performance.now()-start);
        assert.ok("revision" in result);
        assert.equal(result.newSolids.length,1);
        assert.ok(result.newSolidProperties[0]!.volume.value>0);
        const shape = await scene.getProxyFor(result.newSolids[0]!, {preview:true, revision:result.revision});
        const signature = createHash("sha256").update(JSON.stringify([
          result.newSolidProperties, "guide" in result.operation && result.operation.guide,
          shape.positions, shape.normals, shape.triangles, shape.edgePoints,
          shape.faces.map(f => [f.faceKeys, f.firstTriangle, f.triangleCount, f.edgeIds]),
        ])).digest("hex");
        reference ??= signature;
        assert.equal(signature, reference, name+" changed geometry or topology");
        await scene.discardPreview();
      }
      const sorted = samples.slice(4).sort((a,b)=>a-b);
      const summary = {name, multithreading, threads, median:(sorted[9]!+sorted[10]!)/2, p95:sorted[18]};
      t.diagnostic(JSON.stringify(summary));
      results.push({...summary, signature:reference, samples});
    }
  }
  const path = `reports/performance/${new Date().toISOString().replace(/[:.]/g, "-")}-native-supports.json`;
  await mkdir("reports/performance", {recursive:true});
  await writeFile(path, JSON.stringify({runtime:"native", build:"release", cpu:cpus()[0]?.model,
    policy, warmups:4, measured:20, results}, null, 2)+"\n");
  console.log("Performance results:", path);
});
