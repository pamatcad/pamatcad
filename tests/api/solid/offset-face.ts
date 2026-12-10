import assert from "node:assert/strict";
import { test } from "node:test";
import { startCore } from "../../support/core.js";
import { block, circle, near, volume } from "../../support/extrude.js";

test("Offset Face offsets adjacent walls together and replays a renamed length formula",async t=>{
  const {core,scene}=await startCore(t,"Offset Face dimensions");
  const {profile,feature:base,ref,body}=await block(core,scene,0,10);
  const top=await base.faces.endCap1({profile}).only();
  const side=(await base.faces.sideFaces1({profile}).all())[0]!;
  const parameter=await scene.parameters.add({name:"wall_thickness",unit:"mm",formula:"4"});
  const input={faces:[top,side,top],distance:"wall_thickness / 2"};
  const preview=await core.solid.offsetFace(input,{preview:true});
  assert.equal(preview.operation.inputs.faces.length,2);
  assert.deepEqual(preview.affectedSolids,[ref]);
  const proxy=await scene.getProxyFor(ref,{preview:true,revision:preview.revision});
  for(const face of preview.operation.inputs.faces){
    assert.ok("faceKey" in face && proxy.faces.some(f=>f.faceKeys.includes(face.faceKey)));
  }
  near(await volume(body),1000);
  const feature=await core.solid.offsetFace(input);
  near(await volume(body),1440);
  near((await body.faces.properties(top)).centroid[2],12);
  await scene.parameters.update(parameter.id,{name:"wall",formula:"-2"});
  near(await volume(body),810);
  near((await body.faces.properties(top)).centroid[2],9);
  assert.ok((await scene.dependencies()).edges.some(e=>e.source===parameter.id && e.target===feature.id));
  const reopened=(await core.scene.open((await scene.save()).file.base64)).scene;
  await reopened.timeline.replay({branch:(await reopened.timeline.status()).branch,after:null});
  near(await volume(await reopened.bodies.get(ref.id)),810);
  await core.solid.offsetFace({faces:[top],distance:"0.5 cm"},{editFeature:feature.id});
  near(await volume(body),1500);
});

test("Offset Face narrows and widens a through hole and rejects a collapsed radius",async t=>{
  const {core,scene}=await startCore(t,"Signed hole offsets");
  const {body}=await block(core,scene,0,10);
  const {profile}=await circle(scene,2,[5,5]);
  await core.solid.extrude(profile,{mode:"cut",length1:10,targets:[body]});
  const faces=await body.faces.all();
  const props=await Promise.all(faces.map(f=>body.faces.properties(f)));
  const wall=faces[props.findIndex(p=>p.surface==="cylinder")]!;
  const feature=await core.solid.offsetFace({faces:[wall],distance:1});
  near(await volume(body),1000-10*Math.PI);
  const edit={editFeature:feature.id};
  await core.solid.offsetFace({faces:[wall],distance:-1},edit);
  near(await volume(body),1000-90*Math.PI);
  for(const d of [2,3])await assert.rejects(core.solid.offsetFace({faces:[wall],distance:d},edit),/collapse/);
  near(await volume(body),1000-90*Math.PI);
});

test("Offset Face applies multiple bodies atomically",async t=>{
  const {core,scene}=await startCore(t,"Offset Face bodies");
  const a=await block(core,scene,0,10),b=await block(core,scene,20,3);
  const faces=await Promise.all([a,b].map(box=>box.feature.faces.endCap1({profile:box.profile}).only()));
  const feature=await core.solid.offsetFace({faces,distance:2});
  assert.deepEqual(feature.affectedSolids.map(b=>b.id).sort(),[a.ref.id,b.ref.id].sort());
  near(await volume(a.body),1200);near(await volume(b.body),500);
  await assert.rejects(core.solid.offsetFace({faces,distance:-4},{editFeature:feature.id}));
  near(await volume(a.body),1200);near(await volume(b.body),500);
  await assert.rejects(core.solid.offsetFace({faces:[],distance:1}),/at least one face/);
});
