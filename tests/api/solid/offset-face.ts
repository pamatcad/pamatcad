import assert from "node:assert/strict";
import { test } from "node:test";
import { startCore } from "../../support/core.js";
import { block, circle, near, volume } from "../../support/extrude.js";
import { slotPlate } from "../../support/fillet.js";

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

test("Offset Face moves a tangent slot consistently across drag reversals and wall toggles",async t=>{
  const {core}=await startCore(t,"Offset Face tangent walls");
  const {scene,ref,body,feature,profile,rim}=await slotPlate(core);
  const top=await feature.faces.endCap1({profile}).only();
  const end=await feature.faces.sideFaces1({profile,edge:rim.curves[0]!}).only();
  const wall=await feature.faces.sideFaces1({profile,edge:rim.curves[3]!}).only();
  const length=(await body.faces.properties(wall)).areaMm2/5;
  const initial=await volume(body);
  for(const picks of [[wall],[wall,end],[end,wall],[end],[wall,end,top],[wall]]){
    for(const distance of [2,-1,2]){
      const preview=await core.solid.offsetFace({faces:picks,distance},{preview:true});
      assert.equal(preview.operation.inputs.faces.length,picks.length);
      const proxy=await scene.getProxyFor(ref,{preview:true,revision:preview.revision});
      const xs=proxy.vertices.filter(v=>Math.abs(v.position[1])<4).map(v=>v.position[0]);
      near(Math.max(...xs)-Math.min(...xs),2*(3-distance));
      near(Math.max(...proxy.vertices.map(v=>v.position[2])),5+(picks.includes(top)?distance:0));
      await scene.discardPreview();
    }
  }
  await assert.rejects(core.solid.offsetFace({faces:[wall],distance:3}),/collapse/);
  near(await volume(body),initial);
  await core.solid.offsetFace({faces:[wall],distance:2});
  // The slot radius shrinks from 3 to 1 along the whole 5 mm depth.
  const expected=initial+5*(4*length+8*Math.PI);
  near(await volume(body),expected);
  near((await body.faces.properties(end)).areaMm2,5*Math.PI);
  const reopened=(await core.scene.open((await scene.save()).file.base64)).scene;
  await reopened.timeline.replay({branch:(await reopened.timeline.status()).branch,after:null});
  near(await volume(await reopened.bodies.get(ref.id)),expected);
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
