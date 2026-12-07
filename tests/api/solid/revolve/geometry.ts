import assert from "node:assert/strict";
import { test } from "node:test";
import { startCore } from "../../../support/core.js";
import { rectangle, circle, near, volume } from "../../../support/extrude.js";
import type { RevolveExtent, RevolveAxis, RevolveFeature, RevolvePreview } from "@pamatcad/sdk";
const y: RevolveAxis = {type:"global",axis:"y"};

test("revolve merges a split cylindrical wall and retains the source-edge references", async t => {
  const { core, scene } = await startCore(t, "revolve-split-wall");
  const sketch = await scene.sketches.create(scene.construction.builtin.planes.xy);
  const vertices = [[0, 0], [5, 0], [5, 4], [5, 10], [0, 10]] as const;
  const edges = [];
  for (let i = 0; i < vertices.length; i++) {
    const line = await sketch.primitives.add("line", { from: [...vertices[i]!], to: [...vertices[(i + 1) % vertices.length]!] });
    edges.push(line.curves[0]!);
  }
  await sketch.complete();
  const profile = await sketch.regions.only();
  const f = await core.solid.revolve(profile, { type: "construction", axis: scene.construction.builtin.axes.y });
  const body = await scene.bodies.get(f.newSolids[0]!.id);
  assert.equal((await body.faces.all()).length, 3);
  const wall = await f.faces.sideFaces1({ profile, edge: edges[1]! }).only();
  assert.deepEqual(await f.faces.sideFaces1({ profile, edge: edges[2]! }).only(), wall);
  const { branch } = await scene.timeline.status();
  assert.equal((await scene.timeline.replay({ branch, after: null })).success, true);
  near(await volume(body), 250 * Math.PI);
  assert.equal((await body.faces.properties(wall)).surface, "cylinder");
});

for (const [name,from,to,expected] of [
  ["cylinder",[0,0],[5,10],250*Math.PI], ["hollow cylinder",[2,0],[5,10],210*Math.PI],
] as const) test(`revolve ${name}: exact volume, preview, cap absence and repeatable replay`, async t=>{
  const {core,scene}=await startCore(t,name);const {profile}=await rectangle(scene,[...from],[...to]);
  const before=await scene.timeline.list();
  const preview=await core.solid.revolve(profile,y,{}, {preview:true});
  near(preview.newSolidProperties[0]!.volume.value,expected);
  assert.deepEqual(await scene.timeline.list(),before);assert.equal((await scene.bodies.all()).length,0);
  const feature=await core.solid.revolve(profile,y);
  const body=await scene.bodies.get(feature.newSolids[0]!.id);near(await volume(body),expected);
  assert.deepEqual(await feature.faces.endCap1({profile}).all(),[]);
  assert.deepEqual(await feature.faces.startCap({profile})!.all(),[]);
  assert.ok((await feature.faces.sideFaces1({profile}).all()).length>=3);
  const state=await scene.timeline.status();await scene.timeline.replay({branch:state.branch,after:null});near(await volume(body),expected);
  assert.equal((await scene.timeline.list()).at(-1)!.type,"revolve");
});

test("revolve circle produces an analytic torus",async t=>{
  const {core,scene}=await startCore(t,"torus");const {profile}=await circle(scene,2,[5,0]);
  const f=await core.solid.revolve(profile,y);near(await volume(await scene.bodies.get(f.newSolids[0]!.id)),40*Math.PI**2);
});

for (const extent of [
  {type:"partial",angle1:"90deg"}, {type:"partial",angle1:"-90deg"},
  {type:"partial",sides:"twoSides",angle1:30,angle2:"60deg"},
  {type:"partial",sides:"twoSides",angle1:-30,angle2:"-60deg"},
  {type:"partial",sides:"symmetric",angle1:90,symmetricAngle:"total"},
  {type:"partial",sides:"symmetric",angle1:-90,symmetricAngle:"total"},
  {type:"partial",sides:"symmetric",angle1:45,symmetricAngle:"half"},
  {type:"partial",sides:"symmetric",angle1:-45,symmetricAngle:"half"},
] satisfies RevolveExtent[]) test(`revolve partial ${JSON.stringify(extent)}`,async t=>{
  const {core,scene}=await startCore(t,"partial");const {profile}=await rectangle(scene,[0,0],[5,10]);
  const f=await core.solid.revolve(profile,y,{extent});near(await volume(await scene.bodies.get(f.newSolids[0]!.id)),62.5*Math.PI);
  const body=await scene.bodies.get(f.newSolids[0]!.id),cap=await f.faces.endCap1({profile}).only();
  const first=parseFloat(String(extent.angle1)),angle=first*("symmetricAngle" in extent&&extent.symmetricAngle==="total"?.5:1)*Math.PI/180;
  const centroid=(await body.faces.properties(cap)).centroid;
  near(centroid[0],2.5*Math.cos(angle));near(centroid[2],-2.5*Math.sin(angle));
  if ("sides" in extent && extent.sides)assert.equal(f.faces.startCap({profile}),null);
  else assert.equal((await f.faces.startCap({profile})!.all()).length,1);
  const state=await scene.timeline.status();await scene.timeline.replay({branch:state.branch,after:null});
  near(await volume(body),62.5*Math.PI);assert.deepEqual((await body.faces.properties(cap)).centroid,centroid);
});

test("revolve invalid angles and axes preserve geometry and timeline; corrected input succeeds",async t=>{
  const {core,scene}=await startCore(t,"invalid revolve");const {profile}=await rectangle(scene,[0,0],[5,10]);
  const before=await scene.timeline.list();
  for(const extent of [
    {type:"partial",angle1:0}, {type:"partial",angle1:361}, {type:"partial",angle1:"1e23deg"},
    {type:"partial",angle1:"2mm"}, {type:"partial",sides:"twoSides",angle1:200,angle2:200},
    {type:"partial",sides:"symmetric",angle1:200,symmetricAngle:"half"}, {type:"partial",angle1:90,angle2:20},
    {type:"partial",sides:"twoSides",angle1:-30,angle2:60}, {type:"partial",sides:"twoSides",angle1:30,angle2:-60},
    {type:"partial",sides:"twoSides",angle1:30,angle2:0}, {type:"partial",sides:"twoSides",angle1:-200,angle2:-200},
    {type:"partial",sides:"symmetric",angle1:-200,symmetricAngle:"half"},
  ] satisfies RevolveExtent[]){
    await assert.rejects(core.solid.revolve(profile,y,{extent}));await assert.rejects(core.solid.revolve(profile,y,{extent},{preview:true}));
    assert.deepEqual(await scene.timeline.list(),before);assert.equal((await scene.bodies.all()).length,0);
  }
  await assert.rejects(core.solid.revolve(profile,{type:"global",axis:"z"}),/must lie in the sketch plane/);
  await core.solid.revolve(profile,y,{extent:{type:"partial",angle1:360}});
});

test("revolve rejects source crossings, axis crossings and generated overlap",async t=>{
  const {core,scene}=await startCore(t,"invalid profiles");
  const crossing=await rectangle(scene,[-2,0],[5,10]);await assert.rejects(core.solid.revolve(crossing.profile,y),/crosses the axis/);
  const bow=await scene.sketches.create(scene.construction.builtin.planes.xy);
  for (const [from,to] of [[[2,0],[6,4]],[[6,4],[2,4]],[[2,4],[6,0]],[[6,0],[2,0]]] as const) await bow.primitives.add("line",{from:[...from],to:[...to]});
  await bow.complete();await assert.rejects(core.solid.revolve(bow,y),/Self-crossing/);
  const both=await scene.sketches.create(scene.construction.builtin.planes.xy);
  await both.primitives.add("rectangle",{from:[2,0],to:[5,10]});await both.primitives.add("rectangle",{from:[-5,0],to:[-2,10]});await both.complete();
  const before=await scene.timeline.list();await assert.rejects(core.solid.revolve(both,y),/overlap each other/);assert.deepEqual(await scene.timeline.list(),before);
});

test("rectangle and dividing line revolve as valid trimmed regions, including about the divider",async t=>{
  const {core,scene}=await startCore(t,"rectangle divider regression");
  const sketch=await scene.sketches.create(scene.construction.builtin.planes.xy);
  await sketch.primitives.add("rectangle",{from:[2,0],to:[8,10]});
  const divider=await sketch.primitives.add("line",{from:[5,-3],to:[5,13]});await sketch.complete();
  const original=(await sketch.state()).entities,regions=await sketch.regions.all(),proxy=await sketch.getProxy();
  assert.equal(regions.length,2);
  const axis:RevolveAxis={type:"sketchLine",line:divider.curves[0]!};
  for(const region of regions){
    const boundary=proxy.regions!.find(r=>r.region.id===region.id)!.boundary;
    const expected=(boundary.every(p=>p[0]<=5+1e-7)?210:390)*Math.PI;
    const before=await scene.timeline.list();
    const preview=await core.solid.revolve(region,y,{}, {preview:true});
    near(preview.newSolidProperties[0]!.volume.value,expected);assert.deepEqual(await scene.timeline.list(),before);
    const feature:RevolveFeature=await core.solid.revolve(region,y);
    const body=await scene.bodies.get(feature.newSolids[0]!.id);
    near(await volume(body),expected);
    const edit:RevolveFeature=await core.solid.revolve(region,y,{extent:{type:"partial",angle1:180}},{editFeature:feature.id});
    assert.equal(edit.id,feature.id);near(await volume(body),expected/2);
    const state=await scene.timeline.status();await scene.timeline.replay({branch:state.branch,after:null});near(await volume(body),expected/2);
    const aroundDivider=await core.solid.revolve(region,axis,{}, {preview:true});near(aroundDivider.newSolidProperties[0]!.volume.value,90*Math.PI);
    const committed=await core.solid.revolve(region,axis);near(await volume(await scene.bodies.get(committed.newSolids[0]!.id)),90*Math.PI);
  }
  for(const profile of [regions,sketch]){
    const preview: RevolvePreview=await core.solid.revolve(profile,y,{}, {preview:true});
    assert.equal(preview.newSolids.length,1);
    near(preview.newSolidProperties[0]!.volume.value,600*Math.PI);
    const feature:RevolveFeature=await core.solid.revolve(profile,y);assert.equal(feature.newSolids.length,1);
    const body=await scene.bodies.get(feature.newSolids[0]!.id);
    near(await volume(body),600*Math.PI);
    assert.equal((await body.faces.all()).length,4);
    for (const region of regions) assert.deepEqual(await feature.faces.sideFaces1({profile:region,edge:divider.curves[0]!}).all(),[]);
  }
  const partial=await core.solid.revolve(regions,y,{extent:{type:"partial",angle1:90}});
  const partialBody=await scene.bodies.get(partial.newSolids[0]!.id);
  assert.equal(partial.newSolids.length,1);
  near(await volume(partialBody),150*Math.PI);
  const cap=await partial.faces.endCap1({profile:regions[0]!}).only();
  assert.deepEqual(await partial.faces.endCap1({profile:regions[1]!}).only(),cap);
  const before=await scene.timeline.list(),bodies=await scene.bodies.all();
  await assert.rejects(core.solid.revolve(regions,axis,{}, {preview:true}),/overlap each other/);
  await assert.rejects(core.solid.revolve(regions,axis),/overlap each other/);
  assert.deepEqual(await scene.timeline.list(),before);assert.deepEqual(await scene.bodies.all(),bodies);
  const state=await scene.timeline.status();await scene.timeline.replay({branch:state.branch,after:null});
  assert.equal((await partialBody.faces.properties(cap)).surface,"plane");
  assert.deepEqual(await sketch.regions.all(),regions);assert.deepEqual((await sketch.state()).entities,original);
});

test("a corner-connected line can divide a rectangle without making its source contour self-crossing",async t=>{
  const {core,scene}=await startCore(t,"corner divider");
  const sketch=await scene.sketches.create(scene.construction.builtin.planes.xy);
  await sketch.primitives.add("rectangle",{from:[2,0],to:[8,10]});
  await sketch.primitives.add("line",{from:[2,0],to:[11,15]});await sketch.complete();
  const regions=await sketch.regions.all();assert.equal(regions.length,2);
  const volumes=[];
  for(const region of regions){
    const preview=await core.solid.revolve(region,y,{}, {preview:true});
    const feature=await core.solid.revolve(region,y),actual=await volume(await scene.bodies.get(feature.newSolids[0]!.id));
    near(actual,preview.newSolidProperties[0]!.volume.value);volumes.push(actual);
  }
  volumes.sort((a,b)=>a-b);near(volumes[0]!,240*Math.PI);near(volumes[1]!,360*Math.PI);
});

test("closed bow-ties stay invalid with an attached open line or a single region selected",async t=>{
  const {core,scene}=await startCore(t,"source contour validation");
  const sketch=await scene.sketches.create(scene.construction.builtin.planes.xy);
  for(const [from,to] of [[[2,0],[6,4]],[[6,4],[2,4]],[[2,4],[6,0]],[[6,0],[2,0]],[[2,0],[1,-2]]] as const)
    await sketch.primitives.add("line",{from:[...from],to:[...to]});
  await sketch.primitives.add("rectangle",{from:[10,0],to:[12,4]});await sketch.complete();
  const proxy=await sketch.getProxy(),before=await scene.timeline.list();
  for(const region of proxy.regions!.filter(r=>r.boundary.some(p=>p[0]<7))){
    await assert.rejects(core.solid.revolve(region.region,y,{}, {preview:true}),/Self-crossing/);
    await assert.rejects(core.solid.revolve(region.region,y),/Self-crossing/);
  }
  await assert.rejects(core.solid.revolve(sketch,y),/Self-crossing/);
  assert.deepEqual(await scene.timeline.list(),before);assert.deepEqual(await scene.bodies.all(),[]);
  const valid=proxy.regions!.find(r=>r.boundary.every(p=>p[0]>=10-1e-7))!;
  const feature=await core.solid.revolve(valid.region,y);near(await volume(await scene.bodies.get(feature.newSolids[0]!.id)),176*Math.PI);
});

test("whole sketch, multiple disjoint regions and construction-line axis",async t=>{
  const {core,scene}=await startCore(t,"regions and axis");const s=await scene.sketches.create(scene.construction.builtin.planes.xy);
  await s.primitives.add("rectangle",{from:[2,0],to:[5,10]});await s.primitives.add("rectangle",{from:[2,12],to:[5,14]});
  const axis=await s.primitives.add("line",{from:[0,-10],to:[0,25]});
  await s.construction(axis.curves,true);await s.complete();
  const f=await core.solid.revolve(s,{type:"sketchLine",line:axis.curves[0]!});assert.equal(f.newSolids.length,2);
  near((await Promise.all(f.newSolids.map(async b=>volume(await scene.bodies.get(b.id))))).reduce((a,b)=>a+b,0),252*Math.PI);
  assert.ok((await scene.dependencies()).edges.some(e=>e.target===f.id&&e.role==="axis"&&e.source===s.id));
});

test("to-object accepts bounded faces and bodies, flips direction, and rejects unreachable limits",async t=>{
  const {core,scene}=await startCore(t,"to object");
  const limitSketch=await scene.sketches.create(scene.construction.builtin.planes.xz);
  await limitSketch.primitives.add("rectangle",{from:[-1,-5],to:[0,-2]});await limitSketch.complete();
  const lf=await core.solid.extrude(await limitSketch.regions.only(),{length1:-10});
  const body=await scene.bodies.get(lf.newSolids[0]!.id);const face=await body.faces.query({normal:[1,0,0]}).only();
  const {profile}=await rectangle(scene,[2,0],[5,10]);
  for(const object of [lf.newSolids[0]!,face]){
    const f=await core.solid.revolve(profile,y,{extent:{type:"toObject",object},mode:"newBody"});
    near(f.operation.resolvedAngle!,90,1e-5);near(await volume(await scene.bodies.get(f.newSolids[0]!.id)),52.5*Math.PI,1e-4);
  }
  const flipped=await core.solid.revolve(profile,y,{extent:{type:"toObject",object:face,direction:"negative"},mode:"newBody"});near(flipped.operation.resolvedAngle!,270,1e-5);
  const outside=await rectangle(scene,[20,0],[25,10]);
  await assert.rejects(core.solid.revolve(outside.profile,y,{extent:{type:"toObject",object:face}}),/cannot be touched/);
  const startFace=await body.faces.query({normal:[0,1,0]}).only();
  // This finite face only spans x=-1..0 and z=-5..-2, not the whole supporting plane.
  await assert.rejects(core.solid.revolve(outside.profile,y,{extent:{type:"toObject",object:startFace}}),/cannot be touched/);
  const graph=await scene.dependencies();assert.ok(graph.edges.some(e=>e.target===flipped.id&&e.role==="extent"));
});

test("to-object detects tangential contact and updates when its body changes",async t=>{
  const {core,scene}=await startCore(t,"tangent limit");
  const s=await scene.sketches.create(scene.construction.builtin.planes.xz);
  await s.primitives.add("circle",{center:[0,-6],diameter:2});await s.complete();
  const limit=await core.solid.extrude(await s.regions.only(),{length1:-10});
  const {profile}=await rectangle(scene,[2,0],[5,10]);
  const f=await core.solid.revolve(profile,y,{extent:{type:"toObject",object:limit.newSolids[0]!}});
  near(f.operation.resolvedAngle!,90,.02);
  await core.solid.extrude(await s.regions.only(),{length1:-5},{editFeature:limit.id});
  const changed=await scene.features.get(f.id);assert.ok(changed.operation.type==="revolve");near(changed.operation.resolvedAngle!,90,.02);
  const touching=await scene.sketches.create(scene.construction.builtin.planes.xz);
  await touching.primitives.add("circle",{center:[6,0],diameter:2});await touching.complete();
  const initial=await core.solid.extrude(await touching.regions.only(),{length1:-10});
  await assert.rejects(core.solid.revolve(profile,y,{extent:{type:"toObject",object:initial.newSolids[0]!}}),/already touches/);
});

test("revolve rejects incompatible or unavailable profile and axis selections",async t=>{
  const {core,scene}=await startCore(t,"selection validation");const {profile}=await rectangle(scene,[2,0],[5,10]);
  await assert.rejects(core.solid.revolve([profile,profile],y),/distinct/);
  const other=await rectangle(scene,[2,12],[5,14]);await assert.rejects(core.solid.revolve([profile,other.profile],y),/one sketch/);
  const axis=await circle(scene,2,[0,20]);await assert.rejects(core.solid.revolve(profile,{type:"sketchLine",line:axis.edge}),/straight/);
  await assert.rejects(core.solid.revolve(profile,{type:"sketchLine",line:{...axis.edge,id:"missing"}}),/missing/);
  const pending=await scene.sketches.create(scene.construction.builtin.planes.xy);
  await pending.primitives.add("rectangle",{from:[2,0],to:[5,10]});await assert.rejects(core.solid.revolve(pending,y),/Complete/);await pending.complete();
  const foreign=await core.scene.create("foreign");const remote=await rectangle(foreign,[2,0],[5,10]);
  await assert.rejects(core.solid.revolve([profile,remote.profile],y),/one sketch/);
  const before=await scene.timeline.list();await assert.rejects(core.solid.revolve(profile,{type:"sketchLine",line:remote.lines[0]!}),/another scene/);assert.deepEqual(await scene.timeline.list(),before);
});

test("revolve rejects a self-crossing spline and generated overlap even for a cut",async t=>{
  const {core,scene}=await startCore(t,"crossing spline");const spline=await scene.sketches.create(scene.construction.builtin.planes.xy);
  await spline.primitives.add("spline",{points:[[2,0],[6,4],[2,4],[6,0],[2,0]],degree:1,closed:true});
  await spline.complete();await assert.rejects(core.solid.revolve(spline,y));
  const base=await rectangle(scene,[0,-5],[10,15]);const body=await core.solid.revolve(base.profile,y);
  const profiles=await scene.sketches.create(scene.construction.builtin.planes.xy);
  await profiles.primitives.add("rectangle",{from:[2,0],to:[5,10]});await profiles.primitives.add("rectangle",{from:[-5,0],to:[-2,10]});await profiles.complete();
  const before=await scene.timeline.list();await assert.rejects(core.solid.revolve(profiles,y,{mode:"cut",targets:[await scene.bodies.get(body.newSolids[0]!.id)]}),/overlap each other/);assert.deepEqual(await scene.timeline.list(),before);
});


for(const kind of ["ellipse","fit spline","control spline"])test(`revolve non-crossing ${kind}`,async t=>{
  const {core,scene}=await startCore(t,kind);const s=await scene.sketches.create(scene.construction.builtin.planes.xy);
  if(kind==="ellipse")await s.primitives.add("ellipse",{center:[5,0],major:2,minor:1});
  else await s.primitives.add("spline",{points:[[3,0],[7,0],[7,4],[3,4],[3,0]],fit:kind==="fit spline",closed:true,degree:3});
  await s.complete();
  const result=await core.solid.revolve(s,y);const body=await scene.bodies.get(result.newSolids[0]!.id),before=await volume(body);assert.ok(before>0);
  if(kind==="ellipse")near(before,20*Math.PI**2);
  const status=await scene.timeline.status();await scene.timeline.replay({branch:status.branch,after:s.id});near(await volume(body),before);
});


test("construction axes are distinct scene objects and resolve exact revolutions", async t => {
  for (const [name, plane, from, to] of [
    ["x", "xy", [0,2], [10,5]], ["y", "xy", [2,0], [5,10]], ["z", "xz", [2,0], [5,10]],
  ] as const) {
    const {core,scene} = await startCore(t, "construction " + name);
    const axes = scene.construction.builtin.axes;
    assert.equal(new Set(Object.values(axes).map(axis => axis.id)).size, 3);
    assert.deepEqual(scene.construction.axes.map(axis => axis.geometry), [
      {origin:[0,0,0],direction:[1,0,0]}, {origin:[0,0,0],direction:[0,1,0]}, {origin:[0,0,0],direction:[0,0,1]},
    ]);
    const sketch = await scene.sketches.create(scene.construction.builtin.planes[plane]);
    await sketch.primitives.add("rectangle", {from:[...from],to:[...to]});await sketch.complete();
    const axis: RevolveAxis = {type:"construction",axis:axes[name]};
    const preview = await core.solid.revolve(sketch,axis,{}, {preview:true});near(preview.newSolidProperties[0]!.volume.value,210*Math.PI);
    const feature = await core.solid.revolve(sketch,axis);
    near(await volume(await scene.bodies.get(feature.newSolids[0]!.id)),210*Math.PI);
    assert.deepEqual(feature.operation.inputs.axis,axis);
    const graph = await scene.dependencies();
    assert.equal(graph.nodes.find(node=>node.id===axes[name].id)!.kind,"axis");
    assert.ok(graph.edges.some(edge=>edge.source===axes[name].id&&edge.target===feature.id&&edge.role==="axis"));
    assert.deepEqual((await scene.features.related(axes[name].id)).consumers,[feature.id]);
    assert.deepEqual(graph.diagnostics,[]);
  }
});

test("construction-axis validation rejects foreign, missing and out-of-plane references atomically", async t => {
  const {core,scene}=await startCore(t,"invalid construction axis"),other=await core.scene.create("other");
  const {profile}=await rectangle(scene,[2,0],[5,10]),before=await scene.timeline.list();
  for (const [axis,message] of [
    [other.construction.builtin.axes.y,/another scene/],
    [{sceneId:scene.id,id:"missing-axis"},/does not exist/],
    [scene.construction.builtin.axes.z,/must lie in the sketch plane/],
  ] as const) {
    await assert.rejects(core.solid.revolve(profile,{type:"construction",axis},{},{preview:true}),message);
    await assert.rejects(core.solid.revolve(profile,{type:"construction",axis}),message);
    assert.deepEqual(await scene.timeline.list(),before);assert.deepEqual(await scene.bodies.all(),[]);
  }
  await core.solid.revolve(profile,{type:"construction",axis:scene.construction.builtin.axes.y});
});
