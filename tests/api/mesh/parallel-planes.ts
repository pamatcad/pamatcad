import assert from "node:assert/strict";
import { test } from "node:test";
import type { MeshPlaneSamples } from "@pamatcad/sdk";
import { unzipSync, zipSync } from "fflate";
import { startCore } from "../../support/core.js";
import { near } from "../../support/extrude.js";

test("Parallel Planes weights each sample equally and fits a separate offset per group", async t => {
  const {core, scene} = await startCore(t, "Joint fit");
  const sceneId = scene.id;
  const a: MeshPlaneSamples = {key:1, points:[[0,0,3],[2,0,3],[0,2,3]]};
  const b: MeshPlaneSamples = {key:2, points:[[100,-70,9]]};
  const preview = await core.mesh.parallelPlanes({sceneId, planes:[a,b]}, {preview:true});
  assert.ok("revision" in preview && preview.operation.type === "meshParallelPlanes");
  const [first, second] = preview.operation.resolved;
  assert.deepEqual(first!.frame.normal, [0,0,1]);
  assert.deepEqual(second!.frame.normal, first!.frame.normal);
  assert.deepEqual(second!.frame.origin, b.points[0]);
  assert.equal((await scene.construction.list()).planes.length, 3);
  assert.deepEqual(await scene.timeline.list(), []);
  await scene.discardPreview();
  const invalid: MeshPlaneSamples[][] = [
    [], [a], [a,{...b, points:[]}], [a,{...b, key:1}], [a,{...b, key:0}],
    [{...a, points:a.points.slice(0,2)}, b],
    [{...a, points:[[1,0,0],[2,0,0],[4,0,0]]}, b],
  ];
  for (const planes of invalid) await assert.rejects(core.mesh.parallelPlanes({sceneId, planes}));
  // Opposite slopes with four versus two samples give pooled xx=6, xz=1, zz=1.5.
  // Normalizing each group separately would cancel the slopes.
  const planes: MeshPlaneSamples[] = [
    {key:5, points:[[-1,-1,-.5],[-1,1,-.5],[1,-1,.5],[1,1,.5]]},
    {key:7, points:[[49,80,10.5],[51,80,9.5]]},
  ];
  const fit = await core.mesh.parallelPlanes({sceneId, planes});
  assert.ok("id" in fit && fit.operation.type === "meshParallelPlanes");
  const [p,q] = fit.operation.resolved;
  assert.deepEqual(p!.frame.normal, q!.frame.normal);
  const tilt = Math.atan2(2, 4.5)/2;
  near(p!.frame.normal[0], -Math.sin(tilt));
  near(p!.frame.normal[1], 0);
  near(p!.frame.normal[2], Math.cos(tilt));
  assert.deepEqual(q!.frame.origin, [50,80,10]);
  await scene.history.undo();
  assert.equal((await scene.construction.list()).planes.length, 3);
  await scene.history.redo();
  for (let i=0; i<2; i++) {
    assert.ok((await scene.timeline.replay({branch:"main", after:null})).success);
    assert.deepEqual((await scene.features.get(fit.id)).operation, fit.operation);
  }
});

test("Parallel plane references survive row deletion, part placement, sketching and archive rebuild", async t => {
  const {core, scene} = await startCore(t, "Parallel steps");
  const sceneId = scene.id;
  const source = await core.mesh.import({sceneId, filename:"panel.obj", format:"obj",
    base64:Buffer.from("v 0 0 5\nv 30 0 5\nv 0 30 5\nf 1 2 3").toString("base64")});
  assert.ok("id" in source);
  const a: MeshPlaneSamples = {key:1, points:[[0,0,0]]};
  const b: MeshPlaneSamples = {key:2, points:[[1,1,5],[25,1,5],[1,25,5]]};
  const c: MeshPlaneSamples = {key:3, points:[[5,5,10]]};
  const fit = await core.mesh.parallelPlanes({sceneId, planes:[a,b,c]});
  assert.ok("id" in fit);
  const deletion = {type:"delete"} as const;
  const impact = await scene.timeline.inspectChange(source.id, deletion);
  await scene.timeline.applyChange(source.id, deletion, impact.revision);
  const outputs = (await scene.construction.list()).planes.slice(3);
  assert.equal(outputs.length, 3);
  const support = outputs[1]!.reference;
  const other = outputs[2]!.reference;
  const sketch = await scene.sketches.create(support);
  await sketch.primitives.add("rectangle",{from:[0,0], to:[10,5]});
  await sketch.complete();
  const solid = await core.solid.extrude(await sketch.regions.only(), {length1:4});
  const related = await scene.features.related(support.id);
  assert.ok(related.producers.includes(fit.id) && related.consumers.includes(sketch.id));
  const updated: MeshPlaneSamples = {...b, points:b.points.map(([x,y]) => [x,y,7])};
  await core.mesh.parallelPlanes({sceneId, planes:[updated,c]}, {editFeature:fit.id});
  assert.deepEqual((await scene.construction.list()).planes.slice(3).map(p=>p.reference), [support,other]);
  near((await sketch.getProxy()).frame.origin[2], 7);
  const part = await scene.parts.apply({type:"create", name:"Plate", parent:null, objects:[solid.newSolids[0]!.id]});
  assert.ok("id" in part);
  await scene.parts.apply({type:"transfer", objects:[other.id], destination:part.id, destinationPath:[part.id]});
  assert.equal((await scene.parts.list()).owners[other.id], part.id);
  await scene.parts.apply({type:"place", instances:[part.id], copy:false,
    transform:{type:"move", translation:[0,0,12], rotation:[0,0,0]}});
  await scene.parts.apply({type:"transfer", objects:[other.id], destination:null, sources:{[other.id]:[part.id]}});
  const archive = unzipSync(Buffer.from((await scene.save()).file.base64, "base64"));
  for (const rebuild of [false,true]) {
    if (rebuild) delete archive["scene.json"];
    const {scene:opened} = await core.scene.open(Buffer.from(zipSync(archive)).toString("base64"));
    try {
      const restored = (await opened.construction.list()).planes.find(p => p.reference.id === support.id)!;
      assert.ok(restored.display.maxU > 16 && restored.display.maxV > 16);
      assert.ok((await opened.timeline.replay({branch:"main",after:null})).success);
      const planes = (await opened.construction.list()).planes.slice(3);
      near(planes.find(p=>p.reference.id === support.id)!.frame.origin[2], 7);
      near(planes.find(p=>p.reference.id === other.id)!.frame.origin[2], 22);
      near((await (await opened.bodies.get(solid.newSolids[0]!.id)).properties()).volume.value, 200);
    } finally { await opened.close(); }
  }
});
