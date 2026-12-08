import assert from "node:assert/strict";
import { test } from "node:test";
import { unzipSync, zipSync } from "fflate";
import { Core, WebSocketTransport, type BodyProxy, type Method, type Parameters } from "@pamatcad/sdk";
import { mkdtemp, readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { startCore } from "../../support/core.js";
import { block, near, volume, circle, rectangle } from "../../support/extrude.js";

test("fillet keeps the picked edge when two sharp edges share both supporting faces", async t => {
  const {core} = await startCore(t, "Fillet edge identity");
  for (const side of [-1, 1]) {
    const scene = await core.scene.create(`Half-cylinder ${side}`);
    const cylinder = await circle(scene, 10);
    const extrusion = await core.solid.extrude(cylinder.profile, {length1:10});
    const ref = extrusion.newSolids[0]!;
    const cutter = await rectangle(scene, [-15, -15], [0, 15]);
    await core.solid.extrude(cutter.profile, {length1:10, mode:"cut"});
    const body = await scene.bodies.get(ref.id);
    const original = await scene.getProxyFor(ref);
    const verticalEdges = original.edges.filter(({firstPoint, pointCount}) => {
      if (pointCount !== 2) return false;
      const i = firstPoint * 3;
      return Math.abs(original.edgePoints[i]! - original.edgePoints[i + 3]!) < 1e-6
        && Math.abs(original.edgePoints[i + 1]! - original.edgePoints[i + 4]!) < 1e-6
        && Math.abs(original.edgePoints[i + 2]! - original.edgePoints[i + 5]!) > 9.99;
    });
    assert.equal(verticalEdges.length, 2);
    const [first, second] = verticalEdges;
    assert.ok(first && second);
    const supportingFaces = original.faces.filter(face => face.edgeIds.includes(first.edge.edgeId));
    assert.equal(supportingFaces.length, 2);
    assert.deepEqual(original.faces.filter(face => face.edgeIds.includes(second.edge.edgeId)), supportingFaces);
    const candidate = verticalEdges.find(edge => side * original.edgePoints[edge.firstPoint * 3 + 1]! > 0);
    assert.ok(candidate);
    const picked = candidate.edge;

    const timeline = await scene.timeline.list();
    const before = await volume(body);
    const preview = await core.solid.fillet([picked], {radius:1}, {preview:true});
    assert.equal(preview.operation.inputs.edges[0]!.edgeId, picked.edgeId);
    const mesh = await scene.getProxyFor(ref, {preview:true, revision:preview.revision});
    assert.ok(mesh.faces.length > original.faces.length);
    assert.equal((await scene.getProxyFor(ref)).revision, original.revision);
    assert.deepEqual(await scene.timeline.list(), timeline);
    near(await volume(body), before);

    const feature = await core.solid.fillet([picked], {radius:1});
    assert.equal(feature.operation.inputs.edges[0]!.edgeId, picked.edgeId);
    assert.equal(feature.operation.inputs.edges[0]!.faces?.length, 2);
    const generated = await scene.features.faces(feature.id);
    assert.equal(generated.length, 1);
    assert.ok(side * (await body.faces.properties(generated[0]!)).centroid[1] > 0);
    assert.ok(await volume(body) < before);

    await core.solid.extrude(cylinder.profile, {length1:8}, {editFeature:extrusion.id});
    const status = await scene.timeline.status();
    assert.equal(status.cursor, status.head);
    assert.notEqual((await scene.getProxyFor(ref)).revision, original.revision);
    assert.ok(status.branches.find(branch => branch.id === status.branch)!.diagnostics.some(diagnostic =>
      diagnostic.feature === feature.id && diagnostic.kind === "failed" && /ambiguous/i.test(diagnostic.message)
    ));
    near(await volume(body), 400 * Math.PI);
    await scene.close();
  }
});

test("edited numbered fillet picks persist names and legacy archives recover from validated input topology",async t=>{
  const {core,scene}=await startCore(t,"Fillet archive recovery");
  const {body,ref}=await block(core,scene,0,10),proxy=await scene.getProxyFor(ref),raw=[proxy.edges[0]!.edge];
  const created=await core.solid.fillet(raw,{radius:1});
  await core.solid.fillet(raw,{radius:2},{editFeature:created.id});
  const expected=await volume(body),saved=await scene.save();
  const files=unzipSync(Buffer.from(saved.file.base64,"base64")),document=JSON.parse(Buffer.from(files["document.json"]!).toString());
  assert.equal(document.features[created.id].operation.inputs.edges[0].faces.length,2);
  const rebuilt={...files};delete rebuilt["scene.json"];
  const opened=await core.scene.open(Buffer.from(zipSync(rebuilt)).toString("base64"));
  near(await volume(await opened.scene.bodies.get(ref.id)),expected);

  // Recreate the old save bug using the same public-model archive format.
  delete document.features[created.id].operation.inputs.edges[0].faces;
  document.engineFingerprint="previous-fillet-build";
  files["document.json"]=Buffer.from(JSON.stringify(document));
  const evaluation=JSON.parse(Buffer.from(files["scene.json"]!).toString());
  evaluation.sourceHash=createHash("sha256").update(files["document.json"]!).update(files["sketches.json"]!).digest("hex");
  files["scene.json"]=Buffer.from(JSON.stringify(evaluation));
  const recovered=await core.scene.open(Buffer.from(zipSync(files)).toString("base64"));
  assert.equal(recovered.rebuilt,true);
  near(await volume(await recovered.scene.bodies.get(ref.id)),expected);
  const clean=unzipSync(Buffer.from((await recovered.scene.save()).file.base64,"base64"));
  const repaired=JSON.parse(Buffer.from(clean["document.json"]!).toString());
  assert.equal(repaired.features[created.id].operation.inputs.edges[0].faces.length,2);
  delete clean["scene.json"];
  const repeat=await core.scene.open(Buffer.from(zipSync(clean)).toString("base64"));
  near(await volume(await repeat.scene.bodies.get(ref.id)),expected);

  for(const damage of ["cache","hash","geometry","revision"]){
    const broken={...files};
    if(damage==="cache")delete broken["scene.json"];
    if(damage==="hash")broken["scene.json"]=Buffer.from(JSON.stringify({...evaluation,sourceHash:"wrong"}));
    if(damage==="geometry")delete broken[evaluation.branches.main[2].bodies[0].geometry];
    if(damage==="revision"){
      const wrong=structuredClone(document);wrong.features[created.id].operation.inputs.edges[0].revision="unrelated";
      broken["document.json"]=Buffer.from(JSON.stringify(wrong));
      broken["scene.json"]=Buffer.from(JSON.stringify({...evaluation,sourceHash:createHash("sha256").update(broken["document.json"]!).update(broken["sketches.json"]!).digest("hex")}));
    }
    const {scene: damaged}=await core.scene.open(Buffer.from(zipSync(broken)).toString("base64"));
    const status=await damaged.timeline.status();
    assert.equal(status.cursor,status.head);
    assert.ok(status.branches.find(branch=>branch.id===status.branch)!.diagnostics.some(diagnostic=>
      diagnostic.feature===created.id&&diagnostic.kind==="failed"&&/revision/i.test(diagnostic.message)
    ));
    near(await volume(await damaged.bodies.get(ref.id)),1000);
    await damaged.close();
    near(await volume(body),expected);
  }
  // A fresh engine can reuse the same numeric revisions. That coincidence must
  // never authorize a legacy numbered pick without its saved topology.
  const fresh=process.env.PAMATCAD_TEST_RUNTIME==="wasm"
    ? await (await import("../../support/wasm.js")).startWasmCore(t,"Fresh fillet recovery engine",true)
    : await startCore(t,"Fresh fillet recovery engine");
  const uncached={...files};delete uncached["scene.json"];
  const {scene: unresolved}=await fresh.core.scene.open(Buffer.from(zipSync(uncached)).toString("base64"));
  const status=await unresolved.timeline.status();
  assert.ok(status.branches.find(branch=>branch.id===status.branch)!.diagnostics.some(diagnostic=>
    diagnostic.feature===created.id&&diagnostic.kind==="failed"&&/revision/i.test(diagnostic.message)
  ));
  near(await volume(await unresolved.bodies.get(ref.id)),1000);
  await assert.rejects(core.solid.fillet([{...raw[0]!,revision:"stale"}],{radius:1},{editFeature:created.id}),/revision/);
});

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

test("fillet Apply reuses only a matching preview", async t => {
  const {core, scene} = await startCore(t, "Fillet preview reuse");
  const {feature: extrusion, profile, ref, body} = await block(core, scene, 0, 10);
  const proxy = await scene.getProxyFor(ref);
  const first = proxy.edges[0]!.edge;
  const second = proxy.edges[1]!.edge;
  const evaluations = async () => (await scene.cache.breakdown()).modelingEvaluations;

  await core.solid.fillet([first], {radius:1}, {preview:true});
  const beforeCreate = await evaluations();
  const feature = await core.solid.fillet([first], {radius:1});
  assert.equal(await evaluations(), beforeCreate);
  near(await volume(body), 1000 - 10 * (1 - Math.PI / 4));

  const edit = {editFeature:feature.id};
  await core.solid.fillet([first], {radius:2}, {...edit, preview:true});
  const beforeEdit = await evaluations();
  await core.solid.fillet([first], {radius:2}, edit);
  assert.equal(await evaluations(), beforeEdit);
  near(await volume(body), 1000 - 40 * (1 - Math.PI / 4));

  await core.solid.fillet([first], {radius:2.5}, {...edit, preview:true});
  const beforeRadius = await evaluations();
  await core.solid.fillet([first], {radius:3}, edit);
  assert.equal(await evaluations(), beforeRadius + 1);
  near(await volume(body), 1000 - 90 * (1 - Math.PI / 4));

  await core.solid.fillet([first], {radius:1}, {...edit, preview:true});
  const beforeSelection = await evaluations();
  const changedEdge = await core.solid.fillet([second], {radius:1}, edit);
  assert.equal(await evaluations(), beforeSelection + 1);
  assert.equal(changedEdge.operation.inputs.edges[0]!.edgeId, second.edgeId);

  const savedEdges = changedEdge.operation.inputs.edges;
  await core.solid.fillet(savedEdges, {radius:2}, {...edit, preview:true});
  await core.solid.extrude(profile, {length1:12}, {editFeature:extrusion.id});
  const changedInput = (await scene.features.get(feature.id)).operation;
  assert.equal(changedInput.type, "fillet");
  assert.notEqual(changedInput.inputs.edges[0]!.revision, savedEdges[0]!.revision);
  const beforeUpstream = await evaluations();
  await core.solid.fillet(changedInput.inputs.edges, {radius:2}, edit);
  assert.equal(await evaluations(), beforeUpstream + 1);
});

test("shared preview meshing preserves current picks for Fillet and Boolean cuts", async t => {
  const {core, scene} = await startCore(t, "Shared display meshes");
  const {body, ref} = await block(core, scene, 0, 10);
  const cutter = await rectangle(scene, [2, 2], [4, 4]);
  const original = await scene.getProxyFor(ref);
  const edge = original.edges[0]!.edge;
  const signature = (mesh: BodyProxy) => {
    let area = 0;
    for (let i = 0; i < mesh.triangles.length; i += 3) {
      const [a, b, c] = mesh.triangles.slice(i, i + 3).map(index => index * 3);
      const [ux, uy, uz] = [0, 1, 2].map(j => mesh.positions[b! + j]! - mesh.positions[a! + j]!);
      const [vx, vy, vz] = [0, 1, 2].map(j => mesh.positions[c! + j]! - mesh.positions[a! + j]!);
      area += Math.hypot(uy! * vz! - uz! * vy!, uz! * vx! - ux! * vz!, ux! * vy! - uy! * vx!) / 2;
    }
    return {
      area,
      bounds: [0, 1, 2].map(axis => {
        const values = mesh.positions.filter((_, i) => i % 3 === axis);
        return [Math.min(...values), Math.max(...values)];
      }),
    };
  };
  for (const preview of [
    () => core.solid.fillet([edge], {radius:1}, {preview:true}),
    () => core.solid.extrude(cutter.profile, {length1:4, mode:"cut"}, {preview:true}),
  ]) {
    await scene.cache.configure(64 * 1024 * 1024);
    const evaluated = await preview();
    const query = {preview:true, revision:evaluated.revision};
    await scene.getProxyFor(ref, query);
    const warm = await scene.getProxyFor(ref, query);
    await scene.cache.configure(0);
    const cold = await scene.getProxyFor(ref, query);
    assert.deepEqual(warm.faces.map(face => [face.face, face.edgeIds]), cold.faces.map(face => [face.face, face.edgeIds]));
    assert.deepEqual(warm.edges.map(edge => edge.edge), cold.edges.map(edge => edge.edge));
    const warmGeometry = signature(warm);
    const coldGeometry = signature(cold);
    assert.deepEqual(warmGeometry.bounds, coldGeometry.bounds);
    near(warmGeometry.area, coldGeometry.area, 1e-3);
    const committed = await scene.getProxyFor(ref);
    assert.equal(committed.revision, original.revision);
    assert.deepEqual(committed.edges.map(edge => edge.edge), original.edges.map(edge => edge.edge));
    near(await volume(body), 1000);
    await scene.discardPreview();
  }
});

test("fillet merges matching sketch rounds and preserves both face origins",async t=>{
  const {core,scene}=await startCore(t,"Fillet face unification");
  const {body,ref}=await block(core,scene,0,10);
  const sketch=await scene.sketches.create(scene.construction.builtin.planes.xy);
  const rectangle=await sketch.primitives.add("rectangle",{from:[0,0],to:[10,10]});
  await sketch.modifyCurves(rectangle.lines,{type:"fillet",radius:2});
  await sketch.complete();
  await core.solid.extrude(await sketch.regions.only(),{length1:-5,mode:"join"});
  const initial=await volume(body),proxy=await scene.getProxyFor(ref);
  const lower=(await Promise.all((await body.faces.all()).map(async face=>({face,p:await body.faces.properties(face)}))))
    .filter(({p})=>p.surface==="cylinder").map(({face})=>face);
  assert.equal(lower.length,4);
  const edges=proxy.edges.filter(e=>e.pointCount===2&&
    Math.abs(proxy.edgePoints[e.firstPoint*3+2]!-proxy.edgePoints[(e.firstPoint+1)*3+2]!)>9.99).map(e=>e.edge);
  assert.equal(edges.length,4);
  const preview=await core.solid.fillet(edges,{radius:2},{preview:true});
  assert.equal((await scene.getProxyFor(ref,{preview:true,revision:preview.revision})).faces.length,10);
  near(await volume(body),initial);await scene.discardPreview();
  const feature=await core.solid.fillet(edges,{radius:2});
  const expected=15*(100-4*(4-Math.PI));near(await volume(body),expected);
  const merged=await scene.getProxyFor(ref);assert.equal(merged.faces.length,10);
  assert.ok(!merged.edges.some(e=>Array.from({length:e.pointCount},(_,i)=>merged.edgePoints[(e.firstPoint+i)*3+2]!)
    .every(z=>Math.abs(z)<1e-6)),"The join plane has no remaining edge");
  const aliases=[];
  for(const face of lower){
    assert.ok("faceKey" in face);
    const p=await body.faces.properties(face);assert.equal(p.surface,"cylinder");near(p.areaMm2,15*Math.PI);near(p.centroid[2],2.5);
    const mergedFace=merged.faces.find(f=>f.faceKeys.includes(face.faceKey))!;
    assert.ok(mergedFace.faceKeys.length>=2,"Original and generated face names share the merged face");
    aliases.push(...mergedFace.faceKeys.map(faceKey=>({sceneId:scene.id,bodyId:ref.id,faceKey})));
  }
  for(const radius of [1.5,1.999]){
    await core.solid.fillet(feature.operation.inputs.edges,{radius},{editFeature:feature.id});
    const separate=await Promise.all((await body.faces.all()).map(f=>body.faces.properties(f)));
    assert.equal(separate.filter(p=>p.surface==="cylinder").length,8);
    near(await volume(body),5*(100-4*(4-Math.PI))+10*(100-radius**2*(4-Math.PI)));
    for(const face of lower)near((await body.faces.properties(face)).areaMm2,5*Math.PI);
    for(const face of aliases)assert.equal((await body.faces.properties(face)).surface,"cylinder");
  }
  await core.solid.fillet(feature.operation.inputs.edges,{radius:2},{editFeature:feature.id});
  const faces=await body.faces.all();
  for(let i=0;i<2;i++){
    assert.ok((await scene.timeline.replay({branch:"main",after:null})).success);
    near(await volume(body),expected);assert.deepEqual(await body.faces.all(),faces);
    for(const face of aliases)near((await body.faces.properties(face)).areaMm2,15*Math.PI);
  }
  const saved=await scene.save();
  for(const cached of [true,false]){
    const files=unzipSync(Buffer.from(saved.file.base64,"base64"));if(!cached)delete files["scene.json"];
    const opened=await core.scene.open(Buffer.from(zipSync(files)).toString("base64"));
    assert.equal(opened.rebuilt,!cached);
    const restored=await opened.scene.bodies.get(ref.id);near(await volume(restored),expected);
    assert.deepEqual((await restored.faces.all()).map(f=>"faceKey" in f?f.faceKey:null),faces.map(f=>"faceKey" in f?f.faceKey:null));
    for(const face of aliases)near((await restored.faces.properties({...face,sceneId:opened.scene.id})).areaMm2,15*Math.PI);
  }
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
  const bad={...selected,revision:"stale",faces:selected.faces!.map(face=>"faceKey" in face?{...face,faceKey:"missing"}:face)};
  await assert.rejects(core.solid.fillet([bad],{radius:1},{editFeature:f.id}));
  near(await volume(base.body),before+10*(1-Math.PI/4));
});

test("saved fillet public commands replay through the native CLI server",{skip:process.env.PAMATCAD_TEST_RUNTIME==="wasm"},async t=>{
  const commands:{method:Method;params:Parameters<Method>}[]=[],responses:unknown[]=[];
  const first=await startCore(t,"fillet command replay"),transport=await WebSocketTransport.connect(first.url);t.after(()=>transport.close());
  const core=new Core({async request(method,params){commands.push(JSON.parse(JSON.stringify({method,params})));const result=await transport.request(method,params);responses.push(result);return result;},close(){transport.close();}});
  const scene=await core.scene.create("replay"),{ref,body}=await block(core,scene,0,10);
  const p=await scene.getProxyFor(ref);let f=await core.solid.fillet([p.edges[0]!.edge],{radius:2});
  for(const parameters of [
    {radius:1,radiusType:"perEdge" as const,edgeRadii:[1.5],connection:{type:"smooth" as const,transitionSize:2}},
    {radius:1,radiusType:"startEnd" as const,endRadius:2},
    {radius:1,radiusType:"variable" as const,controlPoints:[{position:0,radius:1},{position:.5,radius:2},{position:1,radius:1}]},
  ])f=await core.solid.fillet(f.operation.inputs.edges,parameters,{editFeature:f.id});
  await body.properties();await body.faces.all();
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


test("fillet removes a sub-tolerance strip at a joined rounded sweep",async t=>{
  const {core,scene}=await startCore(t,"sweep-fillet-seam");
  const baseSketch=await scene.sketches.create(scene.construction.builtin.planes.xy);
  const corners: [number,number][]=[[-104.99999999651583,-83.99999999687223],[105.00000000348416,-83.99999999687223],[104.99999999651583,83.99999999687223],[-104.99999999653134,84.00000000312923]];
  for(let i=0;i<4;i++)await baseSketch.primitives.add("line",{from:corners[i]!,to:corners[(i+1)%4]!});
  await baseSketch.complete();const base={profile:await baseSketch.regions.only()};
  const plate=await core.solid.extrude(base.profile,{length1:2.4});
  const ref=plate.newSolids[0]!,body=await scene.bodies.get(ref.id);
  const path=await scene.sketches.create(await plate.faces.endCap1({profile:base.profile}).only());
  const outline=await path.primitives.add("rectangle",{from:[-104.9999999965162,-83.99999999687223],to:[-62.9999999965162,-41.99999999687223]});
  await path.modifyCurves(outline.lines,{type:"fillet",radius:4});
  const state=await path.state(),curves=state.entities.filter(e=>!e.construction && ["line","arc"].includes(e.geometry.type)).map(e=>({type:"sketch" as const,curve:e.reference}));
  const right=state.entities.find(e=>e.geometry.type==="line"&&!e.construction&&[e.geometry.from,e.geometry.to].every(id=>{
    const p=state.entities.find(p=>p.reference.id===id)!.geometry;return p.type==="point"&&Math.abs(p.position[0]+63)<1e-6;
  }))!;
  await path.complete();
  const plane=await scene.construction.create({type:"pathPlane",path:{curves:[{type:"sketch",curve:right.reference}]},percentage:50});
  assert.ok("id" in plane);
  const profile=await scene.sketches.create({sceneId:scene.id,id:plane.id});
  const points: [number,number][]=[[0,0],[0,-4.65],[-2.15,-2.5],[-2.15,-.7],[-2.85,0]];
  for(let i=0;i<points.length;i++)await profile.primitives.add("line",{from:points[i]!,to:points[(i+1)%points.length]!});
  await profile.complete();
  const swept=await core.solid.sweep(await profile.regions.only(),{curves},{mode:"auto"});
  assert.equal(swept.operation.type,"sweep");
  if(swept.operation.type==="sweep")assert.equal(swept.operation.resolvedMode,"join");
  const proxy=await scene.getProxyFor(ref);
  const edge=proxy.edges.find(e=>Array.from({length:e.pointCount},(_,i)=>Array.from(proxy.edgePoints.slice((e.firstPoint+i)*3,(e.firstPoint+i+1)*3))).every(p=>Math.abs(p[0]!+105)<1e-6&&Math.abs(p[1]!+84)<1e-6))!;
  assert.ok(edge);await core.solid.fillet([edge.edge],{radius:4});
  const expected=await volume(body);
  for(let i=0;i<2;i++){
    const properties=await Promise.all((await body.faces.all()).map(f=>body.faces.properties(f)));
    assert.ok(properties.every(p=>p.areaMm2>1e-8),"No collapsed strip face remains");
    const corner=properties.filter(p=>p.surface==="cylinder"&&p.centroid[0]<-100&&p.centroid[1]<-80&&p.areaMm2>10);
    assert.equal(corner.length,1,JSON.stringify(corner));near(corner[0]!.areaMm2,2*Math.PI*7.05,1e-6);
    assert.equal((await scene.timeline.replay({branch:"main",after:null})).success,true);near(await volume(body),expected,1e-6);
  }
  const files=unzipSync(Buffer.from((await scene.save()).file.base64,"base64"));delete files["scene.json"];
  const copy=(await core.scene.open(Buffer.from(zipSync(files)).toString("base64"))).scene;
  near(await volume(await copy.bodies.get(ref.id)),expected,1e-6);await copy.close();
});
