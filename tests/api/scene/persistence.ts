import assert from "node:assert/strict";
import { test } from "node:test";
import { createHash } from "node:crypto";
import { unzipSync, zipSync, strFromU8, strToU8 } from "fflate";
import { type Scene } from "@pamatcad/sdk";
import { startCore } from "../../support/core.js";
import { block, rectangle, near } from "../../support/extrude.js";
import { reportedSweep } from "../../support/sweep.js";

function editArchive(base64: string, edit: (files: Record<string, Uint8Array>) => void) {
  const files = unzipSync(Buffer.from(base64, "base64")); edit(files);
  return Buffer.from(zipSync(files)).toString("base64");
}
async function geometry(scene: Scene) {
  return Promise.all((await scene.bodies.all()).map(async ref => {
    const body = await scene.bodies.get(ref.id);
    const faces=await body.faces.all();
    const mesh=await body.mesh();
    const points=mesh.triangles.flat();
    const bounds=[0,1,2].map(axis=>[Math.min(...points.map(p=>p[axis]!)),Math.max(...points.map(p=>p[axis]!))]);
    return { id: ref.id, properties: await body.properties(), bounds, faces: await Promise.all(faces.map(async face=>({reference:face,properties:await body.faces.properties(face)}))) };
  }));
}
function equivalent(actual: unknown, expected: unknown, path = "geometry"): void {
  if (typeof actual === "number" && typeof expected === "number") { assert.ok(Math.abs(actual-expected)<=Math.max(1,Math.abs(expected))*1e-10,`${path}: expected ${expected}, got ${actual}`); return; }
  if (Array.isArray(actual) && Array.isArray(expected)) { assert.equal(actual.length, expected.length); actual.forEach((v,i)=>equivalent(v,expected[i],`${path}[${i}]`)); return; }
  if (actual && expected && typeof actual === "object" && typeof expected === "object") {
    assert.deepEqual(Object.keys(actual), Object.keys(expected));
    for (const key of Object.keys(actual)) equivalent((actual as Record<string,unknown>)[key], (expected as Record<string,unknown>)[key],`${path}.${key}`); return;
  }
  assert.deepEqual(actual,expected);
}
function local(value: unknown, scene: string) { return JSON.parse(JSON.stringify(value).replaceAll(scene, "scene")); }

test("archives replay through a failed Sweep, its dependent, and independent geometry",async t=>{
  const {core,scene}=await startCore(t,"Failed Sweep archive");
  const baseProfile=await rectangle(scene,[40,0],[42,3]);
  const base=await core.solid.extrude(baseProfile.profile,{length1:4});
  const other=await scene.timeline.branches.create({after:base.id,name:"Independent"});
  await core.solid.extrude(baseProfile.profile,{length1:1,mode:"cut"});
  await scene.timeline.branches.activate("main");
  const a=await reportedSweep(scene,"roundedCircle");
  const sweep=await core.solid.sweep(a.profile,a.spine,{placement:{rotation:90}});
  const body=await scene.bodies.get(sweep.newSolids[0]!.id),expected=await body.properties();
  const faces=await body.faces.all();let support=faces[0]!;
  for(const face of faces)if((await body.faces.properties(face)).surface==="cylinder"){support=face;break;}
  assert.equal((await body.faces.properties(support)).surface,"cylinder");
  const dependent=await scene.construction.create({type:"tangentPlane",face:support,angle:0});
  assert.ok("id"in dependent);
  const later=await core.solid.extrude(baseProfile.profile,{length1:2,mode:"newBody"});
  const entries=await scene.timeline.list(),boundary=entries.findIndex(e=>e.id===sweep.id);
  const saved=await scene.save();
  // Simulate a feature accepted by an earlier kernel, using the normal archive.
  const failing=editArchive(saved.file.base64,files=>{
    const d=JSON.parse(strFromU8(files["document.json"]!));
    d.features[sweep.id].operation.parameters.placement.rotation=0;
    d.engineFingerprint="earlier-sweep-engine";
    files["document.json"]=strToU8(JSON.stringify(d));
  });
  const opened=await core.scene.open(failing);assert.equal(opened.rebuilt,true);
  const recovery=(await opened.scene.save()).file.base64;
  for(const archive of [failing,recovery,editArchive(recovery,files=>{delete files["scene.json"];})]){
    const copy=(await core.scene.open(archive)).scene,status=await copy.timeline.status();
    assert.deepEqual(await copy.timeline.list(),entries);
    assert.equal(status.cursor,status.head);assert.equal(status.canCreate,true);
    const branch=status.branches.find(b=>b.id==="main")!;
    assert.equal(branch.state,"needsRepair");
    assert.ok(branch.diagnostics.some(d=>d.feature===sweep.id&&d.kind==="failed"&&d.message.includes("section folds back")));
    assert.ok(branch.diagnostics.some(d=>d.feature===dependent.id&&d.kind==="blocked"));
    assert.equal(status.branches.find(b=>b.id===other.id)!.state,"upToDate");
    assert.deepEqual((await copy.bodies.all()).map(b=>b.id).sort(),[base.newSolids[0]!.id,later.newSolids[0]!.id].sort());
    near((await(await copy.bodies.get(later.newSolids[0]!.id)).properties()).volume.value,12);
    near((await(await copy.bodies.get(base.newSolids[0]!.id)).properties()).volume.value,24);
    assert.equal((await(await copy.sketches.get(a.sketch.id)).regions.all()).length,1);
    assert.equal((await copy.features.get(sweep.id)).id,sweep.id);
    await copy.timeline.seek(boundary);
    assert.equal((await copy.timeline.status()).cursor,boundary);
    const replay=await copy.timeline.replay({branch:"main",after:entries[boundary-1]!.id});
    assert.equal(replay.success,false);
    assert.ok(replay.evaluated.includes(later.id));
    assert.equal((await copy.timeline.status()).cursor,status.head);
    assert.equal((await copy.timeline.seek(boundary+1)).cursor,boundary+1);
    assert.deepEqual((await copy.bodies.all()).map(b=>b.id),[base.newSolids[0]!.id]);
    await copy.timeline.seek(status.head);
    await copy.timeline.branches.activate(other.id);
    near((await(await copy.bodies.get(base.newSolids[0]!.id)).properties()).volume.value,18);
    await copy.timeline.branches.activate("main");
    assert.equal((await copy.timeline.status()).cursor,status.head);
    const feature=await copy.features.get(sweep.id);assert.equal(feature.operation.type,"sweep");
    if(feature.operation.type!=="sweep")throw Error("Expected Sweep");
    await core.solid.sweep(feature.operation.inputs.profile,feature.operation.inputs.path,{placement:{rotation:90}},{editFeature:sweep.id});
    await copy.timeline.seek(status.head);
    assert.equal((await copy.timeline.status()).branches.find(b=>b.id==="main")!.state,"upToDate");
    assert.equal((await copy.timeline.status()).branches.find(b=>b.id==="main")!.diagnostics.length,0);
    const repaired=await copy.bodies.get(sweep.newSolids[0]!.id);
    near((await repaired.properties()).volume.value,expected.volume.value,1e-6);
    assert.equal((await repaired.faces.all()).length,8);
    assert.ok((await copy.construction.list()).planes.some(p=>p.reference.id===dependent.id));
    const again=(await core.scene.open((await copy.save()).file.base64)).scene;
    assert.equal((await again.timeline.status()).branches.find(b=>b.id==="main")!.state,"upToDate");
    near((await(await again.bodies.get(sweep.newSolids[0]!.id)).properties()).volume.value,expected.volume.value,1e-6);
    await again.close();await copy.close();
  }
  const missing=editArchive(failing,files=>{
    const d=JSON.parse(strFromU8(files["document.json"]!));
    delete d.features[sweep.id];
    files["document.json"]=strToU8(JSON.stringify(d));
  });
  const missingCopy=(await core.scene.open(missing)).scene;
  const missingStatus=await missingCopy.timeline.status();
  assert.equal(missingStatus.cursor,missingStatus.head);
  assert.deepEqual(await missingCopy.timeline.list(),entries);
  assert.ok(missingStatus.branches.find(b=>b.id==="main")!.diagnostics.some(d=>
    d.feature===sweep.id&&d.message==="Missing feature definition"));
  near((await(await missingCopy.bodies.get(later.newSolids[0]!.id)).properties()).volume.value,12);
  await missingCopy.close();
  await opened.scene.close();
  assert.equal((await scene.timeline.status()).branches.find(b=>b.id==="main")!.state,"upToDate");
});

test("archives retain a failed first feature with an empty repair checkpoint",async t=>{
  const {core,scene}=await startCore(t,"Empty repair checkpoint");
  const plane=await scene.construction.create({type:"offsetPlane",support:scene.construction.builtin.planes.xy,offset:1});
  assert.ok("id"in plane);
  const other=await scene.timeline.branches.create({after:null,name:"Independent solid"});
  const {profile}=await rectangle(scene);await core.solid.extrude(profile,{length1:2});
  await scene.timeline.branches.activate("main");
  const archive=editArchive((await scene.save()).file.base64,files=>{
    const d=JSON.parse(strFromU8(files["document.json"]!));
    d.features[plane.id].operation.definition.offset="unavailableLength";
    files["document.json"]=strToU8(JSON.stringify(d));delete files["scene.json"];
  });
  let opened=await core.scene.open(archive);
  for(let i=0;i<3;i++){
    const copy=opened.scene,status=await copy.timeline.status();
    assert.equal(status.cursor,status.head);assert.equal(status.canCreate,true);
    assert.equal((await copy.bodies.all()).length,0);
    assert.ok((await copy.timeline.list()).some(e=>e.id===plane.id));
    assert.equal(status.branches.find(b=>b.id==="main")!.state,"needsRepair");
    assert.ok(status.branches.find(b=>b.id==="main")!.diagnostics.some(d=>d.feature===plane.id&&d.kind==="failed"));
    await copy.timeline.branches.activate(other.id);assert.equal((await copy.bodies.all()).length,1);
    await copy.timeline.branches.activate("main");assert.equal((await copy.bodies.all()).length,0);
    if(i===0){
      const fork=await copy.timeline.branches.create({after:plane.id,name:"Fork past failure"});
      assert.ok(fork.diagnostics.some(d=>d.feature===plane.id&&d.kind==="failed"));
      const independent=await rectangle(copy,[10,0],[12,3]);
      const added=await core.solid.extrude(independent.profile,{length1:2});
      near((await(await copy.bodies.get(added.newSolids[0]!.id)).properties()).volume.value,12);
      assert.equal((await copy.timeline.status()).branches.find(b=>b.id===fork.id)!.state,"needsRepair");
      await copy.timeline.branches.activate("main");
    }
    const saved=(await copy.save()).file.base64;
    if(i<2)opened=await core.scene.open(i===0?saved:editArchive(saved,files=>{delete files["scene.json"];}));
    await copy.close();
  }
});

test("pamatcad archives restore and rebuild multiple extrusions, revolves, parameters and editable constraints", async t => {
  const { core, scene } = await startCore(t, "Persistent model");
  const width = await scene.parameters.add({ name:"width", unit:"mm", formula:"10" });
  await scene.parameters.add({ name:"height", unit:"mm", formula:"width / 2" });
  const sketch = await scene.sketches.create(scene.construction.builtin.planes.xy);
  const rect = await sketch.primitives.add("rectangle", {from:[0,0],to:[10,5]});
  const dimension = await sketch.dimensions.add("length", {line:rect.lines[0],mode:"driving",value:"width"});
  await sketch.dimensions.add("length", {line:rect.lines[1],mode:"driving",value:"height"});
  await sketch.complete();
  const feature = await core.solid.extrude(await sketch.regions.only(), {length1:"height"});
  await core.solid.extrude(await sketch.regions.only(), {length1:1,mode:"cut"});
  const r = await rectangle(scene,[20,0],[24,6]);
  await core.solid.revolve(r.profile,{type:"construction",axis:scene.construction.builtin.axes.y},{mode:"newBody",extent:{type:"partial",angle1:90}});
  const r2 = await rectangle(scene,[30,0],[32,4]);
  await core.solid.revolve(r2.profile,{type:"construction",axis:scene.construction.builtin.axes.y},{mode:"newBody"});
  const before=await geometry(scene), state=await sketch.state(), parameters=await scene.parameters.list();
  const saved=await scene.save(JSON.stringify({hiddenObjects:[sketch.id]}));
  const members=unzipSync(Buffer.from(saved.file.base64,"base64"));
  const document=JSON.parse(strFromU8(members["document.json"]!));
  assert.equal(document.formatVersion,1);assert.equal(document.faceNamingVersion,1);
  assert.ok(Object.keys(document.faceDefinitions).length>0);
  for (const file of ["document.json","sketches.json","scene.json","references.json","thumbnail.png"]) assert.ok(members[file],file);
  assert.ok(Object.keys(members).some(key=>key.startsWith("brep/")&&key.endsWith(".brep")));
  assert.equal(Buffer.from(members["thumbnail.png"]!).subarray(0,8).toString("hex"),"89504e470d0a1a0a");
  const thumbnail = Buffer.from(saved.thumbnail.base64,"base64");
  assert.equal(thumbnail.compare(Buffer.from(members["thumbnail.png"]!)),0);
  assert.deepEqual([thumbnail.readUInt32BE(16),thumbnail.readUInt32BE(20),thumbnail[25]],[512,384,6],"Archive previews retain their size and RGBA transparency");
  for (const mismatch of [null,"editorVersion","engineFingerprint","sourceHash","brep"] as const) {
    const archive=mismatch ? editArchive(saved.file.base64, files=>{
      if(mismatch==="brep"){delete files[Object.keys(files).find(key=>key.startsWith("brep/"))!];return;}
      if(mismatch==="sourceHash"){const evaluation=JSON.parse(strFromU8(files["scene.json"]!));evaluation.sourceHash="invalid";files["scene.json"]=strToU8(JSON.stringify(evaluation));return;}
      const document=JSON.parse(strFromU8(files["document.json"]!));document[mismatch]="old-build";files["document.json"]=strToU8(JSON.stringify(document));
      const evaluation=JSON.parse(strFromU8(files["scene.json"]!));
      evaluation.sourceHash=createHash("sha256").update(files["document.json"]!).update(files["sketches.json"]!).digest("hex");
      files["scene.json"]=strToU8(JSON.stringify(evaluation));
    }) : saved.file.base64;
    const opened=await core.scene.open(archive), restored=opened.scene;
    assert.equal(opened.rebuilt,mismatch!==null);
    assert.notEqual(restored.id,scene.id);
    equivalent(local(await geometry(restored),restored.id),local(before,scene.id));
    const copy=await restored.sketches.get(sketch.id), copyState=await copy.state();
    assert.deepEqual(local(copyState.constraints,restored.id),local(state.constraints,scene.id));
    assert.equal(copyState.status.degreesOfFreedom,state.status.degreesOfFreedom);
    assert.deepEqual(local((await restored.parameters.list()).parameters,restored.id),local(parameters.parameters,scene.id));
    const head=(await restored.timeline.status()).head;
    await restored.timeline.seek(1); assert.equal((await restored.bodies.all()).length,0);
    await restored.timeline.seek(head);
    await restored.parameters.update(width.id,{formula:"12"});
    near((await (await restored.bodies.get(feature.newSolids[0]!.id)).properties()).volume.value,12*6*5);
    await copy.edit();
    await copy.dimensions.update(dimension.id,{value:"width + 2"});
    await copy.complete();
    near((await copy.dimensions.get(dimension.id)).computed.value,14);
    const again=await core.scene.open((await restored.save()).file.base64);
    equivalent(local(await geometry(again.scene),again.scene.id),local(await geometry(restored),restored.id));
    await again.scene.close();await restored.close();
  }
  assert.deepEqual(await geometry(scene),before,"Opening/editing copies leaves the original unchanged");
});

test("archive thumbnails fit colored Part instances in the saved camera orientation", async t => {
  const {core,scene}=await startCore(t,"Thumbnail placements");
  const {ref,body}=await block(core,scene,0,6);
  const part=await scene.parts.apply({type:"create",name:"Base",parent:null,objects:[ref.id]});
  assert.ok("id" in part);
  const view={mode:"orthographic",position:[0,0,1],target:[0,0,0],up:[0,1,0]};
  const preview=async (settings:object)=> (await scene.save(JSON.stringify(settings))).thumbnail.base64;
  const steel=await preview({view});
  await body.setMaterial((await scene.materials.list()).find(m=>m.name==="PLA Orange")!);
  const orange=await preview({view});
  assert.notEqual(orange,steel);
  const copy=await scene.parts.apply({type:"instance",part:part.id,parent:null});
  assert.ok("id" in copy);
  await scene.parts.apply({type:"place",instances:[copy.id],copy:false,
    transform:{type:"move",translation:[35,0,0],rotation:[0,0,0]}});
  const saved=await scene.save(JSON.stringify({view}));
  const pair=saved.thumbnail.base64;
  assert.notEqual(pair,orange,"The linked copy must be drawn at its own position");
  assert.equal(await preview({view,hiddenObjects:["|"+copy.id]}),orange);
  assert.equal(await preview({view,hiddenObjects:["|"+part.id+"#"+ref.id]}),orange);
  assert.equal(await preview({view:{...view,target:[9,7,0],position:[9,7,20],zoom:50,span:1}}),pair);
  assert.notEqual(await preview({view:{...view,up:[1,0,0]}}),pair);
  assert.notEqual(await preview({view:{...view,mode:"perspective"}}),pair);
  const iso=await preview({view:{...view,position:[1,-1,1],up:[0,0,1]}});
  assert.equal((await scene.save()).thumbnail.base64,iso);
  assert.equal((await scene.save("opaque presentation")).thumbnail.base64,iso);
  const opened=await core.scene.open(saved.file.base64);
  assert.equal((await opened.scene.save(opened.presentation!)).thumbnail.base64,pair);
});

test("archives retain branch states, committed heads, empty previews and validate damaged inputs",async t=>{
  const {core,scene}=await startCore(t,"Archive branches");
  const empty=await scene.save();assert.ok(empty.thumbnail.base64.length>30);
  const emptyCopy=await core.scene.open(empty.file.base64);assert.equal((await emptyCopy.scene.timeline.list()).length,0);await emptyCopy.scene.close();
  const {profile}=await rectangle(scene);
  const sketchOnly=await scene.save();assert.notEqual(sketchOnly.thumbnail.base64,empty.thumbnail.base64);
  const legacy=editArchive(sketchOnly.file.base64,files=>{
    // A one-pixel opaque RGB PNG stands in for the previous preview format.
    files["thumbnail.png"]=Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4//8/AAX+Av4N70a4AAAAAElFTkSuQmCC","base64");
  });
  const refreshed=await core.scene.open(legacy);
  assert.equal(refreshed.thumbnail.base64,sketchOnly.thumbnail.base64,"Opening older documents regenerates the Home thumbnail from geometry");
  await refreshed.scene.close();
  const f=await core.solid.extrude(profile,{length1:4});
  const branch=await scene.timeline.branches.create({after:f.id,name:"Alternative"});
  await core.solid.extrude(profile,{length1:1,mode:"cut"});
  await scene.timeline.branches.activate("main");
  await core.solid.extrude(profile,{length1:6},{editFeature:f.id});
  await scene.timeline.seek(1);
  const original=await scene.timeline.status();
  const archive=await scene.save(),opened=await core.scene.open(archive.file.base64);
  assert.equal((await opened.scene.timeline.status()).cursor,1);
  assert.equal((await opened.scene.timeline.status()).branches.find(b=>b.id===branch.id)!.state,"stale");
  await opened.scene.timeline.branches.activate(branch.id);
  assert.equal((await opened.scene.timeline.recompute({scope:"active"}))[0]!.success,true);
  near((await (await opened.scene.bodies.get(f.newSolids[0]!.id)).properties()).volume.value,500);
  await opened.scene.close();
  for(const version of [0,2,999]) {
    const invalid=editArchive(archive.file.base64,files=>{const d=JSON.parse(strFromU8(files["document.json"]!));d.formatVersion=version;files["document.json"]=strToU8(JSON.stringify(d));});
    await assert.rejects(core.scene.open(invalid),/schema/);
  }
  for(const field of ["faceNamingVersion","faceDefinitions"]) {
    const invalid=editArchive(archive.file.base64,files=>{const d=JSON.parse(strFromU8(files["document.json"]!));delete d[field];files["document.json"]=strToU8(JSON.stringify(d));});
    await assert.rejects(core.scene.open(invalid),/missing field/);
  }
  await assert.rejects(core.scene.open("broken"));
  await assert.rejects(core.scene.open(editArchive(archive.file.base64,files=>{delete files["sketches.json"];})),/Missing sketches/);
  assert.deepEqual(await scene.timeline.status(),original);
  await scene.timeline.seek(original.head);
  const sketch=await scene.sketches.get(profile.sketchId);await sketch.edit();
  await sketch.primitives.add("circle",{center:[50,50],diameter:8});
  const committed=await core.scene.open((await scene.save()).file.base64);
  assert.equal((await (await committed.scene.sketches.get(sketch.id)).state()).entities.length < (await sketch.state()).entities.length,true);
  await sketch.cancel();await committed.scene.close();
});


test("saved sketches retain fixed geometry, pattern axes and text-frame state",async t=>{
  const {core,scene}=await startCore(t,"Sketch persistence");
  const s=await scene.sketches.create(scene.construction.builtin.planes.xy);
  const line=await s.primitives.add("line",{from:[0,0],to:[4,0]});
  await s.constraints.add("fix",{curves:[line.curves[0]!]});
  const pattern=await s.patterns.add({type:"grid",sources:[line.curves[0]!],mode:"spacing",directions:[{axis:scene.construction.builtin.axes.x,mode:"oneSided",positive:{count:2,length:6}}]});
  const text=await s.primitives.add("text",{text:"B",origin:[30,10],size:10});
  await s.complete();
  await core.solid.extrude(await s.regions.all(),{length1:2});
  const before=await geometry(scene),state=await s.state();
  const opened=await core.scene.open((await scene.save()).file.base64);
  equivalent(local(await geometry(opened.scene),opened.scene.id),local(before,scene.id));
  const restored=await opened.scene.sketches.get(s.id);await restored.edit();
  await restored.recompute();
  equivalent(local((await restored.state()).entities,opened.scene.id),local(state.entities,scene.id));
  const current=await restored.patterns.get(pattern.id);
  assert.equal(current.parameters.type,"grid");
  if(current.parameters.type==="grid") await restored.patterns.update(pattern.id,{...current.parameters,directions:current.parameters.directions.map(d=>({...d,positive:{...d.positive,length:8}}))});
  await restored.texts.update(text.id,{size:20});
  await restored.complete();
  await opened.scene.timeline.seek((await opened.scene.timeline.status()).head);
  const after=await geometry(opened.scene);
  near(after.reduce((sum,b)=>sum+b.properties.volume.value,0),4*before.reduce((sum,b)=>sum+b.properties.volume.value,0),1e-5);
  const fixed=(await restored.state()).entities.filter(e=>line.points.some(p=>p.id===e.reference.id));
  equivalent(local(fixed,opened.scene.id),local(state.entities.filter(e=>line.points.some(p=>p.id===e.reference.id)),scene.id));
  await opened.scene.close();
});

for (const kind of ["extrude", "revolve"] as const) {
  test(`${kind} named faces survive profile reordering, cached open and source-only rebuild`, async t => {
    const {core,scene}=await startCore(t,`${kind}-face-persistence`);
    const sketch=await scene.sketches.create(scene.construction.builtin.planes.xy);
    await sketch.primitives.add("rectangle",{from:[2,0],to:[4,2]});
    await sketch.primitives.add("rectangle",{from:[6,0],to:[8,2]});await sketch.complete();
    const profiles=await sketch.regions.all();assert.equal(profiles.length,2);
    const feature=kind==="extrude"
      ? await core.solid.extrude(profiles,{length1:5})
      : await core.solid.revolve(profiles,{type:"construction",axis:scene.construction.builtin.axes.y},{mode:"newBody",extent:{type:"partial",angle1:90}});
    const cap=await feature.faces.endCap1({profile:profiles[0]!}).only();assert.ok("faceKey" in cap);
    const body=await scene.bodies.get(cap.bodyId), expected=await body.faces.properties(cap);
    const supported=await scene.sketches.create(cap);await supported.primitives.add("line",{from:[0,0],to:[1,0]});await supported.complete();
    const frame=(await supported.state()).frame;
    await scene.cache.configure(0);
    const reversed=[...profiles].reverse();
    if(kind==="extrude") await core.solid.extrude(reversed,{length1:5},{editFeature:feature.id});
    else await core.solid.revolve(reversed,{type:"construction",axis:scene.construction.builtin.axes.y},{mode:"newBody",extent:{type:"partial",angle1:90}},{editFeature:feature.id});
    equivalent(await body.faces.properties(cap),expected);
    equivalent((await supported.state()).frame,frame);
    const saved=await scene.save();
    for(const rebuild of [false,true]) {
      const archive=rebuild?editArchive(saved.file.base64,files=>{
        delete files["scene.json"];delete files["references.json"];
        for(const path of Object.keys(files)) if(path.startsWith("brep/"))delete files[path];
      }):saved.file.base64;
      const opened=await core.scene.open(archive);assert.equal(opened.rebuilt,rebuild);
      const restored=opened.scene, reference={...cap,sceneId:restored.id};
      equivalent(await (await restored.bodies.get(reference.bodyId)).faces.properties(reference),expected);
      equivalent((await (await restored.sketches.get(supported.id)).state()).frame,frame);
      const head=(await restored.timeline.status()).head;await restored.timeline.seek(1);await restored.timeline.seek(head);
      equivalent(await (await restored.bodies.get(reference.bodyId)).faces.properties(reference),expected);
      await restored.close();
    }
  });
}

test("invalid named-face caches rebuild and unsupported naming versions fail atomically",async t=>{
  const {core,scene}=await startCore(t,"Face cache validation");
  const {profile}=await rectangle(scene);const f=await core.solid.extrude(profile,{length1:5});
  const cap=await f.faces.endCap1({profile}).only();
  const saved=await scene.save();
  const altered=editArchive(saved.file.base64,files=>{
    const e=JSON.parse(strFromU8(files["scene.json"]!));
    const state=e.branches.main.at(-1), keys=Object.keys(state.namedFaces);
    const nonempty=keys.filter(k=>state.namedFaces[k].length);
    state.namedFaces[nonempty[0]!]=state.namedFaces[nonempty[1]!];
    files["scene.json"]=strToU8(JSON.stringify(e));
  });
  const copy=await core.scene.open(altered);assert.equal(copy.rebuilt,true);
  near((await (await copy.scene.bodies.get(cap.bodyId)).faces.properties({...cap,sceneId:copy.scene.id})).centroid[2],5);
  await assert.rejects(core.scene.open(editArchive(saved.file.base64,files=>{
    const d=JSON.parse(strFromU8(files["document.json"]!));d.faceNamingVersion=999;files["document.json"]=strToU8(JSON.stringify(d));
  })),/naming version/);
  await copy.scene.close();assert.equal((await scene.bodies.all()).length,1);
});

test("picked split fragments retain their own identities through save, rebuild and rejoin",async t=>{
  const {core,scene}=await startCore(t,"Persistent split fragments");
  const base=await rectangle(scene);const feature=await core.solid.extrude(base.profile,{length1:10});
  const original=await feature.faces.endCap1({profile:base.profile}).only();
  const body=await scene.bodies.get(original.bodyId);
  const gap=await rectangle(scene,[3,-1],[5,11]);await core.solid.extrude(gap.profile,{length1:10,mode:"cut"});
  await assert.rejects(body.faces.properties(original),/Multiple|multiple/);
  const pieces=await feature.faces.endCap1({profile:base.profile}).all();assert.equal(pieces.length,2);
  const observations=await Promise.all(pieces.map(async face=>({face,properties:await (await scene.bodies.get(face.bodyId)).faces.properties(face)})));
  assert.notDeepEqual(observations[0]!.face,observations[1]!.face);
  const archive=(await scene.save()).file.base64;
  for(const rebuild of [false,true]) {
    const opened=await core.scene.open(rebuild?editArchive(archive,files=>{delete files["scene.json"];}):archive);
    assert.equal(opened.rebuilt,rebuild);
    const copy=opened.scene;
    await assert.rejects((await copy.bodies.get(original.bodyId)).faces.properties({...original,sceneId:copy.id}),/Multiple|multiple/);
    for(const {face,properties} of observations) equivalent(await (await copy.bodies.get(face.bodyId)).faces.properties({...face,sceneId:copy.id}),properties);
    const pickedBodies=await Promise.all(observations.map(({face})=>copy.bodies.get(face.bodyId)));
    const join=await rectangle(copy,[3,0],[5,10]);await core.solid.extrude(join.profile,{length1:10,mode:"join"});
    const survivor=await copy.bodies.get(original.bodyId);
    near((await survivor.faces.properties({...original,sceneId:copy.id})).areaMm2,100);
    // The owner hint of the removed fragment is intentionally retained.
    for(let i=0;i<observations.length;i++) {
      const reference={...observations[i]!.face,sceneId:copy.id};
      near((await pickedBodies[i]!.faces.properties(reference)).areaMm2,100);
      near((await survivor.faces.properties(reference)).areaMm2,100);
    }
    const consumed = observations.find(({face})=>face.bodyId!==survivor.id)!.face;
    const faceProfile = {...consumed,sceneId:copy.id};
    const extension=await core.solid.extrude(faceProfile,{length1:2,mode:"join"});
    const end=await extension.faces.endCap1({profile:faceProfile}).only();
    near((await survivor.faces.properties(end)).centroid[2],12);
    near((await survivor.faces.properties(end)).areaMm2,100);
    const replay=await copy.timeline.replay({branch:"main",after:null});assert.ok(replay.success);
    near((await survivor.faces.properties(end)).centroid[2],12);
    await copy.close();
  }
});

test("named support bindings stay branch-local through stale reopen, recalculation and replay",async t=>{
  const {core,scene}=await startCore(t,"Branch face bindings");
  const {profile}=await rectangle(scene);
  const feature=await core.solid.extrude(profile,{length1:10});
  const cap=await feature.faces.endCap1({profile}).only();
  const supported=await scene.sketches.create(cap);await supported.primitives.add("line",{from:[0,0],to:[1,0]});await supported.complete();
  assert.ok("faceKey" in cap);
  assert.ok((await scene.dependencies()).edges.some(edge=>edge.source===feature.id&&edge.target===supported.id&&edge.reference===cap.faceKey));
  const branch=await scene.timeline.branches.create({after:supported.id,name:"Alternative"});
  await core.solid.extrude(profile,{length1:2,mode:"cut"});
  await scene.timeline.branches.activate("main");
  await core.solid.extrude(profile,{length1:20},{editFeature:feature.id});
  const opened=await core.scene.open((await scene.save()).file.base64);assert.equal(opened.rebuilt,false);
  const copy=opened.scene,reference={...cap,sceneId:copy.id},body=await copy.bodies.get(cap.bodyId),sketch=await copy.sketches.get(supported.id);
  near((await body.faces.properties(reference)).centroid[2],20);near((await sketch.state()).frame.origin[2],20);
  await copy.timeline.branches.activate(branch.id);
  assert.equal((await copy.timeline.status()).branches.find(b=>b.id===branch.id)!.state,"upToDate");
  near((await body.faces.properties(reference)).centroid[2],20);near((await sketch.state()).frame.origin[2],20);
  const reports=await copy.timeline.recompute({scope:"active"});assert.ok(reports.every(r=>r.success));
  near((await body.faces.properties(reference)).centroid[2],20);near((await sketch.state()).frame.origin[2],20);
  const before=await geometry(copy);assert.ok((await copy.timeline.replay({branch:branch.id,after:null})).success);
  equivalent(await geometry(copy),before);
  await copy.close();
});

test("lost named projections are reported after a valid shape edit commits",async t=>{
  const {core,scene}=await startCore(t,"Persistent face projection");
  const {profile}=await rectangle(scene);
  const feature=await core.solid.extrude(profile,{length1:5});
  const face=await feature.faces.startCap({profile})!.only();
  const projected=await scene.sketches.create(scene.construction.builtin.planes.xy);
  await projected.projections.add({type:"face",reference:face});await projected.complete();
  const saved=(await scene.save()).file.base64;
  for(const rebuild of [false,true]) {
    const opened=await core.scene.open(rebuild?editArchive(saved,files=>{delete files["scene.json"];}):saved);
    const copy=opened.scene;
    await core.solid.extrude({...profile,sceneId:copy.id},{type:"twoSides",length1:5,length2:2},{editFeature:feature.id});
    const status=await copy.timeline.status();
    assert.equal(status.cursor,status.head);
    assert.ok(status.branches[0]!.diagnostics.some(d=>d.feature===projected.id&&d.kind==="failed"&&/face.*(unavailable|exist)/i.test(d.message)));
    near((await(await copy.bodies.get(feature.newSolids[0]!.id)).properties()).volume.value,700);
    await assert.rejects(async ()=>(await copy.sketches.get(projected.id)).state(),/not found|does not exist/i);
    await core.solid.extrude({...profile,sceneId:copy.id},{length1:5},{editFeature:feature.id});
    assert.equal((await copy.timeline.status()).branches[0]!.state,"upToDate");
    assert.equal((await(await copy.sketches.get(projected.id)).state()).projections.length,1);
    await copy.close();
  }
});

test("face dependencies use the owning body at each consumer after profile reordering",async t=>{
  const {core,scene}=await startCore(t,"Face owner dependencies");
  const sketch=await scene.sketches.create(scene.construction.builtin.planes.xy);
  await sketch.primitives.add("rectangle",{from:[2,0],to:[4,2]});await sketch.primitives.add("rectangle",{from:[6,0],to:[8,2]});await sketch.complete();
  const profiles=await sketch.regions.all(),feature=await core.solid.extrude(profiles,{length1:5});
  const cap=await feature.faces.endCap1({profile:profiles[0]!}).only();
  const other=feature.newSolids.find(b=>b.id!==cap.bodyId)!;
  const cutter=await rectangle(scene,[-1,-1],[10,3]);
  const cut=await core.solid.extrude(cutter.profile,{length1:1,mode:"cut",targets:[await scene.bodies.get(other.id)]});
  const support=await scene.sketches.create(cap);await support.projections.add({type:"face",reference:cap});await support.complete();
  await core.solid.extrude([...profiles].reverse(),{length1:5},{editFeature:feature.id});
  for(const role of ["support","projection"]) assert.ok((await scene.dependencies()).edges.some(e=>e.source===cut.id&&e.target===support.id&&e.role===role),role);
  const move=await scene.timeline.inspectChange(support.id,{type:"move",before:cut.id});
  assert.equal(move.allowed,false);assert.ok(move.conflicts.some(conflict=>conflict.includes(cut.id)));
  const saved=(await scene.save()).file.base64;
  for(const rebuild of [false,true]) {
    const opened=await core.scene.open(rebuild?editArchive(saved,files=>{delete files["scene.json"];}):saved),copy=opened.scene;
    for(const role of ["support","projection"]) assert.ok((await copy.dependencies()).edges.some(e=>e.source===cut.id&&e.target===support.id&&e.role===role),role);
    near((await(await copy.sketches.get(support.id)).state()).frame.origin[2],5);
    await copy.close();
  }
});

for(const kind of ["extrude","revolve"] as const) test(`${kind} removed caps never rebind to reused slots`,async t=>{
  const {core,scene}=await startCore(t,`${kind}-cap-removal`);
  const {profile}=await rectangle(scene,[2,0],[4,2]);
  const feature=kind==="extrude"?await core.solid.extrude(profile,{length1:5}):await core.solid.revolve(profile,{type:"construction",axis:scene.construction.builtin.axes.y},{extent:{type:"partial",angle1:90}});
  const cap=kind==="extrude"?await feature.faces.startCap({profile})!.only():await feature.faces.endCap1({profile}).only();
  const supported=await scene.sketches.create(cap);await supported.primitives.add("line",{from:[0,0],to:[1,0]});await supported.complete();
  const before=await scene.timeline.list();
  if(kind==="extrude") await core.solid.extrude(profile,{type:"twoSides",length1:5,length2:2},{editFeature:feature.id});
  else await core.solid.revolve(profile,{type:"construction",axis:scene.construction.builtin.axes.y},{extent:{type:"fullCircle"}},{editFeature:feature.id});
  assert.deepEqual(await scene.timeline.list(),before);
  const status=await scene.timeline.status();
  assert.equal(status.cursor,status.head);
  assert.ok(status.branches[0]!.diagnostics.some(d=>d.feature===supported.id&&d.kind==="failed"&&/face.*(unavailable|exist)/i.test(d.message)));
  await assert.rejects((await scene.bodies.get(cap.bodyId)).faces.properties(cap),/face.*(unavailable|exist)/i);
});


test("edge and vertex projections survive legacy recovery, cache-free rebuild and replay",async t=>{
  const {core,scene}=await startCore(t,"persistent-projections");
  const base=await rectangle(scene,[0,0],[20,12]);
  const solid=await core.solid.extrude(base.profile,{length1:3});
  const body=await scene.bodies.get(solid.newSolids[0]!.id),proxy=await scene.getProxyFor(solid.newSolids[0]!);
  const vertices=await body.vertices.all();
  const sketch=await scene.sketches.create(scene.construction.builtin.planes.xy);
  await sketch.projections.add({type:"edge",reference:proxy.edges[0]!.edge});
  await sketch.projections.add({type:"vertex",reference:vertices[0]!.vertex});
  await sketch.complete();
  const expected=(await sketch.state()).entities;
  const archive=(await scene.save()).file.base64;
  const legacy=editArchive(archive,files=>{
    const sketches=JSON.parse(strFromU8(files["sketches.json"]!));
    for(const p of Object.values(sketches[sketch.id].projections) as {faces?:unknown}[])delete p.faces;
    files["sketches.json"]=strToU8(JSON.stringify(sketches));
    const doc=JSON.parse(strFromU8(files["document.json"]!));doc.engineFingerprint="legacy-projection-references";
    files["document.json"]=strToU8(JSON.stringify(doc));
    const cache=JSON.parse(strFromU8(files["scene.json"]!));
    cache.sourceHash=createHash("sha256").update(files["document.json"]!).update(files["sketches.json"]!).digest("hex");
    files["scene.json"]=strToU8(JSON.stringify(cache));
  });
  for(const initial of [archive,legacy]){
    let saved=initial;
    for(let i=0;i<3;i++){
      const opened=await core.scene.open(saved),copy=opened.scene;
      assert.equal((await copy.timeline.status()).branches[0]!.state,"upToDate");
      const restored=await copy.sketches.get(sketch.id);
      assert.ok((await restored.state()).projections.every(p=>!p.warning && p.faces!.length>=2));
      equivalent(local((await restored.state()).entities,copy.id),local(expected,scene.id));
      assert.equal((await copy.timeline.replay({branch:"main",after:null})).success,true);
      saved=editArchive((await copy.save()).file.base64,files=>{delete files["scene.json"];});
      await copy.close();
    }
  }
});

test("Document cache budget skips oversized checkpoints and preserves source, imports and view", async t => {
  const {core,scene}=await startCore(t,"Budget");
  const initial=await core.performance();
  assert.equal(initial.cacheMiB,50);
  await assert.rejects(core.performance(undefined,{cacheMiB:513}),/cache/i);
  assert.deepEqual(await core.performance(),initial);
  const {ref,feature,profile}=await block(core,scene,0,10);
  const cap=await feature.faces.endCap1({profile}).only();
  const mesh=await core.mesh.import({sceneId:scene.id,filename:"panel.obj",format:"obj",
    base64:Buffer.from("o Panel\nv 0 0 0\nv 10 0 0\nv 0 10 0\nf 1 2 3").toString("base64")});
  assert.ok("id" in mesh);
  await scene.timeline.branches.create({name:"View",after:mesh.id});
  await scene.timeline.seek(2);
  const status=await scene.timeline.status();
  const presentation=JSON.stringify({view:{position:[42,10,5]},hiddenObjects:[profile.sketchId]});
  const archive=(await scene.save(presentation)).file.base64;
  const cached=await core.scene.open(archive);
  assert.equal(cached.rebuilt,false);
  await cached.scene.close();
  const oversized=editArchive(archive,files=>{
    const data=JSON.parse(strFromU8(files["scene.json"]!));
    files["scene.json"]=strToU8(JSON.stringify(data,null,2)+" ".repeat(1024*1024));
  });
  assert.equal((await core.performance(undefined,{cacheMiB:1})).cacheMiB,1);
  let input=oversized;
  for(let i=0;i<3;i++){
    const opened=await core.scene.open(input);
    assert.ok(opened.rebuilt);
    assert.deepEqual(JSON.parse(opened.presentation!),JSON.parse(presentation));
    const restored=opened.scene;
    const state=await restored.timeline.status();
    assert.equal(state.branch,status.branch);
    assert.equal(state.cursor,status.cursor);
    const body=await restored.bodies.get(ref.id);
    near((await body.properties()).volume.value,1000);
    near((await body.faces.properties({...cap,sceneId:restored.id})).centroid[2],10);
    await restored.timeline.seek(state.head);
    assert.ok((await restored.bodies.all()).some(item=>item.id===mesh.newMeshes![0]!.id));
    await restored.timeline.seek(status.cursor);
    await core.performance(undefined,{cacheMiB:0});
    input=(await restored.save(presentation)).file.base64;
    const files=unzipSync(Buffer.from(input,"base64"));
    assert.deepEqual(JSON.parse(strFromU8(files["scene.json"]!)).branches,{});
    assert.ok(Object.keys(files).some(path=>path.startsWith("imports/")));
    assert.ok(!Object.keys(files).some(path=>/^(brep\/|meshes\/|references.json)/.test(path)));
    await restored.close();
  }
  await core.performance(undefined,{cacheMiB:initial.cacheMiB});
});
