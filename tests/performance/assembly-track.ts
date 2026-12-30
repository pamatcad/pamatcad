import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {mkdir, writeFile} from "node:fs/promises";
import {cpus} from "node:os";
import {test} from "node:test";
import {startCore} from "../support/core.js";
import {near} from "../support/extrude.js";
import {trackedDrive} from "../support/tracked-drive.js";

test("Tracked Drive previews and matching Apply with collision stopping", async t => {
  const runtime = process.env.PAMATCAD_TEST_RUNTIME ?? "native";
  const {core,scene} = await startCore(t,"Tracked drive","release");
  const {driver,shoes} = await trackedDrive(core,scene);
  const initial = await scene.assembly.inspect();
  const drive = {joint:driver,axis:"rz",collision:{mode:"stop"},reach:"stopAtBoundary"} as const;
  const timed = async (angle:number,preview:boolean) => {
    const start = performance.now();
    const {operation} = await scene.assembly.drive({...drive,angle,preview});
    const ms = performance.now()-start;
    assert.ok(operation.type==="assemblyDrive" && operation.result);
    const result = operation.result;
    near(result.coordinates[driver]!.rz!,angle);
    assert.equal(result.contacts.length,0);
    if (angle%30===0) {
      const expected = initial.placements["|"+shoes[(angle/30)%shoes.length]]!;
      result.placements["|"+shoes[0]]!.flat().forEach((value,i)=>near(value,expected.flat()[i]!));
    }
    return {ms,result};
  };
  const independentMs = [], incrementalMs = [], pitchPreviewMs = [], applyMs = [];
  for (let i=0;i<24;i++) {
    independentMs.push((await timed(30,true)).ms);
    await scene.discardPreview();
  }
  const fullTurn = await timed(360,true);
  await scene.discardPreview();
  for (let angle=15;angle<=360;angle+=15) {
    const preview = await timed(angle,true);
    incrementalMs.push(preview.ms);
    if (angle===360) assert.deepEqual(preview.result.placements,fullTurn.result.placements);
  }
  const turnApply = await timed(360,false);
  assert.deepEqual(turnApply.result.placements,fullTurn.result.placements);
  for (let angle=390;angle<=1080;angle+=30) {
    const preview = await timed(angle,true);
    const commit = await timed(angle,false);
    assert.deepEqual(commit.result,preview.result);
    pitchPreviewMs.push(preview.ms);
    applyMs.push(commit.ms);
  }
  near((await scene.assembly.inspect()).coordinates[driver]!.rz!,1080);
  const samples = {independentMs,incrementalMs,pitchPreviewMs,applyMs};
  const summary = Object.fromEntries(Object.entries(samples).map(([name,values])=>{
    const sorted = values.slice(4).sort((a,b)=>a-b);
    return [name,{first:values[0],median:(sorted[9]!+sorted[10]!)/2,p95:sorted[18]}];
  }));
  const turn = {standaloneMs:fullTurn.ms,applyMs:turnApply.ms};
  t.diagnostic(JSON.stringify({runtime,turn,summary}));
  const path = `reports/performance/${Date.now()}-${runtime}-assembly-track.json`;
  await mkdir("reports/performance",{recursive:true});
  await writeFile(path,JSON.stringify({runtime,build:"release",cpu:cpus()[0]?.model,
    platform:process.platform,arch:process.arch,node:process.version,
    revision:execFileSync("git",["rev-parse","HEAD"],{encoding:"utf8"}).trim(),
    dirty:!!execFileSync("git",["status","--porcelain"],{encoding:"utf8"}).trim(),
    warmups:4,measured:20,turn,summary,samples},null,2)+"\n");
  t.diagnostic(path);
});
