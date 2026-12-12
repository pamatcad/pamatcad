import assert from "node:assert/strict";
import { test } from "node:test";
import { unzipSync, zipSync } from "fflate";
import type { BodyRef, Scene, SolidBoolean } from "@pamatcad/sdk";
import { startCore } from "../../support/core.js";
import { block, near, volume } from "../../support/extrude.js";

async function checkPieces(scene: Scene, pieces: BodyRef[], expected: number[]) {
  assert.equal(pieces.length, expected.length);
  for (const [i, ref] of pieces.entries()) {
    const body = await scene.bodies.get(ref.id);
    near(await volume(body), expected[i]!);
    assert.equal((await body.faces.all()).length, 6);
  }
}

test("Boolean Join preserves the chosen main body and merges a connected chain of tools", async t => {
  const {core, scene} = await startCore(t, "Boolean Join");
  const far = await block(core, scene, 14, 5);
  const bridge = await block(core, scene, 10, 5);
  const main = await block(core, scene, 0, 10);
  const top = far.feature.faces.endCap1({profile: far.profile});
  const input = {main: main.ref, tools: [far.ref, bridge.ref]};
  const before = await scene.timeline.list();
  const preview = await core.solid.boolean(input, {preview:true});
  assert.deepEqual(preview.affectedSolids, [main.ref]);
  assert.deepEqual(preview.removedSolids, input.tools);
  assert.equal((await scene.getProxyFor(main.ref, {preview:true, revision:preview.revision})).faces.length, 6);
  assert.deepEqual(await scene.timeline.list(), before);
  near(await volume(main.body), 1000);
  const result = await core.solid.boolean(input);
  assert.deepEqual(result.removedSolids, input.tools);
  assert.deepEqual(await scene.bodies.all(), [main.ref]);
  await checkPieces(scene, [main.ref], [1900]);
  near((await main.body.faces.properties(await top.only())).centroid[2], 19);
  const graph = await scene.dependencies();
  for (const source of [far, bridge, main])
    assert.ok(graph.edges.some(e => e.source === source.feature.id && e.target === result.id));
  await scene.history.undo();
  assert.equal((await scene.bodies.all()).length, 3);
  near(await volume(main.body), 1000);
  await scene.history.redo();
  await checkPieces(scene, [main.ref], [1900]);
  const edited = await core.solid.boolean({...input, tools:[bridge.ref,far.ref], keepTools:true}, {editFeature:result.id});
  assert.deepEqual(edited.removedSolids, []);
  await checkPieces(scene, [main.ref, far.ref, bridge.ref], [1900,500,500]);
  assert.equal((await scene.timeline.list()).length, before.length+1);
  assert.equal((await top.only()).bodyId, far.ref.id);
});

test("Boolean Cut and Intersect preserve disjoint pieces and consume only participating tools", async t => {
  const {core, scene} = await startCore(t, "Multiple Boolean tools");
  const main = await block(core, scene, 0, 10);
  const a = await block(core, scene, 2, 1);
  const b = await block(core, scene, 6, 2);
  const miss = await block(core, scene, 20, 1);
  const input: SolidBoolean = {main:main.ref, tools:[a.ref,miss.ref,b.ref], mode:"cut"};
  const cut = await core.solid.boolean(input);
  assert.deepEqual(cut.removedSolids, [a.ref,b.ref]);
  await checkPieces(scene, [main.ref,...cut.newSolids,miss.ref], [300,200,200,100]);
  const common = await core.solid.boolean({...input,mode:"intersect",keepTools:true}, {editFeature:cut.id});
  assert.equal(common.id,cut.id);
  assert.deepEqual(common.removedSolids, []);
  await checkPieces(scene, [main.ref,...common.newSolids,a.ref,b.ref,miss.ref], [200,100,100,200,100]);
  assert.equal((await scene.bodies.all()).length,5);
  assert.equal((await scene.timeline.list()).at(-1)?.type,"boolean");
});

test("Boolean overlapping tools count material once and kept tool faces stay independent through replay", async t => {
  const {core, scene} = await startCore(t, "Boolean face history");
  const main = await block(core, scene, 0, 10);
  const a = await block(core, scene, 2, 3);
  const b = await block(core, scene, 4, 8);
  const input: SolidBoolean = {main:main.ref,tools:[a.ref,b.ref],mode:"intersect",keepTools:true};
  const common = await core.solid.boolean(input);
  await checkPieces(scene, [main.ref,a.ref,b.ref], [800,300,800]);
  const cut = await core.solid.boolean({...input,mode:"cut"}, {editFeature:common.id});
  assert.equal(cut.id,common.id);
  near(await volume(main.body),200);
  const floor = await a.feature.faces.startCap({profile:a.profile})!.only();
  const faces = await main.body.faces.all();
  const cap = (await Promise.all(faces.map(async face=>({face,z:(await main.body.faces.properties(face)).centroid[2]}))))
    .find(f=>Math.abs(f.z-2)<1e-6)!.face;
  assert.notDeepEqual(cap, floor);
  await core.solid.offsetFace({faces:[cap],distance:1});
  await checkPieces(scene, [main.ref,a.ref,b.ref], [300,300,800]);
  near((await a.body.faces.properties(floor)).centroid[2],2);
  const archive = (await scene.save()).file.base64;
  const cached = await core.scene.open(archive);
  try {
    assert.equal(cached.rebuilt, false);
    await checkPieces(cached.scene, [main.ref,a.ref,b.ref], [300,300,800]);
  } finally { await cached.scene.close(); }
  const files=unzipSync(Buffer.from(archive,"base64"));
  delete files["scene.json"];
  const {scene:reopened}=await core.scene.open(Buffer.from(zipSync(files)).toString("base64"));
  try {
    for(let i=0;i<2;i++) {
      const report=await reopened.timeline.replay({branch:(await reopened.timeline.status()).branch,after:null});
      assert.ok(report.success,JSON.stringify(report.diagnostics));
      await checkPieces(reopened,[main.ref,a.ref,b.ref],[300,300,800]);
    }
  } finally { await reopened.close(); }
});

test("Boolean rejects invalid choices and empty or unchanged results atomically", async t => {
  const {core,scene}=await startCore(t,"Boolean validation");
  const {ref:main,body}=await block(core,scene,0,10);
  const {ref:outside}=await block(core,scene,20,10);
  const {ref:inside}=await block(core,scene,3,2);
  const {ref:cover}=await block(core,scene,-1,12);
  const mesh = await core.mesh.import({sceneId:scene.id,filename:"panel.obj",format:"obj",
    base64:Buffer.from("o Panel\nv 0 0 0\nv 10 0 0\nv 0 10 0\nf 1 2 3").toString("base64")});
  const panel = mesh.newMeshes![0]!;
  const before=await scene.timeline.list();
  const originalBodies = await scene.bodies.all();
  const bad:SolidBoolean[]=[
    {main,tools:[panel]}, {main:panel,tools:[main]},
    {main,tools:[]},{main,tools:[main]},{main,tools:[inside,inside],mode:"cut"},
    {main,tools:[{...inside,sceneId:"different"}]},{main,tools:[{...inside,id:"missing"}]},
    {main,tools:[outside]},{main,tools:[outside,cover]},{main,tools:[inside]},
    {main,tools:[outside],mode:"cut"},{main,tools:[outside],mode:"intersect"},
    {main,tools:[cover],mode:"cut"},{main,tools:[cover],mode:"intersect"},
  ];
  for (const command of bad) {
    await assert.rejects(core.solid.boolean(command,{preview:true}));
    await assert.rejects(core.solid.boolean(command));
    assert.deepEqual(await scene.bodies.all(), originalBodies);
  }
  assert.deepEqual(await scene.timeline.list(),before);
  near(await volume(body),1000);
});
