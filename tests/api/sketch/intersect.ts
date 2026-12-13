import assert from "node:assert/strict";
import { test } from "node:test";
import { CoreError, type Scene, type SketchSupport } from "@pamatcad/sdk";
import { startCore } from "../../support/core.js";
import { near, volume } from "../../support/extrude.js";

async function path(scene: Scene, plane: SketchSupport, points: [number,number][]) {
  const s = await scene.sketches.create(plane);
  for (let i=1; i<points.length; i++) await s.primitives.add("line", {from:points[i-1]!, to:points[i]!});
  await s.complete();
  return {sketch:s.reference};
}

test("Intersect Sketch: partial overlap, preview, source edit, Sweep, replay and reopen", async t => {
  const {core,scene} = await startCore(t,"Spatial path");
  const {xy,xz,yz} = scene.construction.builtin.planes;
  const top = await scene.sketches.create(xy);
  const line = await top.primitives.add("line",{from:[0,0],to:[10,0]});
  const helper = await top.primitives.add("line",{from:[1,5],to:[6,5]});
  await top.construction(helper.curves,true);
  await top.complete();
  const first = {sketch:top.reference};
  const second = await path(scene,xz,[[-2,0],[12,0]]);
  const preview = await scene.sketches.intersect({first:{...first,curves:line.curves},second},{preview:true});
  assert.equal(preview.sketch.spatial,true);
  assert.equal((await scene.timeline.list()).length,2);
  const result = await scene.sketches.intersect({first,second});
  const proxy = await scene.sketches.getProxy(result.id);
  assert.equal(proxy.curves.length,1);
  assert.deepEqual(proxy.curves[0]!.points.map(p=>Math.round(p[0])).sort((a,b)=>a-b), [0,10]);
  assert.deepEqual(proxy.regions,[]);
  const section = await scene.sketches.create(yz);
  await section.primitives.add("circle",{center:[0,0],diameter:2}); await section.complete();
  const sweep = await core.solid.sweep(await section.regions.only(),{curves:[{type:"sketch",curve:proxy.curves[0]!.entity}]});
  const id = sweep.newSolids[0]!.id;
  near(await volume(await scene.bodies.get(id)),10*Math.PI,1e-5);
  await top.edit(); await top.drag(line.points[1]!,[9,0]); await top.complete();
  await scene.timeline.seek((await scene.timeline.status()).head);
  near(await volume(await scene.bodies.get(id)),9*Math.PI,1e-5);
  const saved = await scene.save();
  const restored = (await core.scene.open(saved.file.base64)).scene;
  for (const model of [scene,restored]) {
    assert.equal((await model.sketches.getProxy(result.id)).curves.length,1);
    const replay = await model.timeline.replay({branch:(await model.timeline.status()).branch,after:null});
    assert.ok(replay.success);
    near(await volume(await model.bodies.get(id)),9*Math.PI,1e-5);
  }
});

test("Intersect Sketch: sweep a circle along the intersection of two fit splines", async t => {
  const {core,scene} = await startCore(t,"Spatial spline Sweep");
  const {xz,xy} = scene.construction.builtin.planes;
  const side = await scene.sketches.create(xz);
  const first = await side.primitives.add("spline",{fit:true,points:[
    [1.5373673349056542,0.27262676886348197],
    [3.325913915094336,6.443101415089897],
    [19.962337853773583,8.130601415089897],
    [26.506264740566028,12.237470518863484],
    [28.663841391509433,19.85532134433518]
  ]});
  await side.complete();
  const top = await scene.sketches.create(xy);
  const second = await top.primitives.add("spline",{fit:true,points:[
    [1.3872346698113152,5.672317216981134],
    [1.885392099056597,13.072597287735851],
    [5.844339622641499,12.005748820754723],
    [6.076282429245277,5.632738797169817],
    [12.223982900943389,3.5483490566037794],
    [15.129127358490557,10.601931014150948],
    [19.008918042452816,15.06655365566038],
    [29.21258977939734,12.66699348426136],
    [30.11145199367089,6.373706435732958]
  ]});
  // The last three fit points have manually adjusted tangents.
  const nodes = (await top.state()).splines[0]!.fitPoints;
  await top.drag(nodes[6]!.incoming!,[17.041151702525475,14.943314157356564]);
  await top.drag(nodes[6]!.outgoing!,[21.042070901392872,15.193888254909595]);
  await top.drag(nodes[7]!.incoming!,[28.265880166215695,14.470785477893525]);
  await top.drag(nodes[7]!.outgoing!,[30.010378664001266,11.146944271049062]);
  await top.drag(nodes[8]!.incoming!,[30.08381343235014,8.090171647997106]);
  await top.complete();
  const intersection = await scene.sketches.intersect({
    first:{sketch:side.reference,curves:[first.curves[0]!]},
    second:{sketch:top.reference,curves:[second.curves[0]!]}
  });
  const {curves} = await scene.sketches.getProxy(intersection.id);
  assert.equal(curves.length,1);
  const spine = {curves:[{type:"sketch" as const,curve:curves[0]!.entity}]};
  const plane = await scene.construction.create({type:"pathPlane",path:spine,percentage:0});
  assert.ok("id" in plane);
  const section = await scene.sketches.create({sceneId:scene.id,id:plane.id});
  const radius = 0.8518848239032947;
  const circle = await section.primitives.add("circle",{center:[0,0],diameter:2*radius});
  await section.complete();
  const profile = await section.regions.only();
  const area = Math.PI*radius**2;
  const length = 54.4919028317; // Arc length of the original intersection in mm.
  const expected = area*length;
  const preview = await core.solid.sweep(profile,spine,{},{preview:true});
  near(preview.newSolidProperties[0]!.volume.value,expected,1e-4);
  assert.deepEqual(await scene.bodies.all(),[]);
  const sweep = await core.solid.sweep(profile,spine);
  assert.equal(sweep.newSolids.length,1);
  const body = await scene.bodies.get(sweep.newSolids[0]!.id);
  near(await volume(body),expected,1e-4);
  const cap = await sweep.faces.endCap1({profile}).only();
  near((await body.faces.properties(cap)).areaMm2,area,1e-5);
  const faces = await body.faces.all();
  assert.equal(faces.length,3);
  const wall = await sweep.faces.sideFaces1({profile,edge:circle.curves[0]!}).only();
  near((await body.faces.properties(wall)).areaMm2,2*Math.PI*radius*length,1e-4);
  const {scene:restored} = await core.scene.open((await scene.save()).file.base64);
  try {
    const savedBody = await restored.bodies.get(body.id);
    near(await volume(savedBody),expected,1e-4);
    const replay = await restored.timeline.replay({branch:"main",after:null});
    assert.ok(replay.success);
    near(await volume(savedBody),expected,1e-4);
    assert.deepEqual((await savedBody.faces.all()).map(f=>({...f,sceneId:scene.id})),faces);
  } finally { await restored.close(); }

  const start = await sweep.faces.startCap({profile})!.only();
  const shell = {body:sweep.newSolids[0]!,faces:[start,cap],thickness:0.2};
  await assert.rejects(core.solid.shell({...shell,thickness:2}),/collapse/);
  const hollow = await core.solid.shell(shell,{preview:true});
  assert.deepEqual(hollow.affectedSolids,[shell.body]);
  assert.deepEqual(await body.faces.all(),faces);
  await core.solid.shell(shell);
  const bore = radius-shell.thickness;
  const rim = area-Math.PI*bore**2;
  const tube = await body.faces.all();
  assert.equal(tube.length,4);
  near(await volume(body),rim*length,1e-4);
  for (const end of shell.faces) near((await body.faces.properties(end)).areaMm2,rim,1e-5);
  near((await body.faces.properties(wall)).areaMm2,2*Math.PI*radius*length,1e-4);
  const areas = await Promise.all(tube.map(async f=>(await body.faces.properties(f)).areaMm2));
  near(areas.sort((a,b)=>a-b)[2]!,2*Math.PI*bore*length,1e-4);
  // The evaluated tube exceeds the native WebSocket's 1 MiB request limit.
  const saved = await scene.save();
  const reopened = process.env.PAMATCAD_TEST_RUNTIME==="wasm"
    ? (await core.scene.open(saved.file.base64)).scene : scene;
  const result = await reopened.bodies.get(body.id);
  near(await volume(result),rim*length,1e-4);
  assert.ok((await reopened.timeline.replay({branch:"main",after:sweep.id})).success);
  near(await volume(result),rim*length,1e-4);
  assert.deepEqual((await result.faces.all()).map(f=>({...f,sceneId:scene.id})),tube);
  if (reopened!==scene) await reopened.close();
});

test("Intersect Sketch: serpentine spline and rising side view",async t=>{
  const {scene} = await startCore(t,"Serpentine");
  const {xy,xz} = scene.construction.builtin.planes;
  const a=await scene.sketches.create(xy);
  await a.primitives.add("spline",{points:[[0,0],[3,4],[6,-4],[9,4],[12,-4],[15,0]],fit:true}); await a.complete();
  const b=await scene.sketches.create(xz);
  await b.primitives.add("spline",{points:[[-2,0],[4,2],[9,2],[14,8],[18,10]],fit:true}); await b.complete();
  const input={first:{sketch:a.reference},second:{sketch:b.reference}};
  const result=await scene.sketches.intersect(input);
  const proxy=await scene.sketches.getProxy(result.id);
  const points=proxy.curves.flatMap(c=>c.points);
  assert.ok(points.some(p=>p[1]>3) && points.some(p=>p[1]<-3) && points.some(p=>p[2]>7));
  const edit=await scene.sketches.intersect(input,{editFeature:result.id});
  assert.equal(edit.id,result.id);
});

test("Intersect Sketch: circles, ellipses, arcs and an inclined plane",async t=>{
  const {scene}=await startCore(t,"Closed intersection");
  const {xy}=scene.construction.builtin.planes;
  const plane=await scene.construction.create({type:"anglePlane",line:{type:"construction",axis:scene.construction.builtin.axes.x},referencePlane:xy,angle:60});
  assert.ok("id" in plane);
  const second=await path(scene,{sceneId:scene.id,id:plane.id},[[-20,0],[20,0]]);
  for(const kind of ["circle","ellipse","arc"] as const){
    const s=await scene.sketches.create(xy);
    if(kind==="circle")await s.primitives.add(kind,{center:[0,0],diameter:10});
    if(kind==="ellipse")await s.primitives.add(kind,{center:[0,0],major:6,minor:3});
    if(kind==="arc")await s.primitives.add(kind,{center:[0,0],radius:5,start:0,end:180});
    await s.complete();
    const f=await scene.sketches.intersect({first:{sketch:s.reference},second});
    const points=(await scene.sketches.getProxy(f.id)).curves.flatMap(c=>c.points);
    assert.ok(points.some(p=>Math.abs(p[2])>1));
    const gap=Math.hypot(...points[0]!.map((n,i)=>n-points.at(-1)![i]!));
    if(kind==="arc")assert.ok(gap>9);else near(gap,0,1e-6);
  }
});

test("Intersect Sketch: invalid projections and self-intersections are atomic",async t=>{
  const {scene}=await startCore(t,"Invalid paths");
  const {xy,xz}=scene.construction.builtin.planes;
  const side=await path(scene,xz,[[-1,0],[11,0]]);
  const top=await path(scene,xy,[[0,0],[10,0]]);
  const crossed=await path(scene,xy,[[0,0],[10,10],[0,10],[10,0]]);
  const spline=await scene.sketches.create(xy);
  await spline.primitives.add("spline",{points:[[0,0],[9,9],[0,9],[9,0]],fit:true}); await spline.complete();
  const beyond=await path(scene,xy,[[12,0],[13,1]]);
  const separate=await path(scene,xy,[[0,0],[15,0],[15,5],[0,5]]);
  const retraced=await path(scene,xy,[[0,0],[10,0],[5,0]]);
  const branches=await path(scene,xy,[[0,0],[5,0],[10,0],[5,0],[5,5]]);
  const other=(await scene.sketches.getProxy(top.sketch.id)).curves[0]!.entity;
  const upright=await path(scene,xy,[[5,-2],[5,4]]);
  const vertical=await path(scene,xz,[[5,1],[5,8]]);
  const before=await scene.timeline.list();
  await assert.rejects(scene.sketches.intersect({first:upright,second:vertical}), /overlap/);
  for(const first of [side,crossed,{sketch:spline.reference},beyond,separate,retraced,branches,{...top,curves:[]},{...crossed,curves:[other]}]){
    await assert.rejects(scene.sketches.intersect({first,second:side}),e=> e instanceof CoreError && e.details?.code==="INVALID_PARAMETER");
    assert.deepEqual(await scene.timeline.list(),before);
  }
  await scene.sketches.intersect({first:top,second:side});
});

test("Intersect Sketch: a multi-edge path can double back over a rising side view", async t => {
  const {scene} = await startCore(t,"Returning path");
  const {xy,xz} = scene.construction.builtin.planes;
  const first = await path(scene,xy,[[0,0],[8,0],[8,2],[2,2],[2,4],[10,4]]);
  const second = await path(scene,xz,[[-1,-1],[11,11]]);
  const f = await scene.sketches.intersect({first,second});
  const proxy = await scene.sketches.getProxy(f.id);
  assert.equal(proxy.curves.length,5);
  for (const p of proxy.curves.flatMap(c=>c.points)) near(p[0],p[2],1e-6);
  const third = await path(scene,xz,[[0,0],[6,0],[6,2],[0,2]]);
  const before = await scene.timeline.list();
  await assert.rejects(scene.sketches.intersect({first,second:third},{preview:true}), /branch|overlap|connected|intersect/i);
  assert.deepEqual(await scene.timeline.list(),before);
});

test("Intersect Sketch: removing a source after creation and reopening preserves the derived sketch", async t => {
  const {core,scene}=await startCore(t,"Intersection visibility");
  const {xy,xz}=scene.construction.builtin.planes;
  const first=await path(scene,xy,[[0,0],[10,2]]);
  const second=await path(scene,xz,[[0,0],[10,5]]);
  const {id}=await scene.sketches.intersect({first,second});
  const result=await scene.sketches.getProxy(id);
  await scene.remove([{type:"sketch",id:first.sketch.id}]);
  const opened=(await core.scene.open((await scene.save()).file.base64)).scene;
  assert.deepEqual((await opened.sketches.getProxy(id)).curves[0]!.points,result.curves[0]!.points);
  await opened.remove([{type:"sketch",id}]);
  await assert.rejects(opened.sketches.getProxy(id));
  await opened.history.undo();
  assert.equal((await opened.sketches.getProxy(id)).curves.length,1);
});

test("Intersect Sketch: a crossing introduced during an edit fails the feature until repaired", async t => {
  const {scene}=await startCore(t,"Repair intersection");
  const {xy,xz}=scene.construction.builtin.planes;
  const s=await scene.sketches.create(xy);
  await s.primitives.add("line",{from:[0,0],to:[10,10]});
  await s.primitives.add("line",{from:[10,10],to:[0,10]});
  const end=await s.primitives.add("line",{from:[0,10],to:[-2,5]});
  await s.complete();
  const second=await path(scene,xz,[[-5,1],[12,1]]);
  const f=await scene.sketches.intersect({first:{sketch:s.reference},second});
  const head=(await scene.timeline.status()).head;
  await s.edit(); await s.drag(end.points[1]!,[10,0]); await s.complete();
  const status=await scene.timeline.seek(head);
  assert.ok(status.branches.find(b=>b.id===status.branch)?.diagnostics.some(d=>d.feature===f.id && d.kind==="failed"));
  await assert.rejects(scene.sketches.getProxy(f.id));
  await s.edit(); await s.drag(end.points[1]!,[-2,5]); await s.complete();
  await scene.timeline.seek(head);
  assert.equal((await scene.sketches.getProxy(f.id)).curves.length,3);
});
