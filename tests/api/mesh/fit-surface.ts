import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { unzipSync, zipSync } from "fflate";
import { CoreError } from "@pamatcad/sdk";
import type { MeshBoundaryPoint, LegacyCurvedSurface, MeshFitCurvedSurface, MeshGuideNode, MeshSurfaceGuide } from "@pamatcad/sdk";
import { startCore } from "../../support/core.js";
import { near, rectangle, volume } from "../../support/extrude.js";

const boundary: MeshBoundaryPoint[] = [
  {position: [0,0,0], sharp: true}, {position: [40,0,0], sharp: true},
  {position: [40,20,0], sharp: true}, {position: [0,20,0], sharp: true},
];

test("Fit Flat Surface projects onto the mean plane, keeps its reference and applies signed offsets", async t => {
  const {core,scene} = await startCore(t, "Fitted plane");
  const sceneId = scene.id;
  const parallelTo = scene.construction.builtin.planes.xy;
  const tilted: MeshBoundaryPoint[] = boundary.map(({position:[x,y]}) => ({position:[x,y,x/10], sharp:true}));
  const input = {sceneId, boundary:tilted, parallelTo, offset:"-1 mm"};
  const preview = await core.mesh.fitFlatSurface(input, {preview:true});
  assert.ok("revision" in preview && preview.operation.type === "meshFitFlatSurface");
  assert.deepEqual(await scene.bodies.all(), []);
  assert.deepEqual(await scene.timeline.list(), []);
  const proxy = await scene.getProxyFor(preview.newSurfaces![0]!, {preview:true, revision:preview.revision});
  assert.equal(proxy.kind, "surface");
  assert.equal(proxy.faces.length, 1);
  proxy.positions.filter((_,i) => i%3 === 2).forEach(z => near(z,1));
  const flat = await core.mesh.fitFlatSurface(input);
  assert.ok("id" in flat && flat.operation.type === "meshFitFlatSurface");
  assert.deepEqual(flat.operation.inputs.parallelTo,parallelTo);
  near((await core.surface.properties(flat.newSurfaces![0]!)).areaMm2,800);
  const edit = await core.mesh.fitFlatSurface({...input,offset:2}, {editFeature:flat.id});
  assert.ok("id" in edit && edit.id === flat.id);
  const changed = await scene.getProxyFor((await scene.bodies.all())[0]!);
  changed.positions.filter((_,i) => i%3 === 2).forEach(z => near(z,4));
  const auto = await core.mesh.fitFlatSurface({sceneId,boundary:tilted});
  assert.ok("id" in auto);
  near((await core.surface.properties(auto.newSurfaces![0]!)).areaMm2,800*Math.sqrt(1.01));
});

// Create a real document, then reproduce the point-only inputs written by
// the earlier editor. There is no live creation command for these inputs.
async function openPointFit(t: TestContext, name: string) {
  let opened: import("@pamatcad/sdk").Scene | undefined;
  t.after(async () => { await opened?.close(); });
  const {core,scene:source} = await startCore(t,name);
  const seed = await core.mesh.fitCurvedSurface({sceneId:source.id,boundary,method:"curveNetwork",
    nodes:[anchor(3),anchor(1)],lines:[[0,1]]});
  assert.ok("id" in seed);
  const files = unzipSync(Buffer.from((await source.save()).file.base64,"base64"));
  const doc = JSON.parse(Buffer.from(files["document.json"]!).toString());
  doc.features[seed.id].operation.inputs = {sceneId:source.id,boundary,points:[[20,10,2]]};
  files["document.json"] = Buffer.from(JSON.stringify(doc));
  const {scene} = await core.scene.open(Buffer.from(zipSync(files)).toString("base64"));
  opened = scene;
  const editFit = (input:LegacyCurvedSurface,options?:{preview:boolean}) =>
    core.mesh.fitCurvedSurface(input,{...options,editFeature:seed.id});
  return {core,scene,editFit};
}

test("An edited point fit holds G0 edges through stitch, undo, save and replay", async t => {
  const {core,scene,editFit} = await openPointFit(t,"Fitted enclosure");
  const sceneId = scene.id;
  const cap: LegacyCurvedSurface = {
    sceneId, boundary:boundary.map(({position:[x,y]})=>({position:[x,y,10],sharp:true})),
    points:[[20,10,14],[12,8,13],[28,12,13]], tolerance:"0.001 mm",
  };
  const draft = await editFit(cap,{preview:true});
  assert.ok("revision" in draft && draft.operation.type === "meshFitCurvedSurface");
  assert.ok(draft.maxPointErrorMm! >= 0 && draft.maxPointErrorMm! <= 0.001);
  assert.equal((await scene.bodies.all()).length,1);
  const top = await editFit(cap);
  assert.ok("id" in top && top.operation.type === "meshFitCurvedSurface");
  const {lines} = await rectangle(scene, [0,0], [40,20]);
  const walls = await core.surface.extrude({sceneId, profile:{curves:lines.map(curve=>({type:"sketch",curve}))},distance:10});
  const base = await core.mesh.fitFlatSurface({sceneId,boundary});
  const result = await core.surface.stitch({
    sceneId, bodies:[walls,base,top].map(f => f.newSurfaces![0]!), tolerance:0.000001,
  });
  assert.equal(result.newSolids.length,1);
  const expected = await volume(await scene.bodies.get(result.newSolids[0]!.id));
  assert.ok(expected > 8000 && expected < 12000);
  await scene.history.undo();
  assert.equal((await scene.bodies.all()).length,3);
  await scene.history.redo();
  const archive = (await scene.save()).file.base64;
  const files = unzipSync(Buffer.from(archive, "base64"));
  for (const key of Object.keys(files))
    if (key === "scene.json" || key === "references.json" || key.startsWith("brep/")) delete files[key];
  for (const base64 of [archive,Buffer.from(zipSync(files)).toString("base64")]) {
    const {scene: copy} = await core.scene.open(base64);
    try {
      const report = await copy.timeline.replay({branch:"main", after:null});
      assert.ok(report.success, JSON.stringify(report));
      const bodies = await copy.bodies.all();
      assert.equal(bodies.length,1);
      assert.equal((await core.surface.properties(bodies[0]!)).freeEdges,0);
      near(await volume(await copy.bodies.get(bodies[0]!.id)), expected,0.001);
    } finally { await copy.close(); }
  }
});

test("Fitted smooth and sharp spans match, radial offset includes all picks", async t => {
  const {core,scene,editFit} = await openPointFit(t,"Curved rim");
  const sceneId = scene.id;
  const mixed = boundary.map((p,i) => ({...p, sharp:i < 2}));
  const offset = await editFit({sceneId,boundary,points:[[20,10,5]],offset:2});
  const proxy = await scene.getProxyFor(offset.newSurfaces![0]!);
  const z = proxy.positions.filter((_,i)=>i%3===2);
  near(Math.min(...z),-2/Math.sqrt(501),0.001);
  assert.ok(Math.max(...z) > 6.95);
  const centered = await editFit({sceneId,boundary,points:[[20,10,0]],offset:-1});
  near((await core.surface.properties(centered.newSurfaces![0]!)).areaMm2,800*(1-1/Math.sqrt(500))**2,0.001);
  const floor = await core.mesh.fitFlatSurface({sceneId,boundary:mixed});
  const roof = await editFit({sceneId,boundary:mixed,points:[[20,10,5]]});
  const joined = await core.surface.stitch({sceneId,bodies:[floor.newSurfaces![0]!,roof.newSurfaces![0]!],tolerance:0.000001});
  assert.equal(joined.newSolids.length,1);
});

test("Curved mesh picks near coincident knots fit across the center of the sheet", async t => {
  const {core,scene,editFit} = await openPointFit(t,"Rounded mesh picks");
  // Opposite sides of the same sampled dome differ by only a few millionths of a millimeter.
  const positions: LegacyCurvedSurface["points"] = [
    [-25,-14.999999,3.825],[-0.000003,-20,6.8],[25,-15.000003,3.824999],[30.000001,0.000003,3.7],
    [25.000001,15.000004,3.824999],[0,20.000005,6.799998],[-24.999999,15.000001,3.825],[-29.999998,-0.000001,3.700001],
  ];
  const fit: LegacyCurvedSurface = {
    sceneId:scene.id, boundary:positions.map(position=>({position})),
    points:[[-15,-5,8.225],[15,-5,8.225],[0,0,10],[-10,10,8.5],[10,10,8.5],[-0.000001,-10,9.2]],
  };
  const draft = await editFit(fit,{preview:true});
  assert.ok("revision" in draft && draft.maxPointErrorMm! <= 0.01);
  const proxy = await scene.getProxyFor(draft.newSurfaces![0]!,{preview:true,revision:draft.revision});
  const height = Math.max(...proxy.positions.filter((_,i)=>i%3===2));
  assert.ok(height > 9.9 && height < 11, String(height));
  await scene.discardPreview();
});

test("A 240 degree scan fits in 3D with independent local guides and stable replay", async t => {
  const {core,scene,editFit} = await openPointFit(t,"Wrapped sheet");
  const sceneId = scene.id;
  const half = 2*Math.PI/3;
  const point = (a:number,y:number): [number,number,number] => [10*Math.sin(a),y,10*Math.cos(a)];
  const loop: MeshBoundaryPoint[] = [];
  for (const sign of [-1,1]) for (let i=0;i<=8;i++)
    loop.push({position:point(sign*half*(1-i/4),sign*22)});
  const points = [[-.94,-4],[-.65,7],[-.33,-6],[0,2],[.24,2],[.68,6],[.96,-1]].map(([a,y])=>point(a!*half,y!));
  const guides: MeshSurfaceGuide[] = [...loop.map(p=>p.position),...points].map(([x,,z],i) => {
    // The second scan was digitized with the opposite winding.
    const s = i%2 ? 1 : -1;
    return {normal:[s*x/10,0,s*z/10], confidence:1};
  });
  const input = {sceneId,boundary:loop,points,guides,tangencyInfluence:65};
  const preview = await editFit(input,{preview:true});
  assert.ok("revision" in preview && preview.maxPointErrorMm! < .01);
  const result = await editFit(input);
  assert.ok("id" in result && result.operation.type === "meshFitCurvedSurface");
  const sheet = result.newSurfaces![0]!;
  const props = await core.surface.properties(sheet);
  assert.equal(props.faces,1);
  assert.equal(props.freeEdges,4);
  const proxy = await scene.getProxyFor(sheet);
  assert.ok(Math.max(...proxy.positions.filter((_,i)=>i%3===2)) > 9.9);
  assert.ok(Math.min(...proxy.positions.filter((_,i)=>i%3===2)) < -4.9);
  const {scene:copy} = await core.scene.open((await scene.save()).file.base64);
  try {
    assert.ok((await copy.timeline.replay({branch:"main",after:null})).success);
    const replay = await copy.features.get(result.id);
    assert.ok(replay.operation.type === "meshFitCurvedSurface" && "points" in replay.operation.inputs);
    assert.equal(replay.operation.inputs.tangencyInfluence,65);
    assert.equal(replay.operation.inputs.guides!.length,guides.length);
    near((await core.surface.properties(replay.newSurfaces![0]!)).areaMm2,props.areaMm2,.0001);
  } finally { await copy.close(); }
});

test("A returning lip can extend beyond the projected boundary while a flat continuation is rejected", async t => {
  const {core,scene,editFit} = await openPointFit(t,"Raised lip");
  const sceneId = scene.id;
  const points: LegacyCurvedSurface["points"] = [[-2,10,3],[2,10,6],[12,10,7],[30,10,4]];
  const guide: MeshSurfaceGuide = {normal:[-1,0,0],confidence:.95};
  const input = {sceneId,boundary,points,guides:[null,null,null,null,guide,null,null,null]};
  await assert.rejects(editFit({...input,points:[[20,10,3],[-2,10,0]],guides:[]}),/Surface point 2/);
  const result = await editFit(input,{preview:true});
  assert.ok("revision" in result && result.maxPointErrorMm! <= .01);
  const {positions} = await scene.getProxyFor(result.newSurfaces![0]!, {preview:true, revision:result.revision});
  assert.ok(Math.min(...positions.filter((_,i)=>i%3===0)) < -1.9);
  await scene.discardPreview();
});

test("Tangency is soft, confidence weighted and independent of winding or legacy curvature", async t => {
  const {core,scene,editFit} = await openPointFit(t,"Guide strength");
  const sceneId = scene.id;
  const points: LegacyCurvedSurface["points"] = [[20,10,0]];
  const guide: MeshSurfaceGuide = {normal:[-.25,0,1],confidence:1};
  const flat: MeshSurfaceGuide = {normal:[0,0,1],confidence:1};
  const fit = async (g: MeshSurfaceGuide, tangencyInfluence?: number, followMeshTangency?: boolean) => {
    const result = await editFit({sceneId,boundary,points,
      guides:[null,null,null,null,g],tangencyInfluence,followMeshTangency},{preview:true});
    assert.ok("revision" in result && result.maxPointErrorMm! <= .01);
    const proxy = await scene.getProxyFor(result.newSurfaces![0]!,{preview:true,revision:result.revision});
    await scene.discardPreview();
    // A positive X slope should rise on the right and dip on the left.
    const z = proxy.positions.filter((_,i)=>i%3===2);
    const low = Math.min(...z), high = Math.max(...z);
    if (high-low > 1e-6) {
      assert.ok(proxy.positions[3*z.indexOf(low)]! < 20);
      assert.ok(proxy.positions[3*z.indexOf(high)]! > 20);
    }
    return low;
  };
  near(await fit(guide,0),0);
  near(await fit(guide,100,false),0);
  near(await fit({...guide,confidence:0}),0);
  near(await fit(flat),0);
  near(await fit({...guide,normal:[.25,0,-1]}),await fit(guide));
  const partial = await fit(guide,20);
  assert.ok(partial < -.01 && await fit(guide,90) < partial);
  near(await fit(guide),await fit(guide,50));
  near(await fit(guide,50),await fit({...guide,confidence:.5},100));
  // Older timelines retain the saved normal. Even a very large curvature
  // tensor must have no effect on a flat tangent plane.
  const legacy = {sceneId,boundary,points,followMeshCurvature:true,curvatureInfluence:65,
    guides:[null,null,null,null,{...flat,curvature:[-5,0,0,-5,0,0]}]};
  const saved = await editFit(legacy);
  assert.ok("id" in saved && saved.operation.type === "meshFitCurvedSurface" && "points" in saved.operation.inputs);
  assert.equal(saved.operation.inputs.tangencyInfluence,65);
  assert.equal(saved.operation.inputs.followMeshTangency,true);
  near((await core.surface.properties(saved.newSurfaces![0]!)).areaMm2,800);
  await assert.rejects(editFit({sceneId,boundary,points,tangencyInfluence:101}));
  await assert.rejects(editFit({sceneId,boundary,points,guides:[guide]}));
  await assert.rejects(editFit({sceneId,boundary,points,guides:[null,null,null,null,{...guide,normal:[0,0,0]}]}));
});

test("Soft tangency keeps a rounded scan fair between uneven, noisy picks", async t => {
  const {core,scene,editFit} = await openPointFit(t,"Noisy quarter cylinder");
  const point = (angle:number, y:number, r=10): [number,number,number] => [r*Math.sin(angle),y,r*Math.cos(angle)];
  const half = Math.PI/4;
  const loop: MeshBoundaryPoint[] = [];
  for (const sign of [-1,1]) for (let i=0; i<=6; i++)
    loop.push({position:point(sign*half*(1-i/3),sign*12),sharp:i===0 || i===6});

  // Repeat the same scan with two pick densities. Jitter both the measured
  // positions (up to 0.03 mm) and normals, leaving the known rim fixed.
  let seed = 123;
  const random = () => ((seed = (seed*1664525+1013904223) >>> 0) / 4294967296);
  const picks = Array.from({length:60}, () => point((random()*1.9-.95)*half,22*random()-11,10+.03*(2*random()-1)));
  for (const count of [20,60]) {
    const points = picks.slice(0,count);
    const guides: MeshSurfaceGuide[] = [...loop.map(p=>p.position),...points].map(([x,,z],i) =>
      ({normal:[x/10+.04*Math.sin(i*37),.04*Math.cos(i*13),z/10],confidence:1}));
    const draft = await editFit({sceneId:scene.id,boundary:loop,points,guides},{preview:true});
    assert.ok("revision" in draft && draft.maxPointErrorMm! <= .01);
    const {positions} = await scene.getProxyFor(draft.newSurfaces![0]!,{preview:true,revision:draft.revision});
    let worst = 0, checked = 0;
    for (let i=0; i<positions.length; i+=3) {
      if (Math.abs(positions[i+1]!) >= 11.95) continue;
      worst = Math.max(worst,Math.abs(Math.hypot(positions[i]!,positions[i+2]!)-10));
      checked++;
    }
    assert.ok(checked > count && worst < .15, `${count} picks, ${checked} samples, worst deviation ${worst} mm`);
    await scene.discardPreview();
  }
});

test("Surface fit rejects degenerate loops and invalid or outside samples without changing the model", async t => {
  const {core,scene,editFit} = await openPointFit(t,"Invalid fits");
  const original = await scene.bodies.all();
  const timeline = await scene.timeline.list();
  const sceneId = scene.id;
  for (const loop of [boundary.slice(0,2),[boundary[0]!,...boundary], [boundary[0]!,boundary[2]!,boundary[1]!,boundary[3]!]]) {
    await assert.rejects(core.mesh.fitFlatSurface({sceneId,boundary:loop}));
  }
  await assert.rejects(core.mesh.fitFlatSurface({sceneId,boundary,parallelTo:scene.construction.builtin.planes.xz}));
  const input: LegacyCurvedSurface = {sceneId,boundary,points:[[20,10,2]]};
  await assert.rejects(editFit({...input,points:[]}));
  await assert.rejects(editFit({...input,points:[[42,10,2]]}));
  await assert.rejects(editFit({...input,tolerance:0}));
  await assert.rejects(editFit({...input,offset:-2}));
  assert.deepEqual(await scene.bodies.all(),original);
  assert.deepEqual(await scene.timeline.list(),timeline);
});

const anchor = (segment:number, parameter=.5, boundaryIndex?:number): MeshGuideNode =>
  ({type:"boundary",segment,parameter,boundaryIndex});
const sample = (x:number,y:number,z:number): MeshGuideNode => ({type:"point",position:[x,y,z]});

test("Straighten slides a shared pick without refitting the crossing spline", async t=>{
  const {core,scene}=await startCore(t,"Straighten");
  const input:MeshFitCurvedSurface={sceneId:scene.id,boundary,method:"curveNetwork",continuity:"g0",
    nodes:[anchor(3),sample(10,9,1),sample(20,11,2),anchor(1),anchor(0),anchor(2)],
    lines:[[0,1,2,3],[4,2,5]]};
  const preview=async (n:MeshFitCurvedSurface)=>{
    const result=await core.mesh.fitCurvedSurface({...n,draft:{validate:true}},{preview:true});
    assert.ok("revision" in result && result.fitDraft?.validated);
    return result.fitDraft.adjustedSpans!;
  };
  const full=await preview({...input,straighten:[0,100]});
  const half=await preview({...input,straighten:[0,50]});
  const onLine=(s:typeof full,i:number)=>s.filter(span=>span.line===i);
  const pts=onLine(full,0);
  near(pts[0]!.positions[0]![0],0);
  near(pts.at(-1)!.positions.at(-1)![0],40);
  near(pts[1]!.positions[0]![1],10);
  near(onLine(half,0)[1]!.positions[0]![1],9.5);
  const junction=pts[2]!.positions[0]!;
  near(junction[1],10,1e-6);
  assert.ok(junction[2]<2 && junction[2]>1.8);
  const baked:MeshFitCurvedSurface={...input,nodes:input.nodes.map((p,i)=>i===1?sample(10,10,1):i===2?sample(...junction):p),
    slideOrigins:[[1,1,[20,11,2]]]};
  const restored=await preview(baked);
  for (const [j,span] of onLine(restored,1).entries()) for(const [k,q] of span.positions.entries()){
    const p=onLine(full,1)[j]!.positions[k]!;
    assert.ok(Math.hypot(q[0]-p[0],q[1]-p[1],q[2]-p[2])<1e-6);
  }
  await assert.rejects(preview({...input,straighten:[0,101]}),/amount/);
  await assert.rejects(preview({...input,straighten:[0,100],nodes:input.nodes.map((p,i)=>i===1?sample(10,9,-2):p)}),/plane/);
  await assert.rejects(preview({...input,straighten:[0,100],nodes:input.nodes.map((p,i)=>i===4?anchor(3,.35):p)}),/misses/);
  await core.mesh.fitCurvedSurface(baked);
  const {scene:copy}=await core.scene.open((await scene.save()).file.base64);
  try { assert.ok((await copy.timeline.replay({branch:"main",after:null})).success); }
  finally {await copy.close();}
});

test("Multiple boundaries leave two openings around a shared crossing and replay", async t => {
  const {core,scene}=await startCore(t,"Two openings");
  const diamond=(x:number):MeshBoundaryPoint[]=>[
    {position:[x,10,0],sharp:true},{position:[x+10,20,0],sharp:true},
    {position:[x,30,0],sharp:true},{position:[x-10,20,0],sharp:true}];
  const input:MeshFitCurvedSurface={sceneId:scene.id,method:"curveNetwork",continuity:"g0",
    boundary:boundary.map(({position:[x,y]})=>({position:[x*1.5,y*2,0],sharp:true})),
    additionalBoundaries:[diamond(15),diamond(45)],
    nodes:[anchor(0,.25),anchor(0,0,1),anchor(2,.75),anchor(2,0,1),anchor(3),anchor(3,0,1),
      anchor(0,.75),anchor(0,0,2),anchor(2,.25),anchor(2,0,2),anchor(1),anchor(1,0,2),
      anchor(1,0,1),sample(30,20,0),anchor(3,0,2),anchor(0),anchor(2)],
    lines:[[0,1],[2,3],[4,5],[7,6],[8,9],[10,11],[12,13,14],[15,13,16]]};
  await assert.rejects(core.mesh.fitCurvedSurface({...input,lines:[...input.lines.slice(0,-1),[15,16]]}),/shared fit point/);
  await assert.rejects(core.mesh.fitCurvedSurface({...input,additionalBoundaries:[diamond(15),diamond(33)]}),
    /Boundaries touch or cross/);
  await assert.rejects(core.mesh.fitCurvedSurface({...input,nodes:[...input.nodes,anchor(0,.2),anchor(2,.8)],
    lines:[...input.lines,[17,18]]}),/guide crosses a boundary/);
  // Make an opening the first loop and enter the crossing before the other guides.
  const reordered=await core.mesh.fitCurvedSurface({...input,continuity:"g1",
    boundary:diamond(15),additionalBoundaries:[input.boundary,diamond(45)],
    nodes:input.nodes.map(node=>node.type==="boundary" ?
      {...node,boundaryIndex:[1,0,2][node.boundaryIndex ?? 0]} : node),
    lines:input.lines.slice().reverse(),draft:{validate:true}},{preview:true});
  assert.ok("revision" in reordered && reordered.fitDraft?.validated);
  const preview=await core.mesh.fitCurvedSurface({...input,draft:{validate:true}},{preview:true});
  assert.ok("revision" in preview && preview.fitDraft?.validated);
  const result=await core.mesh.fitCurvedSurface(input);
  const info=await core.surface.properties(result.newSurfaces![0]!);
  near(info.areaMm2,2000,.001);
  const {scene:copy}=await core.scene.open((await scene.save()).file.base64);
  try {
    const report=await copy.timeline.replay({branch:"main",after:null});
    assert.ok(report.success,JSON.stringify(report));
    near((await core.surface.properties((await copy.bodies.all())[0]!)).areaMm2,2000,.001);
  } finally { await copy.close(); }
});

test("Multiple boundaries wrap a tube between reversed loops without caps", async t => {
  const {core,scene}=await startCore(t,"Tube");
  const ring=(z:number):MeshBoundaryPoint[]=>Array.from({length:8},(_,i)=>{
    const angle=i*Math.PI/4;
    return {position:[10*Math.cos(angle),(z?-10:10)*Math.sin(angle),z]};
  });
  const input:MeshFitCurvedSurface={sceneId:scene.id,method:"curveNetwork",continuity:"g1",
    boundary:ring(0),additionalBoundaries:[ring(20)],
    nodes:[0,2,4,6].flatMap(i=>[anchor(i,0),anchor((8-i)%8,0,1)]),lines:[[0,1],[3,2],[4,5],[7,6]]};
  await assert.rejects(core.mesh.fitCurvedSurface({...input,nodes:input.nodes.slice(0,2),lines:[[0,1]]}),
    (e:CoreError)=>!!e.details?.fitDiagnostics?.collapsePoints?.length);
  const result=await core.mesh.fitCurvedSurface(input);
  const info=await core.surface.properties(result.newSurfaces![0]!);
  assert.equal(info.freeEdges,8);
  near(info.areaMm2,400*Math.PI,15);
});

test("Multiple boundaries can stitch an entire second loop including its closing edge", async t => {
  const {core,scene}=await startCore(t,"Linked opening");
  const sceneId=scene.id;
  const square:MeshBoundaryPoint[]=boundary.map(({position:[x,y]})=>({position:[x/2+10,y+10,0],sharp:true}));
  const source=(await core.mesh.fitFlatSurface({sceneId,boundary:square})).newSurfaces![0]!;
  const {edges,edgePoints}=await scene.getProxyFor(source);
  const at=(i:number,p:MeshBoundaryPoint)=>Math.hypot(edgePoints[3*i]!-p.position[0],edgePoints[3*i+1]!-p.position[1])<1e-6;
  for (const [i,p] of square.entries()) {
    const q=square[(i+1)%4]!;
    const e=edges.find(e=>{
      const a=e.firstPoint,b=a+e.pointCount-1;
      return at(a,p)&&at(b,q) || at(b,p)&&at(a,q);
    })!;
    p.edgeToNext={curve:{type:"edge",edge:e.edge},reversed:!at(e.firstPoint,p),continuity:"g1"};
  }
  const input:MeshFitCurvedSurface={sceneId,method:"curveNetwork",continuity:"g1",
    boundary:boundary.map(({position:[x,y]})=>({position:[x,y*2,0],sharp:true})),
    additionalBoundaries:[square],nodes:[0,1,2,3].flatMap(i=>[anchor(i,0),anchor(i,0,1)]),
    lines:[[0,1],[2,3],[4,5],[6,7]]};
  await assert.rejects(core.mesh.fitCurvedSurface({...input,method:"pointFitting"}),/Curve network/);
  await assert.rejects(core.mesh.fitCurvedSurface({...input,nodes:[anchor(3,0,2),...input.nodes.slice(1)]}),/Invalid location/);
  const base=await core.mesh.fitCurvedSurface({...input,draft:{validate:false}},{preview:true});
  assert.ok("revision" in base && base.fitDraft?.panels.length===4);
  const split=await core.mesh.fitCurvedSurface({...input,nodes:[...input.nodes,sample(5,5,0),sample(35,5,0)],
    lines:[[0,8,1],[2,9,3],[4,5],[6,7],[8,9]],draft:{validate:true,baseRevision:base.revision}},{preview:true});
  assert.ok("revision" in split && split.fitDraft?.validated && split.fitDraft.panels.length===5);
  assert.ok(split.fitDraft.panels.some(p=>!p.positions && base.fitDraft!.panels.some(q=>q.id===p.id)));
  const result=await core.mesh.fitCurvedSurface(input);
  const info=await core.surface.properties(result.newSurfaces![0]!);
  near(info.areaMm2,1200,.001);
  assert.equal(info.freeEdges,8);
  const stitch=await core.surface.stitch({sceneId,bodies:[source,result.newSurfaces![0]!]});
  const joined=await core.surface.properties(stitch.newSurfaces![0]!);
  assert.equal(joined.freeEdges,4);
  near(joined.areaMm2,1600,.001);
});

test("Linked boundary edges stitch across a split span and survive replay", async t => {
  const {core,scene} = await startCore(t,"Linked boundary");
  const sceneId=scene.id;
  const base=await core.mesh.fitFlatSurface({sceneId,boundary:[boundary[0]!,
    {position:[10,0,0],sharp:true},{position:[30,0,0],sharp:true},...boundary.slice(1)]});
  const source=base.newSurfaces![0]!;
  const proxy=await scene.getProxyFor(source);
  const chain:MeshBoundaryPoint[]=[];
  for (const x of [40,30,10]) {
    const e=proxy.edges.find(e=>{
      const a=e.firstPoint*3,b=(e.firstPoint+e.pointCount-1)*3;
      return !proxy.edgePoints[a+1] && !proxy.edgePoints[b+1] && Math.max(proxy.edgePoints[a]!,proxy.edgePoints[b]!)===x;
    })!;
    chain.push({position:[x,.02,0],edgeToNext:{curve:{type:"edge",edge:e.edge},
      reversed:proxy.edgePoints[e.firstPoint*3]!==x}});
  }
  const rim:MeshBoundaryPoint[]=[...chain,{position:[0,0,0]}, {position:[0,-20,0],sharp:true},{position:[40,-20,0],sharp:true}];
  const input:MeshFitCurvedSurface={sceneId,boundary:rim,method:"curveNetwork",smoothing:80,
    nodes:[anchor(1),anchor(4)],lines:[[0,1]]};
  await assert.rejects(core.mesh.fitCurvedSurface({...input,offset:1}),/zero offset/);
  await assert.rejects(core.mesh.fitCurvedSurface({...input,method:"pointFitting"}),/Curve network/);
  await assert.rejects(core.mesh.fitCurvedSurface({...input,boundary:[rim[0]!,rim[2]!,...rim.slice(3)]}),/shared endpoint/);
  // This flat return used to invert near the concave turn at (37,-1.8).
  // A valid sheet must keep the same normal on both sides of the guide.
  const tapered=await core.mesh.fitCurvedSurface({...input,smoothing:0,continuity:"g1",
    boundary:[...chain.map(p=>({...p,edgeToNext:{...p.edgeToNext!,continuity:"g0" as const}})),
      {position:[0,0,0]},{position:[2,-3.6,0]},{position:[12,-6,0]},{position:[32,-5.1,0]},
      {position:[36,-3.9,0]},{position:[37,-1.8,0]}],
    nodes:[anchor(0,.55),sample(34.5,-3,0),anchor(6,.3)],lines:[[0,1,2]],draft:{validate:true}},{preview:true});
  assert.ok("revision" in tapered && tapered.fitDraft?.validated && tapered.fitDraft.panels.length===2);
  for (const panel of tapered.fitDraft.panels) {
    assert.ok(panel.normals?.length);
    for (const [x,y,z] of panel.normals) near(Math.hypot(x,y,z-1),0);
  }
  const preview=await core.mesh.fitCurvedSurface(input,{preview:true});
  assert.ok("revision" in preview);
  const fit=await core.mesh.fitCurvedSurface(input);
  assert.ok("id" in fit && fit.operation.type==="meshFitCurvedSurface");
  const ref=fit.operation.inputs.boundary[0]!.edgeToNext!.curve;
  assert.ok(ref.type==="edge" && ref.faces?.length===1 && ref.edge.boundary);
  near((await core.surface.properties(fit.newSurfaces![0]!)).areaMm2,800,.0001);
  const join=await core.surface.stitch({sceneId,bodies:[source,fit.newSurfaces![0]!]});
  near((await core.surface.properties(join.newSurfaces![0]!)).areaMm2,1600,.0001);
  const files=unzipSync(Buffer.from((await scene.save()).file.base64,"base64"));
  for (const key of Object.keys(files))
    if (key==="scene.json" || key==="references.json" || key.startsWith("brep/")) delete files[key];
  const {scene:copy}=await core.scene.open(Buffer.from(zipSync(files)).toString("base64"));
  try {
    const report=await copy.timeline.replay({branch:"main",after:null});
    assert.ok(report.success,JSON.stringify(report));
    assert.equal((await copy.bodies.all()).length,1);
  } finally { await copy.close(); }
});

test("Linked boundary continuity constrains a bowed sheet independently of Guide join", async t => {
  const {core,scene}=await startCore(t,"Edge continuity");
  const sceneId=scene.id;
  const source=(await core.mesh.fitFlatSurface({sceneId,boundary})).newSurfaces![0]!;
  const {edges,edgePoints}=await scene.getProxyFor(source);
  const edge=edges.find(e=>!edgePoints[e.firstPoint*3+1] && !edgePoints[(e.firstPoint+e.pointCount-1)*3+1])!;
  const rim:MeshBoundaryPoint[]=[{position:[40,0,0]}, {position:[0,0,0]},
    {position:[0,-20,0],sharp:true},{position:[40,-20,0],sharp:true}];
  const input:MeshFitCurvedSurface={sceneId,boundary:rim,method:"curveNetwork",smoothing:80,
    nodes:[anchor(1),sample(20,-10,3),anchor(3)],lines:[[0,1,2]]};
  let editFeature:string|undefined;
  for (const continuity of ["g0","g1","g2"] as const) {
    rim[0]!.edgeToNext={curve:{type:"edge",edge:edge.edge},reversed:!edgePoints[edge.firstPoint*3],continuity};
    const fit=await core.mesh.fitCurvedSurface(input,editFeature ? {editFeature} : {});
    assert.ok("id" in fit);
    editFeature=fit.id;
    const proxy=await scene.getProxyFor(fit.newSurfaces![0]!);
    const nets=await Promise.all(proxy.faces.map(f=>core.surface.controlNet(f.face)));
    const net=nets.find(({net})=>Math.abs(net.poles[net.v-1]![1])<1e-6)!.net;
    const height=(j:number)=>Math.max(...net.poles.filter((_,i)=>i%net.v===net.v-j).map(p=>Math.abs(p[2])));
    near(height(1),0);
    assert.ok(height(4)>1e-4);
    if (continuity==="g0") assert.ok(height(2)>1e-4);
    else near(height(2),0,1e-6);
    if (continuity==="g2") near(height(3),0,1e-6);
  }
  const transverse={...input,nodes:[anchor(0),sample(20,-10,4),anchor(2)]};
  const adjusted=await core.mesh.fitCurvedSurface({...transverse,draft:{validate:true}},{editFeature,preview:true});
  assert.ok("revision" in adjusted && adjusted.fitDraft?.validated);
  near(adjusted.maxPointErrorMm!,0,1e-6);
  // A T-junction must still split at the shared pick, past the new G2 knots.
  const branch=await core.mesh.fitCurvedSurface({...transverse,nodes:[...transverse.nodes,anchor(1)],
    lines:[[2,1,0],[3,1]],continuity:"g0",draft:{validate:true}},{editFeature,preview:true})
    .catch((e:CoreError)=>assert.fail(JSON.stringify({error:e.message,marks:e.details?.fitDiagnostics?.collapsePoints})));
  assert.ok("revision" in branch && branch.fitDraft?.validated && branch.fitDraft.panels.length===3);
  const conflict={...input,nodes:[anchor(0),sample(20,0,4),anchor(2)]};
  await assert.rejects(core.mesh.fitCurvedSurface({...conflict,draft:{validate:false}},{editFeature,preview:true}), (e:CoreError)=>
    /tangent plane/.test(e.message) && !!e.details?.fitDiagnostics?.collapsePoints.length);
  rim[0]!.edgeToNext!.continuity="g0";
  const retry=await core.mesh.fitCurvedSurface({...conflict,draft:{validate:true}},{editFeature,preview:true});
  assert.ok("revision" in retry && retry.fitDraft?.validated);
  await scene.discardPreview();
  const fit=await core.mesh.fitCurvedSurface(conflict,{editFeature});
  const stitched=await core.surface.stitch({sceneId,bodies:[source,fit.newSurfaces![0]!]});
  assert.equal(stitched.newSurfaces!.length,1);
});

test("Linked boundary steers both rim ends and four transverse guides without moving picks", async t=>{
  const {core,scene}=await startCore(t,"Scanned strip");
  const sceneId=scene.id;
  const base=await core.mesh.fitCurvedSurface({sceneId,boundary,method:"curveNetwork",
    nodes:[anchor(0,.25),anchor(2,.75),anchor(0,.75),anchor(2,.25)],lines:[[0,1],[2,3]]});
  const source=base.newSurfaces![0]!;
  const {edges,edgePoints}=await scene.getProxyFor(source);
  const rim:MeshBoundaryPoint[]=[];
  for (const x of [40,30,10]) {
    const e=edges.find(e=>{
      const a=e.firstPoint*3,b=(e.firstPoint+e.pointCount-1)*3;
      return !edgePoints[a+1] && !edgePoints[b+1] && Math.max(edgePoints[a]!,edgePoints[b]!)===x;
    })!;
    rim.push({position:[x,0,0],edgeToNext:{curve:{type:"edge",edge:e.edge},
      reversed:edgePoints[e.firstPoint*3]!==x,continuity:"g1"}});
  }
  rim.push({position:[0,0,0]}, {position:[0,-8,2],sharp:true},{position:[40,-8,2.5],sharp:true});
  const input:MeshFitCurvedSurface={sceneId,boundary:rim,method:"curveNetwork",smoothing:80,
    nodes:[anchor(0,.4),sample(36,-4,1),anchor(4,.9), anchor(4,.6),sample(24,-4,.7),anchor(1,.3),
      anchor(1,.8),sample(14,-4,.6),anchor(4,.35), anchor(2,.5),sample(5,-4,.8),anchor(4,.125)],
    lines:[[0,1,2],[3,4,5],[6,7,8],[9,10,11]]};
  for (const continuity of ["g0","g1"] as const) {
    input.continuity=continuity;
    for (const order of ["g0","g1","g2"] as const) {
      for (const point of rim) if (point.edgeToNext) point.edgeToNext.continuity=order;
      const draft=await core.mesh.fitCurvedSurface({...input,draft:{validate:false}},{preview:true});
      assert.ok("revision" in draft && draft.fitDraft?.panels.length===5);
      const spans=draft.fitDraft.adjustedSpans ?? [];
      assert.equal(spans.length,order==="g0" ? 0 : 6);
      for (const {line,segment,positions} of spans) {
        const high=line===undefined ? segment===5 : line===1;
        const samples=high ? positions.slice().reverse() : positions;
        near(samples[0]![2],0);
        // One-sided first and second derivatives on the first cubic interval.
        const a=samples[0]![2],b=samples[1]![2],c=samples[2]![2],d=samples[3]![2];
        near(-11*a+18*b-9*c+2*d,0,1e-8);
        if (order==="g2") near(2*a-5*b+4*c-d,0,1e-8);
        if (line!==undefined) {
          const node=input.nodes[input.lines[line]![1]!]!;
          assert.ok(node.type==="point");
          near(samples.at(-1)![2],node.position[2]);
        }
      }
      const checked=await core.mesh.fitCurvedSurface({...input,draft:{baseRevision:draft.revision,validate:true}},{preview:true});
      assert.ok("revision" in checked && checked.fitDraft?.validated);
      near(checked.maxPointErrorMm!,0,1e-6);
    }
  }
  const fit=await core.mesh.fitCurvedSurface(input);
  const join=await core.surface.stitch({sceneId,bodies:[source,fit.newSurfaces![0]!]});
  assert.equal(join.newSurfaces!.length,1);
  const report=await scene.timeline.replay({branch:"main",after:null});
  assert.ok(report.success,JSON.stringify(report));
  assert.equal((await scene.bodies.all()).length,1);
});

for (const variant of ["sharp","rounded","four guides","tapered"] as const) test({
  sharp:"Linked boundary follows three curved panels of an earlier fit",
  rounded:"Linked boundary follows three curved panels with rounded ends and one guide",
  "four guides":"Linked boundary follows three curved panels with rounded ends and four guides",
  tapered:"Linked boundary and off-center G1 guide preserve both joins on a tapered strip",
}[variant], async t=>{
  const rounded=variant!=="sharp";
  const {core,scene}=await startCore(t,"Adjacent scan fits");
  const sceneId=scene.id;
  const base=await core.mesh.fitCurvedSurface({sceneId,method:"curveNetwork",smoothing:70,
    boundary:[{position:[0,0,0],sharp:!rounded},{position:[10,0,1.5]},{position:[30,0,3.2]},{position:[40,0,0],sharp:!rounded},
      {position:[40,20,4],sharp:true},boundary[3]!],
    nodes:[anchor(1,0),sample(10,10,2),anchor(4,.75),anchor(2,0),sample(30,10,4),anchor(4,.25)],
    lines:[[0,1,2],[3,4,5]]});
  const source=base.newSurfaces![0]!;
  const {edges,edgePoints}=await scene.getProxyFor(source);
  const rim:MeshBoundaryPoint[]=[];
  for (const x of [40,30,10]) {
    const e=edges.find(e=>{
      const a=e.firstPoint*3,b=(e.firstPoint+e.pointCount-1)*3;
      return Math.abs(edgePoints[a+1]!)+Math.abs(edgePoints[b+1]!)<1e-6 &&
        Math.abs(Math.max(edgePoints[a]!,edgePoints[b]!)-x)<1e-5;
    })!;
    rim.push({position:[x,0,0],edgeToNext:{curve:{type:"edge",edge:e.edge},
      reversed:Math.abs(edgePoints[e.firstPoint*3]!-x)>1e-5}});
  }
  rim.push({position:[0,0,0]});
  if (variant==="tapered") {
    rim.push({position:[2,-4.8,.2]},{position:[12,-8,1.8]},{position:[32,-6.8,2.4]},
      {position:[36,-5.2,2]},{position:[37,-2.4,1]});
  } else {
    rim.push({position:[0,-7,1],sharp:true},{position:[12,-8,2]},
      {position:[30,-8,1.9]},{position:[40,-7,0],sharp:true});
  }
  const input:MeshFitCurvedSurface={sceneId,boundary:rim,method:"curveNetwork",continuity:"g0",
    nodes:[anchor(0,.4),sample(36,-4,1),anchor(6,.6), anchor(5,.65),sample(24,-4,2.2),anchor(1,.3),
      anchor(1,.8),sample(14,-4,1.6),anchor(5,.12), anchor(2,.5),sample(5,-4,.8),anchor(4,.42)],
    lines:[[0,1,2],[3,4,5],[6,7,8],[9,10,11]]};
  if (variant==="rounded") {
    input.nodes=[anchor(1),sample(20,-4,2.1),anchor(5)];
    input.lines=[[0,1,2]];
  }
  if (variant==="tapered") {
    input.nodes=[anchor(0,.55),sample(34.5,-4,2),anchor(6,.3)];
    input.lines=[[0,1,2]];
  }
  const joins=variant==="tapered" ? ["g1"] as const : ["g0","g1"] as const;
  for (const continuity of joins) {
    for (const order of ["g0","g1"] as const) {
      for (const point of rim) if (point.edgeToNext) point.edgeToNext.continuity=order;
      const preview=await core.mesh.fitCurvedSurface({...input,continuity,draft:{validate:true}},{preview:true})
        .catch((e:CoreError)=>assert.fail(JSON.stringify({order,continuity,error:e.message,marks:e.details?.fitDiagnostics?.collapsePoints})));
      assert.ok("revision" in preview && preview.fitDraft?.validated);
      if (variant==="tapered") {
        near(preview.maxPointErrorMm!,0,1e-6);
        const [a,b]=preview.fitDraft.panels;
        assert.ok(a?.positions && b?.positions && a.normals && b.normals);
        const stride=Math.sqrt(a.positions.length);
        // The two grids transpose the axes relative to each other for winding.
        for (let i=0; i<stride; ++i) {
          const [x,y,z]=a.positions[i]!, [u,v,w]=b.positions[i*stride]!;
          near(Math.hypot(x-u,y-v,z-w),0,1e-6);
          const [ax,ay,az]=a.normals[i]!, [bx,by,bz]=b.normals[i*stride]!;
          near(Math.hypot(ax-bx,ay-by,az-bz),0,1e-5);
        }
        const reversed=await core.mesh.fitCurvedSurface({...input,continuity,lines:[[2,1,0]],
          draft:{validate:true}},{preview:true});
        assert.ok("revision" in reversed && reversed.fitDraft?.validated);
        near(reversed.maxPointErrorMm!,0,1e-6);
        for (const [i,panel] of reversed.fitDraft.panels.entries()) {
          const original=preview.fitDraft.panels[i]!.positions!;
          panel.positions!.forEach(([x,y,z],j)=>{
            const [u,v,w]=original[j]!;
            near(Math.hypot(x-u,y-v,z-w),0,1e-6);
          });
        }
      }
    }
  }
  if (variant==="four guides" || variant==="tapered") input.continuity="g1";
  const fit=await core.mesh.fitCurvedSurface(input);
  const joined=await core.surface.stitch({sceneId,bodies:[source,fit.newSurfaces![0]!]});
  assert.equal(joined.newSurfaces!.length,1);
  const report=await scene.timeline.replay({branch:"main",after:null});
  assert.ok(report.success,JSON.stringify(report));
  assert.equal((await scene.bodies.all()).length,1);
});

test("Linked boundary follows the smooth corners of a rounded fitted rim in either direction", async t=>{
  const {core,scene}=await startCore(t,"Rounded rim");
  const sceneId=scene.id;
  // The corners of the lower panel split a smooth loop. Both surface
  // derivatives lie along the rim at either end of its long outer edge.
  const base=await core.mesh.fitCurvedSurface({sceneId,method:"curveNetwork",
    boundary:boundary.map(({position})=>({position})),nodes:[anchor(3),anchor(1)],lines:[[0,1]]});
  const source=base.newSurfaces![0]!;
  const {edges,edgePoints}=await scene.getProxyFor(source);
  const edge=edges.find(e=>Math.abs(edgePoints[3*e.firstPoint+1]!)<1e-6 &&
    Math.abs(edgePoints[3*(e.firstPoint+e.pointCount-1)+1]!)<1e-6)!;
  assert.ok(edge && edge.pointCount>2);
  const input:MeshFitCurvedSurface={sceneId,method:"curveNetwork",boundary:[],
    nodes:[anchor(0),sample(20,-10,1),anchor(2)],lines:[[0,1,2]]};
  for (const x of [0,40]) {
    for (const continuity of ["g0","g1","g2"] as const) {
      input.boundary=[{position:[x,0,0],edgeToNext:{curve:{type:"edge",edge:edge.edge},
        reversed:Math.abs(edgePoints[3*edge.firstPoint]!-x)>1e-6,continuity}},
        {position:[40-x,0,0]},{position:[40-x,-18,1],sharp:true},{position:[x,-18,1],sharp:true}];
      const draft=await core.mesh.fitCurvedSurface({...input,draft:{validate:true}},{preview:true});
      assert.ok("revision" in draft && draft.fitDraft?.validated);
      near(draft.maxPointErrorMm!,0,1e-6);
      const ends=draft.fitDraft.adjustedSpans?.filter(s=>s.line===undefined) ?? [];
      assert.equal(ends.length,continuity==="g0" ? 0 : 2);
      for (const {segment,positions} of ends) {
        const [a,b,c,d]=segment===1 ? positions : positions.slice().reverse();
        near(a![0],segment===1 ? 40-x : x,1e-6);
        near(Math.hypot(a![1],a![2]),0,1e-6);
        near(-11*a![2]+18*b![2]-9*c![2]+2*d![2],0,1e-8);
        if (continuity==="g2") near(2*a![2]-5*b![2]+4*c![2]-d![2],0,1e-8);
      }
    }
  }
  const fit=await core.mesh.fitCurvedSurface(input);
  const joined=await core.surface.stitch({sceneId,bodies:[source,fit.newSurfaces![0]!]});
  assert.equal(joined.newSurfaces!.length,1);
  const report=await scene.timeline.replay({branch:"main",after:null});
  assert.ok(report.success,JSON.stringify(report));
  assert.equal((await scene.bodies.all()).length,1);
});

test("Linked boundary at a singular corner distinguishes stable and divergent curvature", async t=>{
  const {core,scene}=await startCore(t,"Singular support");
  const sceneId=scene.id;
  for (const excess of [0,1]) {
    // x=40u-10v, y=20v(u+v), z=x²/400+(4u²+excess)v². Along v=0
    // the normal tends to vertical and z_yy=.02+excess/(200u²).
    const wall=await core.surface.patch({sceneId,net:{u:3,v:3,degreeU:2,degreeV:2,poles:[
      [0,0,0],[-5,0,0],[-10,20,.25+excess],
      [20,0,0],[15,5,-.5],[10,30,excess-.75],
      [40,0,4],[35,10,3],[30,40,6.25+excess]]}});
    const source=wall.newSurfaces![0]!;
    const {edges,edgePoints}=await scene.getProxyFor(source);
    const edge=edges.find(e=>!edgePoints[3*e.firstPoint+1] && !edgePoints[3*(e.firstPoint+e.pointCount-1)+1])!;
    const input:MeshFitCurvedSurface={sceneId,method:"curveNetwork",boundary:[
      {position:[40,0,4],edgeToNext:{curve:{type:"edge",edge:edge.edge},reversed:!edgePoints[3*edge.firstPoint],continuity:"g1"}},
      {position:[0,0,0]},{position:[0,-10,1],sharp:true},{position:[40,-10,5],sharp:true}],
      nodes:[anchor(0),anchor(2)],lines:[[0,1]],draft:{validate:true}};
    const tangent=await core.mesh.fitCurvedSurface(input,{preview:true});
    assert.ok("revision" in tangent && tangent.fitDraft?.validated);
    input.boundary[0]!.edgeToNext!.continuity="g2";
    if (excess) {
      await assert.rejects(core.mesh.fitCurvedSurface(input,{preview:true}),(e:CoreError)=>
        /curvature/i.test(e.message) && !!e.details?.fitDiagnostics?.collapsePoints.length);
    } else {
      const result=await core.mesh.fitCurvedSurface(input,{preview:true});
      assert.ok("revision" in result && result.fitDraft?.validated);
      const p=result.fitDraft.adjustedSpans!.find(s=>s.line===undefined && s.segment===1)!.positions;
      near((2*p[0]![2]-5*p[1]![2]+4*p[2]![2]-p[3]![2])*24**2,2,1e-6);
    }
    await scene.discardPreview();
  }
});

test("Linked boundary bends a two-point guide to match a twisting support", async t=>{
  const {core,scene}=await startCore(t,"Twisted strip");
  const sceneId=scene.id;
  const wall=await core.surface.patch({sceneId,net:{u:3,v:2,degreeU:2,degreeV:1,
    poles:[[0,0,0],[0,20,-4],[20,0,6],[20,20,6],[40,0,0],[40,20,4]]}});
  const source=wall.newSurfaces![0]!;
  const proxy=await scene.getProxyFor(source);
  const edge=proxy.edges.find(e=>e.pointCount>2 && Math.abs(proxy.edgePoints[3*e.firstPoint+1]!)<1e-6)!;
  const input:MeshFitCurvedSurface={sceneId,method:"curveNetwork",boundary:[
    {position:[40,0,0],edgeToNext:{curve:{type:"edge",edge:edge.edge},reversed:!proxy.edgePoints[edge.firstPoint*3]}},
    {position:[0,0,0]},{position:[0,-10,1],sharp:true},{position:[40,-10,-1],sharp:true}],
    nodes:[anchor(2),anchor(0)],lines:[[0,1]]};
  for (const order of ["g0","g1","g2"] as const) {
    input.boundary[0]!.edgeToNext!.continuity=order;
    for (const continuity of ["g0","g1"] as const) {
      const draft=await core.mesh.fitCurvedSurface({...input,continuity,draft:{validate:true}},{preview:true})
        .catch((e:CoreError)=>assert.fail(JSON.stringify({order,continuity,error:e.message,marks:e.details?.fitDiagnostics?.collapsePoints})));
      assert.ok("revision" in draft && draft.fitDraft?.validated);
      const guide=draft.fitDraft.adjustedSpans?.find(s=>s.line===0);
      if (order==="g0") assert.equal(guide,undefined);
      else {
        assert.ok(guide && guide.positions[12]![2]>1.5);
        near(guide.positions[0]![2],0,1e-6);
        near(guide.positions.at(-1)![2],3,1e-6);
      }
    }
  }
  const fit=await core.mesh.fitCurvedSurface(input);
  const joined=await core.surface.stitch({sceneId,bodies:[source,fit.newSurfaces![0]!]});
  assert.equal(joined.newSurfaces!.length,1);
});

test("Linked boundary follows a curved support with G2 at zero offset", async t=>{
  const {core,scene}=await startCore(t,"Curved support");
  const sceneId=scene.id;
  const wall=await core.surface.patch({sceneId,net:{u:3,v:2,degreeU:2,degreeV:1,
    poles:[[0,0,0],[0,20,0],[20,0,6],[20,20,6],[40,0,0],[40,20,0]]}});
  const source=wall.newSurfaces![0]!;
  const proxy=await scene.getProxyFor(source);
  const edge=proxy.edges.find(e=>e.pointCount>2 && Math.abs(proxy.edgePoints[3*e.firstPoint+1]!)<1e-6)!;
  const input:MeshFitCurvedSurface={sceneId,method:"curveNetwork",boundary:[
    {position:[40,0,0],edgeToNext:{curve:{type:"edge",edge:edge.edge},reversed:!proxy.edgePoints[edge.firstPoint*3],continuity:"g2"}},
    {position:[0,0,0]},{position:[0,-20,0],sharp:true},{position:[40,-20,0],sharp:true}],
    nodes:[anchor(1),sample(20,-10,2),anchor(3)],lines:[[0,1,2]]};
  const fit=await core.mesh.fitCurvedSurface(input);
  const sheet=fit.newSurfaces![0]!;
  const output=await scene.getProxyFor(sheet);
  for (const e of output.edges) {
    if (output.faces.filter(f=>f.edgeIds.includes(e.edge.edgeId)).length===1) continue;
    const invalid=structuredClone(input);
    invalid.boundary[0]!.edgeToNext!.curve={type:"edge",edge:e.edge};
    await assert.rejects(core.mesh.fitCurvedSurface(invalid),/free edge/);
  }
  const join=await core.surface.stitch({sceneId,bodies:[source,sheet]});
  assert.equal(join.newSurfaces!.length,1);
});

test("Linked boundary bridges two circular edges with independent joins and cached drafts", async t=>{
  const {core,scene}=await startCore(t,"Circular rims");
  const sceneId=scene.id;
  const bodies=[];
  const rim:MeshBoundaryPoint[]=[];
  for (const y of [0,-20]) {
    const end=y===0 ? 10 : -30;
    const wall=await core.surface.patch({sceneId,net:{u:3,v:2,degreeU:2,degreeV:1,
      poles:[[10,y,0],[10,end,0],[10,y,10],[10,end,10],[0,y,10],[0,end,10]],
      weights:[1,1,Math.SQRT1_2,Math.SQRT1_2,1,1]}});
    const body=wall.newSurfaces![0]!;
    bodies.push(body);
    const proxy=await scene.getProxyFor(body);
    const edge=proxy.edges.find(e=>e.pointCount>2 && proxy.edgePoints[3*e.firstPoint+1]===y)!;
    const x=y===0 ? 10 : 0;
    rim.push({position:[x,y,10-x],edgeToNext:{curve:{type:"edge",edge:edge.edge},
      reversed:proxy.edgePoints[3*edge.firstPoint]!==x,continuity:y===0 ? "g1" : "g0"}},
      {position:[10-x,y,x]});
  }
  const input:MeshFitCurvedSurface={sceneId,boundary:rim,method:"curveNetwork",
    nodes:[anchor(1),sample(Math.sqrt(50),-10,Math.sqrt(50)),anchor(3)],lines:[[0,1,2]]};
  const draft=await core.mesh.fitCurvedSurface({...input,draft:{validate:false}},{preview:true});
  assert.ok("revision" in draft && draft.fitDraft?.rebuilt===2);
  rim[2]!.edgeToNext!.continuity="g1";
  const next=await core.mesh.fitCurvedSurface({...input,draft:{baseRevision:draft.revision,validate:true}},{preview:true});
  assert.ok("revision" in next && next.fitDraft?.validated && next.fitDraft.rebuilt===1);
  const fit=await core.mesh.fitCurvedSurface(input);
  const joined=await core.surface.stitch({sceneId,bodies:[...bodies,fit.newSurfaces![0]!]});
  assert.equal(joined.newSurfaces!.length,1);
});

test("Fit Curved Surface migrates numbered networks and only edits existing point fits", async t => {
  const {core,scene} = await startCore(t,"Guide migration");
  const input:MeshFitCurvedSurface = {sceneId:scene.id,boundary,method:"curveNetwork",
    nodes:[anchor(3),sample(20,10,5),anchor(1)],lines:[[0,1,2]],smoothing:80};
  const points:LegacyCurvedSurface = {sceneId:scene.id,boundary,points:[[20,10,2]]};
  // @ts-expect-error Old scripts cannot create another point-only feature.
  await assert.rejects(core.mesh.fitCurvedSurface(points),/guide lines/);
  const result = await core.mesh.fitCurvedSurface(input);
  assert.ok("id" in result && result.operation.type==="meshFitCurvedSurface");
  await assert.rejects(core.mesh.fitCurvedSurface(points,{editFeature:result.id}),/original command/);
  const expected = await scene.getProxyFor(result.newSurfaces![0]!);
  const files = unzipSync(Buffer.from((await scene.save()).file.base64,"base64"));
  const old = JSON.parse(Buffer.from(files["document.json"]!).toString(),(key,value)=>
    key==="type" && value==="meshFitCurvedSurface" ? "meshFitCurvedSurface2" : value);
  files["document.json"] = Buffer.from(JSON.stringify(old));
  const {scene:copy} = await core.scene.open(Buffer.from(zipSync(files)).toString("base64"));
  try {
    assert.equal((await copy.timeline.list())[0]?.type,"meshFitCurvedSurface");
    assert.ok((await copy.timeline.replay({branch:"main",after:null})).success);
    const restored = await copy.getProxyFor((await copy.bodies.all())[0]!);
    assert.deepEqual(restored.positions,expected.positions);
    assert.deepEqual(restored.triangles,expected.triangles);
    const edit = await core.mesh.fitCurvedSurface({...input,sceneId:copy.id,smoothing:25},{editFeature:result.id});
    assert.ok("id" in edit && edit.id===result.id);
    const saved = unzipSync(Buffer.from((await copy.save()).file.base64,"base64"));
    assert.doesNotMatch(Buffer.from(saved["document.json"]!).toString(),/meshFitCurvedSurface2/);
  } finally { await copy.close(); }
});

test("A tight guide bend warns without blocking, but a crossing has a verified 3D trace", async t => {
  const {core,scene} = await startCore(t,"Tight returns");
  const strip = (profile: [number,number][]): MeshFitCurvedSurface => ({
    sceneId:scene.id,
    boundary:[-5,5].flatMap(y=>(y<0 ? profile : [...profile].reverse()).map(([x,z],i): MeshBoundaryPoint =>
      ({position:[x,y,z],sharp:i === 0 || i === profile.length-1}))),
    nodes:[anchor(2,0),anchor(2*profile.length-3,0)], lines:[[0,1]],
  });
  const crossing = strip([[0,0],[10,10],[0,10],[10,0]]);
  for (const preview of [true,false]) {
    await assert.rejects(core.mesh.fitCurvedSurface(crossing,{preview}), (error: unknown) => {
      assert.ok(error instanceof CoreError && error.message.includes("intersects itself"));
      const details = error.details?.fitDiagnostics;
      assert.ok(details && details.rejectedTriangles.length > 0);
      assert.equal(details.collapsePoints.length,0);
      assert.equal(details.intersections.length,1);
      const path = details.intersections[0]!;
      assert.ok(path.length > 2);
      near(Math.abs(path[0]![1]-path.at(-1)![1]),10,.001);
      for (const [x,,z] of path) {
        near(x,5,.03);
        near(z,4.4,.03);
      }
      return true;
    });
  }
  assert.deepEqual(await scene.timeline.list(),[]);
  assert.deepEqual(await scene.bodies.all(),[]);

  const hairpin = strip([[0,0],[9,0],[10,.2],[9,.4],[0,.4]]);
  const preview = await core.mesh.fitCurvedSurface(hairpin,{preview:true});
  assert.ok("revision" in preview && preview.fitDiagnostics);
  const warning = preview.fitDiagnostics;
  assert.ok(warning.tightBendTriangles.length > 0 && warning.tightBendTriangles.every(([x])=>x>9));
  assert.deepEqual(warning.intersections,[]);
  assert.deepEqual(warning.collapsePoints,[]);
  assert.deepEqual(warning.rejectedTriangles,[]);
  const proxy = await scene.getProxyFor(preview.newSurfaces![0]!,{preview:true,revision:preview.revision});
  assert.equal(proxy.faces.length,1);
  const applied = await core.mesh.fitCurvedSurface(hairpin);
  const body = await core.surface.properties(applied.newSurfaces![0]!);
  assert.equal(body.faces,1);
  assert.ok(body.areaMm2 > 200 && body.areaMm2 < 210);
  assert.equal((await scene.timeline.list()).length,1);
});

test("Fit Curved Surface locates a collapse and offset reversal and recovers after editing", async t => {
  const {core,scene} = await startCore(t,"Guide diagnostics");
  const bow = {sceneId:scene.id,boundary:[boundary[0]!,boundary[2]!,boundary[3]!,boundary[1]!],
    nodes:[anchor(0,.25),anchor(2,.75)],lines:[[0,1]]};
  await assert.rejects(core.mesh.fitCurvedSurface(bow,{preview:true}), (error: unknown) => {
    assert.ok(error instanceof CoreError && error.message.includes("collapses"));
    const details = error.details?.fitDiagnostics;
    assert.ok(details && details.rejectedTriangles.length > 0 && details.collapsePoints.length > 0);
    for (const [x,y,z] of details.collapsePoints) {
      near(x,20);
      near(y,10);
      near(z,0);
    }
    assert.deepEqual(details.intersections,[]);
    return true;
  });
  const cap = {sceneId:scene.id,boundary,
    nodes:[anchor(3),sample(10,10,3),sample(20,10,5),sample(30,10,3),anchor(1),anchor(0),anchor(2)],
    lines:[[0,1,2,3,4],[5,2,6]]};
  await assert.rejects(core.mesh.fitCurvedSurface({...cap,offset:-30},{preview:true}), (error: unknown) => {
    assert.ok(error instanceof CoreError && error.message.includes("offset reverses"));
    const details = error.details?.fitDiagnostics;
    assert.ok(details && details.reversedTriangles.length > 0 && details.rejectedTriangles.length > 0);
    return true;
  });
  const valid = await core.mesh.fitCurvedSurface({...cap,offset:1},{preview:true});
  assert.ok("revision" in valid && !valid.fitDiagnostics);
  await scene.discardPreview();
  assert.deepEqual(await scene.timeline.list(),[]);
  assert.deepEqual(await scene.bodies.all(),[]);
});

test("Fit Curved Surface preserves shared junctions and uses the guide shape between picks", async t => {
  const {core,scene} = await startCore(t,"Guide network");
  const input: MeshFitCurvedSurface = {
    sceneId:scene.id, boundary, nodes:[anchor(3),sample(10,10,3),sample(20,10,5),sample(30,10,3),anchor(1),anchor(0),anchor(2)],
    lines:[[0,1,2,3,4],[5,2,6]],
  };
  const measure = async (args:MeshFitCurvedSurface) => {
    const draft = await core.mesh.fitCurvedSurface(args,{preview:true});
    assert.ok("revision" in draft && draft.operation.type === "meshFitCurvedSurface");
    const proxy = await scene.getProxyFor(draft.newSurfaces![0]!,{preview:true,revision:draft.revision});
    assert.equal(proxy.faces.length,1);
    const z = proxy.positions.filter((_,i)=>i%3===2);
    return {peak:Math.max(...z),low:Math.min(...z),error:draft.maxPointErrorMm!};
  };
  const exact = await measure(input);
  assert.ok(exact.error < 1e-5);
  const smooth = await measure({...input,smoothing:90});
  assert.ok(smooth.error < 1e-5);
  const relaxed = await measure({...input,smoothing:90,preservePoints:false});
  assert.ok(relaxed.error > .01);
  near(relaxed.peak,5,.01);
  const normal = await measure({...input,offset:"1 mm"});
  near(normal.peak,6,.01);
  assert.ok(normal.low > .5);
  const radial = await measure({...input,offset:"1 mm",offsetMode:"radial"});
  near(radial.peak,6,.01);
  near(radial.low,-11/Math.sqrt(7*7*500+121),.001);
  await scene.discardPreview();

  // Adding a straight cross section without adding any interior picks
  // must still alter the shape.
  const plain = {sceneId:scene.id,boundary,nodes:[anchor(3),sample(20,10,5),anchor(1)],lines:[[0,1,2]]};
  const first = await core.mesh.fitCurvedSurface(plain);
  const second = await core.mesh.fitCurvedSurface({...plain,nodes:[...plain.nodes,anchor(0,.15),anchor(2,.85)],lines:[[0,1,2],[3,4]]});
  const area1 = (await core.surface.properties(first.newSurfaces![0]!)).areaMm2;
  const area2 = (await core.surface.properties(second.newSurfaces![0]!)).areaMm2;
  assert.ok(Math.abs(area1-area2) > 1);
});

test("Fit Curved Surface validates references, supports straight lines and signed offsets", async t => {
  const {core,scene} = await startCore(t,"Straight guides");
  const input:MeshFitCurvedSurface = {sceneId:scene.id,boundary,nodes:[anchor(3),anchor(1)],lines:[[0,1]]};
  for (const lines of [[],[[0]],[[1,0,1]],[[0,2]],[[0,1,2]]])
    await assert.rejects(core.mesh.fitCurvedSurface({...input,lines}));
  for (const nodes of [[anchor(0),anchor(0)],[anchor(1),anchor(5)],[anchor(0,-1),anchor(2)],[anchor(1),anchor(3),anchor(2)]])
    await assert.rejects(core.mesh.fitCurvedSurface({...input,nodes}));
  await assert.rejects(core.mesh.fitCurvedSurface({...input,smoothing:101}));
  assert.deepEqual(await scene.timeline.list(),[]);
  assert.deepEqual(await scene.bodies.all(),[]);
  const straight = await core.mesh.fitCurvedSurface({...input,offset:-2});
  assert.ok("id" in straight);
  const proxy = await scene.getProxyFor(straight.newSurfaces![0]!);
  proxy.positions.filter((_,i)=>i%3===2).forEach(z=>near(z,-2));
  const edited = await core.mesh.fitCurvedSurface({...input,offset:-1,offsetMode:"radial"},{editFeature:straight.id});
  assert.ok("id" in edited && edited.id === straight.id);
  near((await core.surface.properties((await scene.bodies.all())[0]!)).areaMm2,800*(1-1/Math.sqrt(500))**2,.001);
});

test("A crossing-guide cap stitches, undoes and replays without the source scans or cached geometry", async t => {
  const {core,scene} = await startCore(t,"Network cap");
  const sceneId = scene.id;
  const {lines} = await rectangle(scene,[0,0],[40,20]);
  const walls = await core.surface.extrude({sceneId,profile:{curves:lines.map(curve=>({type:"sketch",curve}))},distance:10});
  const floor = await core.mesh.fitFlatSurface({sceneId,boundary});
  const cap = await core.mesh.fitCurvedSurface({
    sceneId,boundary:boundary.map(({position:[x,y]})=>({position:[x,y,10],sharp:true})),
    nodes:[anchor(3),sample(20,10,15),anchor(1),anchor(0),anchor(2)],lines:[[0,1,2],[3,1,4]],smoothing:40,
  });
  assert.ok("id" in cap && cap.operation.type==="meshFitCurvedSurface");
  const stitched = await core.surface.stitch({sceneId,bodies:[floor,walls,cap].map(f=>f.newSurfaces![0]!),tolerance:.000001});
  const expected = await volume(await scene.bodies.get(stitched.newSolids[0]!.id));
  assert.ok(expected > 8000 && expected < 12000);
  await scene.history.undo();
  assert.equal((await scene.bodies.all()).length,3);
  await scene.history.redo();
  const files = unzipSync(Buffer.from((await scene.save()).file.base64,"base64"));
  for (const key of Object.keys(files))
    if (key==="scene.json" || key==="references.json" || key.startsWith("brep/")) delete files[key];
  const {scene:copy} = await core.scene.open(Buffer.from(zipSync(files)).toString("base64"));
  try {
    const report = await copy.timeline.replay({branch:"main",after:null});
    assert.ok(report.success,JSON.stringify(report));
    const bodies = await copy.bodies.all();
    assert.equal(bodies.length,1);
    near(await volume(await copy.bodies.get(bodies[0]!.id)),expected,.001);
  } finally { await copy.close(); }
});

test("A normal offset on a smooth 240 degree guide network has displayable edges", async t => {
  const {core,scene} = await startCore(t,"Smooth offset");
  const point = (i:number,y:number): [number,number,number] => [10*Math.sin(i*Math.PI/6),y,10*Math.cos(i*Math.PI/6)];
  const rim:MeshBoundaryPoint[] = [], nodes:MeshGuideNode[] = [], lines:number[][] = [];
  for (const sign of [-1,1]) for (let i=0;i<9;i++) rim.push({position:point(sign*(4-i),sign*15)});
  for (const y of [-8,1,7]) {
    const line = [nodes.length];
    nodes.push(anchor(17,(15-y)/30));
    for (let i=-3;i<=3;i++) {
      line.push(nodes.length);
      nodes.push(sample(...point(i,y)));
    }
    line.push(nodes.length);
    nodes.push(anchor(8,(15+y)/30));
    lines.push(line);
  }
  for (const j of [2,4,6]) {
    lines.push([nodes.length,j,j+9,j+18,nodes.length+1]);
    nodes.push(anchor(j,0),anchor(17-j,0));
  }
  const input = {sceneId:scene.id,boundary:rim,nodes,lines,offset:.5,smoothing:65};
  const draft = await core.mesh.fitCurvedSurface(input,{preview:true});
  assert.ok("revision" in draft && draft.maxPointErrorMm! < 1e-5);
  const proxy = await scene.getProxyFor(draft.newSurfaces![0]!,{preview:true,revision:draft.revision});
  assert.equal(proxy.edges.length,4);
  const xyz = proxy.positions;
  let checked = 0;
  for (let i=0;i<xyz.length;i+=3) {
    if (Math.abs(xyz[i+1]!)>7 || xyz[i+2]! < 4) continue;
    near(Math.hypot(xyz[i]!,xyz[i+2]!),10.5,.15);
    checked++;
  }
  assert.ok(checked > 10);
  await scene.discardPreview();
  // Same overhanging geometry in exact mode. A projected overlap is
  // harmless. Both sides of every normal-offset seam must still meet.
  const grid = await core.mesh.fitCurvedSurface({...input,method:"curveNetwork",smoothing:80},{preview:true});
  assert.ok("revision" in grid && grid.maxPointErrorMm! < 1e-6);
  const sheet = await scene.getProxyFor(grid.newSurfaces![0]!,{preview:true,revision:grid.revision});
  assert.equal(sheet.faces.length,16);
  assert.equal(sheet.edges.length,40);
  await scene.discardPreview();
});

test("Curve network preserves the full overhanging guide and the G1 control rows at 80% smoothing", async t => {
  const {core,scene} = await startCore(t,"Guide seam");
  const input: MeshFitCurvedSurface = {sceneId:scene.id,boundary, method:"curveNetwork",
    nodes:[anchor(3),sample(20,-10,21),anchor(1)],lines:[[0,1,2]]};
  const areas: number[] = [];
  for (const [smoothing,reverse] of [[0,false],[80,false],[80,true]] as const) {
    const args = {...input,smoothing,lines:reverse ? [[2,1,0]] : input.lines};
    const draft = await core.mesh.fitCurvedSurface(args,{preview:true});
    assert.ok("revision" in draft && draft.maxPointErrorMm! < 1e-6);
    const fitted = await core.mesh.fitCurvedSurface(args);
    assert.ok("id" in fitted && fitted.operation.type === "meshFitCurvedSurface");
    assert.equal(fitted.newSurfaces!.length,1);
    const body = fitted.newSurfaces![0]!;
    const properties = await core.surface.properties(body);
    areas.push(properties.areaMm2);
    assert.equal(properties.faces,2);
    assert.equal(properties.freeEdges,6);
    const proxy = await scene.getProxyFor(body);
    assert.equal(proxy.edges.length,7);
    // Two equal chords give a known cubic on either side of the pick.
    // Check between markers, where sampling the curve as soft constraints would deviate.
    const seam = proxy.edges.find(e => e.pointCount > 2)!;
    assert.ok(seam.pointCount > 5);
    for (let i=seam.firstPoint; i<seam.firstPoint+seam.pointCount; ++i) {
      const x = proxy.edgePoints[3*i]!;
      const u = Math.min(x,40-x)/20;
      const h = u+u*u-u*u*u;
      near(proxy.edgePoints[3*i+1]!,10-20*h,1e-5);
      near(proxy.edgePoints[3*i+2]!,21*h,1e-5);
    }
    const nets = await Promise.all(proxy.faces.map(f=>core.surface.controlNet(f.face)));
    const a = nets[0]!.net, b = nets[1]!.net;
    assert.deepEqual(a.knotsU,b.knotsU);
    assert.deepEqual(a.knotsV,b.knotsV);
    // The symmetric sides have equal speed, so opposite derivative
    // controls prove tangency along the entire spline, including knot spans.
    for (let i=0; i<a.u; ++i) {
      const p = i*a.v;
      for (let axis=0; axis<3; ++axis) {
        near(a.poles[p]![axis]!,b.poles[p]![axis]!);
        near(a.poles[p+1]![axis]!+b.poles[p+1]![axis]!,2*a.poles[p]![axis]!);
      }
    }
  }
  assert.ok(Math.abs(areas[1]!-areas[0]!)>.01);
  near(areas[1]!,areas[2]!,.001);
});

test("Curve network handles arbitrary rim anchors, guide corners, offsets and method validation", async t => {
  const {core,scene} = await startCore(t,"Guide method");
  const flat: MeshFitCurvedSurface = {sceneId:scene.id,boundary,method:"curveNetwork",
    nodes:[anchor(3,.25),anchor(1,.75)],lines:[[0,1]]};
  const corners = {...flat,nodes:[anchor(0,0),anchor(2,0)]};
  await assert.rejects(core.mesh.fitCurvedSurface(corners),/G1/);
  await assert.rejects(core.mesh.fitCurvedSurface({...flat,continuity:"g2"}),/G0 or G1/);
  await assert.rejects(core.mesh.fitCurvedSurface({...flat,lines:[[0,1],[1,0]]}),/distinct/);
  await assert.rejects(core.mesh.fitCurvedSurface({...flat,nodes:[anchor(3),sample(5,5,5)]}),/boundary/);
  await assert.rejects(core.mesh.fitCurvedSurface({...flat,nodes:[anchor(3,1),anchor(0,0)]}),/distinct/);
  await assert.rejects(core.mesh.fitCurvedSurface({...flat,nodes:[anchor(3),sample(20,30,0),anchor(1)],lines:[[0,1,2]]},
    {preview:true}), (e:unknown)=> {
    assert.ok(e instanceof CoreError && e.details?.fitDiagnostics?.collapsePoints.length);
    assert.ok(e.details.fitDiagnostics.rejectedTriangles.length>0);
    return true;
  });
  assert.deepEqual(await scene.timeline.list(),[]);
  const diagonal = await core.mesh.fitCurvedSurface({...corners,continuity:"g0"});
  near((await core.surface.properties(diagonal.newSurfaces![0]!)).areaMm2,800);
  const smooth = {...flat,boundary:boundary.map(({position})=>({position})),smoothing:80,
    nodes:[anchor(3),{...sample(20,10,5),sharp:true},anchor(1)],lines:[[0,1,2]]};
  const smoothFit = await core.mesh.fitCurvedSurface(smooth);
  assert.equal((await core.surface.properties(smoothFit.newSurfaces![0]!)).faces,2);
  for (const offset of [-2,2]) {
    const shifted = await core.mesh.fitCurvedSurface({...flat,offset});
    const proxy = await scene.getProxyFor(shifted.newSurfaces![0]!);
    assert.equal(proxy.faces.length,2);
    proxy.positions.filter((_,i)=>i%3===2).forEach(z=>near(z,offset));
  }
  const radial = await core.mesh.fitCurvedSurface({...flat,offsetMode:"radial",offset:1});
  assert.ok((await core.surface.properties(radial.newSurfaces![0]!)).areaMm2>800);
  const legacy = await core.mesh.fitCurvedSurface({...flat,method:undefined});
  assert.equal((await core.surface.properties(legacy.newSurfaces![0]!)).faces,1);
  assert.ok("id" in legacy);
  const changed = await core.mesh.fitCurvedSurface(flat,{editFeature:legacy.id});
  assert.ok("id" in changed && changed.id===legacy.id);
  assert.equal((await core.surface.properties((await scene.bodies.all()).at(-1)!)).faces,2);
});

for (const faces of [2,3,4]) test(`A ${faces}-face guide cap stitches into a solid and replays without cached shapes`, async t => {
  const {core,scene} = await startCore(t,"Guide cap");
  const sceneId = scene.id;
  const {lines} = await rectangle(scene,[0,0],[40,20]);
  const walls = await core.surface.extrude({sceneId,profile:{curves:lines.map(curve=>({type:"sketch",curve}))},distance:10});
  const floor = await core.mesh.fitFlatSurface({sceneId,boundary});
  const lid = await core.mesh.fitCurvedSurface({sceneId,method:"curveNetwork",continuity:"g1",smoothing:80,
    boundary:boundary.map(({position:[x,y]})=>({position:[x,y,10],sharp:true})),
    nodes:[anchor(3),sample(20,10,15),anchor(1),anchor(0),anchor(2)].slice(0,faces+1),
    lines:faces===2 ? [[0,1,2]] : [[0,1,2],faces===3 ? [3,1] : [3,1,4]]});
  assert.equal((await core.surface.properties(lid.newSurfaces![0]!)).faces,faces);
  const solid = await core.surface.stitch({sceneId,bodies:[floor,walls,lid].map(f=>f.newSurfaces![0]!),tolerance:.000001});
  const expected = await volume(await scene.bodies.get(solid.newSolids[0]!.id));
  assert.ok(expected>8000 && expected<12000);
  const files = unzipSync(Buffer.from((await scene.save()).file.base64,"base64"));
  for (const key of Object.keys(files))
    if (key==="scene.json" || key==="references.json" || key.startsWith("brep/")) delete files[key];
  const {scene:copy} = await core.scene.open(Buffer.from(zipSync(files)).toString("base64"));
  try {
    const report = await copy.timeline.replay({branch:"main",after:null});
    assert.ok(report.success,JSON.stringify(report));
    const bodies = await copy.bodies.all();
    assert.equal(bodies.length,1);
    near(await volume(await copy.bodies.get(bodies[0]!.id)),expected,.001);
  } finally { await copy.close(); }
});

test("Curve network makes uneven strips and an editable grid with exact G1 seams", async t => {
  const {core,scene} = await startCore(t,"Guide grid");
  const strips: MeshFitCurvedSurface = {sceneId:scene.id,boundary,method:"curveNetwork",smoothing:80,
    nodes:[anchor(3,.8),sample(20,4,3),anchor(1,.2),anchor(3,.45),sample(20,11,5),anchor(1,.55)],
    lines:[[0,1,2],[5,4,3]]};
  const first = await core.mesh.fitCurvedSurface(strips);
  assert.ok("id" in first);
  const props = await core.surface.properties(first.newSurfaces![0]!);
  assert.equal(props.faces,3);
  assert.equal(props.freeEdges,8);

  const grid = {...strips,nodes:[...strips.nodes,anchor(0),anchor(2)],lines:[...strips.lines,[6,1,4,7]]};
  await assert.rejects(core.mesh.fitCurvedSurface({...grid,lines:[...strips.lines,[6,4,1,7]]},{preview:true}),
    (e:unknown) => {
      assert.ok(e instanceof CoreError && e.details?.fitDiagnostics?.collapsePoints.length);
      assert.match(e.message,/out of order/);
      return true;
    });
  const draft = await core.mesh.fitCurvedSurface(grid,{preview:true});
  assert.ok("revision" in draft && draft.maxPointErrorMm! < 1e-6);
  await scene.discardPreview();
  const result = await core.mesh.fitCurvedSurface(grid,{editFeature:first.id});
  assert.ok("id" in result && result.id===first.id);
  const bodies = await scene.bodies.all();
  assert.equal(bodies.length,1);
  const body = bodies[0]!;
  const info = await core.surface.properties(body);
  assert.equal(info.faces,6);
  assert.equal(info.freeEdges,10);
  const proxy = await scene.getProxyFor(body);
  assert.equal(proxy.edges.length,17);
  // Match sides by endpoints, independent of the kernel's face order.
  // This fixture has identical knot divisions along corresponding edges.
  const sides = new Map<string,{edge:number[][],inside:number[][]}>();
  let seams = 0;
  for (const f of proxy.faces) {
    const {net} = await core.surface.controlNet(f.face);
    for (const axis of [0,1]) for (const last of [false,true]) {
      const n = axis ? net.u : net.v, m = axis ? net.v : net.u;
      const row = (depth:number) => Array.from({length:n},(_,i)=>{
        const j = last ? m-1-depth : depth;
        return net.poles[axis ? i*net.v+j : j*net.v+i]!;
      });
      const edge = row(0), inside = row(1);
      const key = [...edge[0]!,...edge[n-1]!].map(x=>Math.round(x*1e5)).join(",");
      const other = sides.get(key);
      if (!other) { sides.set(key,{edge,inside}); continue; }
      seams++;
      assert.equal(other.edge.length,n);
      for (let i=0;i<n;++i) {
        const a = inside[i]!.map((x,k)=>x-edge[i]![k]!);
        const b = other.inside[i]!.map((x,k)=>x-other.edge[i]![k]!);
        for (let k=0;k<3;++k) {
          near(edge[i]![k]!,other.edge[i]![k]!,1e-6);
          near(a[k]!/Math.hypot(...a),-b[k]!/Math.hypot(...b),1e-6);
        }
      }
    }
  }
  assert.equal(seams,7);
  const reversed = await core.mesh.fitCurvedSurface({...grid,lines:[[7,4,1,6],[5,4,3],[2,1,0]]});
  near((await core.surface.properties(reversed.newSurfaces![0]!)).areaMm2,info.areaMm2,.001);
  for (const offsetMode of ["normal","radial"] as const) {
    const shifted = await core.mesh.fitCurvedSurface({...grid,offsetMode,offset:.3});
    assert.equal((await core.surface.properties(shifted.newSurfaces![0]!)).freeEdges,10);
  }
});

test("Curve network marks missing crossings and incompatible tangents without silently relaxing G1", async t => {
  const {core,scene} = await startCore(t,"Guide diagnostics");
  const base: MeshFitCurvedSurface = {sceneId:scene.id,boundary,method:"curveNetwork",
    nodes:[anchor(3),anchor(1),anchor(0),anchor(2)],lines:[[0,1],[2,3]]};
  const failsAt = (message:RegExp,z:number) => (e:unknown) => {
    assert.ok(e instanceof CoreError);
    assert.match(e.message,message);
    const point = e.details?.fitDiagnostics?.collapsePoints[0];
    assert.ok(point);
    near(point[0],20);
    near(point[1],10);
    near(point[2],z);
    return true;
  };
  await assert.rejects(core.mesh.fitCurvedSurface(base,{preview:true}),failsAt(/shared fit point/,0));
  const disconnected = {...base,nodes:[...base.nodes,sample(20,10,3),sample(20,10,3)],lines:[[0,4,1],[2,5,3]]};
  await assert.rejects(core.mesh.fitCurvedSurface(disconnected,{preview:true}),failsAt(/shared fit point/,3));
  // These endpoints do not alternate around the rim, but the two
  // guides touch in 3D. Coincident, independently picked nodes stay separate.
  await assert.rejects(core.mesh.fitCurvedSurface({...disconnected,
    nodes:[anchor(3,.8),anchor(1,.2),anchor(3,.2),anchor(1,.8),sample(20,10,3),sample(20,10,3)]},
    {preview:true}),failsAt(/shared fit point/,3));
  const corner = {...base,nodes:[...base.nodes,{...sample(20,10,3),sharp:true}],lines:[[0,4,1],[2,4,3]]};
  await assert.rejects(core.mesh.fitCurvedSurface(corner,{preview:true}),failsAt(/G1/,3));
  assert.deepEqual(await scene.timeline.list(),[]);
  const crease = await core.mesh.fitCurvedSurface({...corner,continuity:"g0"});
  assert.equal((await core.surface.properties(crease.newSurfaces![0]!)).faces,4);
  const smooth = await core.mesh.fitCurvedSurface({...corner,nodes:[...base.nodes,sample(20,10,3)]});
  assert.equal((await core.surface.properties(smooth.newSurfaces![0]!)).faces,4);
});

test("Curve network joins a curved T without cutting through its neighbor and replays the edit", async t => {
  const {core,scene} = await startCore(t,"T-junction");
  const input:MeshFitCurvedSurface = {sceneId:scene.id,method:"curveNetwork",boundary,smoothing:80,
    nodes:[anchor(3),sample(20,10,3),anchor(1),anchor(0)],lines:[[0,1,2],[3,1]]};
  const result = await core.mesh.fitCurvedSurface(input);
  assert.ok("id" in result);
  const info = await core.surface.properties(result.newSurfaces![0]!);
  assert.equal(info.faces,3);
  assert.equal(info.freeEdges,7);
  assert.ok(info.areaMm2>800);
  const reversed = {...input,lines:[[1,3],[2,1,0]]};
  const edit = await core.mesh.fitCurvedSurface(reversed,{editFeature:result.id});
  assert.ok("id" in edit && edit.id===result.id);
  const body = (await scene.bodies.all())[0]!;
  near((await core.surface.properties(body)).areaMm2,info.areaMm2,.001);
  const saved = unzipSync(Buffer.from((await scene.save()).file.base64,"base64"));
  delete saved["scene.json"];
  const file = Buffer.from(zipSync(saved));
  if (process.env.PAMATCAD_TEST_RUNTIME!=="wasm") {
    const {mkdtemp, writeFile, rm} = await import("node:fs/promises");
    const {join} = await import("node:path");
    const {tmpdir} = await import("node:os");
    const {execFileSync} = await import("node:child_process");
    const dir = await mkdtemp(join(tmpdir(),"pamatcad-junction-"));
    t.after(()=>rm(dir,{recursive:true,force:true}));
    const path = join(dir,"junction.pamatcad");
    await writeFile(path,file);
    const result = execFileSync("target/debug/pamatcad",["cam",path],{
      input:JSON.stringify({method:"cam.state",params:{}}),encoding:"utf8",
    });
    assert.equal(JSON.parse(result).method,"cam.state");
  }
  const {scene:copy,rebuilt} = await core.scene.open(file.toString("base64"));
  assert.ok(rebuilt);
  try {
    const report = await copy.timeline.replay({branch:"main",after:null});
    assert.ok(report.success,JSON.stringify(report));
    near((await core.surface.properties((await copy.bodies.all())[0]!)).areaMm2,info.areaMm2,.001);
  } finally { await copy.close(); }
  const offset = await core.mesh.fitCurvedSurface({...input,offset:.1},{preview:true});
  assert.ok("revision" in offset && offset.maxPointErrorMm!<1e-6);
  const smoothRim = await core.mesh.fitCurvedSurface({...input,boundary:boundary.map(({position})=>({position})),offset:-.1},{preview:true});
  assert.ok("revision" in smoothRim && smoothRim.maxPointErrorMm!<1e-6);
});

test("Curve network supports two T-junctions and a partial guide through shared crossings", async t => {
  const {core,scene} = await startCore(t,"Partial guides");
  const nodes:MeshGuideNode[] = [];
  const lines:number[][] = [];
  for (const y of [5,10,15]) {
    const i = nodes.length;
    nodes.push(anchor(3,1-y/20),sample(10,y,0),sample(20,y,0),sample(30,y,0),anchor(1,y/20));
    lines.push([i,i+1,i+2,i+3,i+4]);
  }
  nodes.push(anchor(0),anchor(2),anchor(2,.25));
  lines.push([15,2,7,12,16],[3,8,13,17],[1,6,11]);
  const input:MeshFitCurvedSurface = {sceneId:scene.id,method:"curveNetwork",boundary,nodes,lines,smoothing:65};
  const regular = await core.mesh.fitCurvedSurface({...input,nodes:nodes.slice(0,-1),lines:lines.slice(0,4),
    draft:{validate:false}},{preview:true});
  assert.ok("revision" in regular && regular.fitDraft?.panels.length===8);
  const first = await core.mesh.fitCurvedSurface({...input,lines:lines.slice(0,5),
    draft:{validate:false,baseRevision:regular.revision}},{preview:true});
  assert.ok("revision" in first && first.fitDraft?.panels.length===11);
  const left = regular.fitDraft.panels.filter(p=>p.positions!.every(([x])=>x<=20));
  assert.equal(left.length,4);
  for (const old of left) assert.ok(first.fitDraft.panels.some(p=>p.id===old.id && !p.positions));
  const draft = await core.mesh.fitCurvedSurface({...input,draft:{validate:false,baseRevision:first.revision}},{preview:true});
  assert.ok("revision" in draft && draft.fitDraft);
  assert.equal(draft.fitDraft.panels.length,13);
  const right = first.fitDraft.panels.filter(p=>p.positions?.every(([x])=>x>=20));
  assert.equal(right.length,7);
  for (const old of right) assert.ok(draft.fitDraft.panels.some(p=>p.id===old.id && !p.positions));
  const checked = await core.mesh.fitCurvedSurface({...input,draft:{validate:true,baseRevision:draft.revision}},{preview:true});
  assert.ok("revision" in checked && checked.fitDraft?.rebuilt===0 && checked.maxPointErrorMm!<1e-6);
  const result = await core.mesh.fitCurvedSurface(input);
  const info = await core.surface.properties(result.newSurfaces![0]!);
  assert.equal(info.faces,13);
  assert.equal(info.freeEdges,13);
  near(info.areaMm2,800,.001);
  await assert.rejects(core.mesh.fitCurvedSurface({...input,lines:[...lines.slice(0,-1),[1,11]]}),/shared fit point/);
  await assert.rejects(core.mesh.fitCurvedSurface({...input,nodes:[...nodes,sample(15,1,0)],lines:[...lines,[1,18]]}),/shared fit point/);
  await assert.rejects(core.mesh.fitCurvedSurface({...input,nodes:[anchor(3),anchor(1),
    sample(12,2,0),sample(24,2,0),sample(20,7,0)],lines:[[0,1],[2,3],[3,4],[4,2]]}),/Connect the marked guides/);
});

test("Curve network shares one six-way junction and rejects incompatible G1 tangents", async t => {
  const {core,scene} = await startCore(t,"Six branches");
  const input:MeshFitCurvedSurface = {sceneId:scene.id,method:"curveNetwork",boundary,
    nodes:[anchor(3),sample(20,10,0),anchor(1),anchor(0),anchor(2),anchor(0,.2),anchor(2,.2)],
    lines:[[0,1,2],[3,1,4],[5,1,6]]};
  const result = await core.mesh.fitCurvedSurface(input);
  const info = await core.surface.properties(result.newSurfaces![0]!);
  near(info.areaMm2,800,.001);
  const raised = {...input,nodes:input.nodes.map((p,i)=>i===1 ? sample(20,10,1) : p)};
  const draft = await core.mesh.fitCurvedSurface({...raised,draft:{validate:false}},{preview:true});
  assert.ok("revision" in draft && draft.fitDraft);
  const normals = draft.fitDraft.panels.flatMap(p=>p.positions!.flatMap(([x,y,z],i)=>
    Math.hypot(x-20,y-10,z-1)<1e-6 ? [p.normals![i]!] : []));
  assert.equal(normals.length,6);
  for (const [x,y,z] of normals) near(Math.hypot(x,y,z-1),0,1e-6);
  await scene.discardPreview();
  const smooth = await core.mesh.fitCurvedSurface(raised);
  assert.ok((await core.surface.properties(smooth.newSurfaces![0]!)).areaMm2>800);
  const bent = {...input,nodes:[...input.nodes,sample(14,5,1)],lines:[[0,1,2],[3,1,4],[5,7,1,6]]};
  await assert.rejects(core.mesh.fitCurvedSurface(bent,{preview:true}),(e:unknown)=>{
    assert.ok(e instanceof CoreError && e.details?.fitDiagnostics?.collapsePoints.length);
    assert.match(e.message,/G1/);
    return true;
  });
  const crease = await core.mesh.fitCurvedSurface({...bent,continuity:"g0"});
  assert.ok((await core.surface.properties(crease.newSurfaces![0]!)).areaMm2>800);
});

test("Curve network joins a triangular and a pentagonal region in the same sheet", async t => {
  const {core,scene} = await startCore(t,"Non-quad regions");
  const input:MeshFitCurvedSurface = {sceneId:scene.id,method:"curveNetwork",boundary,smoothing:80,
    nodes:[anchor(3,.75),sample(10,5,0),sample(25,5,0),sample(30,5,0),anchor(1,.25),
      anchor(3,.25),sample(10,15,0),sample(30,15,0),anchor(1,.75),
      anchor(0,.25),sample(10,12.5,0),anchor(2,.75),anchor(0,.75),anchor(2,.25)],
    lines:[[0,1,2,3,4],[5,6,7,8],[9,1,10,6,11],[12,3,7,13],[10,2]]};
  const result = await core.mesh.fitCurvedSurface(input);
  assert.equal(result.newSurfaces!.length,1);
  const info = await core.surface.properties(result.newSurfaces![0]!);
  assert.equal(info.faces,16);
  assert.equal(info.freeEdges,12);
  near(info.areaMm2,800,.001);
  const bowed = input.nodes.map(p=>p.type==="point" ? sample(p.position[0],p.position[1],
    Math.sin(p.position[0]*Math.PI/40)*Math.sin(p.position[1]*Math.PI/20)) : p);
  const curved = await core.mesh.fitCurvedSurface({...input,nodes:bowed});
  assert.ok((await core.surface.properties(curved.newSurfaces![0]!)).areaMm2>800);
});

test("Curve network reuses only equivalent panels and validates the latest draft before Apply", async t => {
  const {core,scene} = await startCore(t,"Incremental strips");
  const input:MeshFitCurvedSurface = {sceneId:scene.id,method:"curveNetwork",boundary,smoothing:80,
    nodes:[anchor(3,.8),sample(20,4,3),anchor(1,.2),anchor(3,.45),sample(20,11,5),anchor(1,.55),
           anchor(3,.2),sample(20,16,2),anchor(1,.8)],
    lines:[[0,1,2],[5,4,3],[6,7,8]]};
  const draft = async (command:MeshFitCurvedSurface,baseRevision?:string,validate=false) => {
    const result = await core.mesh.fitCurvedSurface({...command,draft:{baseRevision,validate}},{preview:true});
    assert.ok("revision" in result && result.fitDraft);
    assert.equal(result.fitDraft.validated,validate);
    assert.equal(result.newSurfaces?.length ?? 0,validate ? 1 : 0);
    assert.ok(result.operation.type==="meshFitCurvedSurface" && "lines" in result.operation.inputs && !result.operation.inputs.draft);
    return {revision:result.revision,ref:result.newSurfaces?.[0],...result.fitDraft};
  };
  const initial = await draft(input);
  assert.equal(initial.rebuilt,4);
  assert.ok(initial.panels.every(p=>p.positions && p.positions.length===p.normals?.length));
  const moved = {...input,nodes:input.nodes.map((p,i)=>i===4 ? sample(20,11,5.25) : p)};
  const live = await draft(moved,initial.revision);
  assert.equal(live.rebuilt,2);
  assert.equal(live.panels.filter(p=>!p.positions).length,2);
  for (const p of live.panels) assert.equal(!p.positions,initial.panels.some(old=>old.id===p.id));
  const restored = await draft(input,live.revision);
  assert.equal(restored.rebuilt,2);
  const stale = await draft(input,initial.revision);
  assert.equal(stale.rebuilt,0);
  assert.deepEqual(stale.panels.map(p=>p.positions),initial.panels.map(p=>p.positions));
  const added = {...input,nodes:[...input.nodes,anchor(3,.1),sample(20,18,1),anchor(1,.9)],
    lines:[...input.lines,[9,10,11]]};
  const extended = await draft(added,stale.revision);
  assert.equal(extended.panels.length,5);
  assert.equal(extended.rebuilt,2);
  const validated = await draft(added,extended.revision,true);
  assert.equal(validated.rebuilt,0);
  assert.ok(validated.panels.every(p=>!p.positions && !p.normals));
  const mesh = await scene.getProxyFor(validated.ref!,{preview:true,revision:validated.revision});
  assert.equal(mesh.faces.length,5);
  await scene.discardPreview();
  const fresh = await draft(added,validated.revision,true);
  assert.equal(fresh.rebuilt,5);
  const full = await scene.getProxyFor(fresh.ref!,{preview:true,revision:fresh.revision});
  assert.deepEqual(full.positions,mesh.positions);
  assert.deepEqual(full.triangles,mesh.triangles);
  assert.deepEqual(await scene.timeline.list(),[]);
  const applied = await core.mesh.fitCurvedSurface(added);
  assert.ok("id" in applied && applied.operation.type==="meshFitCurvedSurface" && "lines" in applied.operation.inputs && !applied.operation.inputs.draft);
  const shape = await core.surface.properties(applied.newSurfaces![0]!);
  assert.equal(shape.faces,5);
  const edit = {editFeature:applied.id,preview:true};
  const forEdit = await core.mesh.fitCurvedSurface({...added,draft:{validate:false,baseRevision:fresh.revision}},edit);
  assert.ok("revision" in forEdit && forEdit.fitDraft?.rebuilt===5);
  const changed = await core.mesh.fitCurvedSurface({...input,draft:{validate:true,baseRevision:forEdit.revision}},edit);
  assert.ok("revision" in changed && changed.fitDraft?.rebuilt===1);
  const edited = await core.mesh.fitCurvedSurface(input,{editFeature:applied.id});
  assert.ok("id" in edited && edited.id===applied.id);
  assert.equal((await core.surface.properties(edited.newSurfaces![0]!)).faces,4);
  await scene.history.undo();
  const undone = await core.surface.properties((await scene.bodies.all())[0]!);
  near(undone.areaMm2,shape.areaMm2);
  assert.equal(undone.faces,5);
  await scene.history.redo();
  const {scene:copy} = await core.scene.open((await scene.save()).file.base64);
  try {
    assert.ok((await copy.timeline.replay({branch:"main",after:null})).success);
    const replay = await copy.getProxyFor((await copy.bodies.all())[0]!);
    const ordinary = await core.mesh.fitCurvedSurface(input,{preview:true});
    assert.ok("revision" in ordinary && !ordinary.fitDraft);
    const expected = await scene.getProxyFor(ordinary.newSurfaces![0]!,{preview:true,revision:ordinary.revision});
    assert.equal(replay.faces.length,4);
    assert.deepEqual(replay.positions,expected.positions);
    assert.deepEqual(replay.triangles,expected.triangles);
  } finally { await copy.close(); }
});

test("Inserting and removing a crossing row preserves the other three rows of a square grid", async t => {
  const {core,scene} = await startCore(t,"Incremental grid");
  const nodes:MeshGuideNode[] = [], lines:number[][] = [];
  for (const y of [5,10,15]) {
    const row = [nodes.length];
    nodes.push(anchor(3,1-y/20));
    for (const x of [10,20,30]) {
      row.push(nodes.length);
      nodes.push(sample(x,y,10*Math.sin(x*Math.PI/40)*(1-(y/10-1)**2)));
    }
    row.push(nodes.length);
    nodes.push(anchor(1,y/20));
    lines.push(row);
  }
  const extra:number[] = [];
  for (const j of [1,2,3]) {
    const i = nodes.length;
    nodes.push(anchor(0,j/4),sample(10*j,17.5,4.375*Math.sin(j*Math.PI/4)),anchor(2,1-j/4));
    lines.push([i,j,j+5,j+10,i+1,i+2]);
    extra.push(i+1);
  }
  const input:MeshFitCurvedSurface = {sceneId:scene.id,method:"curveNetwork",boundary,smoothing:80,nodes,lines};
  const expanded = {...input,nodes:[...nodes,anchor(3,.125),anchor(1,.875)],
    lines:[...lines,[nodes.length,...extra,nodes.length+1]]};
  const preview = async (command:MeshFitCurvedSurface,baseRevision?:string) => {
    const result = await core.mesh.fitCurvedSurface({...command,draft:{baseRevision,validate:false}},{preview:true});
    assert.ok("revision" in result && result.fitDraft);
    return {revision:result.revision,...result.fitDraft};
  };
  const initial = await preview(input);
  assert.equal(initial.rebuilt,16);
  const inserted = await preview(expanded,initial.revision);
  assert.equal(inserted.panels.length,20);
  assert.equal(inserted.rebuilt,8);
  const kept = inserted.panels.filter(p=>!p.positions).map(p=>p.id);
  assert.equal(kept.length,12);
  const restored = await preview(input,inserted.revision);
  assert.equal(restored.rebuilt,4);
  assert.deepEqual(restored.panels.filter(p=>!p.positions).map(p=>p.id),kept);
  await scene.discardPreview();
  const fresh = await preview(input);
  const original = new Map(initial.panels.map(p=>[p.id,p]));
  assert.deepEqual(restored.panels.map(p=>p.positions ?? original.get(p.id)?.positions),fresh.panels.map(p=>p.positions));
  assert.deepEqual(restored.panels.map(p=>p.normals ?? original.get(p.id)?.normals),fresh.panels.map(p=>p.normals));
});

test("An edited return hits the first panel even with nine unchanged panels between them", async t => {
  const {core,scene}=await startCore(t,"Distant fold");
  const profile:[number,number][]=[[0,0],[4,0],[8,0],[12,0],[16,0],[20,0],
    [20,8],[16,8],[12,8],[8,8],[2,8],[2,2]];
  const rim:MeshBoundaryPoint[]=[-5,5].flatMap(y=>(y<0?profile:[...profile].reverse())
    .map(([x,z]):MeshBoundaryPoint=>({position:[x,y,z],sharp:true})));
  const nodes:MeshGuideNode[]=[],lines:number[][]=[];
  for(let i=1;i<profile.length-1;i++) {
    lines.push([nodes.length,nodes.length+1]);
    nodes.push(anchor(i,0),anchor(rim.length-1-i,0));
  }
  const input:MeshFitCurvedSurface={sceneId:scene.id,method:"curveNetwork",continuity:"g0",
    nodes,lines,boundary:rim,draft:{validate:true}};
  const first=await core.mesh.fitCurvedSurface(input,{preview:true});
  assert.ok("revision" in first && first.fitDraft?.panels.length===11);
  for(const p of rim) if(p.position[0]===2 && p.position[2]===2) p.position[2]=-2;
  for(const draft of [{validate:true,baseRevision:first.revision},undefined]) {
    await assert.rejects(core.mesh.fitCurvedSurface({...input,draft},{preview:true}),(error:unknown)=>{
      assert.ok(error instanceof CoreError && error.message.includes("intersects itself"));
      const trace=error.details?.fitDiagnostics?.intersections;
      assert.equal(trace?.length,1);
      for(const [x,,z] of trace![0]!) { near(x,2); near(z,0); }
      return true;
    });
  }
  assert.deepEqual(await scene.timeline.list(),[]);
});

test("Incremental exact checks match fresh strips after an anchor edit, undo, offset and failure", async t => {
  const {core,scene}=await startCore(t,"Checked strips");
  const nodes:MeshGuideNode[]=[], lines:number[][]=[];
  for (let j=1;j<10;j++) {
    const k=nodes.length;
    nodes.push(anchor(3,1-j/10),sample(20,2*j,0),anchor(1,j/10));
    lines.push([k,k+1,k+2]);
  }
  const input:MeshFitCurvedSurface={sceneId:scene.id,method:"curveNetwork",boundary,nodes,lines,continuity:"g0"};
  let baseRevision:string|undefined;
  const check=async (command:MeshFitCurvedSurface,validate=true)=>{
    const r=await core.mesh.fitCurvedSurface({...command,draft:{validate,baseRevision}},{preview:true});
    assert.ok("revision" in r && r.fitDraft?.validated===validate);
    baseRevision=r.revision;
    if (!validate) return;
    const proxy=await scene.getProxyFor(r.newSurfaces![0]!,{preview:true,revision:r.revision});
    return {positions:proxy.positions,triangles:proxy.triangles,diagnostics:r.fitDiagnostics};
  };
  const initial=await check(input);
  assert.deepEqual(await check(input),initial);
  const moved={...input,nodes:nodes.map((p,i)=>i===0?anchor(3,.88):p)};
  await check(moved,false);
  await check(moved,false);
  const edited=await check(moved);
  assert.notDeepEqual(edited,initial);
  assert.deepEqual(await check(input),initial);
  const offset={...input,offset:.01};
  const shifted=await check(offset);
  assert.notDeepEqual(shifted,initial);
  await scene.discardPreview();
  assert.deepEqual(await check(offset),shifted);
  await scene.discardPreview();
  assert.deepEqual(await check(moved),edited);
  const bad={...input,nodes:nodes.map((p,i)=>i===1?sample(20,-3,0):p)};
  await assert.rejects(check(bad));
  assert.deepEqual(await check(input),initial);
  assert.deepEqual(await scene.timeline.list(),[]);
});

test("Draft revisions isolate display data, G1 constraints, offsets and failed edits", async t => {
  const {core,scene} = await startCore(t,"Draft checks");
  const input: MeshFitCurvedSurface = {sceneId:scene.id,method:"curveNetwork",boundary,
    nodes:[anchor(3),sample(20,10,4),anchor(1),anchor(0),anchor(2)],lines:[[0,1,2],[3,1,4]]};
  const draft = {validate:false};
  await assert.rejects(core.mesh.fitCurvedSurface({...input,draft}),/preview/);
  await assert.rejects(core.mesh.fitCurvedSurface({...input,draft,method:"pointFitting"},{preview:true}),/Curve network/);
  const first = await core.mesh.fitCurvedSurface({...input,draft},{preview:true});
  assert.ok("revision" in first && first.fitDraft?.rebuilt===4);
  const second = await core.scene.create("Independent guide network");
  try {
    const separate = await core.mesh.fitCurvedSurface({...input,sceneId:second.id,
      draft:{...draft,baseRevision:first.revision}},{preview:true});
    assert.ok("revision" in separate && separate.fitDraft?.rebuilt===4);
    assert.ok(separate.fitDraft.panels.every(p=>p.positions && p.normals));
  } finally { await second.close(); }
  const shifted = await core.mesh.fitCurvedSurface({...input,offset:.1,draft:{...draft,baseRevision:first.revision}},
    {preview:true});
  assert.ok("revision" in shifted && shifted.fitDraft?.rebuilt===0);
  assert.ok(shifted.fitDraft.panels.every(p=>p.positions));
  assert.notDeepEqual(shifted.fitDraft.panels[0]!.positions,first.fitDraft.panels[0]!.positions);
  const crease = await core.mesh.fitCurvedSurface({...input,continuity:"g0",draft:{...draft,baseRevision:shifted.revision}},
    {preview:true});
  assert.ok("revision" in crease && crease.fitDraft?.rebuilt===4);
  const smoothed = await core.mesh.fitCurvedSurface({...input,continuity:"g0",smoothing:80,
    draft:{...draft,baseRevision:crease.revision}},{preview:true});
  assert.ok("revision" in smoothed && smoothed.fitDraft?.rebuilt===4);
  const failed = {...input,nodes:input.nodes.map((p,i)=>i===1 ? {...sample(20,10,4),sharp:true} : p)};
  await assert.rejects(core.mesh.fitCurvedSurface({...failed,draft},{preview:true}),/G1/);
  const recovered = await core.mesh.fitCurvedSurface({...input,draft:{...draft,baseRevision:smoothed.revision}},
    {preview:true});
  assert.ok("revision" in recovered && recovered.fitDraft?.rebuilt===4);
  // A provisional sheet cannot be promoted. Recompute the exact operation on Apply.
  const collapse:MeshFitCurvedSurface = {...input,nodes:[anchor(3),sample(20,30,0),anchor(1)],lines:[[0,1,2]]};
  const provisional = await core.mesh.fitCurvedSurface({...collapse,draft},{preview:true});
  assert.ok("revision" in provisional && !provisional.fitDraft?.validated);
  await assert.rejects(core.mesh.fitCurvedSurface(collapse),/collapses/);
  assert.deepEqual(await scene.timeline.list(),[]);
});
