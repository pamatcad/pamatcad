import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { cpus } from "node:os";
import { createInterface } from "node:readline";
import { test, type TestContext } from "node:test";
import { Core, type CutWithPins, type Method, type Parameters, type Result } from "@pamatcad/sdk";
import { startCore } from "../support/core.js";

// The native WebSocket server accepts 1 MiB requests. Use the same public
// commands over headless stdio for the 60 MB binary STL.
async function native(t: TestContext) {
  const child = spawn("target/release/pamatcad", ["mcp","--headless"], {stdio:["pipe","pipe","inherit"]});
  t.after(() => { child.stdin.end(); child.kill(); });
  const lines = createInterface({input:child.stdout})[Symbol.asyncIterator]();
  let id = 0;
  const transfer = {proxyJsonBytes:0, proxyParseMs:0};
  async function rpc(method:string, params:unknown) {
    child.stdin.write(JSON.stringify({jsonrpc:"2.0",method,params,id:++id})+"\n");
    const line = await lines.next();
    assert.ok(!line.done);
    const start = performance.now();
    const response = JSON.parse(line.value);
    if ((params as {name?:string}).name==="scene.getProxyFor") {
      transfer.proxyParseMs+=performance.now()-start;
      transfer.proxyJsonBytes+=Buffer.byteLength(line.value);
    }
    assert.ok(!response.error,JSON.stringify(response.error));
    assert.ok(!response.result.isError,response.result.content?.[0]?.text);
    return response.result.structuredContent;
  }
  await rpc("initialize",{protocolVersion:"2025-11-25",capabilities:{},clientInfo:{name:"performance",version:"1"}});
  child.stdin.write('{"jsonrpc":"2.0","method":"notifications/initialized"}\n');
  const core = new Core({
    request<M extends Method>(name:M,args:Parameters<M>):Promise<Result<M>> {
      return rpc("tools/call",{name,arguments:args}) as Promise<Result<M>>;
    },
    close() { child.stdin.end(); }
  });
  return {core,scene:await core.scene.create("Pin performance"),transfer};
}

function sculpt() {
  const count=1000, rows=600, bytes=Buffer.alloc(84+50*2*count*rows);
  bytes.writeUInt32LE(2*count*rows,80);
  let pos=84;
  const face=(a:number[],b:number[],c:number[])=>{
    pos+=12;
    for(const vertex of [a,b,c]) for(const x of vertex) { bytes.writeFloatLE(x,pos); pos+=4; }
    pos+=2;
  };
  const ring=(j:number)=>Array.from({length:count},(_,i)=>{
    const a=2*Math.PI*i/count;
    const r=30+Math.sin(12*a)*Math.cos(j/10)+0.4*Math.sin(56*a);
    return [r*Math.cos(a),r*Math.sin(a),j/5];
  });
  let lower=ring(0);
  for(let j=1;j<rows;j++){
    const upper=ring(j);
    for(let i=0;i<count;i++){
      const k=(i+1)%count;
      if(j===1) face([0,0,0],lower[k]!,lower[i]!);
      if(j===rows-1) face([0,0,(rows-1)/5],upper[i]!,upper[k]!);
      face(lower[i]!,lower[k]!,upper[k]!);
      face(lower[i]!,upper[k]!,upper[i]!);
    }
    lower=upper;
  }
  assert.equal(pos,bytes.length);
  return bytes.toString("base64");
}

test("Cut with Pins on 1.2 million triangles",async t=>{
  const runtime=process.env.PAMATCAD_TEST_RUNTIME ?? "native";
  const results=[];
  let reference: string | undefined;
  for (const multithreading of runtime==="wasm"?[false]:[false,true]) {
    const session=runtime==="wasm"?await startCore(t,"Pins","release"):await native(t);
    const {core,scene}=session;
    const policy=await core.performance({multithreading,spareThreads:2});
    assert.equal(policy.threads,multithreading?Math.max(1,Math.min(policy.ceiling,policy.logicalCpus-2)):1);
    const hash=createHash("sha256");
    const mesh=await core.mesh.import({sceneId:scene.id,format:"stl",filename:"sculpt.stl",base64:sculpt()});
    const body=mesh.newMeshes![0]!;
    const input:CutWithPins={body,points:[[30,0,40.1],[0,30,40.1],[-30,0,40.1],[0,-30,40.1]]};
    const samples=[];
    let previous;
    for (let i=0;i<24;i++) {
      const depth=12+i%4;
      const start=performance.now();
      const preview=await core.body.cutWithPins({...input,depth},{preview:true});
      const ms=performance.now()-start;
      assert.ok("revision" in preview && preview.pinMesh?.length===2);
      const preserved=preview.pinMesh.reduce((n,p)=>n+p.runs.reduce((m,x,i)=>m+(i%2?x:-x),0),0);
      assert.equal(preserved,1198000);
      if(depth===12 && previous) assert.deepEqual(preview.pinMesh,previous.pinMesh);
      previous??=preview;
      hash.update(JSON.stringify([preview.pinMesh,preview.pinSeam,preview.pinGuide]));
      samples.push({depth,ms,preserved,bytes:JSON.stringify(preview.pinMesh).length});
    }
    const freshSamples=[];
    for (let i=0;i<3;i++) {
      await scene.discardPreview();
      const freshStart=performance.now();
      const fresh=await core.body.cutWithPins({...input,depth:12},{preview:true});
      freshSamples.push(performance.now()-freshStart);
      assert.ok("revision" in fresh && previous);
      assert.deepEqual(fresh.pinMesh,previous.pinMesh);
    }
    const freshMs=[...freshSamples].sort((a,b)=>a-b)[1]!;
    const start=performance.now();
    const cut=await core.body.cutWithPins({...input,depth:12});
    const applyMs=performance.now()-start;
    assert.equal(cut.newMeshes?.length,1);
    let proxyMs=0,triangles=0;
    for (const ref of [body,cut.newMeshes[0]!]) {
      const proxyStart=performance.now();
      const proxy=await scene.getProxyFor(ref);
      proxyMs+=performance.now()-proxyStart;
      hash.update(new Float32Array(proxy.positions));
      hash.update(new Float32Array(proxy.normals));
      hash.update(new Uint32Array(proxy.triangles));
      triangles+=proxy.triangles.length/3;
    }
    const signature=hash.digest("hex");
    reference??=signature;
    assert.equal(signature,reference,"Serial and parallel mesh cut geometry differs");
    assert.ok(triangles>1200000);
    const times=samples.slice(4).map(s=>s.ms).sort((a,b)=>a-b);
    const summary={firstMs:samples[0]!.ms,medianMs:(times[9]!+times[10]!)/2,p95Ms:times[18]!,freshMs,applyMs,proxyMs,triangles};
    const transfer="transfer" in session ? session.transfer : undefined;
    results.push({policy,samples,freshSamples,summary,signature,transfer});
    t.diagnostic(JSON.stringify({threads:policy.threads,...summary,signature,transfer}));
    if (runtime!=="wasm") {
      await scene.close();
      core.close();
    }
  }
  const report={runtime,build:"release",cpu:cpus()[0]?.model,platform:process.platform,node:process.version,
    dirty:!!execFileSync("git",["status","--porcelain"],{encoding:"utf8"}).trim(),revision:execFileSync("git",["rev-parse","HEAD"],{encoding:"utf8"}).trim(),
    warmups:4,measured:20,results};
  await mkdir("reports/performance",{recursive:true});
  const path="reports/performance/"+new Date().toISOString().replace(/[:.]/g,"-")+"-"+runtime+"-pins.json";
  await writeFile(path,JSON.stringify(report,null,2)+"\n");
  t.diagnostic(path);
});
