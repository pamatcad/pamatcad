import assert from "node:assert/strict";
import { test } from "node:test";
import { unzipSync, zipSync } from "fflate";
import type { FilletFeature, FilletParameters } from "@pamatcad/sdk";
import { startCore } from "../../../support/core.js";
import { block, near, volume } from "../../../support/extrude.js";
import { slotPlate } from "../../../support/fillet.js";

test("fillet radius profiles build and reverse on an open edge", async t => {
  const {core,scene}=await startCore(t,"Fillet radius profiles");
  const {ref,body}=await block(core,scene,0,10);
  const proxy=await scene.getProxyFor(ref), edge=proxy.edges[0]!.edge;
  const parameters: FilletParameters[] = [
    {radius:1,radiusType:"startEnd",endRadius:2},
    ...[0,.5,1].map(smoothing=>({radius:1,radiusType:"variable" as const,smoothing,controlPoints:[
      {position:0,radius:1},{position:.35,radius:2},{position:.7,radius:1.5},{position:1,radius:1},
    ]})),
  ];
  let feature: FilletFeature | undefined;
  const volumes:number[]=[];
  for(const p of parameters) {
    const result=await core.solid.fillet(feature?.operation.inputs.edges ?? [edge],p,feature?{editFeature:feature.id}:undefined);
    feature=result;
    assert.equal(result.operation.inputs.chains?.length,1);
    near(result.operation.inputs.chains![0]!.edges[0]!.length,10);
    const before=await volume(body);
    if(p.radiusType==="startEnd")near(before,1000-10*(1-Math.PI/4)*(1+2+4)/3,5e-5);
    volumes.push(before);
    assert.ok(before<1000-10*(1-Math.PI/4) && before>1000-40*(1-Math.PI/4),String(before));
    const reversed=await core.solid.fillet(result.operation.inputs.edges,{...p,reverse:true},{editFeature:result.id});
    near(await volume(body),before,1e-4);
    feature=reversed;
  }
  assert.ok(Math.abs(volumes[1]!-volumes[2]!)>1e-3);
  assert.ok(Math.abs(volumes[2]!-volumes[3]!)>1e-3);
});

test("fillet radius profiles preserve partial chains and intersecting cutouts", async t=>{
  const {core}=await startCore(t,"Fillet chain profiles");
  for(const which of ["partial","closed","intersection"] as const){
    const {scene,ref,body}=await slotPlate(core),proxy=await scene.getProxyFor(ref);
    const edge=(id:number)=>proxy.edges.find(e=>e.edge.edgeId===id)!.edge;
    const selected=which==="partial"?[edge(18),edge(15)]:which==="closed"?[15,18,21,23].map(edge):[3,6,9,11,15,18,21,23].map(edge);
    const p:FilletParameters=which==="partial"?{radius:.5,radiusType:"startEnd",endRadius:1}:
      which==="closed"?{radius:1,radiusType:"variable",controlPoints:[{position:0,radius:1},{position:.3,radius:1.5},{position:.7,radius:.5},{position:1,radius:1}]}:
      {radius:3,radiusType:"perEdge",edgeRadii:[3,3,3,3,1.5,1.5,1.5,1.5]};
    const initial=await volume(body),f=await core.solid.fillet(selected,p);
    const v=await volume(body);assert.ok(v<initial);
    if(which==="closed"){
      assert.equal(f.operation.inputs.chains![0]!.closed,true);
      await assert.rejects(core.solid.fillet(f.operation.inputs.edges,{radius:1,radiusType:"startEnd",endRadius:2},{editFeature:f.id}),/equal start and end/);
      await assert.rejects(core.solid.fillet(f.operation.inputs.edges,{...p,controlPoints:[{position:0,radius:1},{position:1,radius:2}]},{editFeature:f.id}),/equal start and end/);
      near(await volume(body),v);
    }
    if(which==="partial"){
      assert.equal(f.operation.inputs.chains!.length,1);assert.equal(f.operation.inputs.chains![0]!.edges.length,2);
      near(f.operation.inputs.chains![0]!.edges.reduce((a,e)=>a+e.length,0),4.20913548718849+3*Math.PI,1e-6);
      const current=await scene.getProxyFor(ref);
      // The unselected right straight rim remains at its original upper height.
      assert.ok(current.edges.some(e=>Array.from(current.edgePoints.slice(e.firstPoint*3,(e.firstPoint+e.pointCount)*3)).every((n,i)=>i%3===1||Math.abs(n-(i%3===0?-4.9499520360095:5))<1e-5)));
    }
    const reordered=[...f.operation.inputs.edges].reverse();
    await core.solid.fillet(reordered,{...p,...(p.edgeRadii?{edgeRadii:[...p.edgeRadii].reverse()}: {})},{editFeature:f.id});
    near(await volume(body),v,1e-5);
    assert.ok((await scene.timeline.recompute({scope:"active"})).every(x=>x.success));near(await volume(body),v,1e-5);
    if(which==="intersection"){
      await core.solid.fillet(reordered,{radius:2.5,radiusType:"variable",controlPoints:[
        {position:0,radius:2.5},{position:.5,radius:3},{position:1,radius:2.5},
      ]},{editFeature:f.id});
      const expected=await volume(body);assert.ok(expected<initial);
      const saved=await scene.save(),files=unzipSync(Buffer.from(saved.file.base64,"base64"));delete files["scene.json"];
      const opened=await core.scene.open(Buffer.from(zipSync(files)).toString("base64"));
      near(await volume(await opened.scene.bodies.get(ref.id)),expected,1e-5);
    }
  }
});

test("fillet radius formulas, validation and cached or rebuilt persistence",async t=>{
  const {core,scene}=await startCore(t,"Fillet variable formulas");
  const parameter=await scene.parameters.add({name:"rounding",unit:"mm",formula:"1"});
  const {body,ref,profile,feature:base}=await block(core,scene,0,10),proxy=await scene.getProxyFor(ref),edge=proxy.edges[0]!.edge;
  const p:FilletParameters={radius:1,radiusType:"variable",controlPoints:[{position:0,radius:"rounding"},{position:.5,radius:2},{position:1,radius:1}]};
  const f=await core.solid.fillet([edge],p);assert.equal(f.operation.parameters.smoothing,.5);
  assert.ok((await scene.dependencies()).edges.some(e=>e.source===parameter.id&&e.target===f.id));
  const v=await volume(body);await scene.parameters.update(parameter.id,{name:"round",formula:"1.2"});assert.ok(await volume(body)<v);
  const current=await scene.features.get(f.id);assert.equal(current.operation.type,"fillet");if(current.operation.type!=="fillet")throw Error("Expected fillet");
  assert.ok(JSON.stringify(current.operation.parameters.controlPoints).includes("round"));
  const beforeUpstream=await volume(body);
  await core.solid.extrude(profile,{length1:20},{editFeature:base.id});
  near(await volume(body),2*beforeUpstream,2e-4);
  const expected=await volume(body),faces=await body.faces.all();
  const history=await scene.timeline.list();
  for(const bad of [{...p,smoothing:-1},{...p,smoothing:1.1},{...p,controlPoints:[{position:0,radius:1},{position:0,radius:2},{position:1,radius:1}]},
    {radius:1,radiusType:"startEnd" as const,endRadius:"1 deg"},{radius:1,radiusType:"perEdge" as const,edgeRadii:[]}]){
    await assert.rejects(core.solid.fillet(current.operation.inputs.edges,bad,{editFeature:f.id}));
    near(await volume(body),expected);assert.deepEqual(await scene.timeline.list(),history);
  }
  await assert.rejects(core.solid.fillet([current.operation.inputs.edges[0]!,current.operation.inputs.edges[0]!],{radius:1,radiusType:"perEdge",edgeRadii:[1,2]},{editFeature:f.id}),/conflicting/);
  const saved=await scene.save();
  for(const cached of [true,false]){
    const files=unzipSync(Buffer.from(saved.file.base64,"base64"));if(!cached)delete files["scene.json"];
    const opened=await core.scene.open(Buffer.from(zipSync(files)).toString("base64"));
    const restored=await opened.scene.bodies.get(ref.id);near(await volume(restored),expected,1e-5);
    assert.deepEqual((await restored.faces.all()).map(f=>"faceKey" in f?f.faceKey:""),faces.map(f=>"faceKey" in f?f.faceKey:""));
  }
});

test("fillet per-edge sharp and smooth connections use selected slot chains", async t => {
  const {core}=await startCore(t,"Per edge connections");
  const results:{volume:number;planes:number}[]=[];
  for(const connection of [{type:"sharp"},{type:"smooth",transitionSize:2}] as const) {
    const {scene,ref,body}=await slotPlate(core), proxy=await scene.getProxyFor(ref);
    const top=proxy.edges.filter(e=>Array.from(proxy.edgePoints.slice(e.firstPoint*3,(e.firstPoint+e.pointCount)*3)).every((n,i)=>i%3!==2||Math.abs(n-5)<1e-6));
    const rim=top.filter(e=>e.pointCount>2 || Array.from(proxy.edgePoints.slice(e.firstPoint*3,(e.firstPoint+e.pointCount)*3)).every((n,i)=>i%3!==0||Math.abs(n+10.9499520360095)<1e-6 || Math.abs(n+4.9499520360095)<1e-6));
    assert.equal(rim.length,4);
    const radii=rim.map(e=>e.pointCount>2?1:.5), initial=await volume(body);
    const f=await core.solid.fillet(rim.map(e=>e.edge),{radius:1,radiusType:"perEdge",edgeRadii:radii,connection});
    assert.equal(f.operation.inputs.chains?.length,1); assert.equal(f.operation.inputs.chains![0]!.closed,true);
    const expected=await volume(body);assert.ok(expected<initial && expected>initial-100);
    const faces=await body.faces.all(),properties=await Promise.all(faces.map(face=>body.faces.properties(face)));
    results.push({volume:expected,planes:properties.filter(p=>p.surface==="plane").length});
    const reversed=await core.solid.fillet([...f.operation.inputs.edges].reverse(),{...f.operation.parameters,edgeRadii:[...f.operation.parameters.edgeRadii!].reverse()},{editFeature:f.id});
    near(await volume(body),expected,1e-5);
    const history=await scene.timeline.list();
    await assert.rejects(core.solid.fillet(reversed.operation.inputs.edges,{...reversed.operation.parameters,connection:{type:"smooth",transitionSize:10}},{editFeature:f.id}),/overlap|smaller|exceed/);
    near(await volume(body),expected);assert.deepEqual(await scene.timeline.list(),history);
    const saved=await scene.save();
    for(const cached of [true,false]) {
      const files=unzipSync(Buffer.from(saved.file.base64,"base64")); if(!cached) delete files["scene.json"];
      const opened=await core.scene.open(Buffer.from(zipSync(files)).toString("base64"));
      near(await volume(await opened.scene.bodies.get(ref.id)),expected,1e-5);
    }
  }
  assert.ok(Math.abs(results[0]!.volume-results[1]!.volume)>1e-3,"Smooth changes the rounded solid");
  assert.ok(results[0]!.planes>results[1]!.planes,"Smooth removes the sharp step faces at tangent junctions");
});

test("fillet chaining spans selected tangent edges or restarts the profile on every edge",async t=>{
  const {core}=await startCore(t,"Fillet chaining");
  for(const radiusType of ["startEnd","variable"] as const){
    const {scene,ref,body}=await slotPlate(core),proxy=await scene.getProxyFor(ref);
    const edges=[18,15].map(id=>proxy.edges.find(e=>e.edge.edgeId===id)!.edge);
    const p:FilletParameters={radius:.5,radiusType,endRadius:1,controlPoints:[{position:0,radius:.5},{position:.4,radius:1.2},{position:1,radius:.5}]};
    const chain=await core.solid.fillet(edges,{...p,chaining:"chain"});
    assert.equal(chain.operation.inputs.chains!.length,1);assert.equal(chain.operation.inputs.chains![0]!.edges.length,2);
    const chainVolume=await volume(body);
    const individual=await core.solid.fillet(chain.operation.inputs.edges,{...p,chaining:"everyEdge"},{editFeature:chain.id});
    assert.equal(individual.operation.inputs.chains!.length,2);assert.ok(individual.operation.inputs.chains!.every(c=>c.edges.length===1));
    const individualVolume=await volume(body);assert.ok(Math.abs(individualVolume-chainVolume)>1e-3);
    await core.solid.fillet([...individual.operation.inputs.edges].reverse(),{...p,chaining:"everyEdge"},{editFeature:chain.id});
    near(await volume(body),individualVolume,1e-5);
    // Both profile directions must preserve the endpoint-cap face provenance.
    await core.solid.fillet(individual.operation.inputs.edges,{...p,chaining:"everyEdge",reverse:true},{editFeature:chain.id});
    assert.ok(await volume(body)>0);
    await core.solid.fillet(individual.operation.inputs.edges,{...p,chaining:"everyEdge"},{editFeature:chain.id});
    near(await volume(body),individualVolume,1e-5);
    const files=unzipSync(Buffer.from((await scene.save()).file.base64,"base64"));delete files["scene.json"];
    const reopened=await core.scene.open(Buffer.from(zipSync(files)).toString("base64"));
    near(await volume(await reopened.scene.bodies.get(ref.id)),individualVolume,1e-5);
    const f=await reopened.scene.features.get(chain.id);assert.equal(f.operation.type,"fillet");
    if(f.operation.type==="fillet")assert.equal(f.operation.parameters.chaining,"everyEdge");
  }
});

test("fillet endpoint, per-edge and transition formulas track only active parameters",async t=>{
  const {core,scene}=await startCore(t,"Fillet mode formulas");
  const end=await scene.parameters.add({name:"tip",unit:"mm",formula:"2"});
  const unused=await scene.parameters.add({name:"unused",unit:"mm",formula:"4"});
  const {body,ref}=await block(core,scene,0,10),proxy=await scene.getProxyFor(ref);
  const f=await core.solid.fillet([proxy.edges[0]!.edge],{radius:1,radiusType:"startEnd",endRadius:"tip",edgeRadii:["unused"]});
  const graph=await scene.dependencies();
  assert.ok(graph.edges.some(e=>e.source===end.id&&e.target===f.id));
  assert.ok(!graph.edges.some(e=>e.source===unused.id&&e.target===f.id));
  const before=await volume(body);await scene.parameters.update(end.id,{name:"end_round",formula:"1.5"});assert.ok(await volume(body)>before);
  assert.ok(JSON.stringify((await scene.features.get(f.id)).operation).includes("end_round"));

  const slot=await slotPlate(core),p=await slot.scene.getProxyFor(slot.ref);
  const radius=await slot.scene.parameters.add({name:"wide",unit:"mm",formula:"1"});
  const length=await slot.scene.parameters.add({name:"blend_length",unit:"mm",formula:"2"});
  const blend=await core.solid.fillet([15,18,21,23].map(id=>p.edges.find(e=>e.edge.edgeId===id)!.edge),{
    radius:"inactive",radiusType:"perEdge",edgeRadii:["wide",.5,"wide",.5],connection:{type:"smooth",transitionSize:"blend_length"},
  });
  for(const id of [radius.id,length.id])assert.ok((await slot.scene.dependencies()).edges.some(e=>e.source===id&&e.target===blend.id));
  const v=await volume(slot.body);await slot.scene.parameters.update(length.id,{name:"transition",formula:"3"});
  assert.ok(Math.abs(await volume(slot.body)-v)>1e-4);
  await slot.scene.parameters.update(radius.id,{name:"rim_radius",formula:"1.2"});
  const edited=await slot.scene.features.get(blend.id);
  assert.ok(JSON.stringify(edited.operation).includes("transition"));assert.ok(JSON.stringify(edited.operation).includes("rim_radius"));
});
