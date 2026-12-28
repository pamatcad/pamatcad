import assert from "node:assert/strict";
import { test } from "node:test";
import type { Feature, MeshPointsToPlane } from "@pamatcad/sdk";
import { unzipSync, zipSync } from "fflate";
import { startCore } from "../../support/core.js";
import { near } from "../../support/extrude.js";

test("Points to Plane fits exact, vertical and noisy samples with isolated previews", async t => {
  const {core, scene} = await startCore(t, "Fitted planes");
  const sceneId = scene.id;
  const tilted: MeshPointsToPlane = {sceneId, points: [[1,0,0], [0,2,0], [0,0,3]]};
  const preview = await core.mesh.pointsToPlane(tilted, {preview: true});
  assert.ok("revision" in preview && preview.operation.type === "meshPointsToPlane");
  const frame = preview.operation.resolved!;
  frame.normal.forEach((value,i) => near(value, [6,3,2][i]! / 7));
  near(frame.origin[0], 1/3);
  near(frame.origin[1], 2/3);
  near(frame.origin[2], 1);
  assert.equal((await scene.construction.list()).planes.length, 3);
  assert.deepEqual(await scene.timeline.list(), []);
  await scene.discardPreview();

  const invalid: MeshPointsToPlane["points"][] = [
    [], [[0,0,0],[1,1,1]], [[0,0,0],[0,0,0],[1,1,1]], [[0,0,0],[1,2,3],[2,4,6]],
    [[1,1,1],[1,-1,-1],[-1,1,-1],[-1,-1,1]],
  ];
  for (const points of invalid) await assert.rejects(core.mesh.pointsToPlane({sceneId, points}));
  const feature = await core.mesh.pointsToPlane(tilted);
  assert.ok("id" in feature && feature.operation.type === "meshPointsToPlane");
  assert.deepEqual(feature.operation.resolved, frame);
  const vertical: MeshPointsToPlane = {sceneId, points: [[4,0,0],[4,0,20],[4,20,0]]};
  const edited = await core.mesh.pointsToPlane(vertical, {editFeature: feature.id});
  assert.ok(edited.operation.type === "meshPointsToPlane");
  near(edited.operation.resolved!.normal[0], 1);
  // Opposite corners have equal errors, so the perpendicular fit is x = 5.
  const noisy: MeshPointsToPlane = {sceneId, points: [[4,0,0],[6,0,20],[6,20,0],[4,20,20]]};
  await core.mesh.pointsToPlane(noisy, {editFeature: feature.id});
  const read = async () => (await scene.construction.list()).planes.find(p => p.reference.id === feature.id)!.frame;
  const fitted = await read();
  near(fitted.origin[0], 5);
  near(fitted.normal[0], 1);
  await scene.history.undo();
  near((await read()).origin[0], 4);
  await scene.history.redo();
  for (let i=0; i<2; i++) {
    assert.ok((await scene.timeline.replay({branch:"main", after:null})).success);
    assert.deepEqual(await read(), fitted);
  }
});

test("Reconstructed planes survive mesh deletion, part placement, sketching and archive rebuild", async t => {
  const {core, scene} = await startCore(t, "Independent reconstruction");
  const sceneId = scene.id;
  const source = await core.mesh.import({sceneId, filename:"panel.obj", format:"obj",
    base64:Buffer.from("v 0 0 5\nv 30 0 5\nv 0 30 5\nf 1 2 3").toString("base64")});
  assert.ok("id" in source);
  const input: MeshPointsToPlane = {sceneId, points:[[1,1,5],[25,1,5],[1,25,5]]};
  const first = await core.mesh.pointsToPlane(input);
  const second = await core.mesh.pointsToPlane({...input, points:[[1,1,5],[2,1,5],[1,2,5]]});
  assert.ok("id" in first && "id" in second);
  assert.ok(!(await scene.dependencies()).edges.some(e => e.target === first.id || e.target === second.id));
  const deletion = {type:"delete"} as const;
  const impact = await scene.timeline.inspectChange(source.id, deletion);
  await scene.timeline.applyChange(source.id, deletion, impact.revision);
  assert.equal((await scene.construction.list()).planes.length, 5);
  const part = await scene.parts.apply({type:"create", name:"Plate", parent:null, objects:[second.id]});
  assert.ok("id" in part);
  await scene.parts.apply({type:"transfer", objects:[first.id], destination:part.id, destinationPath:[part.id]});
  assert.equal((await scene.parts.list()).owners[first.id], part.id);
  await scene.parts.apply({type:"place", instances:[part.id], copy:false,
    transform:{type:"move", translation:[0,0,12], rotation:[0,0,0]}});
  await scene.parts.apply({type:"transfer", objects:[first.id], destination:null, sources:{[first.id]:[part.id]}});
  const sketch = await scene.sketches.create({sceneId, id:first.id});
  await sketch.primitives.add("rectangle",{from:[0,0], to:[10,5]});
  await sketch.complete();
  near((await sketch.getProxy()).frame.origin[2], 17);
  const solid = await core.solid.extrude(await sketch.regions.only(), {length1:4});
  const archive = unzipSync(Buffer.from((await scene.save()).file.base64, "base64"));
  for (const rebuild of [false,true]) {
    if (rebuild) delete archive["scene.json"];
    const {scene:opened} = await core.scene.open(Buffer.from(zipSync(archive)).toString("base64"));
    try {
      const restored = (await opened.construction.list()).planes.find(p => p.reference.id === first.id)!;
      assert.ok(restored.display.maxU > 16 && restored.display.maxV > 16, JSON.stringify(restored.display));
      assert.ok((await opened.timeline.replay({branch:"main",after:null})).success);
      const plane = (await opened.construction.list()).planes.find(p => p.reference.id === first.id)!;
      near(plane.frame.origin[2], 17);
      const op: Feature["operation"] = (await opened.features.get(first.id)).operation;
      assert.ok(op.type === "meshPointsToPlane");
      assert.deepEqual(op.inputs.points, input.points);
      near((await (await opened.bodies.get(solid.newSolids[0]!.id)).properties()).volume.value, 200);
    } finally { await opened.close(); }
  }
});

test("Points to Parallel Plane averages offsets and follows edited reference axes", async t => {
  const {core,scene}=await startCore(t,"Parallel to datum");
  const sceneId=scene.id;
  const base=await core.mesh.pointsToPlane({sceneId,points:[[0,0,0],[1,0,0],[0,1,0]]});
  assert.ok("id" in base);
  const reference={sceneId,id:base.id};
  const command=core.mesh.pointsToParallelPlane;
  const preview=await command({sceneId,reference,points:[[9,8,7]]},{preview:true});
  assert.ok(preview.operation.type==="meshPointsToParallelPlane");
  assert.deepEqual(preview.operation.resolved!.origin,[9,8,7]);
  await scene.discardPreview();
  await assert.rejects(command({sceneId,reference,points:[]}));
  await assert.rejects(command({sceneId,reference:{...reference,sceneId:"other"},points:[[0,0,0]]}));
  const feature=await command({sceneId,reference,points:[[2,1,-1],[6,0,7]]});
  assert.ok("id" in feature && feature.operation.type==="meshPointsToParallelPlane");
  near(feature.operation.resolved!.origin[2],3);
  assert.ok((await scene.dependencies()).edges.some(e=>e.source===base.id && e.target===feature.id));
  await core.mesh.pointsToPlane({sceneId,points:[[1,0,0],[1,1,0],[1,0,1]]},{editFeature:base.id});
  const read=async (s:typeof scene)=>(await s.construction.list()).planes.find(p=>p.reference.id===feature.id)!.frame;
  near((await read(scene)).normal[0],1);
  near((await read(scene)).origin[0],4);
  const {scene:opened}=await core.scene.open((await scene.save()).file.base64);
  assert.deepEqual(await read(opened),await read(scene));
});

test("Points to Perpendicular Plane constrains the fit and requires square references", async t => {
  const {core,scene}=await startCore(t,"Square references");
  const sceneId=scene.id;
  const {xy,xz}=scene.construction.builtin.planes;
  const command=core.mesh.pointsToPerpendicularPlane;
  const single=await command({sceneId,references:[xy],points:[[2,1,-1],[2,5,9],[2,11,0]]});
  assert.ok("id" in single && single.operation.type==="meshPointsToPerpendicularPlane");
  near(single.operation.resolved!.normal[0],1);
  const tilted=await core.mesh.pointsToPlane({sceneId,points:[[0,0,0],[1,0,0],[0,1,1]]});
  assert.ok("id" in tilted);
  for (const references of [[],[xy],[xy,xy],[xy,{sceneId,id:tilted.id}],[xy,xz,xy]]) {
    await assert.rejects(command({sceneId,references,points:[[0,0,0],[0,0,3]]}));
  }
  const input={sceneId,references:[xy,xz],points:[[9,8,7] as [number,number,number]]};
  const preview=await command(input,{preview:true});
  assert.ok(preview.operation.type==="meshPointsToPerpendicularPlane");
  near(Math.abs(preview.operation.resolved!.normal[0]),1);
  const feature=await command(input);
  assert.ok("id" in feature && feature.operation.type==="meshPointsToPerpendicularPlane");
  assert.deepEqual(feature.operation.resolved,preview.operation.resolved);
  assert.ok((await scene.timeline.replay({branch:"main",after:null})).success);
  const {scene:opened}=await core.scene.open((await scene.save()).file.base64);
  const frame=(await opened.construction.list()).planes.find(p=>p.reference.id===feature.id)!.frame;
  assert.deepEqual(frame.origin,[9,8,7]);
});
