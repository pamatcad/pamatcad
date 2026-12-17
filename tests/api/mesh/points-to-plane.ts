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
