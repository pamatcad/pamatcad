import assert from "node:assert/strict";
import {test} from "node:test";
import {startCore} from "../../support/core.js";
import {near, volume} from "../../support/extrude.js";
import {unzipSync, zipSync} from "fflate";

test("finishing a subdivided circle stays at the cursor and preserves its tapered extrusion", async t => {
  const {core,scene}=await startCore(t,"cursor-split-circle");
  const sketch=await scene.sketches.create(scene.construction.builtin.planes.xy);
  const circle=await sketch.primitives.add("circle",{center:[0,0],diameter:20});
  await sketch.complete();
  const profile=await sketch.regions.only();
  const feature=await core.solid.extrude(profile,{type:"twoSides",length1:15,length2:8,taperAngle1:5,taperAngle2:10});
  const body=await scene.bodies.get(feature.newSolids[0]!.id);
  const mass=await volume(body),faces=await body.faces.all();
  const cap=await feature.faces.endCap1({profile}).only();
  const entries=await scene.timeline.list();
  await scene.timeline.seek(1);
  for(const [from,to] of [[[-15,0],[15,0]],[[0,-15],[0,15]]] as const){
    await sketch.edit();
    await sketch.primitives.add("line",{from:[...from],to:[...to]});
    const evaluations=(await scene.cache.breakdown()).modelingEvaluations;
    await sketch.complete();
    assert.equal((await sketch.state()).sketch.completed,true);
    assert.equal((await scene.timeline.status()).cursor,1);
    assert.deepEqual(await scene.timeline.list(),entries);
    assert.deepEqual(await scene.bodies.all(),[]);
    assert.equal((await scene.cache.breakdown()).modelingEvaluations,evaluations);
    for(const action of [()=>scene.timeline.recompute({scope:"active"}),()=>scene.timeline.replay({branch:"main",after:null})]) {
      await action();
      assert.equal((await scene.timeline.status()).cursor,1);
      assert.equal((await scene.cache.breakdown()).modelingEvaluations,evaluations);
    }
    const opened=await core.scene.open((await scene.save()).file.base64);
    assert.equal((await opened.scene.timeline.status()).cursor,1);
    assert.deepEqual(await opened.scene.bodies.all(),[]);
    await opened.scene.timeline.seek(2);
    const restored=await opened.scene.bodies.get(body.id);
    near(await volume(restored),mass);
    near((await restored.faces.properties({...cap,sceneId:opened.scene.id})).centroid[2],15);
    await opened.scene.close();
    const files=unzipSync(Buffer.from((await scene.save()).file.base64,"base64"));
    delete files["scene.json"];
    const rebuilt=await core.scene.open(Buffer.from(zipSync(files)).toString("base64"));
    assert.equal(rebuilt.rebuilt,true);
    assert.equal((await rebuilt.scene.timeline.status()).cursor,1);
    assert.deepEqual(await rebuilt.scene.bodies.all(),[]);
    await rebuilt.scene.timeline.seek(2);
    near(await volume(await rebuilt.scene.bodies.get(body.id)),mass);
    await rebuilt.scene.close();
    await scene.timeline.seek(2);
    near(await volume(body),mass);
    assert.deepEqual(await body.faces.all(),faces);
    assert.deepEqual(await feature.faces.endCap1({profile}).only(),cap);
    await scene.timeline.seek(1);
  }
  assert.equal((await sketch.regions.all()).length,4);
  await sketch.edit();await sketch.remove(circle.curves.map(c=>c.id));await sketch.complete();
  await assert.rejects(scene.timeline.seek(2),/region/);
  assert.equal((await scene.timeline.status()).cursor,1);
  assert.equal((await sketch.state()).sketch.completed,true);
  assert.deepEqual(await scene.bodies.all(),[]);
});

test("parameters and branch recalculation stop at each cursor and retained selections follow dimensions",async t=>{
  const {core,scene}=await startCore(t,"cursor-parameters");
  const size=await scene.parameters.add({name:"size",unit:"mm",formula:"20"});
  const depth=await scene.parameters.add({name:"depth",unit:"mm",formula:"5"});
  const s=await scene.sketches.create(scene.construction.builtin.planes.xy);
  const circle=await s.primitives.add("circle",{center:[0,0],diameter:20});
  await s.dimensions.add("diameter",{curve:circle.curves[0],value:"size",mode:"driving"});
  await s.complete();
  const profile=await s.regions.only(),feature=await core.solid.extrude(profile,{length1:"depth"});
  const head=(await scene.timeline.status()).head;
  const branch=await scene.timeline.branches.create({after:feature.id,name:"Alternative"});
  await scene.timeline.seek(1);await scene.timeline.branches.activate("main");
  await scene.timeline.seek(1);
  await s.edit();await s.primitives.add("line",{from:[-50,0],to:[50,0]});await s.complete();
  const count=(await scene.cache.breakdown()).modelingEvaluations;
  await scene.parameters.update(depth.id,{formula:"8"});
  await scene.parameters.update(size.id,{formula:"30"});
  const reports=await scene.timeline.recompute({scope:"all"});
  assert.ok(reports.every(r=>r.success));
  assert.equal((await scene.cache.breakdown()).modelingEvaluations,count);
  await scene.timeline.branches.activate(branch.id);
  assert.equal((await scene.timeline.status()).cursor,1);
  assert.deepEqual(await scene.bodies.all(),[]);
  await scene.timeline.branches.activate("main");
  await scene.timeline.seek(head);
  near(await volume(await scene.bodies.get(feature.newSolids[0]!.id)),Math.PI*225*8);
  const after=(await scene.cache.breakdown()).modelingEvaluations;
  await scene.timeline.seek(1);await scene.timeline.seek(head);
  assert.equal((await scene.cache.breakdown()).modelingEvaluations,after);
});

test("retained region selections preserve holes and selected halves after subdivision",async t=>{
  const {core,scene}=await startCore(t,"cursor-split-subregions");
  for(const kind of ["annulus","half"]){
    const s=await scene.sketches.create(scene.construction.builtin.planes.xy);
    await s.primitives.add("circle",{center:[0,0],diameter:20});
    if(kind==="annulus")await s.primitives.add("circle",{center:[0,0],diameter:10});
    else await s.primitives.add("line",{from:[-15,0],to:[15,0]});
    await s.complete();
    const regions=(await s.getProxy()).regions!;
    const profile=(kind==="annulus"?regions.find(r=>r.holes.length===1):regions[0])!.region;
    const feature=await core.solid.extrude(profile,{length1:5});
    const body=await scene.bodies.get(feature.newSolids[0]!.id),mass=await volume(body);
    const head=(await scene.timeline.status()).head;
    await s.edit();await s.primitives.add("line",{from:[0,-15],to:[0,15]});await s.complete();
    assert.equal((await scene.timeline.status()).cursor,head-1);
    await scene.timeline.seek(head);near(await volume(body),mass);
  }
});

test("advancing after a sketch edit reuses independent future solids",async t=>{
  const {core,scene}=await startCore(t,"cursor-independent-cache");
  const s=await scene.sketches.create(scene.construction.builtin.planes.xy);
  const circle=await s.primitives.add("circle",{center:[0,0],diameter:20});
  const diameter=await s.dimensions.add("diameter",{curve:circle.curves[0],value:20,mode:"driving"});
  await s.complete();await core.solid.extrude(await s.regions.only(),{length1:5});
  const other=await scene.sketches.create(scene.construction.builtin.planes.xy);
  await other.primitives.add("rectangle",{from:[30,0],to:[40,10]});await other.complete();
  const independent=await core.solid.extrude(await other.regions.only(),{length1:5});
  const revisions=await scene.bodies.revisions(),count=(await scene.cache.breakdown()).modelingEvaluations;
  await s.edit();await s.dimensions.update(diameter.id,{value:24});await s.complete();
  assert.equal((await scene.cache.breakdown()).modelingEvaluations,count);
  await scene.timeline.seek(4);
  assert.equal((await scene.cache.breakdown()).modelingEvaluations,count+1);
  const after=await scene.bodies.revisions();
  assert.deepEqual(after.find(r=>r.body.id===independent.newSolids[0]!.id),revisions.find(r=>r.body.id===independent.newSolids[0]!.id));
});
