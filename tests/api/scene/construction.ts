import assert from "node:assert/strict";
import { test } from "node:test";
import { unzipSync,zipSync } from "fflate";
import type { Scene, ConstructionDefinition, ConstructionGeometry, ConstructionCurve, ConstructionPointInput } from "@pamatcad/sdk";
import { startCore } from "../../support/core.js";
import { near,circle } from "../../support/extrude.js";
async function create(scene:Scene,definition:ConstructionDefinition) {
  const result=await scene.construction.create(definition);
  assert.ok("id" in result);assert.equal(result.operation.type,"construction");
  if(result.operation.type!=="construction"||!result.operation.resolved)throw Error("No construction output");
  return {id:result.id,geometry:result.operation.resolved};
}
function plane(g:ConstructionGeometry){assert.equal(g.type,"plane");if(g.type!=="plane")throw Error();return g.frame;}
function point(g:ConstructionGeometry){assert.equal(g.type,"point");if(g.type!=="point")throw Error();return g.position;}
function axis(g:ConstructionGeometry){assert.equal(g.type,"axis");if(g.type!=="axis")throw Error();return g.geometry;}

test("construction commands create geometric planes, axes and points with preview isolation",async t=>{
  const {core,scene}=await startCore(t,"Construction commands"), xy=scene.construction.builtin.planes.xy;
  const sketch=await scene.sketches.create(xy);
  const line=await sketch.primitives.add("line",{from:[0,0],to:[20,0]});
  const other=await sketch.primitives.add("line",{from:[20,0],to:[20,10]});
  await sketch.complete();
  const curve:ConstructionCurve={type:"sketch",curve:line.curves[0]!};
  const p:ConstructionPointInput={type:"sketch",point:line.points[0]!};
  const q:ConstructionPointInput={type:"sketch",point:line.points[1]!};
  const r:ConstructionPointInput={type:"sketch",point:other.points[1]!};
  const preview=await scene.construction.create({type:"offsetPlane",support:xy,offset:-3},{preview:true});
  assert.ok("revision" in preview);assert.equal((await scene.construction.list()).planes.length,3);await scene.discardPreview();
  near(plane((await create(scene,{type:"offsetPlane",support:xy,offset:-3})).geometry).origin[2],-3);
  const angled=plane((await create(scene,{type:"anglePlane",line:{type:"sketchLine",line:line.curves[0]!},referencePlane:null,angle:90})).geometry);
  near(angled.normal[1],-1);near(angled.normal[2],0);
  const midplane=plane((await create(scene,{type:"midplane",line:curve})).geometry);near(midplane.origin[0],10);near(midplane.normal[0],1);
  const three=plane((await create(scene,{type:"threePointPlane",points:[p,q,r]})).geometry);near(three.normal[2],1);
  const path={curves:[curve,{type:"sketch",curve:other.curves[0]!} as ConstructionCurve],reverse:false};
  const pp=plane((await create(scene,{type:"pathPlane",path,percentage:50})).geometry);near(pp.origin[0],15);near(pp.normal[0],1);
  const pa=axis((await create(scene,{type:"twoPointAxis",points:[p,q]})).geometry);near(pa.direction[0],1);
  const normal=axis((await create(scene,{type:"normalAxis",point:q,support:xy})).geometry);near(normal.origin[0],20);near(normal.direction[2],1);
  near(point((await create(scene,{type:"midpoint",line:curve})).geometry)[0],10);
  const pathPoint=point((await create(scene,{type:"pathPoint",path:{...path,reverse:true},percentage:25})).geometry);near(pathPoint[0],20);near(pathPoint[1],2.5);
  const c=await circle(scene,5,[30,0]);
  const circular=axis((await create(scene,{type:"circleAxis",source:{type:"curve",curve:{type:"sketch",curve:c.edge}}})).geometry);near(circular.origin[0],30);near(circular.direction[2],1);
  const cylinder=await core.solid.extrude(c.profile,{length1:10});const body=await scene.bodies.get(cylinder.newSolids[0]!.id);
  const faces=await body.faces.all();let cylindrical=faces[0]!;
  for(const face of faces)if((await body.faces.properties(face)).surface==="cylinder")cylindrical=face;
  const tangent=plane((await create(scene,{type:"tangentPlane",face:cylindrical,angle:0})).geometry);near(tangent.origin[0],35);near(tangent.normal[0],1);
  const cylinderAxis=axis((await create(scene,{type:"circleAxis",source:{type:"cylinder",face:cylindrical}})).geometry);near(cylinderAxis.origin[0],30);near(cylinderAxis.direction[2],1);
  const names=Object.values((await scene.timeline.status()).metadata).map(m=>m!.name).sort();
  assert.deepEqual(names,["Offset plane 1","Plane at angle 1","Midplane 1","Plane through three points 1","Plane at path 1","Axis through two points 1","Axis perpendicular to plane 1","Midpoint 1","Point at path 1","Axis through circle / cylinder 1","Tangent plane 1","Axis through circle / cylinder 2"].sort());
});

test("construction plane dependencies, edit, rollback, replay and saved display bounds",async t=>{
  const {core,scene}=await startCore(t,"Construction history");const height=await scene.parameters.add({name:"height",unit:"mm",formula:5});
  const definition:ConstructionDefinition={type:"offsetPlane",support:scene.construction.builtin.planes.xy,offset:"height"};
  const datum=await create(scene,definition);const reference={sceneId:scene.id,id:datum.id};
  const display={minU:-7,maxU:19,minV:-3,maxV:31};await scene.construction.resizePlane(reference,display);
  const sketch=await scene.sketches.create(reference);await sketch.primitives.add("rectangle",{from:[0,0],to:[10,10]});await sketch.complete();
  const extrude=await core.solid.extrude(await sketch.regions.only(),{length1:4});
  const graph=await scene.dependencies();assert.ok(graph.edges.some(e=>e.source===datum.id&&e.target===sketch.id));
  await scene.parameters.update(height.id,{formula:8});near((await sketch.getProxy()).frame.origin[2],8);
  await scene.construction.create({...definition,offset:"height+2"},{editFeature:datum.id});near((await sketch.getProxy()).frame.origin[2],10);
  const head=(await scene.timeline.status()).head;await scene.timeline.seek(0);assert.equal((await scene.construction.list()).planes.length,3);await scene.timeline.seek(head);
  assert.deepEqual((await scene.construction.list()).planes.find(p=>p.reference.id===datum.id)!.display,display);
  assert.equal((await scene.timeline.replay({branch:"main",after:null})).success,true);
  const saved=await scene.save();
  for(const rebuild of [false,true]) {
    const files=unzipSync(Buffer.from(saved.file.base64,"base64"));if(rebuild)delete files["scene.json"];
    const opened=await core.scene.open(Buffer.from(zipSync(files)).toString("base64"));
    const objects=await opened.scene.construction.list(),copy=objects.planes.find(p=>p.reference.id===datum.id)!;
    assert.deepEqual(copy.display,display);near(copy.frame.origin[2],10);assert.equal(copy.name,"Offset plane 1");
    near((await (await opened.scene.bodies.get(extrude.newSolids[0]!.id)).properties()).volume.value,400);
    await opened.scene.close();
  }
});

test("explicit paths use arc length, reverse and reject ambiguous tangent joins",async t=>{
  const {scene}=await startCore(t,"Construction paths");const sketch=await scene.sketches.create(scene.construction.builtin.planes.xy);
  const a=await sketch.primitives.add("line",{from:[0,0],to:[10,0]});const b=await sketch.primitives.add("line",{from:[10,0],to:[10,10]});
  const detached=await sketch.primitives.add("line",{from:[30,0],to:[40,0]});const branch=await sketch.primitives.add("line",{from:[10,0],to:[20,0]});
  const spline=await sketch.primitives.add("spline",{points:[[0,20],[2,25],[20,25],[30,20]],fit:true});
  await sketch.complete();
  const curves=[a,b,detached,branch,spline].map(g=>({type:"sketch" as const,curve:g.curves[0]!}));
  const path={curves:curves.slice(0,2)};
  near(point((await create(scene,{type:"pathPoint",path:{curves:[curves[0]!]},percentage:100})).geometry)[0],10);
  const corner=point((await create(scene,{type:"pathPoint",path,percentage:50})).geometry);near(corner[0],10);near(corner[1],0);
  const head=(await scene.timeline.list()).length;
  for(const definition of [
    {type:"pathPlane",path,percentage:50},
    {type:"pathPoint",path,percentage:101},
    {type:"pathPoint",path:{curves:[curves[0]!,curves[2]!]},percentage:50},
    {type:"pathPoint",path:{curves:[curves[0]!,curves[1]!,curves[3]!]},percentage:50},
    {type:"threePointPlane",points:[{type:"sketch",point:a.points[0]!},{type:"sketch",point:a.points[1]!},{type:"sketch",point:branch.points[1]!}]},
    {type:"anglePlane",line:{type:"construction",axis:scene.construction.builtin.axes.z},referencePlane:scene.construction.builtin.planes.xy,angle:30},
  ] as ConstructionDefinition[])await assert.rejects(scene.construction.create(definition));
  assert.equal((await scene.timeline.list()).length,head);
  const forward=point((await create(scene,{type:"pathPoint",path:{curves:[curves[4]!]},percentage:30})).geometry);
  const reverse=point((await create(scene,{type:"pathPoint",path:{curves:[curves[4]!],reverse:true},percentage:70})).geometry);
  forward.forEach((v,i)=>near(v,reverse[i]!,1e-5));
  const c=await circle(scene,10);
  const quarter=point((await create(scene,{type:"pathPoint",path:{curves:[{type:"sketch",curve:c.edge}]},percentage:25})).geometry);near(quarter[0],0);near(quarter[1],10);
  const circularPlane=plane((await create(scene,{type:"pathPlane",path:{curves:[{type:"sketch",curve:c.edge}]},percentage:25})).geometry);near(circularPlane.normal[0],-1);near(circularPlane.normal[1],0);
});

test("construction shared branches, dependent axes, rename and removal preserve formula usage",async t=>{
  const {scene}=await startCore(t,"Construction branches"),xy=scene.construction.builtin.planes.xy;
  const distance=await scene.parameters.add({name:"distance",unit:"mm",formula:3});
  const first=await create(scene,{type:"offsetPlane",support:xy,offset:"distance"});
  const second=await create(scene,{type:"offsetPlane",support:{sceneId:scene.id,id:first.id},offset:5});
  const branch=await scene.timeline.branches.create({after:second.id,name:"Alternative"});
  const independent=await create(scene,{type:"offsetPlane",support:scene.construction.builtin.planes.xz,offset:7});
  await scene.timeline.branches.activate("main");
  await scene.parameters.update(distance.id,{formula:6,name:"height"});
  const table=await scene.parameters.list();assert.equal(table.parameters.find(p=>p.id===distance.id)!.name,"height");assert.ok((await scene.features.related(distance.id)).features.includes(first.id));
  const status=await scene.timeline.status();assert.equal(status.branches.find(b=>b.id===branch.id)!.state,"upToDate");
  const reports=await scene.timeline.recompute({scope:"all"});assert.ok(reports.every(r=>r.success));
  const report=reports.find(r=>r.branch===branch.id)!;assert.ok(report.reused.includes(independent.id));
  await scene.timeline.branches.activate(branch.id);
  near((await scene.construction.list()).planes.find(p=>p.reference.id===second.id)!.frame.origin[2],11);
  await assert.rejects(scene.parameters.remove(distance.id));await scene.parameters.remove(distance.id,{replaceUsed:true});
  near((await scene.construction.list()).planes.find(p=>p.reference.id===second.id)!.frame.origin[2],11);
  const impact=await scene.timeline.inspectChange(first.id,{type:"delete"});assert.ok(impact.allowed);
  assert.ok(JSON.stringify(impact).includes(second.id));
});

test("solid edge and vertex construction references survive upstream edits and fail atomically if lost",async t=>{
  const {core,scene}=await startCore(t,"Construction solid references");
  const sketch=await scene.sketches.create(scene.construction.builtin.planes.xy);await sketch.primitives.add("rectangle",{from:[0,0],to:[10,10]});await sketch.complete();
  const profile=await sketch.regions.only(),feature=await core.solid.extrude(profile,{length1:10});const body=await scene.bodies.get(feature.newSolids[0]!.id);
  const proxy=await scene.getProxyFor(body),edge=proxy.edges.find(e=>{const p=proxy.edgePoints.slice(e.firstPoint*3,(e.firstPoint+e.pointCount)*3);return p[2]===10&&p[p.length-1]===10;})!.edge;
  const midpoint=await create(scene,{type:"midpoint",line:{type:"edge",edge}});near(point(midpoint.geometry)[2],10);
  const vertices=await body.vertices.all(),top=vertices.find(v=>v.position.every(n=>n===10))!,bottom=vertices.find(v=>v.position.every(n=>n===0))!;
  const datum=await create(scene,{type:"twoPointAxis",points:[{type:"vertex",vertex:bottom.vertex},{type:"vertex",vertex:top.vertex}]});
  await core.solid.extrude(profile,{length1:20},{editFeature:feature.id});
  const objects=await scene.construction.list();near(objects.points.find(p=>p.reference.id===midpoint.id)!.position[2],20);
  const direction=objects.axes.find(a=>a.reference.id===datum.id)!.geometry.direction;near(direction[2],20/Math.sqrt(600));
  const before=await scene.construction.list();await assert.rejects(scene.construction.create({type:"midpoint",line:{type:"edge",edge:{...edge,edgeId:9999}}}));
  assert.deepEqual(await scene.construction.list(),before);
});

test("custom axes drive repeatable revolutions and three-point planes work outside principal planes",async t=>{
  const {core,scene}=await startCore(t,"Construction axis consumers");
  const source=await scene.sketches.create(scene.construction.builtin.planes.xy);
  const line=await source.primitives.add("line",{from:[0,0],to:[0,10]});await source.complete();
  const datum=await create(scene,{type:"twoPointAxis",points:line.points.map(point=>({type:"sketch" as const,point})) as [ConstructionPointInput,ConstructionPointInput]});
  const profile=await scene.sketches.create(scene.construction.builtin.planes.xy);await profile.primitives.add("rectangle",{from:[2,0],to:[5,10]});await profile.complete();
  const revolved=await core.solid.revolve(await profile.regions.only(),{type:"construction",axis:{sceneId:scene.id,id:datum.id}},{});
  const expected=210*Math.PI;near((await(await scene.bodies.get(revolved.newSolids[0]!.id)).properties()).volume.value,expected);
  assert.ok((await scene.dependencies()).edges.some(e=>e.source===datum.id&&e.target===revolved.id));
  const before=await scene.construction.list();await assert.rejects(scene.construction.create({type:"midplane",line:{type:"sketch",curve:line.curves[0]!}},{editFeature:revolved.id}),/original command/);assert.deepEqual(await scene.construction.list(),before);
  for(let i=0;i<2;i++){assert.ok((await scene.timeline.replay({branch:"main",after:datum.id})).success);near((await(await scene.bodies.get(revolved.newSolids[0]!.id)).properties()).volume.value,expected);}
  const support=await create(scene,{type:"offsetPlane",support:scene.construction.builtin.planes.xy,offset:7});
  const s=await scene.sketches.create({sceneId:scene.id,id:support.id});const l=await s.primitives.add("line",{from:[0,0],to:[10,0]});await s.complete();
  const oblique=plane((await create(scene,{type:"threePointPlane",points:[{type:"sketch",point:line.points[0]!},{type:"sketch",point:line.points[1]!},{type:"sketch",point:l.points[1]!}]})).geometry);
  near(oblique.normal[0],7/Math.sqrt(149));near(oblique.normal[1],0);near(oblique.normal[2],-10/Math.sqrt(149));
});

test("construction formulas respect document units and display-only edits do not rebuild geometry",async t=>{
  const {core}=await startCore(t,"Construction units");const scene=await core.scene.create("Centimetres and radians",{length:"cm",angle:"rad"});
  const xy=scene.construction.builtin.planes.xy;
  near(plane((await create(scene,{type:"offsetPlane",support:xy,offset:"2"})).geometry).origin[2],20);
  near(plane((await create(scene,{type:"offsetPlane",support:xy,offset:2})).geometry).origin[2],2);
  const angled=plane((await create(scene,{type:"anglePlane",line:{type:"construction",axis:scene.construction.builtin.axes.x},referencePlane:xy,angle:String(Math.PI/2)})).geometry);
  near(angled.normal[1],-1);near(angled.normal[2],0);
  const before=await scene.cache.breakdown(),head=await scene.timeline.list();
  await scene.construction.resizePlane(xy,{minU:1,maxU:42,minV:-8,maxV:16});
  assert.equal((await scene.cache.breakdown()).modelingEvaluations,before.modelingEvaluations);assert.deepEqual(await scene.timeline.list(),head);
  const copy=await core.scene.open((await scene.save()).file.base64);const objects=await copy.scene.construction.list();
  assert.deepEqual(objects.planes.find(p=>p.reference.id===objects.builtin.planes.xy.id)!.display,{minU:1,maxU:42,minV:-8,maxV:16});
  await copy.scene.close();await scene.close();
});

test("construction numbering is shared across branches and survives rename, replay and save",async t=>{
  const {core,scene}=await startCore(t,"Construction names");
  const definition:ConstructionDefinition={type:"offsetPlane",support:scene.construction.builtin.planes.xy,offset:2};
  await scene.construction.create(definition,{preview:true});await scene.discardPreview();
  await assert.rejects(scene.construction.create({...definition,support:{sceneId:scene.id,id:"missing"}}));
  const first=await create(scene,definition);
  await scene.features.metadata(first.id,{name:"Fixture datum",color:null});
  const second=await create(scene,definition);
  const branch=await scene.timeline.branches.create({after:second.id,name:"Alternative"});
  const third=await create(scene,definition);
  await scene.timeline.branches.activate("main");
  const fourth=await create(scene,definition);
  const names=(await scene.timeline.status()).metadata;
  assert.equal(names[first.id]!.name,"Fixture datum");assert.equal(names[second.id]!.name,"Offset plane 2");
  assert.equal(names[third.id]!.name,"Offset plane 3");assert.equal(names[fourth.id]!.name,"Offset plane 4");
  await scene.construction.create({...definition,offset:5},{editFeature:second.id});
  assert.ok((await scene.timeline.recompute({scope:"all"})).every(r=>r.success));
  assert.deepEqual((await scene.timeline.status()).metadata,names);
  await scene.timeline.branches.activate(branch.id);assert.ok((await scene.timeline.replay({branch:branch.id,after:null})).success);
  const saved=await scene.save();
  for(const rebuild of [false,true]) {
    const files=unzipSync(Buffer.from(saved.file.base64,"base64"));if(rebuild)delete files["scene.json"];
    const opened=await core.scene.open(Buffer.from(zipSync(files)).toString("base64"));
    assert.deepEqual((await opened.scene.timeline.status()).metadata,names);
    const fifth=await create(opened.scene,{...definition,support:opened.scene.construction.builtin.planes.xy});
    assert.equal((await opened.scene.timeline.status()).metadata[fifth.id]!.name,"Offset plane 5");
    await opened.scene.close();
  }
});

test("angle planes use deterministic automatic references and explicit overrides",async t=>{
  const {core,scene}=await startCore(t,"Automatic angle planes");
  const axes=scene.construction.builtin.axes,planes=scene.construction.builtin.planes;
  const horizontal:ConstructionDefinition={type:"anglePlane",line:{type:"construction",axis:axes.x},angle:0};
  near(plane((await create(scene,horizontal)).geometry).normal[2],1);
  const vertical:ConstructionDefinition={type:"anglePlane",line:{type:"construction",axis:axes.z},angle:0};
  near(plane((await create(scene,vertical)).geometry).normal[1],1);
  near(plane((await create(scene,{...vertical,angle:90})).geometry).normal[0],-1);
  for(const angle of [450,-270])near(plane((await create(scene,{...horizontal,angle})).geometry).normal[1],-1);
  const explicit=plane((await create(scene,{...horizontal,referencePlane:planes.xz})).geometry);
  near(Math.abs(explicit.normal[1]),1);
  const tilt=await create(scene,{...horizontal,angle:35});
  const sketch=await scene.sketches.create({sceneId:scene.id,id:tilt.id});
  const lines=await sketch.primitives.add("rectangle",{from:[0,0],to:[10,20]});await sketch.complete();
  const sketchPlane=plane((await create(scene,{type:"anglePlane",line:{type:"sketchLine",line:lines.lines[0]!},angle:0})).geometry);
  plane(tilt.geometry).normal.forEach((v,i)=>near(sketchPlane.normal[i]!,v));
  const body=(await core.solid.extrude(await sketch.regions.only(),{length1:8})).newSolids[0]!;
  const proxy=await scene.getProxyFor(body);
  const edge=proxy.edges.find(e=>{const p=proxy.edgePoints.slice(e.firstPoint*3,(e.firstPoint+e.pointCount)*3);return Math.abs(p[0]!-p[p.length-3]!)<1e-6&&Math.abs(p[1]!-p[p.length-2]!)>1&&Math.abs(p[2]!-p[p.length-1]!)>1;})!;
  assert.ok(edge,"Oblique straight edge");
  const points=proxy.edgePoints.slice(edge.firstPoint*3,(edge.firstPoint+edge.pointCount)*3),delta=[0,1,2].map(i=>points[points.length-3+i]!-points[i]!),length=Math.hypot(...delta),d=delta.map(v=>v/length);
  const normal=[-d[0]!*d[2]!,-d[1]!*d[2]!,1-d[2]!**2],n=Math.hypot(...normal);
  const automatic=await create(scene,{type:"anglePlane",line:{type:"edge",edge:edge.edge},angle:0});
  normal.forEach((v,i)=>near(plane(automatic.geometry).normal[i]!,v/n));
  for(let i=0;i<2;i++)assert.ok((await scene.timeline.replay({branch:"main",after:null})).success);
  const frame=(await scene.construction.list()).planes.find(p=>p.reference.id===automatic.id)!.frame;
  normal.forEach((v,i)=>near(frame.normal[i]!,v/n));
});

test("cylinder walls, circular caps and rims produce persistent centered axes",async t=>{
  const {core,scene}=await startCore(t,"Circular face axes");
  const tilt=await create(scene,{type:"anglePlane",line:{type:"construction",axis:scene.construction.builtin.axes.x},angle:35});
  const frame=plane(tilt.geometry),center=frame.u.map((v,i)=>v*30-frame.v[i]!*12);
  const sketch=await scene.sketches.create({sceneId:scene.id,id:tilt.id});await sketch.primitives.add("circle",{center:[30,-12],diameter:10});await sketch.complete();
  const profile=await sketch.regions.only(),extrude=await core.solid.extrude(profile,{length1:40});
  const body=await scene.bodies.get(extrude.newSolids[0]!.id),faces=await body.faces.all();
  const ids:string[]=[];
  for(const face of faces) {
    const properties=await body.faces.properties(face);
    if(properties.surface==="plane")await assert.rejects(scene.construction.create({type:"tangentPlane",face,angle:0}),/cylindrical/);
    ids.push((await create(scene,{type:"circleAxis",source:{type:"face",face}})).id);
  }
  const proxy=await scene.getProxyFor(body),rim=proxy.edges.find(e=>e.pointCount>2)!;
  ids.push((await create(scene,{type:"circleAxis",source:{type:"curve",curve:{type:"edge",edge:rim.edge}}})).id);
  const check=async(s:Scene)=>{
    const axes=(await s.construction.list()).axes.filter(a=>ids.includes(a.reference.id));assert.equal(axes.length,4);
    for(const {geometry:g} of axes){
      near(Math.abs(g.direction.reduce((sum,v,i)=>sum+v*frame.normal[i]!,0)),1);
      const delta=g.origin.map((v,i)=>v-center[i]!),along=delta.reduce((sum,v,i)=>sum+v*frame.normal[i]!,0);
      delta.forEach((v,i)=>near(v-along*frame.normal[i]!,0));
    }
  };
  await check(scene);await core.solid.extrude(profile,{length1:60},{editFeature:extrude.id});await check(scene);
  for(let i=0;i<2;i++){assert.ok((await scene.timeline.replay({branch:"main",after:null})).success);await check(scene);}
  near((await body.properties()).volume.value,1500*Math.PI);
  const files=unzipSync(Buffer.from((await scene.save()).file.base64,"base64"));delete files["scene.json"];
  const opened=await core.scene.open(Buffer.from(zipSync(files)).toString("base64"));await check(opened.scene);await opened.scene.close();
  // Concentric circular boundaries have one axis; an offset circular hole does not.
  for(const offset of [0,2]) {
    const s=await scene.sketches.create(scene.construction.builtin.planes.xy);
    await s.primitives.add("circle",{center:[70+offset*20,0],diameter:20});await s.primitives.add("circle",{center:[70+offset*20+offset,0],diameter:4});await s.complete();
    const ring=(await s.getProxy()).regions.find(r=>r.holes.length===1)!.region;
    const solid=await core.solid.extrude(ring,{length1:10});
    const cap=await solid.faces.endCap1({profile:ring}).only();
    if(offset===0)near(axis((await create(scene,{type:"circleAxis",source:{type:"face",face:cap}})).geometry).origin[0],70);
    else await assert.rejects(scene.construction.create({type:"circleAxis",source:{type:"face",face:cap}}),/unique circular axis/);
  }
  const square=await scene.sketches.create(scene.construction.builtin.planes.xy);await square.primitives.add("rectangle",{from:[140,0],to:[150,10]});await square.complete();
  const solid=await core.solid.extrude(await square.regions.only(),{length1:10});
  await assert.rejects(scene.construction.create({type:"circleAxis",source:{type:"face",face:await solid.faces.endCap1({profile:await square.regions.only()}).only()}}),/circular planar face/);
});
