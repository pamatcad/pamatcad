import assert from "node:assert/strict";
import { test } from "node:test";
import { unzipSync, zipSync } from "fflate";
import { startCore } from "../../support/core.js";
import { block, near } from "../../support/extrude.js";

test("Solid measurements, material assignment, undo and rejection do not change topology", async t => {
  const {core,scene}=await startCore(t,"Body properties");
  const {body,ref}=await block(core,scene,2,20);
  const catalog=await scene.materials.list();
  assert.equal(new Set(catalog.map(m=>m.id)).size,77);
  for (const name of ["ABS","POM","PA6","PA12","PLA"]) {
    assert.equal(catalog.filter(m=>m.collection===name).length,8);
  }
  const initial=await body.physicalProperties();
  assert.equal(initial.material.name,"Stainless steel 304 · Satin");
  const finishes=["Polished","Satin","Matte"].map(f=>catalog.find(m=>m.name==="Stainless steel 304 · "+f)!);
  assert.deepEqual(finishes[1],initial.material);
  assert.deepEqual(finishes.map(m=>m.appearance.roughness),[0.18,0.48,0.75]);
  assert.ok(finishes.every(m=>m.density===initial.material.density && m.costPerKg===initial.material.costPerKg));
  near(initial.volumeMm3,2000);
  near(initial.areaMm2,1000);
  near(initial.massKg,0.016);
  initial.centerOfMassMm.forEach((v,i)=>near(v,[5,5,12][i]!));
  const placed=await body.physicalProperties([[0,0,1,1],[0,1,0,4],[-1,0,0,2]]);
  placed.dimensionsMm.forEach((v,i)=>near(v,[20,10,10][i]!));
  placed.centerOfMassMm.forEach((v,i)=>near(v,[13,9,-3][i]!));
  await assert.rejects(body.physicalProperties([[2,0,0,0],[0,2,0,0],[0,0,2,0]]));
  const material={...initial.material,id:"custom",collection:"Shop",name:"Sample",density:2700,costPerKg:10,currency:"USD" as const};
  const before=await scene.timeline.list(), proxy=await scene.getProxyFor(ref);
  await body.setMaterial(material);
  const result=await body.physicalProperties();
  assert.deepEqual(result.material,material);
  near(result.massKg,0.0054);
  near(result.cost!,0.054);
  assert.deepEqual(await scene.timeline.list(),before);
  assert.equal((await scene.getProxyFor(ref)).revision,proxy.revision);
  await scene.history.undo();
  assert.deepEqual((await body.physicalProperties()).material,initial.material);
  await scene.history.redo();
  for(const invalid of [{density:0},{costPerKg:-1},{name:""},{appearance:{...material.appearance,color:"invalid"}},
    {appearance:{...material.appearance,roughness:3}}]) await assert.rejects(body.setMaterial({...material,...invalid}));
  assert.deepEqual((await body.physicalProperties()).material,material);
  const mesh=await core.mesh.import({sceneId:scene.id,filename:"panel.obj",format:"obj",
    base64:Buffer.from("o Panel\nv 0 0 0\nv 10 0 0\nv 0 10 0\nf 1 2 3").toString("base64")});
  const panel=await scene.bodies.get(mesh.newMeshes![0]!.id);
  await assert.rejects(panel.setMaterial(material));
  await assert.rejects(panel.physicalProperties());
});

test("New documents use satin, saved defaults and legacy stainless steel stay unchanged",async t=>{
  const {core,scene}=await startCore(t,"Steel finishes");
  const {ref}=await block(core,scene,0,10);
  const catalog=await scene.materials.list();
  const files=unzipSync(Buffer.from((await scene.save()).file.base64,"base64"));
  const doc=JSON.parse(new TextDecoder().decode(files["document.json"]!));
  delete files["scene.json"];
  const original=catalog.find(m=>m.name==="Stainless steel 304")!;
  const matte=catalog.find(m=>m.name==="Stainless steel 304 · Matte")!;
  await assert.rejects(core.scene.create("Invalid", undefined, {...matte, density:0}));
  const custom = {...matte, id:"custom", collection:"Shop", name:"Machine finish"};
  const created = await core.scene.create("Custom finish", undefined, custom);
  const {body} = await block(core, created, 0, 10);
  assert.deepEqual((await body.physicalProperties()).material, custom);
  const {scene: reopened} = await core.scene.open((await created.save()).file.base64);
  try {
    const next = await block(core, reopened, 20, 10);
    assert.deepEqual((await next.body.physicalProperties()).material, custom);
    assert.equal((await (await scene.bodies.get(ref.id)).physicalProperties()).material.name, "Stainless steel 304 · Satin");
  } finally {
    await reopened.close();
    await created.close();
  }
  for(const saved of [matte,undefined]) {
    doc.defaultMaterial=saved;
    files["document.json"]=new TextEncoder().encode(JSON.stringify(doc));
    const {scene:restored}=await core.scene.open(Buffer.from(zipSync(files)).toString("base64"));
    try {
      const body=await restored.bodies.get(ref.id);
      assert.deepEqual((await body.physicalProperties()).material,saved??original);
    } finally {await restored.close();}
  }
});

test("Copies, Boolean fragments and splits inherit materials through cached and rebuilt archives",async t=>{
  const {core,scene}=await startCore(t,"Material inheritance");
  const {body,ref}=await block(core,scene,0,10);
  const material=(await scene.materials.list()).find(m=>m.name==="PLA Orange")!;
  await body.setMaterial(material);
  const source={kind:"bodies" as const,bodies:[ref]};
  await core.solid.move(scene.id,[ref],{translation:[30,0,0],rotation:[0,0,0],copy:true});
  await core.solid.mirror(scene.id,source,scene.construction.builtin.planes.xy);
  await core.solid.pattern({sceneId:scene.id,source,layout:{type:"rectangular",mode:"spacing",
    directions:[{axis:{type:"global",axis:"y"},positive:{count:2,length:20}}]}});
  const tool=await block(core,scene,3,2);
  await core.solid.boolean({main:ref,tools:[tool.ref],mode:"cut"});
  near((await body.physicalProperties()).massKg,500*material.density/1e9);
  const plane=await scene.construction.create({type:"offsetPlane",support:scene.construction.builtin.planes.yz,offset:5});
  assert.ok("id" in plane);
  await core.solid.splitBody({target:ref,tools:[{type:"plane",plane:{sceneId:scene.id,id:plane.id}}]});
  const check=async (doc:typeof scene)=>{
    const revisions=await doc.bodies.revisions();
    assert.equal(revisions.length,7);
    for(const entry of revisions) assert.deepEqual(entry.material,material,entry.body.id);
  };
  await check(scene);
  const saved=(await scene.save()).file.base64;
  const files=unzipSync(Buffer.from(saved,"base64"));
  delete files["scene.json"];
  for(const archive of [saved,Buffer.from(zipSync(files)).toString("base64")]) {
    const opened=await core.scene.open(archive);
    try {
      assert.equal(opened.rebuilt,archive!==saved);
      await check(opened.scene);
      assert.ok((await opened.scene.timeline.replay({branch:"main",after:null})).success);
      await check(opened.scene);
    } finally {await opened.scene.close();}
  }
});

test("Core material collections preview and commit atomically across documents, independent of body snapshots", async t=>{
  const {core,scene}=await startCore(t,"Material library");
  const {body}=await block(core,scene,0,10);
  const api=core.materials;
  const initial=await api.collections();
  assert.deepEqual(initial.system.map(g=>g.name),["Common materials","Plastics","Glass"]);
  assert.deepEqual(initial.system.flatMap(g=>g.sections.flatMap(s=>s.materials)),await scene.materials.list());
  const source=initial.system[0]!.sections.find(s=>s.name==="Steel")!.materials[0]!;
  const collection="Workshop",section="Structural";
  const changes:import("@pamatcad/sdk").MaterialChange[]=[
    {type:"createCollection",name:collection},
    {type:"createSection",collection,name:section},
    {type:"copyMaterial",collection,section,source,currency:"USD"},
  ];
  const draft=await api.edit(changes,{preview:true,revision:initial.revision});
  const copy=draft.user.at(-1)!.sections[0]!.materials[0]!;
  assert.notEqual(copy.id,source.id);
  assert.equal(copy.currency,"USD");
  assert.equal(copy.costPerKg,null);
  assert.deepEqual(await api.collections(),initial);
  await assert.rejects(api.edit([...changes,{type:"createSection",collection,name:" structural "}]));
  await assert.rejects(api.edit([...changes,{type:"updateMaterial",material:{...copy,density:0}}]));
  await assert.rejects(api.edit([{type:"deleteCollection",collection:"Common materials"}]));
  await assert.rejects(api.edit([{type:"deleteMaterial",id:source.id}]));
  await assert.rejects(api.edit([{type:"updateMaterial",material:source}]));
  assert.deepEqual(await api.collections(),initial);
  const custom={...copy,name:"Stock",costPerKg:20};
  const saved=await api.edit([...changes,{type:"updateMaterial",material:custom}],{revision:initial.revision});
  assert.equal(saved.revision,initial.revision+1);
  assert.deepEqual(saved.user.at(-1)!.sections[0]!.materials,[custom]);
  await body.setMaterial(custom);
  const other=await core.scene.create("Second document");
  try {
    assert.deepEqual(await core.materials.collections(),saved);
    await assert.rejects(api.edit([{type:"deleteCollection",collection}],{revision:initial.revision}),/changed/);
    const edited=await api.edit([
      {type:"renameSection",collection,section,name:"Other"},
      {type:"renameCollection",collection,name:"My shop"},
      {type:"copyMaterial",collection:"My shop",section:"Other",source:custom},
    ]);
    const result=edited.user.at(-1)!.sections[0]!;
    assert.equal(result.name,"Other");
    assert.equal(result.materials[0]!.collection,"My shop");
    assert.equal(result.materials[1]!.name,"Stock (2)");
    assert.equal(result.materials[1]!.costPerKg,20);
    const removed=await api.edit([
      {type:"deleteMaterial",id:copy.id},
      {type:"deleteSection",collection:"My shop",section:"Other"},
      {type:"deleteCollection",collection:"My shop"},
    ]);
    assert.deepEqual(removed.user,initial.user);
    assert.deepEqual(removed.system,initial.system);
    assert.deepEqual((await body.physicalProperties()).material,custom);
    await scene.history.undo();
    assert.deepEqual(await api.collections(),removed);
  } finally {await other.close();}
});
