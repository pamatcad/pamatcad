import assert from "node:assert/strict";
import { test } from "node:test";
import { Core, WebSocketTransport } from "@pamatcad/sdk";
import { mkdtemp, writeFile, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Method, Parameters, ConstructionPath, Scene, SweepOrientation, SweepParameters } from "@pamatcad/sdk";
import { startCore } from "../../support/core.js";
import { circle, rectangle, near, volume } from "../../support/extrude.js";
import { reportedSweep } from "../../support/sweep.js";

async function path(scene: Scene, points: [number,number][] = [[0,0],[0,20]]): Promise<ConstructionPath> {
  const sketch=await scene.sketches.create(scene.construction.builtin.planes.xz);
  const curves: ConstructionPath["curves"]=[];
  for(let i=1;i<points.length;i++){const line=await sketch.primitives.add("line",{from:points[i-1]!,to:points[i]!});curves.push({type:"sketch",curve:line.curves[0]!});}
  await sketch.complete();return {curves};
}

for(const endPercent of [50,100,200]) test(`sweep percentage ${endPercent}: exact caps, volume, preview and repeatability`,async t=>{
  const {core,scene}=await startCore(t,"Sweep taper");
  const {profile,edge}=await circle(scene,2);const spine=await path(scene),k=endPercent/100;
  const options: SweepParameters={section:{type:"scale",endPercent}};
  const expected=Math.PI*4*20*(1+k+k*k)/3;
  const preview=await core.solid.sweep(profile,spine,options,{preview:true});near(preview.newSolidProperties[0]!.volume.value,expected,1e-3);
  assert.equal((await scene.bodies.all()).length,0);
  const evaluations=(await scene.cache.breakdown()).modelingEvaluations;
  const f=await core.solid.sweep(profile,spine,options),body=await scene.bodies.get(f.newSolids[0]!.id);
  assert.equal((await scene.cache.breakdown()).modelingEvaluations,evaluations);
  near(await volume(body),expected,1e-3);
  const cap=await f.faces.endCap1({profile}).only();near((await body.faces.properties(cap)).areaMm2,4*Math.PI*k*k,1e-4);
  near((await body.faces.properties(cap)).centroid[2],20);
  assert.ok((await f.faces.sideFaces1({profile,edge}).all()).length);
  for(let i=0;i<2;i++){await scene.timeline.replay({branch:(await scene.timeline.status()).branch,after:null});near(await volume(await scene.bodies.get(body.id)),expected,1e-3);}
});

test("sweep constant frame modes and initial rotation preserve a straight rectangular volume",async t=>{
  const {core,scene}=await startCore(t,"Sweep frames");const {profile}=await rectangle(scene,[-2,-1],[2,1]);const spine=await path(scene);
  const modes:SweepOrientation[]=[{type:"correctedFrenet"},{type:"frenet"},{type:"fixedFrame"},{type:"fixedBinormal",axis:{type:"construction",axis:scene.construction.builtin.axes.x}},{type:"discrete"}];
  for(const orientation of modes){const p=await core.solid.sweep(profile,spine,{orientation,placement:{rotation:30}},{preview:true});near(p.newSolidProperties[0]!.volume.value,160,1e-4);}
});

test("sweep retains annular holes and planar face profiles",async t=>{
  const {core,scene}=await startCore(t,"Sweep holes");const sketch=await scene.sketches.create(scene.construction.builtin.planes.xy);
  await sketch.primitives.add("circle",{center:[0,0],diameter:6});await sketch.primitives.add("circle",{center:[0,0],diameter:2});await sketch.complete();
  const spine=await path(scene);const profiles=await sketch.regions.all();
  const ring=(await scene.sketches.getProxy(sketch.id)).regions!.find(r=>r.holes.length===1)!.region;assert.ok(ring);
  const f=await core.solid.sweep(ring,spine);near(await volume(await scene.bodies.get(f.newSolids[0]!.id)),160*Math.PI,1e-4);
  const cap=await f.faces.endCap1({profile:ring}).only();
  const next=await core.solid.sweep(cap,await path(scene,[[0,20],[0,30]]));near(await volume(await scene.bodies.get(next.newSolids[0]!.id)),80*Math.PI,1e-4);
});

test("sweep sections interpolate explicit path stations and reject invalid percentages atomically",async t=>{
  const {core,scene}=await startCore(t,"Sweep sections");const a=await circle(scene,2),b=await circle(scene,1),c=await circle(scene,3);const spine=await path(scene);
  const f=await core.solid.sweep(a.profile,spine,{section:{type:"sections",sections:[{profile:b.profile,percentage:50},{profile:c.profile,percentage:100}]}});
  const body=await scene.bodies.get(f.newSolids[0]!.id);near((await body.faces.properties(await f.faces.endCap1({profile:a.profile}).only())).areaMm2,9*Math.PI,1e-3);assert.ok(await volume(body)>0);
  const before=await scene.timeline.list();
  for(const endPercent of [0,-5])await assert.rejects(core.solid.sweep(a.profile,spine,{section:{type:"scale",endPercent}}),/positive percentage/);
  await assert.rejects(core.solid.sweep(a.profile,spine,{section:{type:"sections",sections:[{profile:b.profile,percentage:50}]}}),/final section/);
  assert.deepEqual(await scene.timeline.list(),before);
});

test("sweep guide modes and surface support build real solids",async t=>{
  const {core,scene}=await startCore(t,"Sweep guide and support");const {profile}=await circle(scene,1,[2,0]),spine=await path(scene),guide=await path(scene,[[3,0],[3,20]]);
  for(const contact of ["none","contact","border"] as const)for(const correspondence of ["length","normalPlane"] as const){
    const p=await core.solid.sweep(profile,spine,{orientation:{type:"guide",path:guide,contact,correspondence}},{preview:true});assert.ok(Math.abs(p.newSolidProperties[0]!.volume.value-20*Math.PI)<1e-3, `${contact}/${correspondence}: ${p.newSolidProperties[0]!.volume.value}`);
    const mesh=await scene.getProxyFor(p.newSolids[0]!,{preview:true,revision:p.revision});assert.ok(mesh.triangles.length);
    for(let i=0;i<mesh.positions.length;i+=3){const z=mesh.positions[i+2]!,r=Math.hypot(mesh.positions[i]!-2,mesh.positions[i+1]!);assert.ok(r<1.00001);if(z>1e-5&&z<20-1e-5)near(r,1,1e-5);}
  }
  await assert.rejects(core.solid.sweep(profile,spine,{orientation:{type:"guide",path:await path(scene,[[5,0],[5,20]]),contact:"contact"}}));
  await assert.rejects(core.solid.sweep(profile,spine,{orientation:{type:"guide",path:guide},section:{type:"scale",endPercent:50}}),/cannot use independent/);
  const base=await rectangle(scene,[0,0],[10,10]);const box=await core.solid.extrude(base.profile,{length1:20}),body=await scene.bodies.get(box.newSolids[0]!.id);
  const faces=await body.faces.all();const support=[];
  for(const f of faces){const properties=await body.faces.properties(f);if(Math.abs(properties.centroid[1])<1e-7)support.push(f);}
  assert.equal(support.length,1);
  const onFace=await path(scene,[[5,0],[5,20]]);const p=await circle(scene,1,[5,0]);
  const swept=await core.solid.sweep(p.profile,onFace,{orientation:{type:"supportSurface",faces:support}});near(await volume(await scene.bodies.get(swept.newSolids[0]!.id)),20*Math.PI,1e-3);
  await assert.rejects(core.solid.sweep(p.profile,onFace,{orientation:{type:"supportSurface",faces:[await box.faces.endCap1({profile:base.profile}).only()]}}),/support face/);
});

test("sweep merges collinear tube walls and retains a miter",async t=>{
  const {core,scene}=await startCore(t,"Sweep face cleanup");
  const {profile,edge}=await circle(scene,1);
  for(const [end,count] of [[[0,20],1],[[10,10],2]] as const){
    const spine=await path(scene,[[0,0],[0,10],[...end]]);
    const sweep=await core.solid.sweep(profile,spine,{transition:"miter"});
    const body=await scene.bodies.get(sweep.newSolids[0]!.id);
    near(await volume(body),20*Math.PI,1e-4);
    assert.equal((await body.faces.all()).length,count+2);
    assert.equal((await sweep.faces.sideFaces1({profile,edge}).all()).length,count);
    if(count===1){
      const tapered={section:{type:"scale" as const,endPercent:200}};
      const preview=await core.solid.sweep(profile,spine,tapered,{preview:true,editFeature:sweep.id});
      const expected=140*Math.PI/3;
      near(preview.newSolidProperties[0]!.volume.value,expected,1e-4);
      await core.solid.sweep(profile,spine,tapered,{editFeature:sweep.id});
      near(await volume(body),expected,1e-4);
      const bore=await circle(scene,0.5);
      await core.solid.sweep(bore.profile,spine,{mode:"cut",targets:[body]});
      near(await volume(body),expected-5*Math.PI,1e-4);
    }
  }
});

test("sweep miter and round corners, reversed paths and invalid selections",async t=>{
  const {core,scene}=await startCore(t,"Sweep corners");const {profile}=await circle(scene,1);const spine=await path(scene,[[0,0],[0,10],[10,10]]);
  for(const transition of ["miter","round"] as const){const p=await core.solid.sweep(profile,spine,{transition},{preview:true});assert.ok(p.newSolidProperties[0]!.volume.value>0);}
  await assert.rejects(core.solid.sweep(profile,spine,{transition:"round",placement:{alignment:"preserve"}}),/perpendicular/);
  await assert.rejects(core.solid.sweep(profile,{curves:[spine.curves[0]!,spine.curves[0]!]}));
  await assert.rejects(core.solid.sweep(profile,await path(scene,[[0,0],[0,10],[10,10],[0,10]])));
  const straight=await path(scene);const f=await core.solid.sweep(profile,{...straight,reverse:true});near(await volume(await scene.bodies.get(f.newSolids[0]!.id)),20*Math.PI,1e-4);
});

test("sweep closed paths, disjoint profiles and length-based scaling",async t=>{
  const {core,scene}=await startCore(t,"Sweep paths");
  const a=await circle(scene,1,[-3,0]),b=await circle(scene,1,[3,0]);
  const many=await core.solid.sweep([a.profile,b.profile],await path(scene));assert.equal(many.newSolids.length,2);
  for(const body of many.newSolids)near(await volume(await scene.bodies.get(body.id)),20*Math.PI);
  const c=await circle(scene,1);const uneven=await path(scene,[[0,0],[0,2],[0,20]]);
  const scaled=await core.solid.sweep(c.profile,uneven,{section:{type:"scale",endPercent:200}});
  near(await volume(await scene.bodies.get(scaled.newSolids[0]!.id)),140*Math.PI/3,1e-3);
  const ringPath=await scene.sketches.create(scene.construction.builtin.planes.xz);
  const loop=await ringPath.primitives.add("circle",{center:[0,10],diameter:20});await ringPath.complete();
  const closed:ConstructionPath={curves:[{type:"sketch",curve:loop.curves[0]!}]};
  const datum=await scene.construction.create({type:"pathPlane",path:closed,percentage:0});assert.ok("id"in datum);
  const ringSketch=await scene.sketches.create({sceneId:scene.id,id:datum.id});await ringSketch.primitives.add("circle",{center:[0,0],diameter:2});await ringSketch.complete();
  const ringProfile={profile:await ringSketch.regions.only()};
  const ring=await core.solid.sweep(ringProfile.profile,closed);near(await volume(await scene.bodies.get(ring.newSolids[0]!.id)),20*Math.PI**2,1e-3);
  assert.equal((await ring.faces.endCap1({profile:ringProfile.profile}).all()).length,0);
  await assert.rejects(core.solid.sweep(ringProfile.profile,closed,{section:{type:"scale",endPercent:50}}),/closed Sweep/);
});

test("sweep orientation changes cap frames on spatial paths and rotates asymmetric profiles",async t=>{
  const {core,scene}=await startCore(t,"Sweep orientation geometry");const {profile}=await rectangle(scene,[-2,-1],[2,1]);
  const spine=await path(scene,[[0,0],[0,10]]);const second=await scene.sketches.create(scene.construction.builtin.planes.yz);
  const line=await second.primitives.add("line",{from:[0,10],to:[10,20]});await second.complete();spine.curves.push({type:"sketch",curve:line.curves[0]!});
  for(const type of ["correctedFrenet","frenet","fixedFrame","discrete"]as const){
    const f=await core.solid.sweep(profile,spine,{orientation:{type},transition:"miter"}),body=await scene.bodies.get(f.newSolids[0]!.id);
    const cap=await body.faces.properties(await f.faces.endCap1({profile}).only());assert.ok(cap.frame);
    near(Math.abs(cap.frame.normal[2]),type==="fixedFrame"?1:Math.SQRT1_2,1e-6);assert.ok((await body.mesh()).triangles.length);
  }
  const rotated=await core.solid.sweep(profile,await path(scene),{placement:{rotation:90}}),body=await scene.bodies.get(rotated.newSolids[0]!.id);
  const vertices=(await body.mesh()).triangles.flat();for(const p of vertices){assert.ok(Math.abs(p[0])<1.00001);assert.ok(Math.abs(p[1])<2.00001);}
});

test("sweep cylindrical support resolves body-edge ancestry after an upstream edit",async t=>{
  const {core,scene}=await startCore(t,"Sweep cylinder support");const base=await circle(scene,10),cylinder=await core.solid.extrude(base.profile,{length1:20});
  const body=await scene.bodies.get(cylinder.newSolids[0]!.id),support=await cylinder.faces.sideFaces1({profile:base.profile,edge:base.edge}).only();
  const proxy=await scene.getProxyFor(cylinder.newSolids[0]!);const edge=proxy.edges.find(e=>e.pointCount>4&&Array.from(proxy.edgePoints.slice(e.firstPoint*3,(e.firstPoint+e.pointCount)*3)).every((n,i)=>i%3!==2||Math.abs(n)<1e-6))!;assert.ok(edge);
  const s=await scene.sketches.create(scene.construction.builtin.planes.yz);await s.primitives.add("circle",{center:[10,0],diameter:1});await s.complete();
  const f=await core.solid.sweep(await s.regions.only(),{curves:[{type:"edge",edge:edge.edge}]},{orientation:{type:"supportSurface",faces:[support]}});
  const result=await scene.bodies.get(f.newSolids[0]!.id);near(await volume(result),5*Math.PI**2,1e-3);
  assert.ok(f.operation.inputs.path.curves[0]!.type==="edge"&&f.operation.inputs.path.curves[0]!.faces!.length===2);
  await core.solid.extrude(base.profile,{length1:25},{editFeature:cylinder.id});near(await volume(result),5*Math.PI**2,1e-3);
});

test("sweep Boolean modes preserve explicit targets and body identities",async t=>{
  const {core,scene}=await startCore(t,"Sweep booleans");const a=await rectangle(scene,[0,0],[4,4]);const spine=await path(scene);
  const first=await core.solid.sweep(a.profile,spine,{mode:"auto"});assert.equal(first.operation.resolvedMode,"newBody");const body=await scene.bodies.get(first.newSolids[0]!.id);
  const b=await rectangle(scene,[4,0],[6,4]);const joined=await core.solid.sweep(b.profile,spine,{mode:"join",targets:[body]});assert.deepEqual(joined.affectedSolids,first.newSolids);near(await volume(body),480);
  const bore=await circle(scene,1,[2,2]);await core.solid.sweep(bore.profile,spine,{mode:"cut",targets:[body]});near(await volume(body),480-20*Math.PI);
  await core.solid.sweep(a.profile,spine,{mode:"intersect",targets:[body]});near(await volume(body),320-20*Math.PI);
});

for (const drift of [8e-11, 1e-6]) test(`sweep Join respects planar wall tolerance at ${drift} mm drift`, async t => {
  const {core,scene}=await startCore(t,"Sweep wall seams");
  const {profile,lines}=await rectangle(scene);
  const base=await core.solid.extrude(profile,{length1:-20});
  const body=await scene.bodies.get(base.newSolids[0]!.id);
  const wall=await base.faces.sideFaces1({profile,edge:lines[1]!}).only();
  // Both tilts are below 1e-7 radians. Only the first stays within 1e-7 mm.
  const spine=await path(scene,[[0,0],[drift,20]]);
  const options={mode:"join",orientation:{type:"fixedFrame"},placement:{alignment:"preserve"}} as const;
  const preview=await core.solid.sweep(profile,spine,{...options,targets:[body]},{preview:true});
  const mesh=await scene.getProxyFor(body,{preview:true,revision:preview.revision});
  const merged=drift<1e-7;
  assert.equal(mesh.faces.length,merged?6:8);
  await core.solid.sweep(profile,spine,{...options,targets:[body]});
  const keys=(await scene.getProxyFor(body)).faces.map(face=>face.faceKeys).sort();
  assert.equal(keys.length,mesh.faces.length);
  for(let i=0;i<2;i++){
    near(await volume(body),4000);
    near((await body.faces.properties(wall)).areaMm2,merged?400:200);
    assert.equal((await scene.timeline.replay({branch:"main",after:null})).success,true);
    assert.deepEqual((await scene.getProxyFor(body)).faces.map(face=>face.faceKeys).sort(),keys);
  }
});

test("sweep feature edits, formulas, downstream supports, branches and saved models replay",async t=>{
  const {core,scene}=await startCore(t,"Sweep lifecycle");const scale=await scene.parameters.add({name:"size",unit:"scalar",formula:"100"});
  const {profile}=await circle(scene,2),spine=await path(scene);const options:SweepParameters={section:{type:"scale",endPercent:"size"}};
  const f=await core.solid.sweep(profile,spine,options),body=await scene.bodies.get(f.newSolids[0]!.id),cap=await f.faces.endCap1({profile}).only();
  const child=await scene.sketches.create(cap);await child.primitives.add("circle",{center:[0,0],diameter:1});await child.complete();
  const dependent=await core.solid.extrude(await child.regions.only(),{length1:2});
  assert.ok((await scene.dependencies()).edges.some(e=>e.source===scale.id&&e.target===f.id));
  await scene.parameters.update(scale.id,{formula:"50"});near(await volume(body),140*Math.PI/3,1e-3);
  await scene.parameters.update(scale.id,{name:"end_size"});assert.ok(JSON.stringify(await scene.features.get(f.id)).includes("end_size"));
  const original=await scene.features.get(f.id);await assert.rejects(core.solid.sweep(profile,spine,{section:{type:"scale",endPercent:0}},{editFeature:f.id}));assert.deepEqual(await scene.features.get(f.id),original);
  const edit=await core.solid.sweep(profile,spine,{section:{type:"scale",endPercent:"end_size * 2"}},{editFeature:f.id});assert.deepEqual(edit.newSolids,f.newSolids);near(await volume(body),80*Math.PI);
  near(await volume(await scene.bodies.get(dependent.newSolids[0]!.id)),Math.PI/2);
  const state=await scene.timeline.status(),branch=await scene.timeline.branches.create({after:dependent.id,name:"Sweep alternative"});await scene.timeline.branches.activate(state.branch);
  await scene.parameters.update(scale.id,{formula:"75"});assert.ok((await scene.timeline.recompute({scope:"all"})).every(r=>r.success));
  for(const id of [branch.id,state.branch]){await scene.timeline.branches.activate(id);await scene.timeline.replay({branch:id,after:null});near(await volume(body),380*Math.PI/3,1e-3);}
  const saved=await scene.save(),opened=await core.scene.open(saved.file.base64),restored=opened.scene;
  near(await volume(await restored.bodies.get(body.id)),380*Math.PI/3,1e-3);
  await restored.timeline.replay({branch:(await restored.timeline.status()).branch,after:null});near(await volume(await restored.bodies.get(body.id)),380*Math.PI/3,1e-3);await restored.close();
});

test("saved Sweep commands replay through the native CLI server",{skip:process.env.PAMATCAD_TEST_RUNTIME==="wasm"},async t=>{
  const {url}=await startCore(t,"Sweep commands"),transport=await WebSocketTransport.connect(url);t.after(()=>transport.close());
  const commands:{method:Method;params:Parameters<Method>}[]=[],responses:unknown[]=[];
  const core=new Core({async request(method,params){commands.push(JSON.parse(JSON.stringify({method,params})));const result=await transport.request(method,params);responses.push(result);return result;},close(){transport.close();}});
  const scene=await core.scene.create("Sweep replay"),{profile}=await circle(scene,1),spine=await path(scene),f=await core.solid.sweep(profile,spine,{section:{type:"scale",endPercent:50}});
  await f.faces.endCap1({profile}).only();await scene.dependencies();await(await scene.bodies.get(f.newSolids[0]!.id)).properties();
  const dir=await mkdtemp(join(tmpdir(),"pamatcad-sweep-replay-"));t.after(()=>rm(dir,{recursive:true,force:true}));
  const file=join(dir,"sweep.jsonl");await writeFile(file,commands.map((c,i)=>JSON.stringify({jsonrpc:"2.0",id:i+1,...c})).join("\n"));
  const replay=await startCore(t,"Sweep commands"),target=await WebSocketTransport.connect(replay.url);t.after(()=>target.close());
  const actual=[];for(const line of(await readFile(file,"utf8")).split("\n")){const c=JSON.parse(line)as typeof commands[number];actual.push(await target.request(c.method,c.params));}assert.deepEqual(actual,responses);
});

for(const [kind,scale,radius,offset,cleanedVolume]of [
  ["spline",0.1,2,0,0],["roundedPolygon",0.1,2,0,0],["roundedCircle",0.1,2,0,0],
  ["roundedPolygon",1,5,0,0],["roundedCircle",1,5,0,0],
  ["roundedCircle",2,0.2,-4.466386694266166,3519.779704470],
]as const)test(`reported sweep ${kind}, profile ${scale}, bend ${radius}: placement and repeatability`,async t=>{
  const {core,scene}=await startCore(t,"Reported Sweep placement");
  const a=await reportedSweep(scene,kind,scale,offset,radius);
  const preview=await core.solid.sweep(a.profile,a.spine,{},{preview:true});
  const expected=preview.newSolidProperties[0]!.volume.value;assert.ok(expected>0);
  if(cleanedVolume)near(expected,cleanedVolume,0.002);
  else if(kind!=="spline"){
    const length=2*(27.0383718922652+20.732907458573905-4*radius)+2*Math.PI*radius;
    near(expected,a.area*(length+2*Math.PI*a.centroid[0]*(kind==="roundedCircle"?-1:1)),0.002);
  }
  const reversed=await core.solid.sweep(a.profile,{...a.spine,reverse:true},{},{preview:true});
  near(reversed.newSolidProperties[0]!.volume.value,expected,0.002);
  const feature=await core.solid.sweep(a.profile,a.spine),body=await scene.bodies.get(feature.newSolids[0]!.id);
  near(await volume(body),expected,0.002);
  const names=await body.faces.all();assert.ok(names.length);
  if(cleanedVolume)assert.equal(names.length,8,"No corner slivers or butterfly faces remain");
  if(kind==="spline"){
    const cap=await body.faces.properties(await feature.faces.endCap1({profile:a.profile}).only());
    near(cap.areaMm2,a.area,1e-5);
    for(let i=0;i<3;i++)near(cap.centroid[i]!,a.frame.origin[i]!+a.frame.u[i]!*a.centroid[0]+a.frame.v[i]!*a.centroid[1],1e-5);
    const rotated=await core.solid.sweep(a.profile,a.spine,{placement:{rotation:90}});
    const rotatedBody=await scene.bodies.get(rotated.newSolids[0]!.id);
    const rotatedCap=await rotatedBody.faces.properties(await rotated.faces.endCap1({profile:a.profile}).only());
    for(let i=0;i<3;i++)near(rotatedCap.centroid[i]!,a.frame.origin[i]!-a.frame.u[i]!*a.centroid[1]+a.frame.v[i]!*a.centroid[0],1e-5);
  }else assert.equal((await feature.faces.endCap1({profile:a.profile}).all()).length,0);
  const saved=await scene.save(),opened=await core.scene.open(saved.file.base64);
  if(kind==="spline")assert.equal(opened.rebuilt,false,"Generated face parts must survive cached reopen");
  try{
    const restored=await opened.scene.bodies.get(body.id);near(await volume(restored),expected,0.002);
    for(let i=0;i<2;i++){
      await opened.scene.timeline.replay({branch:(await opened.scene.timeline.status()).branch,after:null});
      near(await volume(restored),expected,0.002);assert.deepEqual((await restored.faces.all()).map(f=>({...f,sceneId:scene.id})),names);
    }
  }finally{await opened.scene.close();}
});

test("sweep overlap cleanup retains annular holes and selectable faces",async t=>{
  const {core,scene}=await startCore(t,"Sweep cleaned ring");
  const a=await reportedSweep(scene,"roundedCircle",2,-4.466386694266166,2);
  const outer=await core.solid.sweep(a.profile,a.spine,{},{preview:true});
  await a.sketch.edit();await a.sketch.primitives.add("circle",{center:a.centroid,diameter:2});await a.sketch.complete();
  const ring=(await scene.sketches.getProxy(a.sketch.id)).regions!.find(r=>r.holes.length===1)!.region;
  const feature=await core.solid.sweep(ring,a.spine),body=await scene.bodies.get(feature.newSolids[0]!.id);
  const length=2*(27.0383718922652+20.732907458573905-8)+4*Math.PI;
  const expected=outer.newSolidProperties[0]!.volume.value-Math.PI*length;
  near(await volume(body),expected,0.002);
  const names=await body.faces.all();assert.equal(names.length,16);
  await scene.timeline.replay({branch:(await scene.timeline.status()).branch,after:null});
  near(await volume(body),expected,0.002);assert.deepEqual(await body.faces.all(),names);
});

test("sweep rejects inverted circular bends before partial or closed geometry can be committed",async t=>{
  const {core,scene}=await startCore(t,"Sweep folded section");
  const a=await reportedSweep(scene,"roundedCircle"),before=await scene.timeline.list();
  const paths=[[5,2],[5,2,6],[0,1,2,3,4,5,6,7]].map(indices=>({curves:indices.map(i=>a.spine.curves[i]!)}));
  for(const spine of paths)for(const reverse of [false,true])for(const preview of [true,false])
    await assert.rejects(preview?core.solid.sweep(a.profile,{...spine,reverse},{},{preview:true}):core.solid.sweep(a.profile,{...spine,reverse}),/section folds back through a bend/);
  for(const transition of ["transformed","miter","round"]as const)
    await assert.rejects(core.solid.sweep(a.profile,a.spine,{orientation:{type:"frenet"},transition}),/section folds back through a bend/);
  await assert.rejects(core.solid.sweep(a.profile,paths[0]!,{section:{type:"scale",endPercent:200}}),/section folds back through a bend/);
  assert.deepEqual(await scene.timeline.list(),before);assert.deepEqual(await scene.bodies.all(),[]);
  const straight=await core.solid.sweep(a.profile,{curves:[a.spine.curves[5]!]});
  near(await volume(await scene.bodies.get(straight.newSolids[0]!.id)),a.area*(20.732907458573905-4),1e-4);
  const rotated=await core.solid.sweep(a.profile,a.spine,{placement:{rotation:90}});
  assert.equal((await(await scene.bodies.get(rotated.newSolids[0]!.id)).faces.all()).length,8);
  const saved=await scene.save(),opened=await core.scene.open(saved.file.base64);
  try{
    const profile={...a.profile,sceneId:opened.scene.id};
    const spine={curves:a.spine.curves.map(c=>{assert.equal(c.type,"sketch");return{type:"sketch"as const,curve:{...c.curve,sceneId:opened.scene.id}};})};
    await assert.rejects(core.solid.sweep(profile,spine),/section folds back through a bend/);
  }finally{await opened.scene.close();}
});

test("sweep normal circular bends retain full caps and add material to a straight section",async t=>{
  const {core,scene}=await startCore(t,"Sweep partial normal bend");
  const a=await reportedSweep(scene,"roundedCircle",1,0,5);
  const straight=a.area*(20.732907458573905-10);
  const f=await core.solid.sweep(a.profile,{curves:[a.spine.curves[5]!,a.spine.curves[2]!]});
  const body=await scene.bodies.get(f.newSolids[0]!.id);
  near(await volume(body),straight+a.area*(5-a.centroid[0])*Math.PI/2,1e-4);
  const start=f.faces.startCap({profile:a.profile});assert.ok(start);
  for(const ref of [await start.only(),await f.faces.endCap1({profile:a.profile}).only()])
    near((await body.faces.properties(ref)).areaMm2,a.area,1e-5);
});

for(const kind of ["spline","roundedPolygon"]as const)test(`reported sweep ${kind}: unresolved tight bends fail atomically`,async t=>{
  const {core,scene}=await startCore(t,"Reported Sweep errors"),a=await reportedSweep(scene,kind);
  const before=await scene.timeline.list();
  for(const preview of [true,false])await assert.rejects(preview?core.solid.sweep(a.profile,a.spine,{},{preview:true}):core.solid.sweep(a.profile,a.spine),/Sweep (would intersect itself|would produce invalid geometry|validation could not finish|could not build consistent topology|overlap cleanup could not classify)|Each Sweep profile must produce one connected solid/);
  assert.deepEqual(await scene.timeline.list(),before);assert.deepEqual(await scene.bodies.all(),[]);
  const b=await rectangle(scene);const recovery=await core.solid.extrude(b.profile,{length1:2});
  near(await volume(await scene.bodies.get(recovery.newSolids[0]!.id)),200);
});

test("sweep validation budget aborts inside OCCT and resets for subsequent modeling",async t=>{
  const {core,scene}=await startCore(t,"Sweep work limit"),a=await reportedSweep(scene,"spline",1,100);
  const before=await scene.timeline.list();
  for(let i=0;i<2;i++)await assert.rejects(core.solid.sweep(a.profile,a.spine),/Sweep validation could not finish within its work limit/);
  assert.deepEqual(await scene.timeline.list(),before);assert.deepEqual(await scene.bodies.all(),[]);
  const b=await circle(scene,1),recovery=await core.solid.sweep(b.profile,await path(scene));
  near(await volume(await scene.bodies.get(recovery.newSolids[0]!.id)),20*Math.PI);
});

test("Solid Sweep drafts are temporary tools and only checked results can be applied",async t=>{
  const {core,scene}=await startCore(t,"Sweep tool");
  const {profile}=await circle(scene,2),spine=await path(scene);
  const before=await scene.timeline.list();
  // @ts-expect-error Both the SDK and the engine must reject drafts outside preview.
  await assert.rejects(core.solid.sweep(profile,spine,{}, {draft:true}),/requires preview/);
  const draft=await core.solid.sweep(profile,spine,{mode:"cut"},{preview:true,draft:true});
  const proxy=await scene.getProxyFor(draft.newSolids[0]!,{preview:true,revision:draft.revision});
  assert.ok(proxy.triangles.length);
  assert.deepEqual(await scene.timeline.list(),before);
  await assert.rejects(core.solid.sweep(profile,spine,{mode:"cut"}),/target|body/i);
  assert.deepEqual(await scene.timeline.list(),before);
  const checked=await core.solid.sweep(profile,spine,{}, {preview:true});
  near(checked.newSolidProperties[0]!.volume.value,80*Math.PI);
  const final=await core.solid.sweep(profile,spine);
  near(await volume(await scene.bodies.get(final.newSolids[0]!.id)),80*Math.PI);
});

test("Solid Sweep intersection diagnostics identify faces of the provisional tool",async t=>{
  const {core,scene}=await startCore(t,"Sweep faulty faces");
  const {profile,spine}=await reportedSweep(scene,"roundedPolygon");
  const draft=await core.solid.sweep(profile,spine,{}, {preview:true,draft:true});
  const proxy=await scene.getProxyFor(draft.newSolids[0]!,{preview:true,revision:draft.revision});
  await assert.rejects(core.solid.sweep(profile,spine,{}, {preview:true}),error=>{
    const faces=(error as import("@pamatcad/sdk").CoreError).details?.sweepFaces;
    assert.ok(faces?.length);
    for(const [index,slot] of faces){
      assert.equal(index,0);
      assert.ok(proxy.faces.some(f=>"faceId" in f.face && f.face.faceId===slot));
    }
    return true;
  });
  assert.deepEqual(await scene.bodies.all(),[]);
});
