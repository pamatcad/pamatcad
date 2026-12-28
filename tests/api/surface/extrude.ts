import assert from "node:assert/strict";
import {test} from "node:test";
import type {
  BodyRef,
  ConstructionCurve,
  ExtrudeExtent,
  ExtrudeParameters,
  Feature,
  FeaturePreview,
  LineRef,
  Scene,
} from "@pamatcad/sdk";
import {startCore} from "../../support/core.js";
import {block, circle, near, rectangle, volume} from "../../support/extrude.js";

const sketchCurve = (curve: LineRef): ConstructionCurve => ({type: "sketch", curve});
function created(result: Feature | FeaturePreview, count = 1) {
  assert.ok("id" in result);
  assert.equal(result.operation.type, "surfaceExtrude");
  assert.equal(result.newSurfaces?.length, count);
  assert.equal(result.newSolids.length, 0);
  return result.newSurfaces!;
}
async function levels(scene: Scene, ref: BodyRef, low: number, high: number) {
  const proxy = await scene.getProxyFor(ref);
  assert.equal(proxy.kind, "surface");
  const z = Array.from(proxy.positions).filter((_, i) => i % 3 === 2);
  near(Math.min(...z), low, 1e-5);
  near(Math.max(...z), high, 1e-5);
}
async function lines(scene: Scene, spans: [number, number, number, number][]) {
  const sketch = await scene.sketches.create(scene.construction.builtin.planes.xy);
  const curves: ConstructionCurve[] = [];
  for (const [x, y, a, b] of spans) {
    const l = await sketch.primitives.add("line", {from: [x, y], to: [a, b]});
    curves.push(sketchCurve(l.curves[0]!));
  }
  await sketch.complete();
  return {curves};
}

test("Surface Extrude groups disconnected curves, previews and edits one timeline feature", async (t) => {
  const {core, scene} = await startCore(t, "Disconnected curves");
  const sceneId = scene.id;
  const profile = await lines(scene, [
    [0, 0, 10, 0],
    [0, 10, 10, 10],
    [0, 20, 10, 20],
  ]);
  const param = await scene.parameters.add({name: "depth", formula: "20", unit: "mm"});
  const input = {sceneId, profile, parameters: {length1: "depth"}};
  const preview = await core.surface.extrude(input, {preview: true});
  assert.equal(preview.newSurfaces?.length, 3);
  assert.equal((await scene.bodies.all()).length, 0);
  const result = await core.surface.extrude(input);
  const sheets = created(result, 3);
  assert.ok("id" in result);
  for (const ref of sheets) near((await core.surface.properties(ref)).areaMm2, 200);
  await scene.parameters.update(param.id, {name: "height", formula: "25"});
  for (const ref of sheets) await levels(scene, ref, 0, 25);
  const edit = {sceneId, profile, parameters: {type: "twoSides" as const, length1: "height", length2: 30}};
  const change = await core.surface.extrude(edit, {editFeature: result.id});
  assert.deepEqual(created(change, 3), sheets);
  for (const ref of sheets) {
    await levels(scene, ref, -30, 25);
    assert.equal((await core.surface.properties(ref)).faces, 1);
  }
  await scene.history.undo();
  await levels(scene, sheets[0]!, 0, 25);
  await scene.history.redo();
  const {scene: restored} = await core.scene.open((await scene.save()).file.base64);
  try {
    assert.ok((await restored.timeline.replay({branch: "main", after: null})).success);
    for (const ref of await restored.bodies.all()) await levels(restored, ref, -30, 25);
  } finally {
    await restored.close();
  }
});

test("Surface Extrude separates interleaved loops, preserves uncapped rims and accepts legacy distances", async (t) => {
  const {core, scene} = await startCore(t, "Extruded loops");
  const sceneId = scene.id;
  const rect = await rectangle(scene, [0, 0], [40, 20]);
  const ring = await circle(scene, 5, [60, 10]);
  const curves = rect.lines.map(sketchCurve);
  curves.splice(1, 0, sketchCurve(ring.edge));
  const result = await core.surface.extrude({
    sceneId,
    profile: {curves},
    parameters: {type: "twoSides", length1: 20, length2: 30},
  });
  const [box, tube] = created(result, 2);
  near((await core.surface.properties(box!)).areaMm2, 6000);
  near((await core.surface.properties(tube!)).areaMm2, 500 * Math.PI);
  assert.equal((await core.surface.properties(tube!)).freeEdges, 2);
  assert.equal((await core.surface.properties(box!)).faces, 4);
  const [legacy] = created(await core.surface.extrude({sceneId, profile: {curves: [curves[0]!]}, distance: -5, taper: 0}));
  await levels(scene, legacy!, -5, 0);
  const edges = (await scene.getProxyFor(box!)).edges.filter((e) => e.pointCount === 2);
  const profile = {curves: edges.slice(0, 1).map((e) => ({type: "edge" as const, edge: e.edge}))};
  const direction: [number, number, number] = [1, 1, 1];
  created(await core.surface.extrude({sceneId, profile, direction, parameters: {length1: 7}}));
  assert.ok((await scene.timeline.replay({branch: "main", after: null})).success);
});

test("Surface Extrude offsets, symmetric length, reverse and independent taper creases", async (t) => {
  const {core, scene} = await startCore(t, "Sides");
  const sceneId = scene.id;
  const profile = await lines(scene, [[0, 0, 10, 0]]);
  const make = async (parameters: ExtrudeParameters) =>
    created(await core.surface.extrude({sceneId, profile, parameters}))[0]!;
  await levels(scene, await make({length1: 20, start: {type: "offset", offset: "2 + 3"}}), 5, 25);
  await levels(scene, await make({type: "symmetric", length1: 40}), -20, 20);
  await levels(scene, await make({type: "symmetric", length1: 40, symmetricLength: "half"}), -40, 40);
  await levels(scene, await make({direction: "negative", length1: 10}), -10, 0);
  const bent = await make({type: "twoSides", length1: 20, length2: 30, taperAngle1: 15, taperAngle2: 30});
  await levels(scene, bent, -30, 20);
  const stats = await core.surface.properties(bent);
  assert.equal(stats.faces, 2);
  near(stats.areaMm2, 200 / Math.cos(Math.PI / 12) + 300 / Math.cos(Math.PI / 6), 1e-4);
  await assert.rejects(make({length1: 0}));
  await assert.rejects(make({length1: 5, taperAngle1: 90}));
  await assert.rejects(make({length1: 5, mode: "join"}));
});

test("Surface Extrude resolves bounded face, sheet and solid limits without modifying them", async (t) => {
  const {core, scene} = await startCore(t, "Limits");
  const sceneId = scene.id;
  const plane = scene.construction.builtin.planes.xy;
  const support = await block(core, scene, 8, 5);
  const cap = await support.feature.faces.endCap1({profile: support.profile}).only();
  const sheet = (await core.surface.patch({sceneId, grid: {plane, width: 10, height: 10, offset: 21}})).newSurfaces![0]!;
  const face = (await scene.getProxyFor(sheet!)).faces[0]!.face;
  const profile = await lines(scene, [[2, 3, 7, 3]]);
  const make = async (parameters: ExtrudeParameters) =>
    created(await core.surface.extrude({sceneId, profile, parameters}))[0]!;
  for (const extent of ["closest", "touch", "intersect", "farthest"] as const) {
    for (const [target, height] of [
      [{body: support.ref}, extent === "farthest" ? 13 : 8],
      [{face: cap}, 13],
      [{body: sheet!}, 21],
      [{face}, 21],
    ] as const) {
      const extent1: ExtrudeExtent = {type: "toObject", extent, ...target};
      await levels(scene, await make({extent1}), 0, height);
    }
  }
  await levels(scene, await make({extent1: {type: "throughAll"}}), 0, 21);
  await levels(scene, await make({start: {type: "object", face}, length1: 4}), 21, 25);
  await levels(scene, await make({start: {type: "object", face: cap}, length1: 2}), 13, 15);
  await levels(
    scene,
    await make({
      start: {type: "offset", offset: 30},
      orientToObject: true,
      extent1: {type: "toObject", extent: "touch", face},
    }),
    21,
    30
  );
  near(await volume(support.body), 500);
  near((await core.surface.properties(sheet!)).areaMm2, 100);
  const report = await scene.timeline.replay({branch: "main", after: null});
  assert.ok(report.success, JSON.stringify(report));
});

test("Surface Extrude resolves contact per chain, rejects incomplete groups and branches atomically", async (t) => {
  const {core, scene} = await startCore(t, "Curve contacts");
  const sceneId = scene.id;
  const base = await rectangle(scene, [0, 0], [10, 10]);
  const block = await core.solid.extrude(base.profile, {length1: 8, taperAngle1: 45, start: {type: "offset", offset: 2}});
  const body = block.newSolids[0]!;
  const profile = await lines(scene, [
    [12, 2, 12, 8],
    [15, 2, 15, 8],
  ]);
  const extent1: ExtrudeExtent = {type: "toObject", body, extent: "touch"};
  const [a, b] = created(await core.surface.extrude({sceneId, profile, parameters: {extent1}}), 2);
  await levels(scene, a!, 0, 4);
  await levels(scene, b!, 0, 7);
  const cross = await lines(scene, [[12, 2, 15, 2]]);
  const [c] = created(
    await core.surface.extrude({sceneId, profile: cross, parameters: {extent1: {...extent1, extent: "intersect"}}})
  );
  await levels(scene, c!, 0, 7);
  const miss = await lines(scene, [[25, 5, 30, 5]]);
  const branch = await lines(scene, [
    [30, 0, 40, 0],
    [40, 0, 40, 10],
    [40, 0, 50, 0],
  ]);
  const before = await scene.timeline.list();
  const bodies = await scene.bodies.all();
  await assert.rejects(
    core.surface.extrude({sceneId, profile: {curves: [...profile.curves, ...miss.curves]}, parameters: {extent1}})
  );
  await assert.rejects(core.surface.extrude({sceneId, profile: branch, parameters: {length1: 10}}));
  assert.deepEqual(await scene.timeline.list(), before);
  assert.deepEqual(await scene.bodies.all(), bodies);
});

test("Surface Extrude mixes curves, regions and planar faces with inner rims",async t=>{
  const {scene,core}=await startCore(t,"Mixed extrusion");
  const sketch=await scene.sketches.create(scene.construction.builtin.planes.xy);
  for(const diameter of [6,2])await sketch.primitives.add("circle",{center:[0,0],diameter});
  await sketch.complete();
  const ring=(await scene.sketches.getProxy(sketch.id)).regions!.find(r=>r.holes.length===1)!.region;
  const base=await core.solid.extrude(ring,{length1:3});
  const face=await base.faces.endCap1({profile:ring}).only();
  const region=await rectangle(scene,[10,0],[12,2]);
  const input={sceneId:scene.id,faces:[face],regions:[region.profile],profile:await lines(scene,[[20,0,22,0]]),
    normalFrom:"face" as const,parameters:{length1:5}};
  const before=await scene.timeline.list();
  assert.equal((await core.surface.extrude(input,{preview:true})).newSurfaces?.length,4);
  await assert.rejects(core.surface.extrude({...input,faces:[face,face]}),/Duplicate/);
  const feature=await core.surface.extrude(input);
  const sheets=created(feature,4);
  assert.equal((await scene.timeline.list()).length,before.length+1);
  const areas=await Promise.all(sheets.map(async b=>(await core.surface.properties(b)).areaMm2));
  near(areas.reduce((a,b)=>a+b,0),50+40*Math.PI);
  assert.ok("id" in feature);
  const edited=created(await core.surface.extrude({...input,parameters:{length1:7}},{editFeature:feature.id}),4);
  assert.ok((await scene.timeline.replay({branch:"main",after:null})).success);
  await levels(scene,edited[2]!,3,10);
  await levels(scene,edited[3]!,3,10);
  await assert.rejects(core.surface.extrude({...input,faces:[(await scene.getProxyFor(edited[2]!)).faces[0]!.face]}),/plan/i);
});
