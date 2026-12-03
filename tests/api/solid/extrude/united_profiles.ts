import assert from "node:assert/strict";
import { test } from "node:test";
import { readFile } from "node:fs/promises";
import { CoreError, type ExtrudeParameters, type FaceRef } from "@pamatcad/sdk";
import { startCore } from "../../../support/core.js";
import { near, volume } from "../../../support/extrude.js";

test("saved overlapping circle regions taper without an unbounded cone intersection", async t=>{
  const {core}=await startCore(t,"saved-circle-intersections");
  const {scene}=await core.scene.open((await readFile("tests/api/solid/extrude/fixtures/overlapping-circle-regions.pamatcad")).toString("base64"));
  const sketch=await scene.sketches.get("sketch-2"),regions=await sketch.regions.all();
  const ids=[
    "region/circle65:1/circle65:1/circle67:1/line10:-1/line52:-1/line7:-1",
    "region/circle65:-1/circle65:-1/circle67:1/line31:-1/line34:-1/line52:-1",
    "region/circle65:-1/circle67:1/line34:-1/line52:1",
  ];
  const profiles=ids.map(id=>{const ref=regions.find(r=>r.id===id);assert.ok(ref);return ref;});
  const saved:{id:string;mass:number;faces:{ref:FaceRef;area:number}[]}[]=[];
  for(const [angle,expected] of [[5,6809.20461741153],[10,7921.556714188212]] as const)for(const length of [15,-15]){
    const parameters={length1:length,taperAngle1:angle,mode:"newBody" as const};
    const before=await scene.timeline.list(),revisions=await scene.bodies.revisions();
    const preview=await core.solid.extrude(profiles,parameters,{preview:true});
    assert.deepEqual(await scene.timeline.list(),before);assert.deepEqual(await scene.bodies.revisions(),revisions);
    assert.equal(preview.newSolids.length,1);near(preview.newSolidProperties[0]!.volume.value,expected,1e-5);
    const feature=await core.solid.extrude(profiles,parameters),body=await scene.bodies.get(feature.newSolids[0]!.id);
    const mass=await volume(body);near(mass,expected,1e-5);
    const caps=await Promise.all(profiles.map(profile=>feature.faces.endCap1({profile}).only()));
    assert.deepEqual(caps[0],caps[1]);assert.deepEqual(caps[0],caps[2]);
    const faces=[];
    for(const ref of await body.faces.all()){
      const properties=await body.faces.properties(ref);
      assert.ok(["plane","cone"].includes(properties.surface));
      faces.push({ref,area:properties.areaMm2});
    }
    assert.equal(faces.length,10);
    assert.ok((await scene.getProxyFor(feature.newSolids[0]!)).triangles.length);
    saved.push({id:body.id,mass,faces});
  }
  // This inward corner still fails envelope construction; the failure must
  // return atomically rather than hang inside the preceding draft attempt.
  const before=await scene.timeline.list(),revisions=await scene.bodies.revisions();
  for(const preview of [true,false])await assert.rejects(
    core.solid.extrude(profiles,{length1:15,taperAngle1:-5,mode:"newBody"},{preview}),
    e=>e instanceof CoreError&&e.details?.code==="INVALID_PARAMETER"&&e.message.includes("Could not construct trimmed taper"));
  assert.deepEqual(await scene.timeline.list(),before);assert.deepEqual(await scene.bodies.revisions(),revisions);
  await scene.cache.configure(0);const status=await scene.timeline.status();await scene.timeline.replay({branch:status.branch,after:null});
  for(const item of saved){
    const body=await scene.bodies.get(item.id);near(await volume(body),item.mass,1e-5);
    for(const face of item.faces)near((await body.faces.properties(face.ref)).areaMm2,face.area);
  }
  const opened=await core.scene.open((await scene.save()).file.base64);
  for(const item of saved){
    const body=await opened.scene.bodies.get(item.id);near(await volume(body),item.mass,1e-5);
    for(const face of item.faces)near((await body.faces.properties({...face.ref,sceneId:opened.scene.id})).areaMm2,face.area);
  }
  await opened.scene.close();await scene.close();
});

for (const plane of ["xy","xz","yz"] as const) test(`united circle regions on ${plane} match a circle primitive`,async t=>{
  const {core,scene}=await startCore(t,"united-circle-regions");
  const sketch=await scene.sketches.create(scene.construction.builtin.planes[plane]);
  const rectangle=await sketch.primitives.add("rectangle",{from:[0,0],to:[20,15]});
  const circle=await sketch.primitives.add("circle",{center:[17,3.5],diameter:21});await sketch.complete();
  const proxy=await sketch.getProxy();
  const profiles=proxy.regions!.filter(r=>!r.boundary.some(p=>Math.hypot(...p)<1e-8)).map(r=>r.region);
  assert.equal(profiles.length,2);
  const whole=await scene.sketches.create(scene.construction.builtin.planes[plane]);
  await whole.primitives.add("circle",{center:[17,3.5],diameter:21});await whole.complete();
  const disk=await whole.regions.only();
  const saved:{id:string;mass:number;faces:{ref:FaceRef;area:number}[]}[]=[];
  const cases:ExtrudeParameters[]=[0,30,-30].map(taperAngle1=>({length1:15,taperAngle1,mode:"newBody"}));
  cases.push({length1:-15,taperAngle1:30,mode:"newBody"},
    {type:"twoSides",length1:15,length2:8,taperAngle1:30,taperAngle2:-10,mode:"newBody"},
    {type:"symmetric",length1:30,taperAngle1:30,mode:"newBody"});
  for(const parameters of cases){
    const before=await scene.timeline.list(),revisions=await scene.bodies.revisions();
    const expected=await core.solid.extrude(disk,parameters,{preview:true});
    const preview=await core.solid.extrude(profiles,parameters,{preview:true});
    assert.equal(preview.newSolids.length,1);
    near(preview.newSolidProperties[0]!.volume.value,expected.newSolidProperties[0]!.volume.value,1e-6);
    assert.deepEqual(await scene.timeline.list(),before);assert.deepEqual(await scene.bodies.revisions(),revisions);
    const feature=await core.solid.extrude(profiles,parameters);
    assert.equal(feature.newSolids.length,1);
    const body=await scene.bodies.get(feature.newSolids[0]!.id),mass=await volume(body);
    near(mass,expected.newSolidProperties[0]!.volume.value,1e-6);
    assert.equal((await body.faces.all()).length,parameters.type?4:3);
    const caps=await Promise.all(profiles.map(profile=>feature.faces.endCap1({profile}).only()));
    assert.deepEqual(caps[0],caps[1]);
    const cap=await body.faces.properties(caps[0]!);
    const radius=10.5+15*Math.tan((parameters.taperAngle1 as number)*Math.PI/180);
    near(cap.areaMm2,Math.PI*radius**2,1e-6);
    for(const profile of profiles){
      assert.equal((await feature.faces.sideFaces1({profile,edge:circle.curves[0]!}).all()).length,1);
      for(const edge of rectangle.lines.slice(0,2)){
        assert.deepEqual(await feature.faces.sideFaces1({profile,edge}).all(),[]);
        if(parameters.type)assert.deepEqual(await feature.faces.sideFaces2({profile,edge}).all(),[]);
      }
    }
    const faces=[];
    for(const ref of await body.faces.all())faces.push({ref,area:(await body.faces.properties(ref)).areaMm2});
    assert.ok((await scene.getProxyFor(feature.newSolids[0]!)).triangles.length);
    const support=parameters.taperAngle1===30&&parameters.length1===15&&!parameters.type
      ? await scene.sketches.create(caps[0]!) : null;
    if(support){await support.primitives.add("line",{from:[0,0],to:[1,0]});await support.complete();}
    const supportedFrame=support?(await support.state()).frame:null;
    // Reordering a feature's region inputs must preserve already picked faces.
    await core.solid.extrude([...profiles].reverse(),parameters,{editFeature:feature.id});
    near(await volume(body),mass);
    for(const face of faces)near((await body.faces.properties(face.ref)).areaMm2,face.area);
    if(support)assert.deepEqual((await support.state()).frame,supportedFrame);
    saved.push({id:body.id,mass,faces});
  }
  await scene.cache.configure(0);const status=await scene.timeline.status();await scene.timeline.replay({branch:status.branch,after:null});
  for(const item of saved){
    const body=await scene.bodies.get(item.id);near(await volume(body),item.mass);
    for(const face of item.faces)near((await body.faces.properties(face.ref)).areaMm2,face.area);
  }
  const opened=await core.scene.open((await scene.save()).file.base64);
  for(const item of saved){
    const body=await opened.scene.bodies.get(item.id);near(await volume(body),item.mass);
    for(const face of item.faces)near((await body.faces.properties({...face.ref,sceneId:opened.scene.id})).areaMm2,face.area);
  }
  await opened.scene.close();
  if(plane==="xy"){
    const all=proxy.regions!.map(r=>r.region);
    let expected=0;
    for(const profile of all)expected+=(await core.solid.extrude(profile,{length1:1,mode:"newBody"},{preview:true})).newSolidProperties[0]!.volume.value;
    const union=await core.solid.extrude(all,{length1:1,mode:"newBody"});assert.equal(union.newSolids.length,1);
    near(await volume(await scene.bodies.get(union.newSolids[0]!.id)),expected,1e-6);
  }
});

test("united regions preserve holes and fill selected inner regions",async t=>{
  const {core,scene}=await startCore(t,"united-annulus");
  const sketch=await scene.sketches.create(scene.construction.builtin.planes.xy);
  const outer=await sketch.primitives.add("circle",{center:[0,0],diameter:20});
  const inner=await sketch.primitives.add("circle",{center:[0,0],diameter:8});
  const line=await sketch.primitives.add("line",{from:[-10,0],to:[10,0]});await sketch.complete();
  const regions=(await sketch.getProxy()).regions!;
  const ring=regions.filter(r=>Math.max(...r.boundary.map(p=>Math.hypot(...p)))>9).map(r=>r.region);
  assert.equal(ring.length,2);assert.equal(regions.length,4);
  const feature=await core.solid.extrude(ring,{length1:15,taperAngle1:5,mode:"newBody"});
  assert.equal(feature.newSolids.length,1);
  const body=await scene.bodies.get(feature.newSolids[0]!.id),slope=Math.tan(5*Math.PI/180),d=15*slope;
  near(await volume(body),Math.PI*((100-16)*15+14*slope*15**2),1e-6);
  const refs=[];
  for(const profile of ring){
    const cap=await feature.faces.endCap1({profile}).only();refs.push(cap);
    near((await body.faces.properties(cap)).areaMm2,Math.PI*((10+d)**2-(4-d)**2),1e-6);
    for(const edge of [outer.curves[0]!,inner.curves[0]!])assert.equal((await feature.faces.sideFaces1({profile,edge}).all()).length,1);
    assert.deepEqual(await feature.faces.sideFaces1({profile,edge:line.curves[0]!}).all(),[]);
  }
  assert.deepEqual(refs[0],refs[1]);
  const filled=await core.solid.extrude(regions.map(r=>r.region),{length1:15,taperAngle1:5,mode:"newBody"});
  assert.equal(filled.newSolids.length,1);
  const full=await scene.bodies.get(filled.newSolids[0]!.id);
  for(const {region:profile} of regions){
    near((await full.faces.properties(await filled.faces.endCap1({profile}).only())).areaMm2,Math.PI*(10+d)**2,1e-6);
    assert.deepEqual(await filled.faces.sideFaces1({profile,edge:inner.curves[0]!}).all(),[]);
  }
});

test("united profiles merge shared edges and keep disconnected or vertex-touching regions separate",async t=>{
  const {core,scene}=await startCore(t,"united-components");
  const sketch=await scene.sketches.create(scene.construction.builtin.planes.xy);
  await sketch.primitives.add("rectangle",{from:[0,0],to:[20,10]});
  const divider=await sketch.primitives.add("line",{from:[10,0],to:[10,10]});
  await sketch.primitives.add("rectangle",{from:[20,10],to:[30,20]});
  await sketch.primitives.add("rectangle",{from:[40,0],to:[50,10]});await sketch.complete();
  const profiles=await sketch.regions.all();assert.equal(profiles.length,4);
  for(const taperAngle1 of [0,30]){
    const f=await core.solid.extrude(profiles,{length1:5,taperAngle1,mode:"newBody"});assert.equal(f.newSolids.length,3);
    if(taperAngle1===0){
      const volumes=await Promise.all(f.newSolids.map(async ref=>volume(await scene.bodies.get(ref.id))));
      assert.deepEqual(volumes.map(v=>Math.round(v)).sort((a,b)=>a-b),[500,500,1000]);
    }
    const origin=(await sketch.getProxy()).regions!.find(r=>r.boundary.some(p=>Math.hypot(...p)<1e-8))!.region;
    assert.deepEqual(await f.faces.sideFaces1({profile:origin,edge:divider.curves[0]!}).all(),[]);
  }
  const before=await scene.timeline.list(),revisions=await scene.bodies.revisions();
  for(const preview of [true,false])await assert.rejects(core.solid.extrude([profiles[0]!,profiles[0]!],{length1:5},{preview}),
    e=>e instanceof CoreError&&e.details?.code==="INVALID_PARAMETER");
  assert.deepEqual(await scene.timeline.list(),before);assert.deepEqual(await scene.bodies.revisions(),revisions);
});

test("united circle profiles retain both regions through Boolean join and cut",async t=>{
  const {core,scene}=await startCore(t,"united-boolean-profiles");
  const sketch=await scene.sketches.create(scene.construction.builtin.planes.xy);
  const rectangle=await sketch.primitives.add("rectangle",{from:[0,0],to:[20,15]});
  const circle=await sketch.primitives.add("circle",{center:[17,3.5],diameter:21});await sketch.complete();
  const profiles=(await sketch.getProxy()).regions!.filter(r=>!r.boundary.some(p=>Math.hypot(...p)<1e-8)).map(r=>r.region);
  const expected=(await core.solid.extrude(profiles,{length1:15,taperAngle1:30,mode:"newBody"},{preview:true})).newSolidProperties[0]!.volume.value;
  const foundation=await core.solid.extrude(profiles,{length1:-2,mode:"newBody"});
  const base=await scene.bodies.get(foundation.newSolids[0]!.id),baseVolume=await volume(base);
  const joined=await core.solid.extrude(profiles,{length1:15,taperAngle1:30,mode:"join",targets:[base]});
  near(await volume(base),baseVolume+expected,1e-6);
  const box=await scene.sketches.create(scene.construction.builtin.planes.xy);
  await box.primitives.add("rectangle",{from:[-20,-20],to:[40,40]});await box.complete();
  const block=await core.solid.extrude(await box.regions.only(),{length1:20,mode:"newBody"});
  const target=await scene.bodies.get(block.newSolids[0]!.id);
  const cut=await core.solid.extrude(profiles,{length1:15,taperAngle1:30,mode:"cut",targets:[target]});
  near(await volume(target),72000-expected,1e-6);
  const selected=[];
  for(const [feature,body] of [[joined,base],[cut,target]] as const)for(const profile of profiles){
    for(const edge of rectangle.lines.slice(0,2))assert.deepEqual(await feature.faces.sideFaces1({profile,edge}).all(),[]);
    const ref=await feature.faces.sideFaces1({profile,edge:circle.curves[0]!}).only();
    selected.push({body:body.id,ref,area:(await body.faces.properties(ref)).areaMm2});
  }
  await scene.cache.configure(0);const status=await scene.timeline.status();await scene.timeline.replay({branch:status.branch,after:null});
  for(const f of selected)near((await(await scene.bodies.get(f.body)).faces.properties(f.ref)).areaMm2,f.area);
  const opened=await core.scene.open((await scene.save()).file.base64);
  for(const f of selected)near((await(await opened.scene.bodies.get(f.body)).faces.properties({...f.ref,sceneId:opened.scene.id})).areaMm2,f.area);
  await opened.scene.close();
});
