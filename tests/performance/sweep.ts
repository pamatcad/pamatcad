import assert from "node:assert/strict";
import {test} from "node:test";
import {mkdir,writeFile} from "node:fs/promises";
import {execFileSync} from "node:child_process";
import {cpus} from "node:os";
import {startCore} from "../support/core.js";
import {measureSweeps} from "../support/sweep-timing.js";
import {reportedSweep} from "../support/sweep.js";
import type {Coil, HelixDefinition} from "@pamatcad/sdk";

test("sweep cleanup: folded paths, normal bends and valid large sections",async t=>{
  const runtime=process.env.PAMATCAD_TEST_RUNTIME;
  assert.ok(runtime==="native"||runtime==="wasm","Run through npm run test:performance");
  const {core}=await startCore(t,"Sweep timing","release");
  const result=await measureSweeps(core);
  for(const c of result.results)t.diagnostic(JSON.stringify({name:c.name,summary:c.summary}));
  const path=`reports/performance/${new Date().toISOString().replace(/[:.]/g,"-")}-${runtime}-sweep.json`;
  await mkdir("reports/performance",{recursive:true});
  await writeFile(path,JSON.stringify({runtime,build:"release",cpu:cpus()[0]?.model,node:process.version,
    revision:execFileSync("git",["rev-parse","HEAD"],{encoding:"utf8"}).trim(),
    dirty:!!execFileSync("git",["status","--porcelain"],{encoding:"utf8"}).trim(),...result},null,2)+"\n");
  console.log("Performance results:",path);
});

test("native Sweep intersection and Coil separation", {
  skip: process.env.PAMATCAD_SWEEP_BENCHMARK !== "1",
}, async t => {
  assert.equal(process.env.PAMATCAD_TEST_RUNTIME, "native");
  const axis = {type: "global", axis: "z"} as const;
  const circle = {type: "circle", diameter: 1} as const;
  const trapezoid = {type: "trapezoid", width: 1.5, height: 1, topWidth: 1} as const;
  const cases: {
    name: string; section?: Coil["section"]; turns?: number; axial?: boolean; conical?: boolean;
    placement?: Coil["placement"]; endScale?: number; helixDiameter?: number;
    decision?: "separated" | "uncertain" | "unsupported"; reject?: RegExp; overlap?: boolean;
    count: number; timeoutMs?: number;
  }[] = [
    {name: "Sweep rounded", count: 20},
    {name: "Sweep overlap cleanup", overlap: true, count: 5},
    {name: "Sweep folded", reject: /folds back through a bend/, count: 1},
    {name: "Coil overlap", section: {...circle, diameter: 3}, decision: "uncertain", reject: /overlaps adjacent turns/, count: 1},
    {name: "Coil tight gap", section: {...circle, diameter: 2.95}, decision: "uncertain", count: 1},
    {name: "Coil fitted fallback", section: {...circle, diameter: 1.6}, helixDiameter: 2,
      decision: "separated", reject: /validation could not finish within its work limit/, count: 1},
    {name: "Coil conical", section: circle, conical: true, decision: "unsupported", count: 1},
    {name: "Coil outside", section: circle, placement: "outside", decision: "unsupported", count: 1},
    {name: "Coil changing section", section: circle, endScale: 80, decision: "unsupported", count: 1},
    {name: "Coil round 1", section: circle, decision: "separated", count: 5},
    {name: "Coil round 5", section: circle, turns: 5, decision: "separated", count: 5},
    {name: "Coil trapezoid axial 1", section: trapezoid, axial: true, decision: "separated", count: 3},
    {name: "Coil trapezoid axial 5", section: trapezoid, axial: true, turns: 5, decision: "separated", count: 1, timeoutMs: 30000},
    {name: "Coil trapezoid normal 1", section: trapezoid, decision: "separated", count: 3},
    {name: "Coil trapezoid normal 5", section: trapezoid, turns: 5, decision: "separated", count: 1, timeoutMs: 30000},
  ];
  const path = `reports/performance/${new Date().toISOString().replace(/[:.]/g,"-")}-native-sweep-intersection.json`;
  const results: unknown[] = [];
  const forceFull = process.env.PAMATCAD_COIL_FULL_VALIDATION !== undefined;
  const report = {cpu: cpus()[0]?.model, cpus: cpus().length, build: "native release", node: process.version, forceFull,
    revision: execFileSync("git", ["rev-parse","HEAD"], {encoding: "utf8"}).trim(),
    dirty: !!execFileSync("git", ["status","--porcelain"], {encoding: "utf8"}).trim(), results};
  await mkdir("reports/performance", {recursive: true});
  console.log("Performance results:", path);
  const previous = process.env.PAMATCAD_THREADS;
  t.after(() => {
    if (previous === undefined) delete process.env.PAMATCAD_THREADS;
    else process.env.PAMATCAD_THREADS = previous;
  });
  for (const c of cases) {
    let reference: {volume: number; faces: number; edges: number} | undefined;
    for (const threads of [1, 2, 4, 8]) {
      if (threads > Math.max(1, cpus().length - 1)) continue;
      await t.test(`${c.name}, ${threads} ${threads === 1 ? "thread" : "threads"}`, async sub => {
        process.env.PAMATCAD_THREADS = String(threads);
        const diagnostics: string[] = [];
        const {core,scene} = await startCore(sub, c.name, "release", line => diagnostics.push(line));
        const definition: HelixDefinition = {
          shape: c.conical ? {type: "conical", axis, diameter: 20, endDiameter: 18} : {type: "circular", axis, diameter: c.helixDiameter ?? 20},
          extent: {type: "pitchHeight", pitch: 3, height: 3 * (c.turns ?? 1)},
        };
        const sweep = c.section ? undefined : await reportedSweep(scene, "roundedCircle",
          c.overlap ? 2 : 1, c.overlap ? -4.466386694266166 : 0, c.overlap ? .2 : c.reject ? 2 : 5);
        const before = await scene.timeline.list();
        const samples = [];
        const warmups = c.count > 1 ? 1 : 0;
        const timeoutMs = c.timeoutMs ?? 45000;
        let timedOut = false;
        for (let i = 0; i < warmups + c.count; i++) {
          const firstLine = diagnostics.length;
          let timer: NodeJS.Timeout | undefined;
          const deadline = new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), timeoutMs); });
          const start = performance.now();
          const pending = sweep ? core.solid.sweep(sweep.profile, sweep.spine, {}, {preview:true})
            : core.solid.coil({sceneId: scene.id, trajectory: {type:"inline", definition}, section: c.section!,
                orientation: c.axial ? "axial" : "normal", mode: "newBody",
                placement: c.placement, endScale: c.endScale}, {preview:true});
          const preview = await Promise.race([pending.catch(error => {
            if (!c.reject || !c.reject.test(String(error))) throw error;
            return undefined;
          }), deadline]).finally(() => clearTimeout(timer));
          const built = performance.now();
          if (preview === null) {
            // End this subtest so startCore tears down its process, even if OCCT is still busy.
            timedOut = true;
            break;
          }
          assert.equal(!preview, !!c.reject);
          const proxy = preview && await scene.getProxyFor(preview.newSolids[0]!, {preview: true, revision: preview.revision});
          const meshed = performance.now();
          if (preview && proxy) {
            const geometry = {volume: preview.newSolidProperties[0]!.volume.value, faces: proxy.faces.length, edges: proxy.edges.length};
            if (!reference) {
              assert.equal(threads, 1, "Missing completed serial reference");
              reference = geometry;
            }
            assert.ok(Math.abs(geometry.volume - reference.volume) < 1e-6);
            assert.equal(geometry.faces, reference.faces);
            assert.equal(geometry.edges, reference.edges);
            await scene.discardPreview();
          }
          const lines = diagnostics.slice(firstLine);
          const phase = (name: string) => lines.filter(line => line.startsWith("PAMATCAD_SWEEP_PROFILE " + name + " "))
            .reduce((sum,line) => sum + Number(line.split(" ")[2]), 0);
          const bound = lines.find(line => line.startsWith("PAMATCAD_COIL_BOUND "))?.split(" ");
          assert.equal(bound?.[1], c.decision);
          const fit = lines.find(line => line.startsWith("PAMATCAD_COIL_CHECK "))?.split(" ")[1];
          if (preview) assert.ok(phase("self-intersection") > 0, "Missing section validation");
          if (c.section && (preview || c.decision === "separated")) {
            assert.equal(fit, c.decision === "separated" ? (c.reject ? "fallback" : "certified") : undefined);
            if (preview) assert.ok(phase("volume") > 0);
            const checks = lines.filter(line => line.startsWith("PAMATCAD_SWEEP_PROFILE self-intersection "));
            // First check is the profile. Only the solid check may be skipped.
            if (fit === "certified" && !forceFull) assert.equal(checks.length, 1);
            else assert.ok(checks.length >= 2, "Missing solid intersection check");
          }
          samples.push({operationMs: built - start, proxyMs: meshed - built, totalMs: meshed - start,
            selfMs: phase("self-intersection"), buildMs: phase("build"), fitMs: phase("coil-fit"), fit,
            boundNs: bound ? Number(bound[2]) : undefined});
        }
        assert.ok(diagnostics.includes("PAMATCAD_SWEEP_POOL " + threads), "Wrong OCCT pool or missing benchmark build");
        if (!timedOut) {
          assert.deepEqual(await scene.timeline.list(), before);
          assert.equal((await scene.bodies.all()).length, 0);
        }
        const summary: Record<string,{first:number; median:number; p95:number}> = {};
        if (!timedOut) for (const key of ["selfMs","buildMs","fitMs","operationMs","proxyMs","totalMs"] as const) {
          const times = samples.slice(warmups).map(s => s[key]).sort((a,b) => a-b);
          const middle = Math.floor(times.length / 2);
          summary[key] = {first: samples[0]![key], median: (times[middle]! + times[Math.floor((times.length-1)/2)]!) / 2,
            p95: times[Math.ceil(.95 * times.length)-1]!};
        }
        const decision = diagnostics.find(line => line.startsWith("PAMATCAD_COIL_BOUND "))?.split(" ")[1];
        assert.equal(decision, c.decision);
        results.push({name:c.name, threads, warmups, timeoutMs, timedOut, decision,
          geometry: timedOut ? undefined : reference, rejected: timedOut ? undefined : !!c.reject, summary, samples,
          incomplete: timedOut ? diagnostics.slice(-8) : undefined});
        await writeFile(path, JSON.stringify(report,null,2)+"\n");
        if (timedOut) {
          assert.ok(c.timeoutMs && forceFull, "Unexpected timeout");
          sub.skip(`Incomplete after ${timeoutMs} ms`);
        } else {
          sub.diagnostic(JSON.stringify({decision, summary}));
        }
      });
    }
  }
});
