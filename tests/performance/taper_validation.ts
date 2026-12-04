import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {mkdir, writeFile} from "node:fs/promises";
import {cpus} from "node:os";
import {test} from "node:test";
import {startCore} from "../support/core.js";

test("taper validation: circle, circle-square intersection, holes and spline controls", async t => {
  const runtime = process.env.PAMATCAD_TEST_RUNTIME;
  assert.ok(runtime === "native" || runtime === "wasm", "Run through npm run test:performance");
  const {core} = await startCore(t, "taper-validation", "release");
  const cases = [
    ...["circle", "intersection"].flatMap(kind => [0, 5, 10, -5].map(angle => ({kind, angle}))),
    {kind: "two-sides", angle: 10},
    {kind: "intersection-yz", angle: 10},
    {kind: "annulus", angle: 5}, {kind: "annulus", angle: -5},
    {kind: "spline", angle: 5}, {kind: "spline", angle: -5},
    {kind: "circle", angle: -45},
  ];
  const results = [];
  for (const {kind, angle} of cases) {
    const scene = await core.scene.create(`taper-${kind}-${angle}`);
    try {
      const sketch = await scene.sketches.create(kind === "intersection-yz"
        ? scene.construction.builtin.planes.yz : scene.construction.builtin.planes.xy);
      if (kind.startsWith("intersection"))
        await sketch.primitives.add("rectangle", {from: [0, 0], to: [20, 20]});
      const outline = kind === "spline"
        ? await sketch.primitives.add("spline", {points: [[10, 0], [0, 8], [-10, 0], [0, -8]], fit: true, closed: true})
        : await sketch.primitives.add("circle", {center: [17, 3.5], diameter: 21});
      if (kind === "annulus") await sketch.primitives.add("circle", {center: [17, 3.5], diameter: 8});
      await sketch.complete();
      const regions = (await sketch.getProxy()).regions;
      const profile = kind.startsWith("intersection")
        ? regions.find(r => r.region.id.includes(outline.curves[0]!.id + ":1") &&
          r.boundary.every(p => {
            const [x, y] = kind === "intersection-yz" ? [p[1], p[2]] : [p[0], p[1]];
            return x! >= -1e-6 && x! <= 20 + 1e-6 && y! >= -1e-6 && y! <= 20 + 1e-6;
          }))?.region
        : kind === "annulus" ? regions.find(r => r.holes.length === 1)?.region : await sketch.regions.only();
      assert.ok(profile, `Missing ${kind} region`);
      const parameters = {length1: 15, taperAngle1: angle, mode: "newBody" as const,
        ...(kind === "two-sides" ? {type: "twoSides" as const, length2: 8, taperAngle2: -5} : {})};
      const timeline = await scene.timeline.list(), revisions = await scene.bodies.revisions();
      const samples = [];
      let referenceVolume: number | undefined;
      for (let i = 0; i < 24; i++) {
        const start = performance.now();
        const result = await core.solid.extrude(profile, parameters, {preview: true});
        const built = performance.now();
        const proxy = await scene.getProxyFor(result.newSolids[0]!, {preview: true, revision: result.revision});
        const meshed = performance.now();
        await scene.discardPreview();
        const end = performance.now();
        const volume = result.newSolidProperties[0]!.volume.value;
        referenceVolume ??= volume;
        assert.ok(Math.abs(volume - referenceVolume) <= 1e-6, "Repeated previews retain volume");
        samples.push({operationMs: built - start, proxyMs: meshed - built, totalMs: end - start,
          volume, triangles: proxy.triangles.length / 3});
      }
      assert.deepEqual(await scene.timeline.list(), timeline);
      assert.deepEqual(await scene.bodies.revisions(), revisions);
      const feature = await core.solid.extrude(profile, parameters);
      const body = await scene.bodies.get(feature.newSolids[0]!.id);
      assert.ok(Math.abs((await body.properties()).volume.value - referenceVolume!) <= 1e-6);
      const faces = await body.faces.all();
      const surfaces: Record<string, number> = {};
      for (const face of faces) {
        const type = (await body.faces.properties(face)).surface;
        surfaces[type] = (surfaces[type] ?? 0) + 1;
      }
      const summary: Record<string, {first: number; median: number; p95: number}> = {};
      for (const key of ["operationMs", "proxyMs", "totalMs"] as const) {
        const times = samples.slice(4).map(s => s[key]).sort((a, b) => a - b);
        summary[key] = {first: samples[0]![key], median: (times[9]! + times[10]!) / 2, p95: times[18]!};
      }
      results.push({kind, angle, length: 15, faces, surfaces, summary, samples});
      t.diagnostic(JSON.stringify({kind, angle, summary}));
    } finally { await scene.close(); }
  }
  const path = `reports/performance/${new Date().toISOString().replace(/[:.]/g, "-")}-${runtime}-taper-validation.json`;
  await mkdir("reports/performance", {recursive: true});
  await writeFile(path, JSON.stringify({runtime, build: "release", cpu: cpus()[0]?.model,
    node: process.version, platform: process.platform, arch: process.arch,
    revision: execFileSync("git", ["rev-parse", "HEAD"], {encoding: "utf8"}).trim(),
    dirty: !!execFileSync("git", ["status", "--porcelain"], {encoding: "utf8"}).trim(),
    warmups: 4, measured: 20, results}, null, 2) + "\n");
  console.log(`Performance results: ${path}`);
});
