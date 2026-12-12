import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { unzipSync, zipSync } from "fflate";
import { startCore } from "../../support/core.js";
import { block, near } from "../../support/extrude.js";

test("Remove is atomic with separate rollback positions for bodies, sketches and construction", async t => {
  const {core,scene} = await startCore(t,"Remove objects");
  const {ref,profile} = await block(core,scene,0,10);
  const xy = scene.construction.builtin.planes.xy;
  const plane = await scene.construction.create({type:"offsetPlane",support:xy,offset:12});
  assert.ok("id" in plane);
  const body = {type:"body",id:ref.id} as const;
  const before = await scene.timeline.list();
  await assert.rejects(scene.remove([body,{type:"construction",id:xy.id}]),/origin/i);
  await assert.rejects(scene.remove([body,body]),/distinct/i);
  await assert.rejects(scene.remove([body,{type:"sketch",id:"missing"}]),/unavailable/i);
  assert.deepEqual(await scene.timeline.list(),before);
  await scene.bodies.get(ref.id);
  const entries = await scene.remove([body,{type:"sketch",id:profile.sketchId},{type:"construction",id:plane.id}]);
  assert.deepEqual(entries.map(e=>e.operation.type),["remove","remove","remove"]);
  assert.deepEqual((await scene.timeline.list()).slice(before.length).map(e=>e.id),entries.map(e=>e.id));
  await assert.rejects(scene.bodies.get(ref.id));
  await assert.rejects(scene.sketches.get(profile.sketchId));
  assert.equal((await scene.construction.list()).planes.length,3);
  await scene.history.undo();
  assert.deepEqual(await scene.timeline.list(),before);
  await scene.bodies.get(ref.id);
  await scene.sketches.get(profile.sketchId);
  assert.equal((await scene.construction.list()).planes.length,4);
  await scene.history.redo();
  await scene.timeline.seek(before.length+1);
  await assert.rejects(scene.bodies.get(ref.id));
  await scene.sketches.get(profile.sketchId);
  await scene.timeline.seek(before.length+2);
  await assert.rejects(scene.sketches.get(profile.sketchId));
  assert.equal((await scene.construction.list()).planes.length,4);
  await scene.timeline.seek(before.length+3);
  const report = await scene.timeline.replay({branch:"main",after:null});
  assert.ok(report.success,JSON.stringify(report.diagnostics));
  await assert.rejects(scene.sketches.get(profile.sketchId));
  const {scene:opened} = await core.scene.open((await scene.save()).file.base64);
  try {
    await assert.rejects(opened.sketches.get(profile.sketchId));
    await opened.timeline.seek(before.length);
    await opened.sketches.get(profile.sketchId);
    near((await (await opened.bodies.get(ref.id)).properties()).volume.value,1000);
  } finally { await opened.close(); }
});

test("Remove preserves embedded solid and mesh data through cached and source-only reloads",async t=>{
  const {core,scene} = await startCore(t,"Remove imports");
  const solid = await core.solid.import({sceneId:scene.id,filename:"box.brep",format:"brep",
    base64:(await readFile("tests/fixtures/import-box-binary.brep")).toString("base64")});
  const mesh = await core.mesh.import({sceneId:scene.id,filename:"panel.obj",format:"obj",
    base64:Buffer.from("o Panel\nv 0 0 0\nv 10 0 0\nv 0 10 0\nf 1 2 3").toString("base64")});
  const box = solid.newSolids[0]!, panel = mesh.newMeshes![0]!;
  const before = unzipSync(Buffer.from((await scene.save()).file.base64,"base64"));
  const keys = Object.keys(before).filter(k=>k.startsWith("imports/"));
  assert.equal(keys.length,2);
  await scene.remove([{type:"body",id:box.id},{type:"body",id:panel.id}]);
  const files = unzipSync(Buffer.from((await scene.save()).file.base64,"base64"));
  for (const key of keys) assert.deepEqual(files[key],before[key]);
  for (const cache of [true,false]) {
    if (!cache) delete files["scene.json"];
    const {scene:opened} = await core.scene.open(Buffer.from(zipSync(files)).toString("base64"));
    try {
      const meshRef = {...panel,sceneId:opened.id};
      await assert.rejects(opened.bodies.get(box.id));
      await assert.rejects(opened.getProxyFor(meshRef));
      await opened.timeline.seek(3);
      assert.equal((await opened.getProxyFor(meshRef)).meshName,"Panel");
      await assert.rejects(opened.bodies.get(box.id));
      await opened.timeline.seek(2);
      near((await (await opened.bodies.get(box.id)).properties()).volume.value,1000);
      await opened.timeline.seek(4);
      await assert.rejects(opened.getProxyFor(meshRef));
      const last = (await opened.timeline.list()).at(-1)!;
      const impact = await opened.timeline.inspectChange(last.id,{type:"delete"});
      await opened.timeline.applyChange(last.id,{type:"delete"},impact.revision);
      assert.equal((await opened.getProxyFor(meshRef)).meshName,"Panel");
    } finally { await opened.close(); }
  }
});

test("Remove affects one Part occurrence, shared members, and all contents on last removal",async t=>{
  const {core,scene} = await startCore(t,"Remove linked Parts");
  const {ref,profile} = await block(core,scene,0,10);
  const datum = await scene.construction.create({type:"offsetPlane",support:scene.construction.builtin.planes.xy,offset:8});
  assert.ok("id" in datum);
  const part = await scene.parts.apply({type:"create",name:"Bracket",parent:null,objects:[ref.id,profile.sketchId,datum.id]});
  assert.ok("id" in part);
  const copy = await scene.parts.apply({type:"instance",part:part.id,parent:null});
  assert.ok("id" in copy);
  await scene.parts.apply({type:"place",instances:[copy.id],copy:false,
    transform:{type:"move",translation:[0,0,30],rotation:[0,0,0]}});
  await scene.parts.activate(part.id);
  await scene.remove([{type:"body",id:ref.id}]);
  const parts = await scene.parts.list();
  assert.equal(Object.keys(parts.instances).length,2);
  assert.equal(parts.owners[ref.id],undefined);
  await assert.rejects(scene.bodies.get(ref.id));
  await scene.history.undo();
  await scene.remove([{type:"part",occurrence:"|"+part.id}]);
  assert.deepEqual(Object.keys((await scene.parts.list()).instances),[copy.id]);
  const localBottom = Math.min(...(await scene.getProxyFor(ref)).vertices.map(v=>v.position[2]));
  await scene.parts.apply({type:"transfer",objects:[ref.id],destination:null});
  near(Math.min(...(await scene.getProxyFor(ref)).vertices.map(v=>v.position[2])),localBottom+30);
  await scene.history.undo();
  await scene.remove([{type:"part",occurrence:"|"+copy.id}]);
  assert.deepEqual((await scene.parts.list()).definitions,{});
  await assert.rejects(scene.bodies.get(ref.id));
  await assert.rejects(scene.sketches.get(profile.sketchId));
  assert.equal((await scene.construction.list()).planes.length,3);
  const report = await scene.timeline.replay({branch:"main",after:null});
  assert.ok(report.success,JSON.stringify(report.diagnostics));
  await scene.timeline.seek((await scene.timeline.status()).head-1);
  await scene.bodies.get(ref.id);
  await scene.sketches.get(profile.sketchId);
  assert.equal((await scene.construction.list()).planes.length,4);
});

test("Removing a nested Part path preserves the same child under a linked parent",async t=>{
  const {core,scene} = await startCore(t,"Nested removal");
  const datum = await scene.construction.create({type:"offsetPlane",support:scene.construction.builtin.planes.xy,offset:8});
  assert.ok("id" in datum);
  const parent = await scene.parts.apply({type:"create",name:"Assembly",parent:null,objects:[datum.id]});
  assert.ok("id" in parent);
  await scene.parts.activate(parent.id);
  const {ref} = await block(core,scene,0,10);
  const child = await scene.parts.apply({type:"create",name:"Child",parent:parent.id,objects:[ref.id]});
  assert.ok("id" in child);
  await scene.parts.activate(null);
  const copy = await scene.parts.apply({type:"instance",part:parent.id,parent:null});
  assert.ok("id" in copy);
  const path = "|"+parent.id+"|"+child.id;
  await scene.remove([{type:"part",occurrence:path}]);
  assert.deepEqual((await scene.parts.list()).removedOccurrences,[path]);
  await assert.rejects(scene.parts.apply({type:"transfer",objects:[ref.id],destination:null,
    sources:{[ref.id]:[parent.id,child.id]}}),/instance path/i);
  await scene.bodies.get(ref.id);
  await scene.remove([{type:"part",occurrence:"|"+copy.id}]);
  assert.deepEqual(Object.keys((await scene.parts.list()).definitions),[parent.id]);
  await assert.rejects(scene.bodies.get(ref.id));
  await scene.history.undo();
  await scene.bodies.get(ref.id);
});

test("Removing custom axes and points preserves the built-in origin and supports historical sketch editing",async t=>{
  const {scene} = await startCore(t,"Remove construction");
  const original = await scene.construction.list();
  const xy = scene.construction.builtin.planes.xy;
  const sketch = await scene.sketches.create(xy);
  const line = await sketch.primitives.add("line",{from:[0,0],to:[10,0]});
  await sketch.complete();
  const axis = await scene.construction.create({type:"normalAxis",point:{type:"sketch",point:line.points[1]!},support:xy});
  const point = await scene.construction.create({type:"midpoint",line:{type:"sketch",curve:line.curves[0]!}});
  assert.ok("id" in axis && "id" in point);
  await scene.remove([{type:"construction",id:axis.id},{type:"construction",id:point.id},{type:"sketch",id:sketch.id}]);
  assert.deepEqual(await scene.construction.list(),original);
  await sketch.edit();
  await sketch.complete();
  await scene.timeline.seek(6);
  await assert.rejects(scene.sketches.get(sketch.id));
  await scene.timeline.seek(3);
  const restored = await scene.construction.list();
  assert.ok(restored.axes.some(a=>a.reference.id===axis.id));
  assert.ok(restored.points.some(p=>p.reference.id===point.id));
});

test("Inserting Remove before an extrusion reports the missing input and continues replay",async t=>{
  const {core,scene} = await startCore(t,"Broken input");
  const {profile,ref,feature} = await block(core,scene,0,10);
  const other = await block(core,scene,20,10);
  await scene.timeline.seek(1);
  await scene.remove([{type:"sketch",id:profile.sketchId}]);
  const result = await scene.timeline.seek(5);
  assert.equal(result.cursor,5);
  assert.ok(result.branches.find(b=>b.id===result.branch)?.diagnostics.some(d=>d.feature===feature.id));
  await assert.rejects(scene.bodies.get(ref.id));
  near((await (await scene.bodies.get(other.ref.id)).properties()).volume.value,1000);
});

test("Removing a Part and its member is confined to the active branch and keeps both rollback positions",async t=>{
  const {core,scene} = await startCore(t,"Branched removal");
  const {ref,profile} = await block(core,scene,0,10);
  const part = await scene.parts.apply({type:"create",name:"Bracket",parent:null,objects:[ref.id,profile.sketchId]});
  assert.ok("id" in part);
  const fork = await scene.timeline.branches.create({after:part.id,name:"Without bracket"});
  const before = (await scene.timeline.status()).cursor;
  const removed = await scene.remove([{type:"part",occurrence:"|"+part.id},{type:"body",id:ref.id}]);
  assert.equal(removed.length,2);
  await scene.timeline.seek(before+1);
  await scene.sketches.get(profile.sketchId);
  await assert.rejects(scene.bodies.get(ref.id));
  await scene.timeline.seek(before+2);
  await assert.rejects(scene.sketches.get(profile.sketchId));
  await scene.timeline.branches.activate("main");
  await scene.bodies.get(ref.id);
  await scene.sketches.get(profile.sketchId);
  await scene.timeline.branches.activate(fork.id);
  await assert.rejects(scene.bodies.get(ref.id));
  await assert.rejects(scene.sketches.get(profile.sketchId));
});
