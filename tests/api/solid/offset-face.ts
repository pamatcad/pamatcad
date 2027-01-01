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

test("Offset Face preserves a chamfered blind bore interrupted by four ribs",async t=>{
  const {core,scene}=await startCore(t,"Interrupted bore");
  const plane=scene.construction.builtin.planes.xy;
  const ribs=await scene.sketches.create(plane);
  const reach=2.4+Math.sqrt(1.2**2-0.8**2);
  for(const angle of [45,-45]){
    await ribs.primitives.add("rectangle",{from:[0,0],to:[reach,0.8],centered:true,angle});
  }
  for(const x of [-1,1])for(const y of [-1,1]){
    await ribs.primitives.add("circle",{center:[x*reach/Math.SQRT2,y*reach/Math.SQRT2],diameter:2.4});
  }
  await ribs.complete();
  const shaft=await core.solid.extrude(await ribs.regions.all(),{length1:40});
  const ref=shaft.newSolids[0]!,body=await scene.bodies.get(ref.id);
  const flange=await scene.sketches.create(plane);
  const rim=await flange.primitives.add("rectangle",{from:[-4,-4],to:[4,4]});
  await flange.modifyCurves(rim.lines,{type:"fillet",radius:1});
  await flange.complete();
  await core.solid.extrude(await flange.regions.only(),{length1:5,mode:"join"});
  await core.solid.extrude((await circle(scene,1.75)).profile,{length1:30,mode:"cut"});
  const proxy=await scene.getProxyFor(ref);
  const {edge}=proxy.edges.find(e=>e.closed && Math.abs(proxy.edgePoints[3*e.firstPoint+2]!)<1e-7)!;
  await core.solid.chamfer([{edge}],{type:"equalDistance",distance:1.5});
  const all=await body.faces.all();
  const props=await Promise.all(all.map(f=>body.faces.properties(f)));
  const faces=all.filter((_,i)=>{
    const {centroid:[x,y,z],surface}=props[i]!;
    return z>1e-6 && Math.abs(z-30)>1e-6 && surface!=="cone" &&
      (surface!=="cylinder" || Math.hypot(x,y)>1);
  });
  assert.equal(faces.length,22);
  const input={faces,distance:0.1},initial=await volume(body);
  const preview=await core.solid.offsetFace(input,{preview:true});
  const after=await scene.getProxyFor(ref,{preview:true,revision:preview.revision});
  assert.equal(after.faces.length,26);
  for(const f of all)assert.ok("faceKey" in f && after.faces.some(face=>face.faceKeys.includes(f.faceKey)));
  near(await volume(body),initial);
  await core.solid.offsetFace(input);
  // Independent reference from offsetting the exterior before cutting the bore.
  const expected=1215.00347114;
  near(await volume(body),expected);
  const floor=all[props.findIndex(p=>Math.abs(p.centroid[2]-30)<1e-6)]!;
  near((await body.faces.properties(floor)).centroid[2],30);
  const chamfer=props.findIndex(p=>p.surface==="cone");
  near((await body.faces.properties(all[chamfer]!)).areaMm2,props[chamfer]!.areaMm2);
  const wall=all[props.findIndex(p=>p.surface==="cylinder" && Math.hypot(p.centroid[0],p.centroid[1])<1)]!;
  // Full wall up to the shoulder, then four arcs bounded by the widened ribs.
  near((await body.faces.properties(wall)).areaMm2,
    1.75*(2*Math.PI*(5.1-1.5)+8*Math.asin(0.9/1.75)*(30-5.1)));
  const reopened=(await core.scene.open((await scene.save()).file.base64)).scene;
  assert.ok((await reopened.timeline.replay({branch:"main",after:null})).success);
  near(await volume(await reopened.bodies.get(ref.id)),expected);
});
