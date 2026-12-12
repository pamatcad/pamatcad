import assert from "node:assert/strict";
import { test } from "node:test";
import type { Shell } from "@pamatcad/sdk";
import { startCore } from "../../support/core.js";
import { block, circle, near, volume } from "../../support/extrude.js";

async function cube(t: import("node:test").TestContext) {
  const {core,scene}=await startCore(t,"Shell");
  const {feature,profile,ref,body}=await block(core,scene,0,10);
  const top=await feature.faces.endCap1({profile}).only();
  const bottom=await feature.faces.startCap({profile})!.only();
  return {core,scene,body,ref,top,bottom};
}

test("Shell opens one or two faces and merges the two-sided rim",async t=>{
  const {core,scene,body,ref,top,bottom}=await cube(t);
  const open:Shell={body:ref,faces:[top],thickness:2};
  const preview=await core.solid.shell(open,{preview:true});
  assert.deepEqual(preview.affectedSolids,[ref]);
  near(await volume(body),1000);
  const feature=await core.solid.shell(open);
  const edit={editFeature:feature.id};
  near(await volume(body),1000-6*6*8);
  assert.equal((await scene.features.faces(feature.id)).length,5);
  await assert.rejects(core.solid.shell({...open,thickness:6},edit));
  near(await volume(body),1000-6*6*8);
  near((await body.faces.properties(top)).areaMm2,100-36);
  await core.solid.shell({...open,faces:[top,bottom]},edit);
  near(await volume(body),1000-6*6*10);
  await core.solid.shell({...open,direction:"outside"},edit);
  near(await volume(body),14*14*12-1000);
  await core.solid.shell({...open,direction:"both",outsideThickness:1},edit);
  near(await volume(body),12*12*11-6*6*8);
  assert.equal((await body.faces.all()).length,11);
  near((await body.faces.properties(top)).areaMm2,144-36);
  await core.solid.shell({...open,walls:[{face:bottom,thickness:4}]},edit);
  near(await volume(body),1000-6*6*6);
  await core.solid.shell({...open,direction:"both",outsideThickness:1,
    walls:[{face:bottom,thickness:3,outsideThickness:2}]},edit);
  near(await volume(body),12*12*12-6*6*7);
  await core.solid.shell({...open,direction:"outside",corners:"rounded"},edit);
  assert.ok((await volume(body)) < 14*14*12-1000);
  assert.ok((await body.faces.all()).length>11);
});

test("Shell encloses a void and offsets each side independently",async t=>{
  const {core,body,ref,bottom}=await cube(t);
  const closed:Shell={body:ref,hollow:true,thickness:2};
  const feature=await core.solid.shell(closed);
  const edit={editFeature:feature.id};
  near(await volume(body),1000-6**3);
  assert.equal((await body.faces.all()).length,12);
  await core.solid.shell({...closed,direction:"outside"},edit);
  near(await volume(body),14**3-1000);
  await core.solid.shell({...closed,direction:"both",outsideThickness:1,
    walls:[{face:bottom,thickness:3,outsideThickness:2}]},edit);
  near(await volume(body),12*12*13-6*6*5);
  await core.solid.shell({...closed,direction:"outside",corners:"rounded"},edit);
  near(await volume(body),600*2+30*Math.PI*4+4*Math.PI*8/3,1e-4);
  assert.equal((await body.faces.all()).length,32);
});

test("Shell wall references and formulas survive rename, save and replay",async t=>{
  const {core,scene,body,ref,top,bottom}=await cube(t);
  const p=await scene.parameters.add({name:"base_depth",unit:"mm",formula:"3"});
  const feature=await core.solid.shell({body:ref,faces:[top],thickness:1,walls:[{face:bottom,thickness:"base_depth"}]});
  near(await volume(body),1000-64*7);
  const faces=await body.faces.all();
  const properties=await Promise.all(faces.map(f=>body.faces.properties(f)));
  const floor=faces[properties.findIndex(f=>Math.abs(f.centroid[2]-3)<1e-5)]!;
  assert.ok(floor);
  assert.ok((await scene.dependencies()).edges.some(e=>e.source===p.id && e.target===feature.id));
  await scene.parameters.update(p.id,{name:"floor_depth",formula:"4"});
  near((await body.faces.properties(floor)).centroid[2],4);
  await core.solid.offsetFace({faces:[floor],distance:1});
  near(await volume(body),1000-64*5);
  const reopened=(await core.scene.open((await scene.save()).file.base64)).scene;
  for(let i=0;i<2;i++){
    await reopened.timeline.replay({branch:(await reopened.timeline.status()).branch,after:null});
    near(await volume(await reopened.bodies.get(ref.id)),1000-64*5);
  }
});

test("Shell rejects invalid selections and collapsed walls without publishing changes",async t=>{
  const {core,scene,ref,body,top}=await cube(t);
  const second=await block(core,scene,20,10);
  const foreign=await second.feature.faces.endCap1({profile:second.profile}).only();
  const open:Shell={body:ref,faces:[top],thickness:1};
  for(const input of [{faces:[]},{faces:[foreign]},{faces:[top,top]},{walls:[{face:top,thickness:3}]},
    {hollow:true},{thickness:0},{thickness:-1},{direction:"both" as const},{outsideThickness:2},{thickness:6}]){
    await assert.rejects(core.solid.shell({...open,...input}));
  }
  near(await volume(body),1000);
  const {profile}=await circle(scene,3,[22,0]);
  const cylinder=await core.solid.extrude(profile,{length1:10});
  await assert.rejects(core.solid.shell({body:cylinder.newSolids[0]!,hollow:true,thickness:3}),/collapse/);
  const cap=await cylinder.faces.endCap1({profile}).only();
  await core.solid.shell({body:cylinder.newSolids[0]!,faces:[cap],thickness:1});
  near(await volume(await scene.bodies.get(cylinder.newSolids[0]!.id)),Math.PI*(3**2*10-2**2*9));
});

// A square prism with rounded longitudinal edges and zero, one or two
// rounded ends. Each end consists of a square, quarter cylinders and octants.
function roundedBox(width: number, height: number, r: number, ends: number) {
  const section = width**2 - (4-Math.PI)*r**2;
  const flat = width - 2*r;
  const end = flat**2*r + Math.PI*flat*r**2 + 2*Math.PI*r**3/3;
  return section*(height-ends*r) + ends*end;
}

test("Shell fillets round only the requested walls and keep a planar side opening",async t=>{
  const {core,scene}=await startCore(t,"Shell side opening");
  const {feature,profile,body,ref}=await block(core,scene,0,10);
  const side=(await feature.faces.sideFaces1({profile}).all())[0]!;
  const open:Shell={body:ref,faces:[side],thickness:2,corners:"rounded"};
  const before=await scene.timeline.list();
  await core.solid.shell({...open,internalFillet:1},{preview:true});
  assert.deepEqual(await scene.timeline.list(),before);
  near(await volume(body),1000);
  const shell=await core.solid.shell({...open,internalFillet:1});
  const edit={editFeature:shell.id};
  near(await volume(body),1000-roundedBox(6,8,1,1));
  assert.equal((await body.faces.all()).length,23);
  const rim=await body.faces.properties(side);
  assert.equal(rim.surface,"plane");
  near(rim.areaMm2,64+(4-Math.PI));
  await core.solid.shell({...open,externalFillet:1.5},edit);
  near(await volume(body),roundedBox(10,10,1.5,1)-6*6*8);
  near((await body.faces.properties(side)).areaMm2,64-(4-Math.PI)*1.5**2);
  await core.solid.shell({...open,internalFillet:1,externalFillet:1.5},edit);
  const expected=roundedBox(10,10,1.5,1)-roundedBox(6,8,1,1);
  near(await volume(body),expected);
  assert.equal((await body.faces.all()).length,35);
  near((await body.faces.properties(side)).areaMm2,64-(4-Math.PI)*(1.5**2-1));
  for (const r of [0,-1,50]) {
    await assert.rejects(core.solid.shell({...open,internalFillet:r},edit));
    near(await volume(body),expected);
  }
  assert.equal((await scene.timeline.list()).length,before.length+1);
});

test("Shell explicit radii override Rounded only on their own side",async t=>{
  const {core,body,ref,top,bottom}=await cube(t);
  const open:Shell={body:ref,faces:[top],direction:"outside",thickness:2,corners:"rounded"};
  const shell=await core.solid.shell({...open,internalFillet:1});
  near(await volume(body),roundedBox(14,12,2,1)-roundedBox(10,10,1,1));
  const edit={editFeature:shell.id};
  await core.solid.shell({...open,externalFillet:1},edit);
  near(await volume(body),roundedBox(14,12,1,1)-1000);
  const both:Shell={...open,direction:"both",outsideThickness:1,internalFillet:1,externalFillet:1.5};
  await core.solid.shell(both,edit);
  near(await volume(body),roundedBox(12,11,1.5,1)-roundedBox(6,8,1,1));
  await core.solid.shell({...both,faces:[top,bottom]},edit);
  near(await volume(body),roundedBox(12,10,1.5,0)-roundedBox(6,10,1,0));
});

test("Shell sealed fillet formulas retain the cavity, dependencies and face references on replay",async t=>{
  const {core,scene,ref,body}=await cube(t);
  const parameter=await scene.parameters.add({name:"corner_radius",unit:"mm",formula:"1"});
  const shell=await core.solid.shell({body:ref,hollow:true,direction:"both",thickness:2,outsideThickness:1,
    internalFillet:"corner_radius",externalFillet:"corner_radius * 2"});
  near(await volume(body),roundedBox(12,12,2,2)-roundedBox(6,6,1,2));
  assert.equal((await body.faces.all()).length,52);
  const graph=await scene.dependencies();
  assert.ok(graph.edges.some(e=>e.source===parameter.id && e.target===shell.id));
  const walls=await scene.features.faces(shell.id);
  const properties=await Promise.all(walls.map(face=>body.faces.properties(face)));
  const inner=walls[properties.findIndex(p=>p.surface==="plane" && Math.abs(p.centroid[2]-2)<1e-6)]!;
  assert.ok(inner);
  near((await body.faces.properties(inner)).areaMm2,16);
  await scene.parameters.update(parameter.id,{name:"blend_radius",formula:"0.75"});
  const expected=roundedBox(12,12,1.5,2)-roundedBox(6,6,0.75,2);
  near(await volume(body),expected);
  near((await body.faces.properties(inner)).areaMm2,4.5**2);
  const reopened=(await core.scene.open((await scene.save()).file.base64)).scene;
  for(let i=0;i<2;i++) {
    await reopened.timeline.replay({branch:(await reopened.timeline.status()).branch,after:null});
    const result=await reopened.bodies.get(ref.id);
    near(await volume(result),expected);
    assert.deepEqual(await reopened.features.faces(shell.id),walls.map(face=>({...face,sceneId:reopened.id})));
    near((await result.faces.properties({...inner,sceneId:reopened.id})).areaMm2,4.5**2);
  }
});

test("Shell fillets on a cylinder exclude seams and opening rims",async t=>{
  const {core,scene}=await startCore(t,"Shell round cup");
  const {profile}=await circle(scene,5);
  const cylinder=await core.solid.extrude(profile,{length1:10});
  const ref=cylinder.newSolids[0]!;
  const body=await scene.bodies.get(ref.id);
  const top=await cylinder.faces.endCap1({profile}).only();
  const base=await cylinder.faces.startCap({profile})!.only();
  const cup:Shell={body:ref,faces:[top],thickness:1,internalFillet:0.5,externalFillet:1};
  const shell=await core.solid.shell(cup);
  near((await body.faces.properties(top)).areaMm2,Math.PI*(25-16));
  near((await body.faces.properties(base)).areaMm2,Math.PI*16);
  assert.equal((await body.faces.all()).length,7);
  const saved=await volume(body);
  await assert.rejects(core.solid.shell({...cup,faces:[top,base]},{editFeature:shell.id}),/no sharp internal/);
  near(await volume(body),saved);
});

test("Shell rounds the inner walls behind Face 7 of the three-fillet box",async t=>{
  const {core,scene}=await startCore(t,"Shell on filleted end");
  const x0=-1.7265624999999984, x1=9.1748046874999964, y0=-8.9650390625000007, y1=3.9587890624999993;
  // Start at the opening end to reproduce the original extrusion's edge order.
  const sketch=await scene.sketches.create(scene.construction.builtin.planes.xy);
  const corners:[number,number][]=[[x1,y0],[x1,y1],[x0,y1],[x0,y0]];
  for(const [i,from] of corners.entries())
    await sketch.primitives.add("line",{from,to:corners[(i+1)%4]!});
  await sketch.complete();
  const ref=(await core.solid.extrude(await sketch.regions.only(),{length1:8})).newSolids[0]!;
  const body=await scene.bodies.get(ref.id);
  const box=await scene.getProxyFor(ref);
  // Round the three edges of the front face that do not lie in the opening.
  const edges=box.edges.filter(edge=>{
    const on=(axis:number,value:number)=>Array.from({length:edge.pointCount},(_,i)=>
      box.edgePoints[3*(edge.firstPoint+i)+axis]!).every(x=>Math.abs(x-value)<1e-6);
    return on(1,y0) && !on(0,x1);
  });
  assert.equal(edges.length,3);
  await core.solid.fillet(edges.map(e=>e.edge),{radius:1});
  const end=(await scene.getProxyFor(ref)).faces[6]!.face;
  near((await body.faces.properties(end)).centroid[0],x1);
  const input={body:ref,faces:[end],thickness:0.2,internalFillet:0.01};
  const original=await volume(body);
  await core.solid.shell(input,{preview:true});
  near(await volume(body),original);
  const feature=await core.solid.shell(input);
  near(await volume(body),106.2137138,1e-5);
  assert.equal((await body.faces.all()).length,26);
  const rim=await body.faces.properties(end);
  near(rim.centroid[0],x1);
  assert.ok(rim.areaMm2>0 && rim.areaMm2<10);
  let previous=await volume(body);
  for(const internalFillet of [0.2,0.5]){
    await core.solid.shell({...input,internalFillet},{editFeature:feature.id});
    const current=await volume(body);
    assert.ok(current>previous);
    previous=current;
  }
  const faces=await body.faces.all();
  await scene.timeline.replay({branch:(await scene.timeline.status()).branch,after:null});
  near(await volume(body),previous);
  assert.deepEqual(await body.faces.all(),faces);
});
