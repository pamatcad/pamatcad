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
  assert.ok(restored.operation.type==="loft");assert.deepEqual(restored.operation.inputs.sections[2]!.points,points);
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
  const cross=await scene.sketches.create(scene.construction.builtin.planes.xz);
  await cross.primitives.add("circle",{center:[0,0],diameter:20});await cross.complete();
  const perpendicular=await cross.regions.only();
  await assert.rejects(core.solid.loft({sections:[{profile:a},{profile:perpendicular}]}),/parallel planes/);
});
