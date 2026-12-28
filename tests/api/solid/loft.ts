import assert from "node:assert/strict";
import { test } from "node:test";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import type { BodyProxy, ConstructionCurve, ConstructionPath, PlaneFrame, Scene } from "@pamatcad/sdk";
import { startCore } from "../../support/core.js";
import { circle, near, volume } from "../../support/extrude.js";

type XYZ = [number, number, number];

async function square(scene: Scene, z: number) {
  const offset = await scene.construction.create({type:"offsetPlane",support:scene.construction.builtin.planes.xy,offset:z});
  assert.ok("id" in offset);
  const sketch = await scene.sketches.create({sceneId:scene.id,id:offset.id});
  await sketch.primitives.add("rectangle",{from:[-10,-10],to:[10,10]});
  await sketch.complete();
  return sketch.regions.only();
}

// Intersect the actual B-rep seam polylines with the middle of the square-to-square band.
function midCorners(proxy: BodyProxy) {
  const points: XYZ[] = [];
  for (const edge of proxy.edges) {
    for(let i=1;i<edge.pointCount;i++){
      const index=(edge.firstPoint+i)*3;
      const [x,y,z]=Array.from(proxy.edgePoints.subarray(index-3,index)) as XYZ;
      const [u,v,w]=Array.from(proxy.edgePoints.subarray(index,index+3)) as XYZ;
      if((z<=30 && w>=30 || w<=30 && z>=30) && w!==z){
        const t=(30-z)/(w-z);
        const point:XYZ=[x+(u-x)*t,y+(v-y)*t,30];
        if(!points.some(p=>Math.hypot(p[0]-point[0],p[1]-point[1])<1e-5))points.push(point);
      }
    }
  }
  assert.equal(points.length,4);
  return points.sort((a,b)=>Math.atan2(a[1],a[0])-Math.atan2(b[1],b[0]));
}
function checkSquare(proxy:BodyProxy, side:number) {
  const corners=midCorners(proxy);
  for(const [i,p] of corners.entries()){
    const q=corners[(i+1)%4]!;
    near(Math.hypot(q[0]-p[0],q[1]-p[1]),side,1e-3);
  }
}

test("loft quarter-turn connections, preview reuse, persistent faces, edit and replay",async t=>{
  const {core,scene}=await startCore(t,"Quarter-turn Loft");
  const a=(await circle(scene,10)).profile,b=await square(scene,20),c=await square(scene,40);
  const input={sections:[{profile:a},{profile:b},{profile:c,offset:1}]};
  const preview=await core.solid.loft(input,{preview:true});
  assert.deepEqual(preview.operation.connections.map(row=>row.length),[4,4,4]);
  assert.equal((await scene.bodies.all()).length,0);
  const evaluations=(await scene.cache.breakdown()).modelingEvaluations;
  const feature=await core.solid.loft(input);
  assert.equal((await scene.cache.breakdown()).modelingEvaluations,evaluations);
  const ref=feature.newSolids[0]!, proxy=await scene.getProxyFor(ref);
  checkSquare(proxy,Math.sqrt(200));
  assert.equal(proxy.faces.length,10);
  const keys=proxy.faces.map(f=>f.faceKeys).flat().sort();assert.equal(new Set(keys).size,10);
  // Legacy lofts stored only a corner number and a position in the evaluated output.
  const archive=unzipSync(Buffer.from((await scene.save()).file.base64,"base64"));
  const doc=JSON.parse(strFromU8(archive["document.json"]!));
  doc.engineFingerprint="loft-before-point-drag";
  doc.features[feature.id].operation.connections=feature.operation.connections.map(row=>
    row.map((p,i)=>({position:p.position,offset:i})));
  archive["document.json"]=strToU8(JSON.stringify(doc));
  const opened=(await core.scene.open(Buffer.from(zipSync(archive)).toString("base64"))).scene;
  await opened.timeline.replay({branch:(await opened.timeline.status()).branch,after:null});
  const refreshed=await opened.features.get(feature.id);
  assert.ok(refreshed.operation.type==="loft" && refreshed.operation.connections[2]!.every(p=>p.editable));
  const restored=await opened.getProxyFor({sceneId:opened.id,id:ref.id});
  checkSquare(restored,Math.sqrt(200));
  assert.deepEqual(restored.faces.flatMap(f=>f.faceKeys).sort(),keys);
  const before=await scene.timeline.list();
  await assert.rejects(core.solid.loft({sections:[{profile:a},{profile:c},{profile:b}]}),/Order Loft profiles/);
  assert.deepEqual(await scene.timeline.list(),before);
  await core.solid.loft({sections:[{profile:a},{profile:b},{profile:c}]},{editFeature:feature.id});
  checkSquare(await scene.getProxyFor(ref),20);
});

test("loft moves a corner onto an edge, holds its neighbors, and shifts the entire section",async t=>{
  const {core,scene}=await startCore(t,"Draggable connections");
  const a=(await circle(scene,10)).profile,b=await square(scene,20),c=await square(scene,40);
  const corners=[0,0.25,0.5,0.75];
  const points=corners.map((u):[number,number]=>[u,u===0?0.125:u]);
  const feature=await core.solid.loft({sections:[{profile:a},{profile:b},{profile:c,points}]});
  const top=feature.operation.connections[2]!.filter(p=>p.editable);
  assert.deepEqual(top.map(p=>p.parameter),points.map(p=>p[1]));
  near(top[0]!.position[0],0);near(top[0]!.position[1],10);
  const proxy=await scene.getProxyFor(feature.newSolids[0]!);
  const middle=feature.operation.connections[1]!.find(p=>p.source===0)!.position;
  const seamMid=middle.map((x,i)=>(x+top[0]!.position[i]!)/2);
  assert.ok(proxy.edges.some(e=>{
    const start=e.firstPoint*3,end=(e.firstPoint+e.pointCount-1)*3;
    return seamMid.every((x,i)=>Math.abs((proxy.edgePoints[start+i]!+proxy.edgePoints[end+i]!)/2-x)<1e-4);
  }),"the built seam connects the corner to the edge midpoint");
  const reopened=(await core.scene.open((await scene.save()).file.base64)).scene;
  await reopened.timeline.replay({branch:(await reopened.timeline.status()).branch,after:null});
  const restored=await reopened.features.get(feature.id);
  assert.ok(restored.operation.type==="loft" && "profile" in restored.operation.inputs.sections[2]!);
  assert.deepEqual(restored.operation.inputs.sections[2].points,points);
  const shifted=corners.map((u):[number,number]=>[u,(u+0.25)%1]);
  await core.solid.loft({sections:[{profile:a},{profile:b},{profile:c,points:shifted}]},{editFeature:feature.id});
  checkSquare(await scene.getProxyFor(feature.newSolids[0]!),Math.sqrt(200));
  const onCircle=await core.solid.loft({sections:[{profile:a,points},{profile:b},{profile:c}]},{preview:true});
  const circlePoint=onCircle.operation.connections[0]!.find(p=>p.source===0)!;
  near(circlePoint.position[0],0);near(circlePoint.position[1],10);
  const crossed=corners.map((u):[number,number]=>[u,u===0?0.3:u]);
  await assert.rejects(core.solid.loft({sections:[{profile:a},{profile:c,points:crossed}]}),/stay in order/);
});

function local(frame:PlaneFrame,p:XYZ):[number,number] {
  return [frame.u,frame.v].map(axis=>axis.reduce((n,k,i)=>n+k*(p[i]!-frame.origin[i]!),0)) as [number,number];
}
// A connected 3D guide built entirely from editable sketch lines on vertical construction planes.
async function guide(scene:Scene, points:XYZ[]):Promise<ConstructionPath> {
  const curves:ConstructionCurve[]=[];
  for(let i=1;i<points.length;i++){
    const a=points[i-1]!, b=points[i]!;
    const xy=scene.construction.builtin.planes.xy;
    const base=await scene.sketches.create(xy);
    const line=await base.primitives.add("line",{from:[a[0],a[1]],to:[b[0],b[1]]});
    await base.complete();
    const plane=await scene.construction.create({type:"anglePlane",line:{type:"sketchLine",line:line.curves[0]!},referencePlane:xy,angle:90});
    assert.ok("id" in plane && plane.operation.type==="construction" && plane.operation.resolved?.type==="plane");
    const sketch=await scene.sketches.create({sceneId:scene.id,id:plane.id});
    const frame=plane.operation.resolved.frame;
    const part=await sketch.primitives.add("line",{from:local(frame,a),to:local(frame,b)});
    await sketch.complete();curves.push({type:"sketch",curve:part.curves[0]!});
  }
  return {curves};
}

test("loft honors four spatial rails through the midsection, partial rails and conflict recovery",async t=>{
  const {core,scene}=await startCore(t,"Rail-guided Loft");
  const a=(await circle(scene,10)).profile,b=await square(scene,20),c=await square(scene,40);
  const sections=[{profile:a},{profile:b},{profile:c}];
  const rails:ConstructionPath[]=[];
  for(let i=0;i<4;i++){
    const angle=Math.PI/4+i*Math.PI/2;
    const at=(r:number,angle:number,z:number):XYZ=>[r*Math.cos(angle),r*Math.sin(angle),z];
    const radius=Math.sqrt(200);
    rails.push(await guide(scene,[at(10,angle,0),at(radius,angle,20),at(radius,angle+Math.PI/4,30),at(radius,angle+Math.PI/2,40)]));
  }
  const one=await core.solid.loft({sections,rails:rails.slice(0,1)},{preview:true});
  assert.ok(one.newSolidProperties[0]!.volume.value>0);
  await assert.rejects(core.solid.loft({sections:[{profile:a},{profile:b},{profile:c,offset:0}],rails}),/manual connection/);
  const feature=await core.solid.loft({sections,rails});
  const ref=feature.newSolids[0]!;
  checkSquare(await scene.getProxyFor(ref),20);
  await scene.timeline.replay({branch:(await scene.timeline.status()).branch,after:null});
  checkSquare(await scene.getProxyFor(ref),20);
  const bad={curves:rails[0]!.curves.slice(1)};
  await assert.rejects(core.solid.loft({sections,rails:[bad]}),/rail must cross/);
});

test("loft uses planar body faces and the selected boolean targets",async t=>{
  const {core,scene}=await startCore(t,"Joined Loft");
  const a=await square(scene,1),b=await square(scene,21);
  const base=await core.solid.extrude(a,{length1:5});
  const face=await base.faces.endCap1({profile:a}).only(),ref=base.newSolids[0]!;
  const joined=await core.solid.loft({sections:[{profile:face},{profile:b}],mode:"join",targets:[ref]});
  assert.deepEqual(joined.affectedSolids,[ref]);
  near(await volume(await scene.bodies.get(ref.id)),8000,1e-4);
});

test("aligned loft merges coplanar bands, supports reverse order and rejects collapsed twists",async t=>{
  const {core,scene}=await startCore(t,"Straight Loft");
  const a=await square(scene,1),b=await square(scene,21),c=await square(scene,41);
  const feature=await core.solid.loft({sections:[{profile:c},{profile:b},{profile:a}]});
  const proxy=await scene.getProxyFor(feature.newSolids[0]!);
  assert.equal(proxy.faces.length,6);
  near(await volume(await scene.bodies.get(proxy.body.id)),16000);
  await assert.rejects(core.solid.loft({sections:[{profile:a},{profile:b,offset:2}]}));
  const pattern=await core.solid.pattern({sceneId:scene.id,source:{kind:"features",features:[feature.id]},
    layout:{type:"rectangular",mode:"spacing",directions:[{axis:{type:"global",axis:"x"},positive:{count:2,length:30}}]}});
  assert.equal(pattern.newSolids.length,2);
  for(const copy of pattern.newSolids)near(await volume(await scene.bodies.get(copy.id)),16000);
  const xz=await scene.construction.create({type:"offsetPlane",support:scene.construction.builtin.planes.xz,offset:40});
  assert.ok("id" in xz);
  const cross=await scene.sketches.create({sceneId:scene.id,id:xz.id});
  await cross.primitives.add("circle",{center:[35,65],diameter:20});await cross.complete();
  const perpendicular=await cross.regions.only();
  const tilted=await core.solid.loft({sections:[{profile:a},{profile:perpendicular}],end:{type:"normal"}});
  assert.ok(await volume(await scene.bodies.get(tilted.newSolids[0]!.id))>0);
});

test("G1 and G2 continue a selected cylinder wall at either end and persist through replay",async t=>{
  const {core,scene}=await startCore(t,"Loft end continuity");
  const {profile,edge}=await circle(scene,10);
  const base=await core.solid.extrude(profile,{length1:10});
  const cap=await base.faces.endCap1({profile}).only();
  const wall=await base.faces.sideFaces1({profile,edge}).only();
  const top=await square(scene,35);
  const sections=[{profile:cap},{profile:top}];
  const volumes:number[]=[];
  for(const type of ["tangent","curvature"] as const){
    const start={type,faces:[wall]};
    const loft=await core.solid.loft({sections,start});
    const v=await volume(await scene.bodies.get(loft.newSolids[0]!.id));
    const reverse=await core.solid.loft({sections:[...sections].reverse(),end:start});
    near(await volume(await scene.bodies.get(reverse.newSolids[0]!.id)),v,0.005);
    volumes.push(v);
    const weighted=await core.solid.loft({sections:[{profile:cap,strength:75},{profile:top}],start},{preview:true});
    assert.equal(weighted.operation.connections[0]![0]!.tangents!.length,1);
    assert.ok(Math.abs(weighted.newSolidProperties[0]!.volume.value-v)>0.1);
    // Compress the archive for the loopback transport's message-size limit.
    const archive=unzipSync(Buffer.from((await scene.save()).file.base64,"base64"));
    const opened=(await core.scene.open(Buffer.from(zipSync(archive)).toString("base64"))).scene;
    await opened.timeline.replay({branch:(await opened.timeline.status()).branch,after:null});
    near(await volume(await opened.bodies.get(loft.newSolids[0]!.id)),v,0.005);
  }
  assert.ok(Math.abs(volumes[0]!-volumes[1]!)>1);
  await assert.rejects(core.solid.loft({sections,start:{type:"curvature",faces:[cap]}}),/adjacent wall/);
});

test("G2 follows nonzero spherical curvature at the equator",async t=>{
  const {core,scene}=await startCore(t,"Spherical Loft support");
  const meridian=await scene.sketches.create(scene.construction.builtin.planes.xz);
  await meridian.primitives.add("arc",{center:[0,0],radius:10,start:-90,end:0});
  await meridian.primitives.add("line",{from:[10,0],to:[0,0]});
  await meridian.primitives.add("line",{from:[0,0],to:[0,-10]});
  await meridian.complete();
  const base=await core.solid.revolve(await meridian.regions.only(),{type:"global",axis:"z"},{});
  const body=await scene.bodies.get(base.newSolids[0]!.id);
  const faces=await body.faces.all();
  const props=await Promise.all(faces.map(f=>body.faces.properties(f)));
  const cap=faces[props.findIndex(p=>p.surface==="plane")]!;
  const wall=faces[props.findIndex(p=>p.surface!=="plane")]!;
  const plane=await scene.construction.create({type:"offsetPlane",support:scene.construction.builtin.planes.xy,offset:6});
  assert.ok("id" in plane);
  const top=await scene.sketches.create({sceneId:scene.id,id:plane.id});
  await top.primitives.add("circle",{center:[0,0],diameter:16});await top.complete();
  const sections=[{profile:cap},{profile:await top.regions.only()}];
  const volumes:number[]=[];
  for(const type of ["tangent","curvature"] as const){
    const loft=await core.solid.loft({sections,start:{type,faces:[wall]}});
    volumes.push(await volume(await scene.bodies.get(loft.newSolids[0]!.id)));
  }
  const round=(await circle(scene,10)).profile;
  const straightEnd=await core.solid.loft({sections:[{profile:round,continuity:"g2"},sections[1]!]});
  const v=await volume(await scene.bodies.get(straightEnd.newSolids[0]!.id));
  const reversed=await core.solid.loft({sections:[sections[1]!,{profile:round,continuity:"g2"}]});
  near(await volume(await scene.bodies.get(reversed.newSolids[0]!.id)),v,0.005);
  volumes.push(v);
  // Integrate the independent solid of revolution. The free G1 cubic has
  // radial acceleration -8 at the rim. Matching the sphere requires -speed²/R.
  const speed=Math.hypot(2,6);
  for(const [i,accel] of [-8,-speed*speed/10,0].entries()){
    const r=[10,10,10+accel/20,8+0.8+4/20,8+0.4,8];
    const z=[0,speed/5,2*speed/5+(i===2?0:36-4*speed-12)/20,
      6-12/5+(-36+24+2*speed)/20,6-6/5,6];
    const value=(p:number[],t:number)=>{
      p=[...p];
      while(p.length>1)p=p.slice(1).map((v,j)=>p[j]!*(1-t)+v*t);
      return p[0]!;
    };
    const dz=z.slice(1).map((v,j)=>5*(v-z[j]!));
    let expected=0;
    for(let k=0;k<2000;++k){
      const t=(k+0.5)/2000;
      expected+=Math.PI*value(r,t)**2*value(dz,t)/2000;
    }
    near(volumes[i]!,expected,0.01);
  }
});

test("smooth Loft follows a guide and rejects a conflicting end tangent",async t=>{
  const {core,scene}=await startCore(t,"Smooth guided Loft");
  const a=(await circle(scene,10)).profile,b=await square(scene,20),c=await square(scene,40);
  const sections=[{profile:a},{profile:b},{profile:c}];
  const railSketch=await scene.sketches.create(scene.construction.builtin.planes.xz);
  const rail=await railSketch.primitives.add("line",{from:[10,0],to:[10,40]});
  await railSketch.complete();
  const rails:ConstructionPath[]=[{curves:[{type:"sketch",curve:rail.curves[0]!}]}];
  const loft=await core.solid.loft({sections,rails,smooth:true,start:{type:"normal"}});
  assert.ok(await volume(await scene.bodies.get(loft.newSolids[0]!.id))>0);
  const guidedG2=await core.solid.loft({sections:[{profile:a,continuity:"g2"},{profile:b,continuity:"g2"},{profile:c}],rails});
  assert.ok(guidedG2.operation.connections.every(row=>row.some(p=>p.guided)));
  const tilted=await guide(scene,[[10,0,0],[10,10,20]]);
  await assert.rejects(core.solid.loft({sections:sections.slice(0,2),rails:[tilted],start:{type:"normal"}}),/rail conflicts with the end tangent/);
});

test("Loft matches all walls of a rectangular rim and diagnoses missing supports",async t=>{
  const {core,scene}=await startCore(t,"Four wall Loft support");
  const bottom=await square(scene,1);
  const base=await core.solid.extrude(bottom,{length1:5});
  const body=await scene.bodies.get(base.newSolids[0]!.id);
  const cap=await base.faces.endCap1({profile:bottom}).only();
  const faces=await body.faces.all();
  const props=await Promise.all(faces.map(f=>body.faces.properties(f)));
  const walls=faces.filter((_,i)=>Math.abs(props[i]!.centroid[2]-3.5)<1e-6);
  assert.equal(walls.length,4);
  const sections=[{profile:cap},{profile:await square(scene,20)}];
  await assert.rejects(core.solid.loft({sections,start:{type:"curvature",faces:walls.slice(1)}}),/entire Loft profile boundary/);
  const result=await core.solid.loft({sections,start:{type:"curvature",faces:walls},end:{type:"normal"},
    mode:"join",targets:[base.newSolids[0]!]});
  assert.equal(result.affectedSolids.length,1);
  near(await volume(body),7600,0.001);
});

test("circle to square to perpendicular square retains guide and point correspondence",async t=>{
  const {core,scene}=await startCore(t,"Turning Loft");
  const a=(await circle(scene,10)).profile,b=await square(scene,20);
  const xz=await scene.construction.create({type:"offsetPlane",support:scene.construction.builtin.planes.xz,offset:40});
  assert.ok("id" in xz && xz.operation.type==="construction" && xz.operation.resolved?.type==="plane");
  const end=await scene.sketches.create({sceneId:scene.id,id:xz.id});
  const rect=await end.primitives.add("rectangle",{from:[-10,40],to:[10,60]});
  assert.equal(rect.lines.length,4);await end.complete();
  const c=await end.regions.only();
  const sections=[{profile:a},{profile:b},{profile:c}];
  const preview=await core.solid.loft({sections},{preview:true});
  const points=preview.operation.connections.map(row=>row[0]!.position);
  const rail=await guide(scene,points);
  const guided=await core.solid.loft({sections,rails:[rail]});
  assert.ok(guided.operation.connections.every(row=>row.some(p=>p.guided)));
  const manual=await core.solid.loft({sections:[{profile:a},{profile:b},{profile:c,points:[[0,0.125],[0.25,0.25],[0.5,0.5],[0.75,0.75]]}],smooth:true});
  assert.equal(manual.operation.connections[2]!.find(p=>p.source===0)!.parameter,0.125);
});

test("four profile G2 loft bends before the upper square and replays its profile conditions",async t=>{
  const {core,scene}=await startCore(t,"Circle, two stacked squares and upright square");
  const circleProfile=(await circle(scene,10)).profile;
  const lower=await square(scene,20), upper=await square(scene,40);
  const xz=await scene.construction.create({type:"offsetPlane",support:scene.construction.builtin.planes.xz,offset:55});
  assert.ok("id" in xz);
  const upright=await scene.sketches.create({sceneId:scene.id,id:xz.id});
  await upright.primitives.add("rectangle",{from:[-10,45],to:[10,65]});await upright.complete();
  const sections=[circleProfile,lower,upper,await upright.regions.only()].map(profile=>({profile,continuity:"g2" as const}));
  const feature=await core.solid.loft({sections});
  const ref=feature.newSolids[0]!,proxy=await scene.getProxyFor(ref);
  let lateralTravel=0;
  for(const edge of proxy.edges){
    const points=proxy.edgePoints.subarray(3*edge.firstPoint,3*(edge.firstPoint+edge.pointCount));
    const a=points[2]!,b=points.at(-1)!;
    if(Math.abs(Math.min(a,b)-20)>1e-4 || Math.abs(Math.max(a,b)-40)>1e-4)continue;
    for(let i=1;i<points.length;i+=3)lateralTravel=Math.max(lateralTravel,Math.abs(points[i]!-points[1]!));
  }
  assert.ok(lateralTravel>0.1,"the middle seam bends before reaching the upper square");
  const v=await volume(await scene.bodies.get(ref.id));
  const archive=unzipSync(Buffer.from((await scene.save()).file.base64,"base64"));
  const restored=(await core.scene.open(Buffer.from(zipSync(archive)).toString("base64"))).scene;
  await restored.timeline.replay({branch:(await restored.timeline.status()).branch,after:null});
  const copy=await restored.features.get(feature.id);
  assert.ok(copy.operation.type==="loft");
  assert.deepEqual(copy.operation.inputs.sections.map(s=>"profile" in s && s.continuity),["g2","g2","g2","g2"]);
  near(await volume(await restored.bodies.get(ref.id)),v,0.005);
  await core.solid.loft({sections:sections.map((s,i)=>i===2?{...s,continuity:"g0"}:s)},{editFeature:feature.id});
  assert.ok(Math.abs(await volume(await scene.bodies.get(ref.id))-v)>1);
});

test("Solid Loft caps only regular ends and preserves tip references across edits and replay",async t=>{
  const {core,scene}=await startCore(t,"Sharp Solid Loft");
  const {profile}=await circle(scene,10);
  const sketch=await scene.sketches.create(scene.construction.builtin.planes.xz);
  const tips=[];
  for(const z of [-20,20]){
    const point=(await sketch.primitives.add("point",{position:[0,z]})).points[0]!;
    tips.push({point:{type:"sketch" as const,point}});
  }
  const guide=await sketch.primitives.add("line",{from:[10,0],to:[0,20]});
  await sketch.complete();
  const top=tips[1]!,bottom=tips[0]!;
  const rails:ConstructionPath[]=[{curves:[{type:"sketch",curve:guide.curves[0]!}]}];
  for(const sections of [[{profile},top],[top,{profile}]]){
    const cone=await core.solid.loft({sections,rails});
    near(await volume(await scene.bodies.get(cone.newSolids[0]!.id)),Math.PI*2000/3,0.01);
    const mesh=await scene.getProxyFor(cone.newSolids[0]!);
    assert.ok(mesh.faces.every(face=>face.faceKeys.length>0));
  }
  const two=await core.solid.loft({sections:[bottom,{profile},top]});
  const body=two.newSolids[0]!;
  const measure=async()=>volume(await scene.bodies.get(body.id));
  near(await measure(),Math.PI*4000/3,0.02);
  const keys=async()=> (await scene.getProxyFor(body)).faces.flatMap(face=>face.faceKeys).sort();
  const names=await keys();
  assert.equal(new Set(names).size,8);
  const param=await scene.parameters.add({name:"pull",unit:"scalar",formula:"50"});
  const driven=await core.solid.loft({sections:[bottom,{profile,continuity:"g2",strength:"pull"},top]},{editFeature:two.id});
  assert.equal(driven.operation.connections[1]![0]!.tangents!.length,2);
  const small=await measure();
  await scene.parameters.update(param.id,{name:"reach",formula:"150"});
  const large=await measure();
  assert.ok(Math.abs(large-small)>1);
  assert.deepEqual(await keys(),names);
  const before=await scene.timeline.list();
  await assert.rejects(core.solid.loft({sections:[top,bottom]}),/profile/);
  await assert.rejects(core.solid.loft({sections:[{profile},top,{profile}]}),/start or end/);
  await assert.rejects(core.solid.loft({sections:[{profile},top],end:{type:"normal"}}),/sharp/);
  await assert.rejects(core.solid.loft({sections:[{profile},bottom],rails}),/rail/);
  await assert.rejects(core.solid.loft({sections:[{profile,continuity:"g1",strength:0},top]}),/positive/);
  await assert.rejects(core.solid.loft({sections:[top,{profile},top]}));
  assert.deepEqual(await scene.timeline.list(),before);
  const opened=(await core.scene.open((await scene.save()).file.base64)).scene;
  try{
    const report=await opened.timeline.replay({branch:"main",after:null});
    assert.ok(report.success,JSON.stringify(report));
    near(await volume(await opened.bodies.get(body.id)),large,0.01);
    assert.deepEqual((await opened.getProxyFor({...body,sceneId:opened.id})).faces.flatMap(f=>f.faceKeys).sort(),names);
  }finally{await opened.close();}
});

test("Solid Loft influence controls the end blend and a pointed pyramid joins its target",async t=>{
  const {core,scene}=await startCore(t,"Loft tip and Join");
  const profile=await square(scene,1);
  const sketch=await scene.sketches.create(scene.construction.builtin.planes.xz);
  const point=(await sketch.primitives.add("point",{position:[0,21]})).points[0]!;
  await sketch.complete();
  const tip={point:{type:"sketch" as const,point}};
  const pyramid=await core.solid.loft({sections:[{profile},tip]});
  const ref=pyramid.newSolids[0]!;
  near(await volume(await scene.bodies.get(ref.id)),8000/3,0.01);
  const base=await (await scene.bodies.get(ref.id)).faces.query({normal:[0,0,-1]}).only();
  const downstream=await core.solid.extrude(base,{length1:2,mode:"newBody"});
  for(const continuity of ["g1","g2"] as const){
    const values=[];
    for(const strength of [50,100,150]){
      const feature=await core.solid.loft({sections:[{profile,continuity,strength},tip]},{editFeature:pyramid.id});
      const [handle]=feature.operation.connections[0]![0]!.tangents!;
      near(Math.hypot(...handle![1]),Math.hypot(10,20)*strength/300,1e-5);
      values.push(await volume(await scene.bodies.get(ref.id)));
      near(await volume(await scene.bodies.get(downstream.newSolids[0]!.id)),800,0.01);
    }
    assert.ok(Math.abs(values[0]!-values[2]!)>1);
  }
  const stock=await core.solid.extrude(profile,{length1:5});
  const cap=await stock.faces.endCap1({profile}).only();
  const joined=await core.solid.loft({sections:[{profile:cap},tip],mode:"join",targets:stock.newSolids});
  assert.deepEqual(joined.affectedSolids,stock.newSolids);
  near(await volume(await scene.bodies.get(stock.newSolids[0]!.id)),4000,0.01);
});
