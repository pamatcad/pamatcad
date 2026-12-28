import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Core, WebSocketTransport, type Method, type Parameters, type RevolveAxis } from "@pamatcad/sdk";
import { startCore } from "../../../support/core.js";
import { rectangle, circle, near, volume } from "../../../support/extrude.js";
const y:RevolveAxis={type:"global",axis:"y"};

test("edited revolve formulas retain dependencies and invalidate cached geometry",async t=>{
  for(const signed of [false,true]){
    const {core,scene}=await startCore(t,"edited revolve bindings");
    const turn=await scene.parameters.add({name:"turn",unit:"deg",formula:"30"});
    const {profile}=await rectangle(scene,[2,0],[5,10]);
    const extent={type:"partial" as const,sides:"twoSides" as const,angle1:"turn",angle2:"turn * 2"};
    const feature: import("@pamatcad/sdk").RevolveFeature=await core.solid.revolve(profile,y,{extent});
    await core.solid.revolve(profile,y,{extent:{...extent,angle1:signed?"-(turn)":"turn",angle2:signed?"-(turn * 2)":"turn * 2"}},{editFeature:feature.id});
    const body=await scene.bodies.get(feature.newSolids[0]!.id);
    near(await volume(body),52.5*Math.PI);
    const edges=(await scene.dependencies()).edges.filter(e=>e.source===turn.id&&e.target===feature.id);
    assert.deepEqual(edges.map(e=>e.inputPath).sort(),["parameters.extent.angle1","parameters.extent.angle2"]);
    await scene.parameters.update(turn.id,{formula:"20"});
    near(await volume(body),35*Math.PI);
    await scene.timeline.recompute({scope:"active"});near(await volume(body),35*Math.PI);
    for(let i=0;i<2;i++){
      await scene.timeline.replay({branch:(await scene.timeline.status()).branch,after:null});
      near(await volume(body),35*Math.PI);
    }
  }
});

test("revolve Auto modes, explicit targets and Boolean effects preserve body identities",async t=>{
  const {core,scene}=await startCore(t,"revolve modes");const {profile}=await rectangle(scene,[0,0],[5,10]);
  const base=await core.solid.revolve(profile,y,{mode:"auto"});assert.equal(base.operation.resolvedMode,"newBody");
  const body=await scene.bodies.get(base.newSolids[0]!.id);
  const above=await rectangle(scene,[0,10],[5,12]);
  const joined=await core.solid.revolve(above.profile,y,{mode:"auto"});assert.equal(joined.operation.resolvedMode,"join");assert.deepEqual(joined.affectedSolids,base.newSolids);near(await volume(body),300*Math.PI);
  const bore=await rectangle(scene,[0,0],[2,12]);
  const cut=await core.solid.revolve(bore.profile,y,{mode:"auto",targets:[body]});assert.equal(cut.operation.resolvedMode,"cut");near(await volume(body),252*Math.PI);
  const intersect=await rectangle(scene,[0,0],[3,12]);
  await core.solid.revolve(intersect.profile,y,{mode:"intersect",targets:[body]});near(await volume(body),60*Math.PI);
  const entries=await scene.timeline.list();await assert.rejects(core.solid.revolve(bore.profile,y,{mode:"cut",targets:[body]}),/removes no material/);assert.deepEqual(await scene.timeline.list(),entries);
  const erase=await rectangle(scene,[0,-1],[6,13]);const removed=await core.solid.revolve(erase.profile,y,{mode:"cut",targets:[body]});assert.deepEqual(removed.removedSolids,base.newSolids);assert.equal((await scene.bodies.all()).length,0);
});

test("revolve edit, formula rename/removal and downstream support recompute atomically",async t=>{
  const {core,scene}=await startCore(t,"revolve timeline");
  const angle=await scene.parameters.add({name:"sweep",unit:"deg",formula:"90"});
  const {profile}=await rectangle(scene,[0,0],[5,10]);const extent={type:"partial" as const,angle1:"sweep"};
  const f=await core.solid.revolve(profile,y,{extent});const body=await scene.bodies.get(f.newSolids[0]!.id);
  const cap=await f.faces.endCap1({profile}).only();const child=await scene.sketches.create(cap);
  await child.primitives.add("circle",{center:[0,0],diameter:1});await child.complete();
  const dependent=await core.solid.extrude(await child.regions.only(),{length1:2});
  const other=await rectangle(scene,[30,0],[40,10]);const independent=await core.solid.extrude(other.profile,{length1:1});
  const initialFrame=(await child.state()).frame;
  assert.ok((await scene.dependencies()).edges.some(e=>e.source===angle.id&&e.target===f.id));
  await scene.parameters.update(angle.id,{formula:"120"});near(await volume(body),250*Math.PI/3);
  assert.notDeepEqual((await child.state()).frame,initialFrame);
  const logs=await scene.log.read();assert.ok(logs.entries.some(e=>e.message.includes("Reused "+independent.id)));
  const before=await scene.timeline.list();const old=await scene.features.get(f.id);
  await assert.rejects(core.solid.revolve(profile,y,{extent:{type:"partial",angle1:999}},{editFeature:f.id}));assert.deepEqual(await scene.features.get(f.id),old);
  const preview=await core.solid.revolve(profile,y,{extent:{type:"partial",angle1:60}},{editFeature:f.id,preview:true});near(preview.newSolidProperties[0]!.volume.value,250*Math.PI/6);near(await volume(body),250*Math.PI/3);
  const edit=await core.solid.revolve(profile,y,{extent:{type:"partial",angle1:"sweep / 2"}},{editFeature:f.id});assert.equal(edit.id,f.id);assert.deepEqual(edit.newSolids,f.newSolids);assert.deepEqual(await scene.timeline.list(),before);
  near(await volume(body),250*Math.PI/6);near(await volume(await scene.bodies.get(dependent.newSolids[0]!.id)),Math.PI/2);
  await scene.parameters.update(angle.id,{name:"turn"});const renamed=await scene.features.get(f.id);assert.ok(JSON.stringify(renamed).includes("turn / 2"));
  await scene.parameters.remove(angle.id,{replaceUsed:true});near(await volume(body),250*Math.PI/6);
  const state=await scene.timeline.status();await scene.timeline.replay({branch:state.branch,after:null});near(await volume(body),250*Math.PI/6);
});

test("straight body-edge axis follows supporting faces after an upstream edit",async t=>{
  const {core,scene}=await startCore(t,"edge axis");
  const block=await rectangle(scene,[0,0],[10,10]);const base=await core.solid.extrude(block.profile,{length1:10});
  const proxy=await scene.getProxyFor(base.newSolids[0]!);
  const edge=proxy.edges.find(e=>{
    const pts=Array.from(proxy.edgePoints.slice(e.firstPoint*3,(e.firstPoint+e.pointCount)*3));
    return pts.every((n,i)=>i%3===1||Math.abs(n)<1e-6);
  })!;assert.ok(edge);
  const profile=await rectangle(scene,[2,0],[5,10]);
  const f=await core.solid.revolve(profile.profile,{type:"edge",edge:edge.edge});
  const body=await scene.bodies.get(f.newSolids[0]!.id);near(await volume(body),210*Math.PI);
  assert.ok(f.operation.inputs.axis.type==="edge" && f.operation.inputs.axis.faces?.length===2);
  await core.solid.extrude(block.profile,{length1:20},{editFeature:base.id});near(await volume(body),210*Math.PI);
  const graph=await scene.dependencies();assert.ok(graph.edges.some(e=>e.source===base.id&&e.target===f.id&&e.role==="axis"));
  const before=await scene.timeline.list();await assert.rejects(core.solid.revolve(profile.profile,{type:"edge",edge:edge.edge}),/revision is unavailable/);assert.deepEqual(await scene.timeline.list(),before);
});

test("revolve axis sketch changes rebuild dependents and branches mark stale",async t=>{
  const {core,scene}=await startCore(t,"axis branches");
  const axis=await scene.sketches.create(scene.construction.builtin.planes.xy);const line=await axis.primitives.add("line",{from:[0,0],to:[0,10]});await axis.complete();
  const profile=await rectangle(scene,[2,0],[5,10]);const f=await core.solid.revolve(profile.profile,{type:"sketchLine",line:line.curves[0]!});
  const state=await scene.timeline.status();
  const branch=await scene.timeline.branches.create({after:f.id,name:"alternative"});
  await scene.timeline.branches.activate(state.branch);
  await axis.edit();await axis.drag(line.points[0]!,[1,0]);await axis.complete();
  const branches=(await scene.timeline.status()).branches;assert.ok(branches.some(b=>b.id===branch.id&&b.state!=="upToDate"));
  const report=await scene.timeline.recompute({scope:"all"});assert.ok(report.every(r=>r.success));
});

test("revolve retains hole boundaries and exact geometry on all sketch planes",async t=>{
  for(const plane of ["xy","xz","yz"] as const){
    const {core,scene}=await startCore(t,"plane "+plane);const s=await scene.sketches.create(scene.construction.builtin.planes[plane]);
    await s.primitives.add("circle",{center:[5,0],diameter:4});await s.primitives.add("circle",{center:[5,0],diameter:2});await s.complete();
    const regions=await s.regions.all();const proxy=await scene.sketches.getProxy(s.id);const ring=proxy.regions!.find(r=>r.holes.length===1)!.region;
    const axis:RevolveAxis={type:"global",axis:plane==="xy"?"y":"z"};
    const f=await core.solid.revolve(ring,axis);near(await volume(await scene.bodies.get(f.newSolids[0]!.id)),30*Math.PI**2);assert.equal(regions.length,2);
  }
});


test("saved public revolve commands replay with stable references and geometry", {skip:process.env.PAMATCAD_TEST_RUNTIME==="wasm"}, async t=>{
  const commands:{jsonrpc:"2.0";id:number;method:Method;params:Parameters<Method>}[]=[];
  const responses:unknown[]=[];
  const {url}=await startCore(t,"revolve-replay"), transport=await WebSocketTransport.connect(url);t.after(()=>transport.close());
  const core=new Core({async request(method,params){commands.push(JSON.parse(JSON.stringify({jsonrpc:"2.0",id:commands.length+1,method,params})));const result=await transport.request(method,params);responses.push(result);return result;},close(){transport.close();}});
  const scene=await core.scene.create("replay"), p=await scene.parameters.add({name:"sweep",unit:"deg",formula:"90"});
  const {profile}=await rectangle(scene,[2,0],[5,10]);const f=await core.solid.revolve(profile,{type:"construction",axis:scene.construction.builtin.axes.y},{extent:{type:"partial",angle1:"sweep"}});
  const cap=await f.faces.endCap1({profile}).only();
  const sketch=await scene.sketches.create(cap);await sketch.primitives.add("circle",{center:[0,0],diameter:1});await sketch.complete();
  await core.solid.extrude(await sketch.regions.only(),{length1:2});
  const branch=await scene.timeline.branches.create({after:f.id,name:"Alternate"});await scene.timeline.branches.activate("main");
  await scene.parameters.update(p.id,{name:"rotation",formula:"120"});await scene.timeline.recompute({scope:"selected",branches:[branch.id]});
  await scene.features.get(f.id);await scene.dependencies();await(await scene.bodies.get(f.newSolids[0]!.id)).properties();
  const faceSource=await core.solid.extrude(profile,{length1:2});
  const face=await faceSource.faces.startCap({profile}).only();
  await core.solid.revolve(face,y,{extent:{type:"partial",angle1:45}});
  const dir=await mkdtemp(join(tmpdir(),"pamatcad-revolve-replay-"));t.after(()=>rm(dir,{recursive:true,force:true}));
  const file=join(dir,"revolve.jsonl");await writeFile(file,commands.map(c=>JSON.stringify(c)).join("\n"));
  const replay=await startCore(t,"revolve-replay"), target=await WebSocketTransport.connect(replay.url);t.after(()=>target.close());
  const actual=[];for(const line of (await readFile(file,"utf8")).split("\n")){const c=JSON.parse(line) as typeof commands[number];actual.push(await target.request(c.method,c.params));}
  assert.deepEqual(actual,responses);
});


test("construction-axis references survive timeline seek, feature edits and branch replay", async t => {
  const {core,scene}=await startCore(t,"construction axis history");
  const {profile}=await rectangle(scene,[2,0],[5,10]);
  const axis:RevolveAxis={type:"construction",axis:scene.construction.builtin.axes.y};
  const feature=await core.solid.revolve(profile,axis,{extent:{type:"partial",angle1:90}});
  const body=await scene.bodies.get(feature.newSolids[0]!.id),state=await scene.timeline.status();
  const graph=await scene.dependencies();
  await scene.timeline.seek(0);assert.deepEqual(await scene.bodies.all(),[]);
  assert.ok((await scene.dependencies()).nodes.some(node=>node.id===axis.axis.id));
  await scene.timeline.seek(2);assert.deepEqual(await scene.dependencies(),graph);near(await volume(body),52.5*Math.PI);
  const branch=await scene.timeline.branches.create({after:feature.id,name:"Axis alternative"});
  await scene.timeline.branches.activate(state.branch);
  await core.solid.revolve(profile,axis,{extent:{type:"partial",angle1:180}},{editFeature:feature.id});
  near(await volume(body),105*Math.PI);
  assert.ok((await scene.timeline.recompute({scope:"all"})).every(report=>report.success));
  for (const id of [branch.id,state.branch]) {
    await scene.timeline.branches.activate(id);await scene.timeline.replay({branch:id,after:null});
    near(await volume(body),105*Math.PI);
    const saved=await scene.features.get(feature.id);assert.equal(saved.operation.type,"revolve");
    if(saved.operation.type==="revolve") assert.deepEqual(saved.operation.inputs.axis,axis);
  }
});

test("Solid Revolve uses coplanar trimmed faces and retains holes through edit and reload",async t=>{
  const {core,scene}=await startCore(t,"Revolve planar faces");
  const ring=await scene.sketches.create(scene.construction.builtin.planes.xy);
  for(const diameter of [4,2])await ring.primitives.add("circle",{center:[5,0],diameter});
  await ring.complete();
  const profile=(await scene.sketches.getProxy(ring.id)).regions!.find(r=>r.holes.length===1)!.region;
  const base=await core.solid.extrude(profile,{length1:2});
  const face=await base.faces.startCap({profile}).only();
  const other=await base.faces.endCap1({profile}).only();
  const rect=await rectangle(scene,[9,0],[10,1]);
  const second=await core.solid.extrude(rect.profile,{length1:2});
  const flat=await second.faces.startCap({profile:rect.profile}).only();
  const preview=await core.solid.revolve([face,flat],y,{}, {preview:true});
  assert.equal(preview.newSolids.length,2);
  near(preview.newSolidProperties[0]!.volume.value,30*Math.PI**2);
  near(preview.newSolidProperties[1]!.volume.value,19*Math.PI);
  await assert.rejects(core.solid.revolve([face,face],y),/coplanar/);
  await assert.rejects(core.solid.revolve([face,other],y),/coplanar/);
  const feature=await core.solid.revolve(face,y,{extent:{type:"partial",angle1:90}});
  const body=await scene.bodies.get(feature.newSolids[0]!.id);
  near((await body.faces.properties(await feature.faces.endCap1({profile:face}).only())).areaMm2,3*Math.PI);
  await core.solid.revolve([face],y,{extent:{type:"partial",angle1:180}},{editFeature:feature.id});
  near(await volume(body),15*Math.PI**2);
  assert.ok((await scene.dependencies()).edges.some(e=>e.source===base.id && e.target===feature.id));
  const {scene:copy}=await core.scene.open((await scene.save()).file.base64);
  try {
    assert.ok((await copy.timeline.replay({branch:"main",after:null})).success);
    near(await volume(await copy.bodies.get(body.id)),15*Math.PI**2);
  } finally {await copy.close();}
});
