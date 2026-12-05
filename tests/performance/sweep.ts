import assert from "node:assert/strict";
import {test} from "node:test";
import {mkdir,writeFile} from "node:fs/promises";
import {execFileSync} from "node:child_process";
import {cpus} from "node:os";
import {startCore} from "../support/core.js";
import {measureSweeps} from "../support/sweep-timing.js";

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
