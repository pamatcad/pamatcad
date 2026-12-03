import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { cpus } from "node:os";
import { test, type TestContext } from "node:test";
import { isMainThread, parentPort, Worker, workerData } from "node:worker_threads";
import { Core, CoreError } from "@pamatcad/sdk";
import { startCore } from "../support/core.js";

const runtime=process.env.PAMATCAD_TEST_RUNTIME;
const budgetMs=5000;
type Sample={angle:number;durationMs:number;outcome:"solid"|"trimming-error"};

if(isMainThread)test("taper saved overlapping circle regions at +5, +10 and -5 degrees",async t=>{
  assert.ok(runtime==="native"||runtime==="wasm","Run through npm run test:performance");
  const url=runtime==="native"?(await startCore(t,"taper-performance","release")).url:null;
  const worker=new Worker(new URL(import.meta.url),{workerData:{url}});
  t.after(()=>worker.terminate());
  const samples=await new Promise<Sample[]>((resolve,reject)=>{
    let timer:ReturnType<typeof setTimeout>;
    const fail=(e:Error)=>{clearTimeout(timer);reject(e);void worker.terminate();};
    worker.on("error",fail);
    worker.on("exit",code=>{clearTimeout(timer);if(code!==0)reject(new Error(`Taper worker exited ${code}`));});
    worker.on("message",message=>{
      clearTimeout(timer);
      if(message.start!==undefined)timer=setTimeout(()=>fail(new Error(`${message.start}° taper exceeded ${budgetMs} ms`)),budgetMs);
      else if(message.samples)resolve(message.samples);
    });
    timer=setTimeout(()=>fail(new Error("Taper fixture setup timed out")),30000);
  });
  const path=`reports/performance/${new Date().toISOString().replace(/[:.]/g,"-")}-${runtime}-extrude.json`;
  await mkdir("reports/performance",{recursive:true});
  await writeFile(path,JSON.stringify({runtime,build:"release",cpu:cpus()[0]?.model,
    node:process.version,platform:process.platform,arch:process.arch,
    revision:execFileSync("git",["rev-parse","HEAD"],{encoding:"utf8"}).trim(),
    dirty:!!execFileSync("git",["status","--porcelain"],{encoding:"utf8"}).trim(),
    budgetMs,repeats:4,samples},null,2)+"\n");
  t.diagnostic(JSON.stringify({runtime,samples}));
  console.log(`Performance results: ${path}`);
});
else{
  const cleanup:(()=>unknown|Promise<unknown>)[]=[];
  const core:Core=workerData.url?await Core.connect(workerData.url)
    :(await startCore({after:(fn:()=>unknown)=>cleanup.push(fn)} as unknown as TestContext,"taper-performance","release")).core;
  try{
    const {scene}=await core.scene.open((await readFile("tests/api/solid/extrude/fixtures/overlapping-circle-regions.pamatcad")).toString("base64"));
    const sketch=await scene.sketches.get("sketch-2"),regions=await sketch.regions.all();
    const profiles=[
      "region/circle65:1/circle65:1/circle67:1/line10:-1/line52:-1/line7:-1",
      "region/circle65:-1/circle65:-1/circle67:1/line31:-1/line34:-1/line52:-1",
      "region/circle65:-1/circle67:1/line34:-1/line52:1",
    ].map(id=>{const ref=regions.find(r=>r.id===id);assert.ok(ref);return ref;});
    const samples:Sample[]=[];
    for(let repeat=0;repeat<4;repeat++)for(const angle of [5,10,-5]){
      parentPort!.postMessage({start:angle});
      const start=performance.now();let outcome:Sample["outcome"]="solid";
      try{
        const preview=await core.solid.extrude(profiles,{length1:15,taperAngle1:angle,mode:"newBody"},{preview:true});
        assert.equal(preview.newSolids.length,1);
        assert.ok(Math.abs(preview.newSolidProperties[0]!.volume.value-(angle===5?6809.20461741153:7921.556714188212))<1e-5);
        assert.notEqual(angle,-5);
      }catch(e){
        assert.equal(angle,-5);
        assert.ok(e instanceof CoreError&&e.details?.code==="INVALID_PARAMETER"&&e.message.includes("Could not construct trimmed taper"));
        outcome="trimming-error";
      }
      samples.push({angle,durationMs:performance.now()-start,outcome});
      parentPort!.postMessage({finished:angle});
    }
    await scene.close();parentPort!.postMessage({samples});
  }finally{core.close();for(const fn of cleanup.reverse())await fn();}
}
