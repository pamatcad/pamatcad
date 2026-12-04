import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { cpus } from "node:os";
import { test } from "node:test";
import { startCore } from "../support/core.js";
import { near, volume } from "../support/extrude.js";

test("fillet saved: ordinary rounds, cutout contact and batched sharp stops", async t => {
  const runtime = process.env.PAMATCAD_TEST_RUNTIME;
  assert.ok(runtime === "native" || runtime === "wasm", "Run through npm run test:performance");
  const { core } = await startCore(t, "fillet performance", "release");
  const cases = [
    { name: "slot outer R1", file: "slot", ids: [3, 6, 9, 11], radius: 1 },
    { name: "slot outer R2", file: "slot", ids: [3, 6, 9, 11], radius: 2 },
    { name: "slot outer R3", file: "slot", ids: [3, 6, 9, 11], radius: 3, volume: 2114.97712 },
    { name: "slot all R3", file: "slot", ids: [3, 6, 9, 11, 15, 18, 21, 23], radius: 3, volume: 2062.92943 },
    { name: "slot seven edges R3", file: "slot", ids: [3, 6, 9, 11, 15, 18, 21], radius: 3, volume: 2071.05904 },
    { name: "slot one straight R1", file: "slot", ids: [18], radius: 1, volume: 2290.50245741 },
    { name: "holes outer R1", file: "touching-holes", ids: [0, 1, 3, 4, 6, 7, 9, 11], radius: 1, volume: 3405.13868237 },
    { name: "holes outer+rims R1", file: "touching-holes", ids: [0, 1, 3, 4, 6, 7, 9, 11, 14, 17, 20, 23], radius: 1, volume: 3388.59914 },
  ];
  const results = [];
  for (const scenario of cases) {
    const { scene } = await core.scene.open((await readFile(`tests/api/solid/fillet/fixtures/${scenario.file}.pamatcad`)).toString("base64"));
    try {
      const [ref] = await scene.bodies.all(); assert.ok(ref);
      const body = await scene.bodies.get(ref.id), proxy = await scene.getProxyFor(ref);
      const edges = proxy.edges.filter(e => scenario.ids.includes(e.edge.edgeId)).map(e => e.edge);
      assert.equal(edges.length, scenario.ids.length);
      const history = await scene.timeline.list(), initial = await volume(body);
      const samples: { operationMs: number; proxyMs: number; totalMs: number; faces: number; triangles: number }[] = [];
      for (let i = 0; i < 24; i++) {
        const start = performance.now();
        const preview = await core.solid.fillet(edges, { radius: scenario.radius }, { preview: true });
        const built = performance.now();
        const mesh = await scene.getProxyFor(ref, { preview: true, revision: preview.revision });
        const meshed = performance.now();
        await scene.discardPreview();
        samples.push({ operationMs: built - start, proxyMs: meshed - built, totalMs: meshed - start,
          faces: mesh.faces.length, triangles: mesh.triangles.length / 3 });
      }
      near(await volume(body), initial); assert.deepEqual(await scene.timeline.list(), history);
      assert.ok(samples.every(s => s.faces === samples[0]!.faces && s.triangles === samples[0]!.triangles));
      const start = performance.now();
      await core.solid.fillet(edges, { radius: scenario.radius });
      const commitMs = performance.now() - start, actualVolume = await volume(body);
      assert.ok(actualVolume < initial);
      if (scenario.volume !== undefined) near(actualVolume, scenario.volume, 1e-4);
      assert.ok((await scene.timeline.recompute({ scope: "active" })).every(r => r.success));
      near(await volume(body), actualVolume, 1e-5);
      const summary: Record<string, { first: number; median: number; p95: number }> = {};
      for (const key of ["operationMs", "proxyMs", "totalMs"] as const) {
        const values = samples.slice(4).map(s => s[key]).sort((a, b) => a - b);
        summary[key] = { first: samples[0]![key], median: (values[9]! + values[10]!) / 2, p95: values[18]! };
      }
      results.push({ ...scenario, volume: actualVolume, commitMs, summary, samples });
      t.diagnostic(JSON.stringify({ name: scenario.name, runtime, summary }));
    } finally { await scene.close(); }
  }
  const path = `reports/performance/${new Date().toISOString().replace(/[:.]/g, "-")}-${runtime}-fillet.json`;
  await mkdir("reports/performance", { recursive: true });
  await writeFile(path, JSON.stringify({ runtime, build: "release", cpu: cpus()[0]?.model,
    node: process.version, platform: process.platform, arch: process.arch,
    revision: execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim(),
    dirty: !!execFileSync("git", ["status", "--porcelain"], { encoding: "utf8" }).trim(),
    warmups: 4, measured: 20, results }, null, 2) + "\n");
  console.log(`Performance results: ${path}`);
});
