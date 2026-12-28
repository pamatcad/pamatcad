import assert from "node:assert/strict";
import { test } from "node:test";
import { startCore } from "../../support/core.js";
import { unzipSync, zipSync } from "fflate";
import { block, circle, near } from "../../support/extrude.js";

test("Scale preserves the placed mesh center, triangle order, regions and construction", async t => {
  const {core,scene}=await startCore(t,"Scale");
  const box=await block(core,scene,0,10);
  const body=(await core.mesh.tessellate({bodies:[box.ref]})).newMeshes![0]!;
  await core.mesh.move({sceneId:scene.id,bodies:[body],translation:[20,-5,2],rotation:[0,0,30]});
  await core.mesh.pointsToPlane({sceneId:scene.id,points:[[0,0,1],[1,0,1],[0,1,1]]});
  const planes=(await scene.construction.list()).planes;
  const before=await scene.getProxyFor(body);
  const centers=[0,1,2].map(axis=>{
    const coords=before.positions.filter((_,i)=>i%3===axis);
    return (Math.min(...coords)+Math.max(...coords))/2;
  });
  const input={body,multiplier:"1 + 1"};
  await assert.rejects(core.mesh.scale({body:box.ref,multiplier:2}));
  for (const multiplier of [-1,0]) await assert.rejects(core.mesh.scale({body,multiplier}));
  const preview=await core.mesh.scale(input,{preview:true});
  assert.ok("revision" in preview);
  const draft=await scene.getProxyFor(body,{preview:true,revision:preview.revision});
  await scene.discardPreview();
  assert.deepEqual((await scene.getProxyFor(body)).positions,before.positions);
  const feature=await core.mesh.scale(input);
  assert.ok("id" in feature && feature.operation.type==="meshScale");
  const after=await scene.getProxyFor(body);
  assert.deepEqual(after.positions,draft.positions);
  assert.deepEqual(after.triangles,before.triangles);
  after.positions.forEach((v,i)=>near(v,2*before.positions[i]!-centers[i%3]!,1e-5));
  near(after.regions!.items[0]!.areaMm2,4*before.regions!.items[0]!.areaMm2);
  assert.deepEqual((await scene.construction.list()).planes,planes);
  await scene.history.undo();
  assert.deepEqual((await scene.getProxyFor(body)).positions,before.positions);
  await scene.history.redo();
  await core.mesh.scale({body,multiplier:3},{editFeature:feature.id});
  assert.ok((await scene.timeline.replay({branch:"main",after:null})).success);
  const {scene:opened}=await core.scene.open((await scene.save()).file.base64);
  const restored=await opened.getProxyFor({...body,sceneId:opened.id});
  near(restored.regions!.items[0]!.areaMm2,9*before.regions!.items[0]!.areaMm2);
});

test("Independent Scale uses explicit factors and preserves the mesh frame through replay", async t => {
  const {core,scene}=await startCore(t,"Independent scale");
  const box=await block(core,scene,0,10);
  const body=(await core.mesh.tessellate({bodies:[box.ref]})).newMeshes![0]!;
  await core.mesh.move({sceneId:scene.id,bodies:[body],translation:[12,7,-6],rotation:[0,0,30]});
  const before=await scene.getProxyFor(body);
  const width=await scene.parameters.add({name:"widen",unit:"scalar",formula:"3 / 2"});
  const multiplier={x:"parameters[widen]",y:1,z:0.8};
  for (const bad of [{x:2,y:1},[2,1,1],{...multiplier,x:0},{...multiplier,z:-1}]) {
    await assert.rejects(core.mesh.scale({body,multiplier:bad as typeof multiplier}));
  }
  await assert.rejects(core.mesh.scale({body,multiplier:1,coordinateSystem:"mesh"}));
  const preview=await core.mesh.scale({body,multiplier},{preview:true});
  assert.ok("revision" in preview && preview.operation.type==="meshScale");
  const world=await scene.getProxyFor(body,{preview:true,revision:preview.revision});
  const {center}=preview.operation.guide!;
  world.positions.forEach((v,i)=>{
    const c=center[i%3]!;
    near(v,c+(before.positions[i]!-c)*[1.5,1,0.8][i%3]!,1e-5);
  });
  await scene.discardPreview();
  const local={body,multiplier,coordinateSystem:"mesh" as const};
  const scaled=await core.mesh.scale(local);
  assert.ok("id" in scaled && scaled.operation.type==="meshScale");
  const after=await scene.getProxyFor(body);
  const u=[Math.sqrt(3)/2,0.5];
  for (let i=0;i<before.positions.length;i+=3) {
    const x=before.positions[i]!-center[0], y=before.positions[i+1]!-center[1];
    const stretch=(u[0]!*x+u[1]!*y)*0.5;
    near(after.positions[i]!,before.positions[i]!+stretch*u[0]!,1e-5);
    near(after.positions[i+1]!,before.positions[i+1]!+stretch*u[1]!,1e-5);
    near(after.positions[i+2]!,world.positions[i+2]!,1e-5);
  }
  assert.deepEqual(after.triangles,before.triangles);
  assert.deepEqual(after.regions!.triangleRegions,before.regions!.triangleRegions);
  const areas=after.regions!.items.map(r=>Math.round(r.areaMm2)).sort((a,b)=>a-b);
  assert.deepEqual(areas,[80,80,120,120,150,150]);
  await scene.history.undo();
  assert.deepEqual((await scene.getProxyFor(body)).positions,before.positions);
  await scene.history.redo();
  assert.ok((await scene.dependencies()).edges.some(e=>e.source===width.id && e.target===scaled.id));
  await scene.parameters.update(width.id,{name:"stretch",formula:2});
  const resized=(await scene.getProxyFor(body)).regions!;
  near(resized.items.reduce((sum,r)=>sum+r.areaMm2,0),880);
  await core.mesh.scale({body,multiplier:{x:1,y:2,z:1}});
  const again=await core.mesh.scale({...local,multiplier:{x:2,y:1,z:1}});
  assert.ok(again.operation.type==="meshScale");
  near(again.operation.guide!.axes[0][1],0.5);
  const final=await scene.getProxyFor(body);
  assert.ok((await scene.timeline.replay({branch:"main",after:null})).success);
  assert.deepEqual((await scene.getProxyFor(body)).positions,final.positions);
  const archive=unzipSync(Buffer.from((await scene.save()).file.base64,"base64"));
  for (const cached of [true,false]) {
    if (!cached) delete archive["scene.json"];
    const {scene:opened}=await core.scene.open(Buffer.from(zipSync(archive)).toString("base64"));
    const proxy=await opened.getProxyFor({...body,sceneId:opened.id});
    assert.deepEqual(proxy.positions,final.positions);
    assert.deepEqual(proxy.regions!.triangleRegions,final.regions!.triangleRegions);
    await opened.close();
  }
});

test("Independent Scale refits round surfaces without relabeling triangles", async t => {
  const {core,scene}=await startCore(t,"Scaled cylinder");
  const solid=await core.solid.extrude((await circle(scene,5)).profile,{length1:12});
  const body=(await core.mesh.tessellate({bodies:solid.newSolids})).newMeshes![0]!;
  const source=(await scene.getProxyFor(body)).regions!;
  const side=source.items.find(r=>r.surface==="cylinder")!;
  const round=await core.mesh.scale({body,multiplier:{x:2,y:2,z:3}});
  assert.ok("id" in round);
  const scaled=(await scene.getProxyFor(body)).regions!;
  near(scaled.items.find(r=>r.id===side.id)!.radius!,10,1e-4);
  await core.mesh.scale({body,multiplier:{x:2,y:1,z:3}},{editFeature:round.id});
  const stretched=(await scene.getProxyFor(body)).regions!;
  assert.deepEqual(stretched.triangleRegions,source.triangleRegions);
  const wall=stretched.items.find(r=>r.id===side.id)!;
  assert.equal(wall.surface,"smooth");
  assert.equal(wall.radius,null);
  assert.deepEqual(wall.circles,[]);
  assert.equal(wall.origin,side.origin);
});

test("Calibrate averages individual ratios and replays fixed measurements", async t => {
  const {core,scene}=await startCore(t,"Calibrate");
  const box=await block(core,scene,0,10);
  const body=(await core.mesh.tessellate({bodies:[box.ref]})).newMeshes![0]!;
  const before=await scene.getProxyFor(body);
  const a: import("@pamatcad/sdk").MeshDistance={start:[0,0,0],end:[10,0,0],length:"2 cm"};
  const b: typeof a={start:[0,0,0],end:[0,20,0],length:20};
  for (const distances of [[],[{...a,end:a.start}],[{...b,length:-1}]]) {
    await assert.rejects(core.mesh.calibrate({body,distances}));
  }
  const input={body,distances:[a,b]};
  const preview=await core.mesh.calibrate(input,{preview:true});
  assert.ok("revision" in preview && preview.operation.type==="meshCalibrate");
  near(preview.operation.resolved![0][0],1.5);
  await scene.discardPreview();
  const op=await core.mesh.calibrate(input);
  assert.ok("id" in op && op.operation.type==="meshCalibrate");
  const after=await scene.getProxyFor(body);
  near(after.regions!.items[0]!.areaMm2,2.25*before.regions!.items[0]!.areaMm2);
  await scene.history.undo();
  assert.deepEqual((await scene.getProxyFor(body)).positions,before.positions);
  await scene.history.redo();
  assert.ok((await scene.timeline.replay({branch:"main",after:null})).success);
  const {scene:opened}=await core.scene.open((await scene.save()).file.base64);
  assert.deepEqual((await opened.getProxyFor({...body,sceneId:opened.id})).positions,after.positions);
});

test("Orient maps three perpendicular references by rotation, with optional plane copies and origin", async t => {
  const {core,scene}=await startCore(t,"Orient");
  const box=await block(core,scene,0,10);
  const body=(await core.mesh.tessellate({bodies:[box.ref]})).newMeshes![0]!;
  const before=await scene.getProxyFor(body);
  const {xy,xz,yz}=scene.construction.builtin.planes;
  const pivot:[number,number,number]=[5,7,11];
  const refs=[];
  for(const reference of [yz,xy,xz]) {
    const feature=await core.mesh.pointsToParallelPlane({sceneId:scene.id,reference,points:[pivot]});
    assert.ok("id" in feature);
    refs.push({sceneId:scene.id,id:feature.id});
  }
  const input={body,xy:refs[0]!,xz:refs[1]!,yz:refs[2]!};
  await assert.rejects(core.mesh.orient({...input,xy:input.yz}));
  const tilted=await core.mesh.pointsToPlane({sceneId:scene.id,points:[[1,0,0],[0,1,0],[0,0,1]]});
  assert.ok("id" in tilted);
  await assert.rejects(core.mesh.orient({...input,xy:{sceneId:scene.id,id:tilted.id}}));
  const preview=await core.mesh.orient(input,{preview:true});
  assert.ok("revision" in preview && preview.operation.type==="meshOrient");
  assert.deepEqual(preview.operation.planes,[]);
  for (const [i,row] of preview.operation.resolved!.entries()) {
    near(row[0]*5 + row[1]*7 + row[2]*11 + row[3],pivot[i]!);
  }
  await scene.discardPreview();
  const original=(await scene.construction.list()).planes;
  const oriented=await core.mesh.orient({...input,copyConstruction:true,moveToOrigin:true});
  assert.ok("id" in oriented && oriented.operation.type==="meshOrient");
  const after=await scene.getProxyFor(body);
  // X follows -Y, Z follows X, and Y is derived from Z cross X.
  after.positions.forEach((v,i)=>{
    const j=i-i%3;
    near(v,[7-before.positions[j+1]!,11-before.positions[j+2]!,before.positions[j]!-5][i%3]!,1e-5);
  });
  const planes=(await scene.construction.list()).planes;
  assert.deepEqual(planes.slice(0,original.length),original);
  assert.equal(planes.length,original.length+3);
  assert.deepEqual((await scene.timeline.status()).orientedSources?.sort(),refs.map(r=>r.id).sort());
  planes.slice(-3).forEach(({frame},i)=>{
    frame.origin.forEach(x=>near(x,0));
    near(Math.abs(frame.normal[2-i]!),1);
  });
  await scene.history.undo();
  assert.deepEqual((await scene.construction.list()).planes,original);
  assert.equal((await scene.timeline.status()).orientedSources,undefined);
  await scene.history.redo();
  assert.ok((await scene.timeline.replay({branch:"main",after:null})).success);
  const {scene:opened}=await core.scene.open((await scene.save()).file.base64);
  assert.deepEqual((await opened.getProxyFor({...body,sceneId:opened.id})).positions,after.positions);
  assert.deepEqual((await opened.construction.list()).planes.slice(-3).map(p=>p.frame),planes.slice(-3).map(p=>p.frame));
  await core.mesh.orient({...input,flipX:true},{editFeature:oriented.id});
  assert.equal((await scene.construction.list()).planes.length,original.length);
});
