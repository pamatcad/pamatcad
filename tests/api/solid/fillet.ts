import assert from "node:assert/strict";
import { test } from "node:test";
import { unzipSync, zipSync } from "fflate";
import { Core, WebSocketTransport, type Method, type Parameters } from "@pamatcad/sdk";
import { mkdtemp, readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startCore } from "../../support/core.js";
import { block, near, volume, circle, rectangle } from "../../support/extrude.js";

test("fillet single edge preserves the body, exact volume, preview isolation and replay", async t => {
  const {core,scene}=await startCore(t,"fillet single edge");
  const {body,ref}=await block(core,scene,0,10);
  const proxy=await scene.getProxyFor(ref), edge=proxy.edges[0]!.edge;
  const before=await scene.timeline.list();
  for(let i=0;i<2;i++) {
    const preview=await core.solid.fillet([edge],{radius:2},{preview:true});
    assert.deepEqual(preview.affectedSolids,[ref]);
    const mesh=await scene.getProxyFor(ref,{preview:true,revision:preview.revision});
    assert.ok(mesh.faces.length>proxy.faces.length);
    near(await volume(body),1000);
    assert.deepEqual(await scene.timeline.list(),before);
  }
  const feature=await core.solid.fillet([edge,edge],{radius:2});
  assert.equal(feature.operation.inputs.edges.length,1);
  assert.deepEqual(feature.affectedSolids,[ref]);
  near(await volume(body),1000-40*(1-Math.PI/4));
  const faces=await body.faces.all();
  assert.equal(faces.length,7);
  assert.equal((await Promise.all(faces.map(f=>body.faces.properties(f)))).filter(f=>f.surface==="cylinder").length,1);
  const replay=await scene.timeline.recompute({scope:"active"});
  assert.ok(replay.every(r=>r.success));
  near(await volume(body),1000-40*(1-Math.PI/4));
  assert.deepEqual(await body.faces.all(),faces);
  const saved=await scene.save();
  const opened=await core.scene.open(saved.file.base64);
  assert.equal(opened.rebuilt,false);
  near(await volume(await opened.scene.bodies.get(ref.id)),1000-40*(1-Math.PI/4));
  const files=unzipSync(Buffer.from(saved.file.base64,"base64"));delete files["scene.json"];
  const rebuilt=await core.scene.open(Buffer.from(zipSync(files)).toString("base64"));
  assert.equal(rebuilt.rebuilt,true);
  const restored=await rebuilt.scene.bodies.get(ref.id);
  near(await volume(restored),1000-40*(1-Math.PI/4));
  assert.deepEqual((await restored.faces.all()).map(f=>"faceKey" in f?f.faceKey:null),faces.map(f=>"faceKey" in f?f.faceKey:null));
});

test("fillet all box edges names spherical corners and edits with parameters and upstream geometry",async t=>{
  const {core,scene}=await startCore(t,"fillet history");
  const radius=await scene.parameters.add({name:"rounding",unit:"mm",formula:"1"});
  const {ref,body,profile,feature:base}=await block(core,scene,0,10);
  const proxy=await scene.getProxyFor(ref);
  const feature=await core.solid.fillet(proxy.edges.map(e=>e.edge),{radius:"rounding"});
  const faces=await body.faces.all();assert.equal(faces.length,26);
  assert.ok(faces.every(f=>"faceKey" in f));
  const original=await volume(body);
  assert.ok((await scene.dependencies()).edges.some(e=>e.source===radius.id&&e.target===feature.id));
  await scene.parameters.update(radius.id,{formula:"2",name:"blend"});
  assert.ok(await volume(body)<original);
  const renamed=await scene.features.get(feature.id);assert.ok(JSON.stringify(renamed).includes("blend"));
  await core.solid.extrude(profile,{length1:20},{editFeature:base.id});
  assert.ok(await volume(body)>1800);
  const keys=(await body.faces.all()).map(f=>"faceKey" in f?f.faceKey:"").sort();
  assert.deepEqual(keys,faces.map(f=>"faceKey" in f?f.faceKey:"").sort());
  const current=await scene.features.get(feature.id);assert.equal(current.operation.type,"fillet");
  if(current.operation.type!=="fillet")throw Error("Expected fillet");
  const before=await volume(body);
  await core.solid.fillet(current.operation.inputs.edges,{radius:1},{preview:true,editFeature:feature.id});
  near(await volume(body),before);
  const edited=await core.solid.fillet(current.operation.inputs.edges,{radius:1},{editFeature:feature.id});
  assert.equal(edited.id,feature.id);assert.ok(await volume(body)>before);
  const branch=await scene.timeline.branches.create({after:feature.id,name:"Fillet alternate"});
  assert.ok((await scene.timeline.replay({branch:branch.id,after:null})).success);
  const saved=await scene.save();
  for(const rebuild of [false,true]) {
    const files=unzipSync(Buffer.from(saved.file.base64,"base64"));if(rebuild)delete files["scene.json"];
    const opened=await core.scene.open(Buffer.from(zipSync(files)).toString("base64"));
    assert.equal(opened.rebuilt,rebuild);
    assert.deepEqual((await(await opened.scene.bodies.get(ref.id)).faces.all()).map(f=>"faceKey" in f?f.faceKey:"").sort(),keys);
  }
});

test("fillet multiple bodies is atomic and face membership includes hole loops",async t=>{
  const {core,scene}=await startCore(t,"fillet multiple bodies");
  const a=await block(core,scene,0,10),b=await block(core,scene,20,1);
  const ea=(await scene.getProxyFor(a.ref)).edges[0]!.edge;
  const pb=await scene.getProxyFor(b.ref), eb=pb.edges.find(e=>e.pointCount===2&&Math.abs(pb.edgePoints[e.firstPoint*3+2]!-pb.edgePoints[(e.firstPoint+1)*3+2]!)<1e-6)!.edge;
  const history=await scene.timeline.list();
  await assert.rejects(core.solid.fillet([ea,eb],{radius:2}));
  near(await volume(a.body),1000);near(await volume(b.body),100);assert.deepEqual(await scene.timeline.list(),history);
  const f=await core.solid.fillet([ea,eb],{radius:.25});assert.equal(f.affectedSolids.length,2);
  const s=await scene.sketches.create(scene.construction.builtin.planes.xy);
  await s.primitives.add("circle",{center:[30,0],diameter:12});await s.primitives.add("circle",{center:[30,0],diameter:6});await s.complete();
  const ring=(await scene.sketches.getProxy(s.id)).regions!.find(r=>r.holes.length)!.region;
  const tube=await core.solid.extrude(ring,{length1:8}),p=await scene.getProxyFor(tube.newSolids[0]!);
  const top=await tube.faces.endCap1({profile:ring}).only();
  const face=p.faces.find(f=>"faceKey" in top&&f.faceKeys.includes(top.faceKey))!;
  assert.equal(face.edgeIds.length,2);
  await core.solid.fillet(p.edges.filter(e=>face.edgeIds.includes(e.edge.edgeId)).map(e=>e.edge),{radius:.5});
});

test("fillet concave edge and lost support references",async t=>{
  const {core,scene}=await startCore(t,"fillet concave");
  const base=await block(core,scene,0,10),p=await rectangle(scene,[0,0],[5,10]);
  await core.solid.extrude(p.profile,{start:{type:"offset",offset:10},length1:5,mode:"join"});
  const proxy=await scene.getProxyFor(base.ref);
  const edge=proxy.edges.find(e=>Array.from(proxy.edgePoints.slice(e.firstPoint*3,(e.firstPoint+e.pointCount)*3)).every((n,i)=>i%3===1||Math.abs(n-(i%3===0?5:10))<1e-6))!.edge;
  const before=await volume(base.body),f=await core.solid.fillet([edge],{radius:1});
  near(await volume(base.body),before+10*(1-Math.PI/4));
  const selected=f.operation.inputs.edges[0]!;
  const bad={...selected,faces:selected.faces!.map(face=>"faceKey" in face?{...face,faceKey:"missing"}:face)};
  await assert.rejects(core.solid.fillet([bad],{radius:1},{editFeature:f.id}));
  near(await volume(base.body),before+10*(1-Math.PI/4));
});

test("saved fillet public commands replay through the native CLI server",{skip:process.env.PAMATCAD_TEST_RUNTIME==="wasm"},async t=>{
  const commands:{method:Method;params:Parameters<Method>}[]=[],responses:unknown[]=[];
  const first=await startCore(t,"fillet command replay"),transport=await WebSocketTransport.connect(first.url);t.after(()=>transport.close());
  const core=new Core({async request(method,params){commands.push(JSON.parse(JSON.stringify({method,params})));const result=await transport.request(method,params);responses.push(result);return result;},close(){transport.close();}});
  const scene=await core.scene.create("replay"),{ref,body}=await block(core,scene,0,10);
  const p=await scene.getProxyFor(ref);await core.solid.fillet([p.edges[0]!.edge],{radius:2});await body.properties();await body.faces.all();
  const dir=await mkdtemp(join(tmpdir(),"pamatcad-fillet-"));t.after(()=>rm(dir,{recursive:true,force:true}));
  const path=join(dir,"fillet.jsonl");await writeFile(path,commands.map(c=>JSON.stringify(c)).join("\n"));
  const second=await startCore(t,"fillet command replay"),target=await WebSocketTransport.connect(second.url);t.after(()=>target.close());
  const actual=[];for(const line of(await readFile(path,"utf8")).split("\n")){const c=JSON.parse(line) as typeof commands[number];actual.push(await target.request(c.method,c.params));}
  assert.deepEqual(actual,responses);
});

test("fillet face boundaries, connected corners and circular edges",async t=>{
  const {core,scene}=await startCore(t,"fillet corners");
  const {ref,body}=await block(core,scene,0,10);
  const p=await scene.getProxyFor(ref), face=p.faces[0]!;
  assert.equal(face.edgeIds.length,4);
  const edges=p.edges.filter(e=>face.edgeIds.includes(e.edge.edgeId)).map(e=>e.edge);
  await core.solid.fillet(edges,{radius:1});
  assert.ok(await volume(body)<1000);
  assert.ok((await body.faces.all()).every(f=>"faceKey" in f));
  const {profile}=await circle(scene,4,[30,0]);
  const cylinder=await core.solid.extrude(profile,{length1:10});
  const c=await scene.getProxyFor(cylinder.newSolids[0]!);
  const history=await scene.timeline.list();
  await assert.rejects(core.solid.fillet([c.edges.find(e=>!e.closed)!.edge],{radius:1}),/sharp edge/);
  assert.deepEqual(await scene.timeline.list(),history);
  const circular=c.edges.find(e=>e.closed)!;
  await core.solid.fillet([circular.edge],{radius:1});
  assert.ok(await volume(await scene.bodies.get(cylinder.newSolids[0]!.id))<160*Math.PI);
});

test("fillet rejects invalid radii and stale references atomically",async t=>{
  const {core,scene}=await startCore(t,"fillet invalid");
  const {ref,body}=await block(core,scene,0,10);
  const edge=(await scene.getProxyFor(ref)).edges[0]!.edge;
  const before=await scene.timeline.list();
  for(const radius of [0,-1,100,"2 deg"]) {
    await assert.rejects(core.solid.fillet([edge],{radius}));
    near(await volume(body),1000);assert.deepEqual(await scene.timeline.list(),before);
  }
  await assert.rejects(core.solid.fillet([],{radius:1}));
  await assert.rejects(core.solid.fillet([{...edge,revision:"unavailable"}],{radius:1}));
  await assert.rejects(core.solid.fillet([{...edge,bodyId:"missing"}],{radius:1}));
  await assert.rejects(core.solid.fillet([{...edge,edgeId:9999}],{radius:1}));
  const other=await core.scene.create("foreign fillet selection");
  await assert.rejects(core.solid.fillet([edge,{...edge,sceneId:other.id}],{radius:1}),/one scene/);
  near(await volume(body),1000);assert.deepEqual(await scene.timeline.list(),before);
  await core.solid.fillet([edge],{radius:1});
  await assert.rejects(core.solid.fillet([edge],{radius:1}),/revision/);
});
