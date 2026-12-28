import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { test } from "node:test";
import type { MeshFitCurvedSurface, MeshGuideNode } from "@pamatcad/sdk";
import { startCore } from "../support/core.js";

test("Curve network live edit and settled validation", async t => {
  const {core,scene} = await startCore(t,"Guide preview","release");
  const runtime = process.env.PAMATCAD_TEST_RUNTIME ?? "native";
  const results = [];
  for (const count of [1,3,6]) {
    const nodes:MeshGuideNode[] = [], lines:number[][] = [];
    const edge = (segment:number,parameter:number) => nodes.push({type:"boundary",segment,parameter})-1;
    let moving = 0;
    for (const y of count===1 ? [10] : [5,10,15]) {
      const row = [edge(3,1-y/20)];
      for (const x of [10,12.5,15,17.5,20,30]) {
        if (x===15 && y===10) moving = nodes.length;
        row.push(nodes.push({type:"point",position:[x,y,10*Math.sin(x*Math.PI/40)*(1-(y/10-1)**2)]})-1);
      }
      row.push(edge(1,y/20));
      lines.push(row);
    }
    if (count===6) for (const [i,j] of [1,5,6].entries()) {
      lines.push([edge(0,(i+1)/4),...lines.slice(0,3).map(row=>row[j]!),edge(2,1-(i+1)/4)]);
    }
    const input:MeshFitCurvedSurface = {sceneId:scene.id,method:"curveNetwork",smoothing:80,
      boundary:[{position:[0,0,0],sharp:true},{position:[40,0,0],sharp:true},
        {position:[40,20,0],sharp:true},{position:[0,20,0],sharp:true}],nodes,lines};
    let baseRevision: string | undefined;
    const samples = [];
    for (let i=0;i<24;i++) {
      nodes[moving] = {type:"point",position:[15,10,9.24+.15*Math.sin(i)]};
      const start = performance.now();
      const preview = await core.mesh.fitCurvedSurface({...input,draft:{baseRevision,validate:false}},{preview:true});
      const built = performance.now();
      assert.ok("revision" in preview);
      const draft = preview.fitDraft!;
      baseRevision = preview.revision;
      assert.equal(draft.panels.length,count===6 ? 16 : count+1);
      const sent = draft.panels.filter(p=>p.positions).length;
      assert.equal(sent,draft.rebuilt);
      if (i) assert.ok(sent<=2);
      samples.push({total:built-start,rebuilt:draft.rebuilt,sent});
    }
    const sorted = samples.slice(4).map(s=>s.total).sort((a,b)=>a-b);
    const finalStart = performance.now();
    const settled = await core.mesh.fitCurvedSurface({...input,draft:{baseRevision,validate:true}},{preview:true});
    const validate = performance.now()-finalStart;
    assert.ok("revision" in settled && settled.fitDraft?.validated && settled.newSurfaces?.length===1);
    assert.equal(settled.fitDraft.rebuilt,0);
    assert.ok(settled.fitDraft.panels.every(p=>!p.positions));
    const summary = {count,validate,cold:samples[0],median:(sorted[9]!+sorted[10]!)/2,p95:sorted[18]};
    results.push({...summary,samples});
    t.diagnostic(JSON.stringify(summary));
    await scene.discardPreview();
  }
  await mkdir("reports/performance",{recursive:true});
  await writeFile("reports/performance/"+Date.now()+"-"+runtime+"-guides.json",JSON.stringify(results));
});
