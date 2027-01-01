import assert from "node:assert/strict";
import {test} from "node:test";
import type {AlignReference, AlignSnap, BodyProxy, FaceRef, SolidAlign} from "@pamatcad/sdk";
import {startCore} from "../../support/core.js";
import {block,circle,near,volume} from "../../support/extrude.js";

const plane=(plane:FaceRef,path:string[]=[]):AlignReference=>({geometry:{type:"plane",plane},path});
const curve=(body:BodyProxy,i:number,at:AlignSnap,path:string[]=[]):AlignReference=>({
  geometry:{type:"curve",curve:{type:"edge",edge:body.edges[i]!.edge},at},path
});
const vertex=(body:BodyProxy,i:number,path:string[]=[]):AlignReference=>({
  geometry:{type:"point",point:{type:"vertex",vertex:body.vertices[i]!.vertex}},path
});

test("Align midpoint preview, signed twist, copy, stable references and source replay",async t=>{
  const {core,scene}=await startCore(t,"Midpoint alignment");
  const a=await block(core,scene,0,10),b=await block(core,scene,25,6);
  const x=await scene.getProxyFor(a.ref),y=await scene.getProxyFor(b.ref);
  const command:SolidAlign={sceneId:scene.id,objects:{type:"bodies",bodies:[a.ref]},
    from:curve(x,0,"midpoint"),to:curve(y,0,"midpoint"),mode:"pointToPoint"};
  const preview=await core.solid.align(command,{preview:true});
  assert.equal((await scene.getProxyFor(a.ref)).revision,x.revision);
  assert.ok(preview.operation.type==="align"&&preview.operation.resolved);
  near(preview.operation.resolved[2][3],23);
  await scene.discardPreview();
  const directed=await core.solid.align({...command,mode:"pointAndDirection",offset:"-2 mm",rotation:"-90 deg",copy:true});
  assert.ok(directed.operation.type==="align"&&directed.operation.guide);
  const {pivot,to,axis}=directed.operation.guide;
  near(pivot[2],to[2]-2*axis![2]);
  near(await volume(await scene.bodies.get(directed.newSolids[0]!.id)),1000);
  assert.equal((await scene.getProxyFor(a.ref)).revision,x.revision);
  const placed=await core.solid.align(command);
  assert.deepEqual(placed.affectedSolids,[a.ref]);
  near(Math.min(...(await scene.getProxyFor(a.ref)).vertices.map(v=>v.position[2])),23);
  await core.solid.extrude(b.profile,{start:{type:"offset",offset:25},length1:8},{editFeature:b.feature.id});
  near(Math.min(...(await scene.getProxyFor(a.ref)).vertices.map(v=>v.position[2])),24);
  const opened=await core.scene.open((await scene.save()).file.base64);
  try{
    const doc=opened.scene;
    for(let i=0;i<2;i++){
      const report=await doc.timeline.replay({branch:(await doc.timeline.status()).branch,after:null});
      assert.ok(report.success,JSON.stringify(report.diagnostics));
      const f=await doc.features.get(placed.id);
      near(Math.min(...(await doc.getProxyFor(f.affectedSolids[0]!)).vertices.map(v=>v.position[2])),24);
    }
  }finally{await opened.scene.close()}
});

test("Align planes preserve lateral position, flip and edit without accumulating changes",async t=>{
  const {core,scene}=await startCore(t,"Planes");
  const a=await block(core,scene,0,10),b=await block(core,scene,25,6);
  const from=await a.feature.faces.endCap1({profile:a.profile}).only();
  const to=await b.feature.faces.startCap({profile:b.profile})!.only();
  await core.solid.move(scene.id,[a.ref],{translation:[11,0,0],rotation:[0,0,0]});
  const data:SolidAlign={sceneId:scene.id,objects:{type:"bodies",bodies:[a.ref]},from:plane(from),to:plane(to),offset:-3};
  const move=await core.solid.align(data);
  const centroid=async()=>(await a.body.faces.properties(from)).centroid;
  near((await centroid())[0],16);near((await centroid())[2],28);
  const edit=await core.solid.align({...data,flip:true,offset:2},{editFeature:move.id});
  assert.equal(edit.id,move.id);
  near((await centroid())[2],23);
  near(Math.max(...(await scene.getProxyFor(a.ref)).vertices.map(v=>v.position[2])),33);
  near(await volume(a.body),1000);
  await assert.rejects(core.solid.align({...data,to:data.from}),/destination/i);
  await assert.rejects(core.solid.align({...data,mode:"pointToPoint"}),/two points/i);
});

test("Align face centers account for holes and follow upstream edits and replay",async t=>{
  const {core,scene}=await startCore(t,"Face centers");
  const a=await block(core,scene,0,10);
  const from=await a.feature.faces.endCap1({profile:a.profile}).only();
  const sketch=await scene.sketches.create(scene.construction.builtin.planes.xy);
  await sketch.primitives.add("rectangle",{from:[20,0],to:[30,10]});
  const hole=await sketch.primitives.add("circle",{center:[22,5],diameter:2});
  await sketch.complete();
  const profile=(await sketch.getProxy()).regions.find(r=>r.holes.length===1)!.region;
  const target=await core.solid.extrude(profile,{length1:6});
  const to=await target.faces.endCap1({profile}).only();
  const wall=await target.faces.sideFaces1({profile,edge:hole.curves[0]!}).only();
  const command:SolidAlign={sceneId:scene.id,objects:{type:"bodies",bodies:[a.ref]},
    from:{geometry:{type:"faceCenter",face:from}},to:{geometry:{type:"faceCenter",face:to}}};
  await assert.rejects(core.solid.align({...command,to:{geometry:{type:"faceCenter",face:wall}}}),/planar face/i);
  const x=25+3*Math.PI/(100-Math.PI);
  const preview=await core.solid.align({...command,mode:"pointToPoint"},{preview:true});
  assert.ok(preview.operation.type==="align"&&preview.operation.resolved);
  near(preview.operation.resolved[0][3],x-5);
  near(preview.operation.resolved[2][3],-4);
  await scene.discardPreview();
  const placed=await core.solid.align({...command,offset:2});
  assert.ok(placed.operation.type==="align"&&placed.operation.guide);
  assert.equal(placed.operation.guide.mode,"pointAndDirection");
  const center=(await a.body.faces.properties(from)).centroid;
  near(center[0],x);near(center[1],5);near(center[2],8);
  near(await volume(a.body),1000);
  await core.solid.extrude(profile,{length1:9},{editFeature:target.id});
  near((await a.body.faces.properties(from)).centroid[2],11);
  const {scene:doc}=await core.scene.open((await scene.save()).file.base64);
  try{
    for(let i=0;i<2;i++){
      const report=await doc.timeline.replay({branch:(await doc.timeline.status()).branch,after:null});
      assert.ok(report.success,JSON.stringify(report.diagnostics));
      const feature=await doc.features.get(placed.id);
      const body=await doc.bodies.get(feature.affectedSolids[0]!.id);
      const top=await body.faces.query({origin:{feature:a.feature.id,role:"endCap1"}}).only();
      const centroid=(await body.faces.properties(top)).centroid;
      near(centroid[0],x);near(centroid[2],11);
    }
  }finally{await doc.close()}
});

test("Align vertices, rotation about a datum and secondary reference directions",async t=>{
  const {core,scene}=await startCore(t,"Align orientations");
  const a=await block(core,scene,0,10),b=await block(core,scene,25,6);
  const x=await scene.getProxyFor(a.ref),y=await scene.getProxyFor(b.ref);
  const data:SolidAlign={sceneId:scene.id,objects:{type:"bodies",bodies:[a.ref]},from:vertex(x,0),to:vertex(y,0),rotation:-45};
  await assert.rejects(core.solid.align(data),/rotation axis/i);
  const rot=await core.solid.align({...data,rotationAxis:{geometry:{type:"axis",axis:scene.construction.builtin.axes.z}}},{preview:true});
  assert.ok(rot.operation.type==="align"&&rot.operation.resolved);
  near(rot.operation.resolved[1][0],-Math.SQRT1_2);
  const v=await core.solid.align({...data,from:curve(x,0,"line"),to:curve(y,0,"line"),rotation:0,
    sourceDirection:{geometry:{type:"axis",axis:scene.construction.builtin.axes.x}},
    targetDirection:{geometry:{type:"axis",axis:scene.construction.builtin.axes.y}}});
  assert.ok(v.operation.type==="align"&&v.operation.resolved);
  near(v.operation.resolved[1][0],1);near(v.operation.resolved[2][3],0);
  near(await volume(a.body),1000);
});

test("Align circular centers and cylinder axes use different axial positions",async t=>{
  const {core,scene}=await startCore(t,"Cylinder axes");
  const rim=await circle(scene,4),target=await circle(scene,7,[20,10]);
  const a=await core.solid.extrude(rim.profile,{length1:10}),b=await core.solid.extrude(target.profile,{start:{type:"offset",offset:30},length1:5});
  const x=await scene.getProxyFor(a.newSolids[0]!),y=await scene.getProxyFor(b.newSolids[0]!);
  const cylinder=async(p:BodyProxy):Promise<AlignReference>=>{
    const body=await scene.bodies.get(p.body.id);
    for(const f of p.faces)if((await body.faces.properties(f.face)).surface==="cylinder")return {geometry:{type:"cylinder",face:f.face}};
    throw Error("No cylinder")
  };
  const data:SolidAlign={sceneId:scene.id,objects:{type:"bodies",bodies:a.newSolids},from:await cylinder(x),to:await cylinder(y)};
  const preview=await core.solid.align(data,{preview:true});
  assert.ok(preview.operation.type==="align"&&preview.operation.resolved);
  near(preview.operation.resolved[0][3],20);near(preview.operation.resolved[1][3],10);near(preview.operation.resolved[2][3],0);
  const match=await core.solid.align({...data,from:curve(x,x.edges.findIndex(e=>e.closed),"center"),to:curve(y,y.edges.findIndex(e=>e.closed),"center")});
  assert.ok(match.operation.type==="align"&&match.operation.resolved);
  assert.ok(match.operation.resolved[2][3]>15);
});

test("Align linked instances uses occurrence paths, preserves the definition and respects grounding",async t=>{
  const {core,scene}=await startCore(t,"Part alignment");
  const a=await block(core,scene,0,10);
  const part=await scene.parts.apply({type:"create",name:"Bracket",parent:null,objects:[a.ref.id]});
  assert.ok("id" in part);
  const second=await scene.parts.apply({type:"instance",part:part.id,parent:null});
  assert.ok("id" in second);
  const p=await scene.getProxyFor(a.ref);
  const command:SolidAlign={sceneId:scene.id,objects:{type:"instances",instances:[second.id]},
    from:vertex(p,0,[second.id]),to:vertex(p,0,[part.id])};
  await core.solid.align(command);
  const parts=await scene.parts.list();
  assert.deepEqual(parts.instances[part.id]!.placement,parts.instances[second.id]!.placement);
  assert.equal((await scene.getProxyFor(a.ref)).revision,p.revision);
  await scene.parts.apply({type:"ground",instance:second.id,grounded:true});
  await assert.rejects(core.solid.align(command),/unground/i);
  const copy=await core.solid.align({...command,copy:true});
  assert.equal((await scene.parts.list()).instances[copy.id+"/"+second.id]!.part,part.id);
  const report=await scene.timeline.replay({branch:(await scene.timeline.status()).branch,after:null});
  assert.ok(report.success,JSON.stringify(report.diagnostics));
  assert.deepEqual((await scene.parts.list()).instances[part.id]!.placement,parts.instances[part.id]!.placement);
});

test("Align endpoint order matches display samples, percentage and oblique sketch references",async t=>{
  const {core,scene}=await startCore(t,"Edge directions");
  const a=await block(core,scene,0,10),x=await scene.getProxyFor(a.ref);
  const sketch=await scene.sketches.create(scene.construction.builtin.planes.xy);
  const line=await sketch.primitives.add("line",{from:[20,20],to:[23,24]});await sketch.complete();
  const to:AlignReference={geometry:{type:"curve",curve:{type:"sketch",curve:line.curves[0]!},at:{percentage:25}}};
  for(const [index,e] of x.edges.entries()){
    const data:SolidAlign={sceneId:scene.id,objects:{type:"bodies",bodies:[a.ref]},from:curve(x,index,"start"),to,mode:"pointAndDirection"};
    const p=await core.solid.align(data,{preview:true});
    assert.ok(p.operation.type==="align"&&p.operation.resolved&&p.operation.guide);
    const {from,pivot}=p.operation.guide;
    for(let i=0;i<3;i++)near(from[i]!,x.edgePoints[3*e.firstPoint+i]!);
    near(pivot[0],20.75);near(pivot[1],21);near(pivot[2],0);
    const end=3*(e.firstPoint+e.pointCount-1);
    const [dx,dy,dz]=p.operation.resolved.map(row=>row[0]*(x.edgePoints[end]!-from[0])+row[1]*(x.edgePoints[end+1]!-from[1])+row[2]*(x.edgePoints[end+2]!-from[2]));
    near(Math.abs(dx!),6);near(Math.abs(dy!),8);near(dz!,0);
  }
  await scene.discardPreview();
});

test("Align resolves arc centers, sketch endpoints and a constructed midpoint",async t=>{
  const {core,scene}=await startCore(t,"Sketch and datum anchors");
  const a=await block(core,scene,0,10),body=await scene.getProxyFor(a.ref);
  const sketch=await scene.sketches.create(scene.construction.builtin.planes.xy);
  const arc=await sketch.primitives.add("arc",{center:[30,10],radius:7,start:15,end:130});
  const line=await sketch.primitives.add("line",{from:[-8,20],to:[4,36]});
  await sketch.complete();
  const datum=await scene.construction.create({type:"midpoint",line:{type:"sketch",curve:line.curves[0]!}});
  assert.ok("id" in datum);
  const anchors:[AlignReference,number,number][]=[
    [{geometry:{type:"curve",curve:{type:"sketch",curve:arc.curves[0]!},at:"center"}},30,10],
    [{geometry:{type:"point",point:{type:"sketch",point:line.points[1]!}}},4,36],
    [{geometry:{type:"point",point:{type:"construction",point:{sceneId:scene.id,id:datum.id}}}},-2,28],
  ];
  for(const [to,x,y] of anchors){
    const preview=await core.solid.align({sceneId:scene.id,objects:{type:"bodies",bodies:[a.ref]},
      from:vertex(body,0),to},{preview:true});
    assert.ok(preview.operation.type==="align"&&preview.operation.resolved);
    const [dx,dy,dz]=preview.operation.resolved.map(row=>row[3]);
    const p=body.vertices[0]!.position;
    near(p[0]+dx!,x);near(p[1]+dy!,y);near(p[2]+dz!,0);
  }
  await scene.discardPreview();
});

test("Align in a rotated parent uses the picked path and follows placement edits",async t=>{
  const {core,scene}=await startCore(t,"Nested alignment");
  const datum=await scene.construction.create({type:"offsetPlane",support:scene.construction.builtin.planes.xy,offset:0});
  assert.ok("id" in datum);
  const parent=await scene.parts.apply({type:"create",name:"Parent",parent:null,objects:[datum.id]});
  assert.ok("id" in parent);
  await scene.parts.activate(parent.id);
  const a=await block(core,scene,0,10);
  const child=await scene.parts.apply({type:"create",name:"Child",parent:parent.id,objects:[a.ref.id]});
  assert.ok("id" in child);
  await scene.parts.activate(null);
  const rotate=await scene.parts.apply({type:"place",instances:[parent.id],copy:false,transform:{type:"move",rotation:[0,0,90],translation:[10,0,0]}});
  assert.ok("id" in rotate);
  const command:SolidAlign={sceneId:scene.id,objects:{type:"instances",instances:[child.id]},
    context:[parent.id],from:{geometry:{type:"origin"},path:[parent.id,child.id]},to:{geometry:{type:"origin"}},mode:"pointToPoint"};
  await assert.rejects(core.solid.align(command),/active Part/);
  await scene.parts.activate(parent.id);
  const aligned=await core.solid.align(command);
  assert.ok(aligned.operation.type==="align");
  const translation=async()=>(await scene.parts.list()).instances[child.id]!.placement.map(row=>row[3]);
  const first=await translation();near(first[0]!,0);near(first[1]!,10);near(first[2]!,0);
  await scene.parts.activate(null);
  await scene.parts.apply({type:"place",instances:[parent.id],copy:false,transform:{type:"move",rotation:[0,0,90],translation:[15,0,0]}},rotate.id);
  near((await translation())[1]!,15);
  const opened=await core.scene.open((await scene.save()).file.base64);
  try{
    const doc=opened.scene,report=await doc.timeline.replay({branch:(await doc.timeline.status()).branch,after:null});
    assert.ok(report.success,JSON.stringify(report.diagnostics));
    near((await doc.parts.list()).instances[child.id]!.placement[1][3],15);
  }finally{await opened.scene.close()}
});

test("Align validates references atomically and follows parameters through undo and redo",async t=>{
  const {core,scene}=await startCore(t,"Parametric Align");
  const a=await block(core,scene,0,10);
  const from=await a.feature.faces.endCap1({profile:a.profile}).only();
  const gap=await scene.parameters.add({name:"clearance",unit:"mm",formula:"-3"});
  const roll=await scene.parameters.add({name:"roll",unit:"deg",formula:"-15"});
  const data:SolidAlign={
    sceneId:scene.id,objects:{type:"bodies",bodies:[a.ref]},
    from:plane(from),to:{geometry:{type:"plane",plane:scene.construction.builtin.planes.yz}},
    rotation:"roll",offset:"clearance",
  };
  const before=await scene.getProxyFor(a.ref);
  const axis:AlignReference={geometry:{type:"axis",axis:scene.construction.builtin.axes.z}};
  await assert.rejects(core.solid.align({...data,sourceDirection:axis}),/both reference/i);
  await assert.rejects(core.solid.align({...data,sourceDirection:axis,targetDirection:axis}),/parallel/i);
  await assert.rejects(core.solid.align({...data,from:curve(before,0,{percentage:101})}),/percentage/i);
  await assert.rejects(core.solid.align({...data,from:plane(from,["missing"])}),/path/i);
  await assert.rejects(core.solid.align({...data,objects:{type:"bodies",bodies:[a.ref,a.ref]}}),/distinct/i);
  assert.equal((await scene.getProxyFor(a.ref)).revision,before.revision);
  const move=await core.solid.align(data);
  const center=async()=>(await a.body.faces.properties(from)).centroid;
  near((await center())[0],-3);
  await scene.history.undo();near((await center())[0],5);
  await scene.history.redo();near((await center())[0],-3);
  await scene.parameters.update(gap.id,{name:"gap"});
  await scene.parameters.update(gap.id,{formula:"4"});
  near((await center())[0],4);
  await scene.parameters.update(roll.id,{formula:"-90"});
  const {operation}=await scene.features.get(move.id);
  assert.ok(operation.type==="align"&&operation.resolved);
  near(operation.resolved[0][2],-1);
  near(operation.resolved[2][1],-1);
  near(await volume(a.body),1000);
});

test("Align public commands replay through a fresh CLI", {skip:process.env.PAMATCAD_TEST_RUNTIME==="wasm"},async t=>{
  const {Core,WebSocketTransport}=await import("@pamatcad/sdk");
  const start=await startCore(t,"Align CLI"),transport=await WebSocketTransport.connect(start.url);
  type Method=import("@pamatcad/sdk").Method;
  const calls:{method:Method;params:import("@pamatcad/sdk").Parameters<Method>;result:unknown}[]=[];
  const core=new Core({
    async request(method,params){
      const result=await transport.request(method,params);
      calls.push(structuredClone({method,params,result}));return result;
    },
    close(){transport.close()}
  });
  t.after(()=>core.close());
  const scene=await core.scene.create("Align copies");
  const a=await block(core,scene,0,10),b=await block(core,scene,15,4);
  const result=await core.solid.align({sceneId:scene.id,objects:{type:"bodies",bodies:[a.ref,b.ref]},copy:true,
    from:vertex(await scene.getProxyFor(a.ref),0),to:{geometry:{type:"origin"}}});
  assert.equal(result.newSolids.length,2);
  near(await volume(await scene.bodies.get(result.newSolids[1]!.id)),400);
  await core.solid.align({sceneId:scene.id,objects:{type:"bodies",bodies:[a.ref]},
    from:{geometry:{type:"faceCenter",face:await a.feature.faces.endCap1({profile:a.profile}).only()}},
    to:{geometry:{type:"faceCenter",face:await b.feature.faces.endCap1({profile:b.profile}).only()}}});
  const fresh=await startCore(t,"Align CLI"),replay=await WebSocketTransport.connect(fresh.url);
  t.after(()=>replay.close());
  for(const {method,params,result} of calls)assert.deepEqual(await replay.request(method,params),result);
});
