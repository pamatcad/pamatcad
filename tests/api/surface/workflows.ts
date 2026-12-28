import assert from "node:assert/strict";
import {test} from "node:test";
import {mkdir, writeFile} from "node:fs/promises";
import {join} from "node:path";
import {unzipSync, zipSync} from "fflate";
import type {BodyRef, Core, Scene, Feature, FeaturePreview, ConstructionPath, LineRef, SurfaceNet} from "@pamatcad/sdk";
import {startCore} from "../../support/core.js";
import {circle, near, rectangle, volume} from "../../support/extrude.js";

function path(...lines: LineRef[]): ConstructionPath {
  return {curves: lines.map((curve) => ({type: "sketch", curve}))};
}
function committed(result: Feature | FeaturePreview) {
  assert.ok("id" in result);
  return result;
}
function sheet(result: Feature | FeaturePreview) {
  const ref = committed(result).newSurfaces?.[0];
  assert.ok(ref);
  return ref;
}
async function saved(core: Core, scene: Scene, name?: string) {
  const archive = (await scene.save()).file.base64;
  const dir = process.env.PAMATCAD_SURFACE_EXAMPLES;
  if (dir && name) {
    await mkdir(dir, {recursive: true});
    await writeFile(join(dir, name + ".pamatcad"), Buffer.from(archive, "base64"));
  }
  const files = unzipSync(Buffer.from(archive, "base64"));
  for (const key of Object.keys(files))
    if (key === "scene.json" || key === "references.json" || key.startsWith("brep/")) delete files[key];
  const refs = await scene.bodies.all();
  const expected = await Promise.all(refs.map(async (body) => core.surface.properties(body)));
  const volumes = await Promise.all(
    refs.map(async (ref, i) => (expected[i]!.freeEdges ? undefined : volume(await scene.bodies.get(ref.id))))
  );
  await scene.history.undo();
  await scene.history.redo();
  assert.deepEqual(
    (await scene.bodies.all()).map((b) => b.id),
    refs.map((b) => b.id)
  );
  for (const base64 of [archive, Buffer.from(zipSync(files)).toString("base64")]) {
    const {scene: copy} = await core.scene.open(base64);
    try {
      assert.equal((await copy.timeline.list()).length, (await scene.timeline.list()).length);
      const {head} = await copy.timeline.status();
      for (let iteration = 0; iteration < 2; iteration++) {
        if (iteration) {
          await copy.timeline.seek(0);
          assert.equal((await copy.bodies.all()).length, 0);
          await copy.timeline.seek(head);
        }
        const bodies = await copy.bodies.all();
        assert.equal(bodies.length, refs.length);
        for (let i = 0; i < bodies.length; i++) {
          const actual = await core.surface.properties(bodies[i]!);
          near(actual.areaMm2, expected[i]!.areaMm2, 1e-4);
          assert.equal(actual.freeEdges, expected[i]!.freeEdges);
          assert.equal(actual.faces, expected[i]!.faces);
          if (volumes[i] !== undefined) near(await volume(await copy.bodies.get(bodies[i]!.id)), volumes[i]!, 0.001);
        }
        const report = await copy.timeline.replay({branch: "main", after: null});
        assert.ok(report.success, JSON.stringify(report));
      }
    } finally {
      await copy.close();
    }
  }
}
test("Surface A, curved enclosure follows the height through solid hole cut", async (t) => {
  const {core, scene} = await startCore(t, "Freeform enclosure");
  const sceneId = scene.id,
    plane = scene.construction.builtin.planes.xy;
  const height = await scene.parameters.add({name: "height", formula: "60", unit: "mm"});
  const {lines} = await rectangle(scene, [0, 0], [40, 20]);
  const profile = path(...lines);
  const draft = await core.surface.extrude({sceneId, profile, distance: "height"}, {preview: true});
  assert.ok("revision" in draft);
  assert.equal(draft.newSurfaces?.length, 1);
  assert.equal(draft.newSolids.length, 0);
  assert.equal((await scene.bodies.all()).length, 0);
  await scene.discardPreview();
  const walls = sheet(await core.surface.extrude({sceneId, profile, distance: "height"}));
  const sides = await scene.bodies.get(walls.id);
  await assert.rejects(sides.properties());
  const stats = await core.surface.properties(walls);
  near(stats.areaMm2, 7200);
  assert.equal(stats.faces, 4);
  assert.equal(stats.freeEdges, 8);
  const floor = sheet(await core.surface.patch({sceneId, boundary: profile}));
  const lid = sheet(await core.surface.patch({sceneId, grid: {plane, width: 40, height: 20, offset: "height"}}));
  const lidFace = (await (await scene.bodies.get(lid.id)).faces.all())[0]!;
  const joined = committed(await core.surface.stitch({sceneId, bodies: [walls, floor, lid]}));
  assert.equal(joined.removedSurfaces?.length, 3);
  assert.equal(joined.newSolids.length, 1);
  const ref = joined.newSolids[0]!;
  const body = await scene.bodies.get(ref.id);
  near(await volume(body), 48000, 0.001);
  const grid = await core.surface.controlNet(lidFace);
  assert.equal(grid.locked.length, 12);
  await assert.rejects(core.surface.editControlPoints({sceneId, face: lidFace, changes: [{u: 0, v: 1, z: 2}]}));
  const changes = [1, 2].flatMap((u) => [1, 2].map((v) => ({u, v, z: 8})));
  await core.surface.editControlPoints({sceneId, face: lidFace, changes});
  near(await volume(body), 49600, 0.01);
  const detached = committed(await core.surface.unstitch({sceneId, faces: [lidFace]}));
  assert.equal(detached.newSurfaces?.length, 2);
  const back = committed(await core.surface.stitch({sceneId, bodies: detached.newSurfaces!})).newSolids[0]!;
  const solid = await scene.bodies.get(back.id);
  near(await volume(solid), 49600, 0.01);
  const bottom = await solid.faces.query({normal: [0, 0, -1]}).only();
  const hole = await scene.sketches.create(bottom);
  const frame = (await hole.getProxy()).frame;
  const project = (axis: number[]) => axis.reduce((sum, c, i) => sum + c * ([20, 10, 0][i]! - frame.origin[i]!), 0);
  await hole.primitives.add("circle", {center: [project(frame.u), project(frame.v)], diameter: 4});
  await hole.complete();
  await core.solid.extrude(await hole.regions.only(), {length1: -10, mode: "cut", targets: [solid]});
  near(await volume(solid), 49600 - 40 * Math.PI, 0.01);
  await scene.parameters.update(height.id, {formula: "75"});
  near(await volume(solid), 61600 - 40 * Math.PI, 0.01);
  const faces = await Promise.all((await solid.faces.all()).map((face) => solid.faces.properties(face)));
  const wall = faces.find((p) => p.surface === "cylinder");
  const end = faces.find((p) => p.surface === "plane" && Math.abs(p.centroid[2] - 10) < 1e-5);
  assert.ok(wall && end);
  near(end.areaMm2, 4 * Math.PI, 1e-5);
  near(end.centroid[0], 20);
  near(end.centroid[1], 10);
  near(wall.areaMm2, 40 * Math.PI, 1e-5);
  near(wall.centroid[2], 5);
  await saved(core, scene, "01-freeform-enclosure");
});

test("Surface Trim projects open curves at drawn length and edits crossed region picks", async (t) => {
  const {core, scene} = await startCore(t, "Trim regions");
  const sceneId = scene.id, plane = scene.construction.builtin.planes.xy;
  const sketch = await scene.sketches.create(plane);
  const line = async (from: [number, number], to: [number, number]) => ({
    type: "sketch" as const, path: path(...(await sketch.primitives.add("line", {from, to})).curves),
  });
  const a = await line([4, -2], [4, 12]), b = await line([-1, 6], [12, 6]);
  const short = await line([3, 5], [6, 5]), miss = await line([12, 3], [12, 8]);
  const tee = await line([4, 3], [11, 3]);
  const arc = await sketch.primitives.add("arc", {center: [5, 3], radius: 5, start: 0, end: 180});
  await sketch.complete();
  const body = sheet(await core.surface.patch({sceneId, grid: {plane, width: 10, height: 10, offset: 8}}));
  const split = {sceneId, body, cutters: [a, b], mode: "both" as const};
  const before = await scene.timeline.status();
  for (const cutters of [[miss], [short], [a, miss], [a, short]]) {
    await assert.rejects(core.surface.trim({...split, cutters}), /does not divide/);
  }
  for (const regions of [[], [[4, 4, 8]], [[1, 1, 8], [2, 2, 8]], [[60, 6, 8]]]) {
    await assert.rejects(core.surface.trim({...split, mode: "keep", regions: regions as [number, number, number][]}));
  }
  await assert.rejects(core.surface.trim({...split, cutters: [a], mode: "remove", regions: [[1, 1, 8], [6, 2, 8]]}), /Keep at least/);
  assert.deepEqual(await scene.timeline.status(), before);
  const draft = await core.surface.trim({...split, cutters: [a, tee]}, {preview: true});
  assert.equal(draft.newSurfaces?.length, 2);
  await scene.discardPreview();
  const cap = await core.surface.trim({...split, cutters: [{type: "sketch", path: path(...arc.curves)}]}, {preview: true});
  assert.equal(cap.newSurfaces?.length, 1);
  await scene.discardPreview();
  const feature = committed(await core.surface.trim({...split, mode: "remove", regions: [[1, 2, 8], [7, 7, 8]]}));
  assert.equal(feature.operation.type, "surfaceTrim");
  assert.equal(feature.newSurfaces?.length, 1);
  const areas = async () => (await Promise.all((await scene.bodies.all()).map(async b =>
    Math.round((await core.surface.properties(b)).areaMm2 * 1e5) / 1e5))).sort((a, b) => a - b);
  assert.deepEqual(await areas(), [16, 36]);
  const edit = {editFeature: feature.id};
  await core.surface.trim({...split, mode: "keep", regions: [[8, 8, 8]]}, edit);
  assert.deepEqual(await areas(), [24]);
  await core.surface.trim(split, edit);
  assert.deepEqual(await areas(), [16, 24, 24, 36]);
  assert.equal((await scene.timeline.list()).filter(f => f.type === "surfaceTrim").length, 1);
  await saved(core, scene);
});

test("Surface Trim keeps separate regions for mixed cutters and preserves the cutting sheet", async (t) => {
  const {core, scene} = await startCore(t, "Mixed Trim");
  const sceneId = scene.id, plane = scene.construction.builtin.planes.xy;
  const s = await scene.sketches.create(plane);
  const vertical = await s.primitives.add("line", {from: [4, -1], to: [4, 11]});
  const horizontal = await s.primitives.add("line", {from: [-1, 6], to: [11, 6]});
  await s.complete();
  const body = sheet(await core.surface.patch({sceneId, grid: {plane, width: 10, height: 10, offset: 5}}));
  const cutter = sheet(await core.surface.extrude({sceneId, profile: path(...horizontal.curves), distance: 10}));
  const cut = committed(await core.surface.trim({sceneId, body, mode: "both", cutters: [
    {type: "sketch", path: path(...vertical.curves)}, {type: "surface", body: cutter},
  ]}));
  assert.equal(cut.newSurfaces?.length, 3);
  near((await core.surface.properties(cutter)).areaMm2, 120);
  const pieces = [body, ...cut.newSurfaces!];
  const areas = await Promise.all(pieces.map(async part => (await core.surface.properties(part)).areaMm2));
  near(areas.reduce((a, b) => a + b), 100);
  await saved(core, scene);
  const whole = sheet(await core.surface.stitch({sceneId, bodies: pieces}));
  near((await core.surface.properties(whole)).areaMm2, 100);
});

test("Surface Trim projects an open line through both sides of a cylinder", async (t) => {
  const {core, scene} = await startCore(t, "Curved Trim");
  const sceneId = scene.id;
  const profile = await circle(scene, 5);
  const body = sheet(await core.surface.extrude({sceneId, profile: path(profile.edge), distance: 10}));
  const sketch = await scene.sketches.create(scene.construction.builtin.planes.xy);
  const line = await sketch.primitives.add("line", {from: [0, -8], to: [0, 8]});
  await sketch.complete();
  const cutters = [{type: "sketch" as const, path: path(...line.curves)}];
  const result = committed(await core.surface.trim({sceneId, body, cutters, mode: "both"}));
  assert.equal(result.newSurfaces?.length, 1);
  for (const piece of [body, ...result.newSurfaces!])
    near((await core.surface.properties(piece)).areaMm2, 50 * Math.PI, 1e-4);
  await core.surface.trim({sceneId, body, cutters, mode: "remove", regions: [[-5, 0, 5]]}, {editFeature: result.id});
  const proxy = await scene.getProxyFor(body);
  assert.ok(proxy.positions.every((p, i) => i % 3 !== 0 || p >= -1e-5));
  near((await core.surface.properties(body)).areaMm2, 50 * Math.PI, 1e-4);
  await saved(core, scene);
});

test("Surface Trim traverses a stitched seam when picking a region on the seam", async (t) => {
  const {core, scene} = await startCore(t, "Trim stitched walls");
  const sceneId = scene.id;
  const profile = path(...(await rectangle(scene, [2, 2], [42, 22])).lines);
  const body = sheet(await core.surface.extrude({sceneId, profile, distance: 10}));
  const cutter = sheet(await core.surface.patch({sceneId, grid: {
    plane: scene.construction.builtin.planes.xy, width: 50, height: 25, offset: 5,
  }}));
  await core.surface.trim({sceneId, body, cutters: [{type: "surface", body: cutter}], mode: "keep", regions: [[2, 2, 2]]});
  const stats = await core.surface.properties(body);
  assert.equal(stats.faces, 4);
  near(stats.areaMm2, 600);
  await saved(core, scene);
});

test("Surface C, trimmed sheet extends, splits and rejoins", async (t) => {
  const {core, scene} = await startCore(t, "Trim and extend");
  const sceneId = scene.id;
  const {lines} = await rectangle(scene, [0, 0], [100, 60]);
  const body = sheet(await core.surface.patch({sceneId, boundary: path(...lines)}));
  const hole = await circle(scene, 10, [25, 30]);
  await core.surface.trim({sceneId, body, boundary: path(hole.edge)});
  near((await core.surface.properties(body)).areaMm2, 6000 - 100 * Math.PI);
  const proxy = await scene.getProxyFor(body);
  const right = proxy.edges.find(
    (e) => proxy.edgePoints[3 * e.firstPoint] === 100 && proxy.edgePoints[3 * (e.firstPoint + e.pointCount - 1)] === 100
  )!;
  await core.surface.extend({sceneId, edge: {type: "edge", edge: right.edge}, distance: 20});
  near((await core.surface.properties(body)).areaMm2, 7200 - 100 * Math.PI);
  const offset = await scene.parameters.add({name: "split", unit: "mm", formula: "60"});
  const c = committed(
    await scene.construction.create({type: "offsetPlane", support: scene.construction.builtin.planes.yz, offset: "split"})
  );
  const cut = committed(await core.surface.cutByPlane({sceneId, body, plane: {sceneId, id: c.id}}));
  near((await core.surface.properties(body)).areaMm2, 3600 - 100 * Math.PI);
  await scene.parameters.update(offset.id, {formula: "70"});
  near((await core.surface.properties(body)).areaMm2, 4200 - 100 * Math.PI);
  const second = sheet(cut);
  near((await core.surface.properties(second)).areaMm2, 3000);
  const merged = sheet(await core.surface.stitch({sceneId, bodies: [body, second]}));
  near((await core.surface.properties(merged)).areaMm2, 7200 - 100 * Math.PI);
  await saved(core, scene, "03-trim-and-extend");
});

test("Shared CPU policy resizes between geometry commands without changing the model", async t => {
  if (process.env.PAMATCAD_TEST_RUNTIME === "wasm") return t.skip("Native pool only");
  const {core, scene} = await startCore(t, "Live thread settings");
  const initial = await core.performance();
  assert.deepEqual(initial.settings, {multithreading: true, spareThreads: 2});
  const base = await rectangle(scene, [0, 0], [24, 16]);
  const input = {sceneId: scene.id, profile: path(...base.lines), distance: 5};
  const history = await scene.timeline.list();
  for (const [multithreading, spareThreads] of [[false, 0], [true, 0], [true, 99], [true, 2]] as const) {
    const status = await core.performance({multithreading, spareThreads});
    assert.equal(status.threads, multithreading ? Math.max(1, Math.min(initial.ceiling, initial.logicalCpus - spareThreads)) : 1);
    assert.deepEqual(await core.performance(), status);
    const preview = await core.surface.extrude(input, {preview: true});
    assert.ok("revision" in preview && preview.newSurfaces?.[0]);
    const proxy = await scene.getProxyFor(preview.newSurfaces[0], {preview: true, revision: preview.revision});
    assert.equal(proxy.faces.length, 4);
    await scene.discardPreview();
  }
  assert.deepEqual(await scene.timeline.list(), history);
  assert.deepEqual(await core.performance(), initial);
});

test("Surface Sweep drafts display a folded bend but only checked geometry can be applied", async t => {
  const {core, scene} = await startCore(t, "Sweep bend");
  const sceneId = scene.id;
  const {xy, yz} = scene.construction.builtin.planes;
  const spine = await scene.sketches.create(xy);
  // Cubic spans around the tight fourth fit point in the reported sweep.
  const poles: [number, number][] = [
    [0, 0], [2.44716, 1.85399], [4.2724, 5.64322], [7.34149, 5.56198],
    [12.52729, 5.42471], [17.39517, 2.40326], [21.64413, -0.57292],
    [26.96175, -4.29765], [29.46417, -11.96271], [35.55801, -14.20229],
    [38.07519, -15.12739], [38.31624, -9.55636], [39.17484, -7.01573],
  ];
  await spine.primitives.add("spline", {points: poles.filter((_, i) => i % 3 === 0), fit: true});
  const {curve, fitPoints: nodes} = (await spine.state()).splines[0]!;
  for (const [i, node] of nodes.entries()) {
    if (node.incoming) await spine.drag(node.incoming, poles[i * 3 - 1]!);
    if (node.outgoing) await spine.drag(node.outgoing, poles[i * 3 + 1]!);
  }
  await spine.complete();
  const section = await scene.sketches.create(yz);
  const corners: [number, number][] = [
    [-0.82059, -3.10472], [1.66962, -3.39784], [3.33319, 1.09333],
    [2.82390, 2.65234], [-1.13205, 2.25484], [-2.93906, -1.74892],
  ];
  const lines: LineRef[] = [];
  for (const [i, from] of corners.entries()) {
    const line = await section.primitives.add("line", {from, to: corners[(i + 1) % corners.length]!});
    lines.push(...line.curves);
  }
  await section.complete();
  const input = {sceneId, profile: path(...lines), path: path(curve)};
  const before = await scene.timeline.list();
  await assert.rejects(core.surface.sweep({...input, draft: true}), /requires preview/);
  const draft = await core.surface.sweep({...input, draft: true}, {preview: true});
  assert.ok("revision" in draft && draft.newSurfaces?.[0]);
  const proxy = await scene.getProxyFor(draft.newSurfaces[0], {preview: true, revision: draft.revision});
  assert.equal(proxy.faces.length, 6);
  assert.ok(proxy.triangles.length);
  await assert.rejects(core.surface.sweep(input), /intersect/);
  await assert.rejects(core.surface.sweep(input, {preview: true}), error => {
    const faces = (error as import("@pamatcad/sdk").CoreError).details?.sweepFaces;
    assert.ok(faces && faces.length >= 2);
    for (const [body, slot] of faces) {
      assert.equal(body, 0);
      assert.ok(proxy.faces.some(f => "faceId" in f.face && f.face.faceId === slot));
    }
    return true;
  });
  assert.deepEqual(await scene.timeline.list(), before);
  const modern = {...input, parameters: {placement: {alignment: "preserve" as const}}};
  const quick = await core.surface.sweep({...modern, draft:true}, {preview:true});
  assert.ok("revision" in quick && quick.newSurfaces?.[0]);
  assert.equal((await scene.getProxyFor(quick.newSurfaces[0],{preview:true,revision:quick.revision})).faces.length,6);
  await assert.rejects(core.surface.sweep(modern, {preview:true}), error =>
    !!(error as import("@pamatcad/sdk").CoreError).details?.sweepFaces?.length);
  assert.deepEqual(await scene.timeline.list(),before);
  const valid = {...input, fixed: true};
  const checked = await core.surface.sweep(valid, {preview: true});
  assert.ok("revision" in checked);
  const body = sheet(await core.surface.sweep(valid));
  assert.equal((await core.surface.properties(body)).faces, 6);
  assert.equal((await scene.timeline.list()).length, before.length + 1);
  await saved(core, scene);
});

test("Surface Sweep rotation, percentage taper, multiple open profiles and replay", async t => {
  const {core,scene}=await startCore(t,"Sheet sweep sections");
  const {xy,xz}=scene.construction.builtin.planes;
  const line=async (width:number)=>{
    const sketch=await scene.sketches.create(xy);
    const edge=await sketch.primitives.add("line",{from:[-width,0],to:[width,0]});
    await sketch.complete();
    return path(...edge.curves);
  };
  const sketch=await scene.sketches.create(xz);
  const a=await sketch.primitives.add("line",{from:[0,0],to:[0,5]});
  const b=await sketch.primitives.add("line",{from:[0,5],to:[0,20]});
  await sketch.complete();
  const profile=await line(2),middle=await line(3),end=await line(4);
  const base={sceneId:scene.id,profile,path:path(...a.curves,...b.curves)};
  for(const endPercent of [50,100,200]){
    const input={...base,parameters:{placement:{rotation:90},section:{type:"scale" as const,endPercent}}};
    const preview=await core.surface.sweep(input,{preview:true});
    assert.ok("revision" in preview && preview.newSurfaces?.length===1);
    const proxy=await scene.getProxyFor(preview.newSurfaces[0]!,{preview:true,revision:preview.revision});
    for(let i=0;i<proxy.positions.length;i+=3) near(proxy.positions[i]!,0,1e-5);
    const ref=sheet(await core.surface.sweep(input));
    near((await core.surface.properties(ref)).areaMm2,40*(1+endPercent/100),1e-4);
  }
  const size=await scene.parameters.add({name:"sheet_size",formula:"50",unit:"scalar"});
  const taper={...base,parameters:{section:{type:"scale" as const,endPercent:"sheet_size"}}};
  const tapered=committed(await core.surface.sweep(taper));
  await scene.parameters.update(size.id,{name:"sheet_percent",formula:"150"});
  assert.ok(JSON.stringify(await scene.features.get(tapered.id)).includes("sheet_percent"));
  near((await core.surface.properties(tapered.newSurfaces![0]!)).areaMm2,100,1e-4);
  const edit=committed(await core.surface.sweep({...base,parameters:{placement:{rotation:30}}},{editFeature:tapered.id}));
  assert.deepEqual(edit.newSurfaces,tapered.newSurfaces);
  near((await core.surface.properties(edit.newSurfaces![0]!)).areaMm2,80,1e-4);
  const input={...base,parameters:{section:{type:"sections" as const,sections:[
    {profile:middle,percentage:50},{profile:end,percentage:100},
  ]}}};
  const result=sheet(await core.surface.sweep(input));
  near((await core.surface.properties(result)).areaMm2,120,1e-3);
  const closed=await circle(scene,1);
  const before=await scene.timeline.list();
  for(const percentage of [0,50,99,110]){
    await assert.rejects(core.surface.sweep({...base,parameters:{section:{type:"sections",sections:[
      {profile:middle,percentage:50},{profile:end,percentage}
    ]}}}),/percent/);
  }
  await assert.rejects(core.surface.sweep({...base,parameters:{section:{type:"sections",
    sections:[{profile:closed.profile,percentage:100}]}}}),/closure/);
  await assert.rejects(core.surface.sweep({...base,parameters:{section:{type:"scale",endPercent:0}}}),/positive/);
  await assert.rejects(core.surface.sweep({...base,parameters:{transition:"round",placement:{alignment:"preserve"}}}),/perpendicular/);
  assert.deepEqual(await scene.timeline.list(),before);
  await saved(core,scene);
});

test("Surface Sweep frame, guide, support, corners and hole boundaries stay uncapped", async t=>{
  const {core,scene}=await startCore(t,"Sheet sweep frames");
  const {xy,xz}=scene.construction.builtin.planes;
  const spine=async (x:number,turn=false)=>{
    const sketch=await scene.sketches.create(xz);
    const first=await sketch.primitives.add("line",{from:[x,0],to:[x,20]});
    const second=turn?await sketch.primitives.add("line",{from:[x,20],to:[x+15,20]}):undefined;
    await sketch.complete();
    return path(...first.curves,...(second?.curves??[]));
  };
  const {profile}=await circle(scene,1,[2,0]);
  const base={sceneId:scene.id,profile,path:await spine(0)};
  const guide=await spine(3);
  for(const orientation of [
    {type:"correctedFrenet"},{type:"frenet"},{type:"fixedFrame",frame:xy},{type:"discrete"},
    {type:"fixedBinormal",axis:{type:"construction",axis:scene.construction.builtin.axes.y}},
    {type:"guide",path:guide,contact:"border",correspondence:"normalPlane"},
  ] as const){
    const ref=sheet(await core.surface.sweep({...base,parameters:{orientation}}));
    near((await core.surface.properties(ref)).areaMm2,40*Math.PI,1e-3);
  }
  await assert.rejects(core.surface.sweep({...base,parameters:{orientation:{type:"guide",path:guide},
    section:{type:"scale",endPercent:50}}}),/independent/);
  const bend=await spine(2,true);
  for(const transition of ["miter","round"] as const){
    const ref=sheet(await core.surface.sweep({...base,path:bend,parameters:{transition}}));
    assert.ok((await core.surface.properties(ref)).faces>=2);
  }
  const ring=await scene.sketches.create(xy);
  for(const diameter of [6,2])await ring.primitives.add("circle",{center:[0,0],diameter});
  await ring.complete();
  const annulus=(await scene.sketches.getProxy(ring.id)).regions!.find(r=>r.holes.length===1)!.region;
  const solid=await core.solid.extrude(annulus,{length1:20});
  const cap=await solid.faces.endCap1({profile:annulus}).only();
  for(const profile of [annulus,cap]){
    const f=committed(await core.surface.sweep({...base,profile,parameters:{}}));
    assert.equal(f.newSurfaces?.length,2);
    assert.equal(f.newSolids.length,0);
  }
  const box=await rectangle(scene);
  const block=await core.solid.extrude(box.profile,{length1:20});
  const body=await scene.bodies.get(block.newSolids[0]!.id);
  const faces=[];
  for(const face of await body.faces.all())if(Math.abs((await body.faces.properties(face)).centroid[1])<1e-7)faces.push(face);
  const supported=sheet(await core.surface.sweep({...base,path:await spine(2),parameters:{orientation:{type:"supportSurface",faces}}}));
  near((await core.surface.properties(supported)).areaMm2,40*Math.PI,1e-3);
  await saved(core,scene);
});

test("Surface B, revolved inlet, transition loft and swept outlet", async (t) => {
  const {core, scene} = await startCore(t, "Transition duct");
  const sceneId = scene.id;
  const {xy, xz, yz} = scene.construction.builtin.planes;
  const meridian = await scene.sketches.create(xz);
  const line = await meridian.primitives.add("line", {from: [10, 0], to: [10, 20]});
  await meridian.complete();
  const inlet = sheet(
    await core.surface.revolve({sceneId, profile: path(...line.curves), axis: {type: "global", axis: "z"}, angle: 360})
  );
  const radius = await scene.parameters.add({name: "outlet_radius", formula: "15", unit: "mm"});
  async function ring(z: number, section: "inlet" | "outlet", end = false) {
    const support = end ? yz : xy;
    const plane = z
      ? {sceneId, id: committed(await scene.construction.create({type: "offsetPlane", support, offset: z})).id}
      : support;
    const sketch = await scene.sketches.create(plane);
    const {id, curves} = await sketch.primitives.add("circle", {
      center: end ? [0, 90] : [0, 0],
      diameter: section === "outlet" ? 30 : 20,
    });
    if (section === "outlet")
      await sketch.dimensions.add("radius", {curve: curves[0]!, mode: "driving", value: "outlet_radius"});
    await sketch.complete();
    return path({sceneId, sketchId: sketch.id, id});
  }
  const a = await ring(20, "inlet"),
    b = await ring(50, "outlet");
  const transition = sheet(await core.surface.loft({sceneId, sections: [a, b]}));
  const spine = await scene.sketches.create(xz);
  const elbow = await spine.primitives.add("arc", {center: [40, 50], radius: 40, start: 90, end: 180});
  await spine.complete();
  const bend = sheet(await core.surface.sweep({sceneId, profile: b, path: {...path(...elbow.curves), reverse: true}}));
  const bottom = sheet(await core.surface.patch({sceneId, boundary: await ring(0, "inlet")}));
  const outlet = sheet(await core.surface.patch({sceneId, boundary: await ring(40, "outlet", true)}));
  const body = committed(await core.surface.stitch({sceneId, bodies: [inlet, transition, bend, bottom, outlet]}));
  assert.equal(body.newSolids.length, 1);
  const solid = await scene.bodies.get(body.newSolids[0]!.id);
  near(await volume(solid), 6750 * Math.PI + 4500 * Math.PI ** 2, 0.01);
  await scene.parameters.update(radius.id, {formula: "12"});
  near(await volume(solid), 5640 * Math.PI + 2880 * Math.PI ** 2, 0.01);
  await scene.parameters.update(radius.id, {formula: "15"});
  near(await volume(solid), 6750 * Math.PI + 4500 * Math.PI ** 2, 0.01);
  await saved(core, scene, "02-transition-duct");
});

test("Unstitch opens a seam, a partial chain or a complete loop on a cube", async t => {
  const {core, scene} = await startCore(t, "Cube seams"), sceneId = scene.id;
  const rect = await rectangle(scene, [0, 0], [10, 10]);
  const box = committed(await core.solid.extrude(rect.profile, {length1: 10})).newSolids[0]!;
  const proxy = await scene.getProxyFor(box);
  const lid = proxy.faces[0]!;
  const edges = lid.edgeIds.map(id => ({type: "edge" as const, edge: proxy.edges.find(e => e.edge.edgeId === id)!.edge}));
  assert.equal(edges.length, 4);
  const first = edges[0]!;
  await assert.rejects(core.surface.unstitch({sceneId, edges: [first, first]}), /only once/);
  await assert.rejects(core.surface.unstitch({sceneId, edges, faces: [lid.face]}), /either/);
  await assert.rejects(core.surface.unstitch({sceneId, faces: proxy.faces.map(f => f.face), keepConnected: true}), /boundary/);
  for (const n of [1, 2, 3, 4]) {
    const draft = await core.surface.unstitch({sceneId, edges: edges.slice(0, n)}, {preview: true});
    assert.ok("revision" in draft);
    assert.equal(draft.newSurfaces?.length, n === 4 ? 2 : 1);
    const parts = await Promise.all(draft.newSurfaces!.map(b => scene.getProxyFor(b, {preview: true, revision: draft.revision})));
    assert.equal(parts.flatMap(p => p.faces).length, 6);
    assert.equal(parts.flatMap(p => p.edges).length, 12 + n);
    await scene.discardPreview();
    assert.equal((await scene.getProxyFor(box)).edges.length, 12);
  }
  const slit = sheet(await core.surface.unstitch({sceneId, edges: [first]}));
  const stats = await core.surface.properties(slit);
  assert.equal(stats.freeEdges, 2);
  near(stats.areaMm2, 600);
  assert.equal((await core.surface.controlNet(lid.face)).locked.length, 10);
  await saved(core, scene);
  const restored = committed(await core.surface.stitch({sceneId, bodies: [slit]}));
  near(await volume(await scene.bodies.get(restored.newSolids[0]!.id)), 1000);
  await saved(core, scene);
});

test("Unstitch preserves selected components and leaves unselected joins intact", async t => {
  const {core, scene} = await startCore(t, "Face groups"), sceneId = scene.id;
  const rect = await rectangle(scene, [0, 0], [10, 10]);
  const box = committed(await core.solid.extrude(rect.profile, {length1: 10})).newSolids[0]!;
  const solid = await scene.bodies.get(box.id);
  const lid = await solid.faces.query({normal: [0, 0, 1]}).only();
  const wall = await solid.faces.query({normal: [1, 0, 0]}).only();
  const floor = await solid.faces.query({normal: [0, 0, -1]}).only();
  const faces = [lid, wall];
  const separate = await core.surface.unstitch({sceneId, faces}, {preview: true});
  assert.equal(separate.newSurfaces?.length, 3);
  const disjoint = await core.surface.unstitch({sceneId, faces: [floor, lid], keepConnected: true}, {preview: true});
  assert.equal(disjoint.newSurfaces?.length, 3);
  const parts = committed(await core.surface.unstitch({sceneId, faces, keepConnected: true})).newSurfaces!;
  const properties = await Promise.all(parts.map(b => core.surface.properties(b)));
  assert.deepEqual(properties.map(b => [b.faces, b.freeEdges]), [[2, 6], [4, 6]]);
  near(properties[0]!.areaMm2 + properties[1]!.areaMm2, 600);
  assert.equal((await core.surface.controlNet(lid)).locked.length, 4);
  const picks = await Promise.all(parts.map(async b => {
    const proxy = await scene.getProxyFor(b);
    const shared = proxy.edges.find(e => proxy.faces.filter(f => f.edgeIds.includes(e.edge.edgeId)).length === 2)!;
    return {type: "edge" as const, edge: shared.edge};
  }));
  await assert.rejects(core.surface.unstitch({sceneId, edges: picks}), /one body/);
  const rejoined = committed(await core.surface.stitch({sceneId, bodies: parts}));
  near(await volume(await scene.bodies.get(rejoined.newSolids[0]!.id)), 1000);
  await saved(core, scene);
});

test("Unstitch releases one fold of a three-panel sheet", async t => {
  const {core, scene} = await startCore(t, "Folded sheet"), sceneId = scene.id;
  const {lines} = await rectangle(scene, [0, 0], [10, 10]);
  const body = sheet(await core.surface.extrude({sceneId, profile: path(...lines.slice(0, 3)), distance: 10}));
  const proxy = await scene.getProxyFor(body);
  const pick = (n: number) => ({type: "edge" as const,
    edge: proxy.edges.find(e => proxy.faces.filter(f => f.edgeIds.includes(e.edge.edgeId)).length === n)!.edge});
  await assert.rejects(core.surface.unstitch({sceneId, edges: [pick(1)]}), /shared/);
  const result = committed(await core.surface.unstitch({sceneId, edges: [pick(2)]}));
  const bodies = [body, ...result.newSurfaces!];
  const stats = await Promise.all(bodies.map(b => core.surface.properties(b)));
  assert.deepEqual(stats.map(p => p.faces).sort(), [1, 2]);
  near(stats[0]!.areaMm2 + stats[1]!.areaMm2, 300);
  await core.surface.stitch({sceneId, bodies});
  await saved(core, scene);
});

test("Reverse Normals aligns a folded chain from either reference and preserves sheets", async t => {
  const {core, scene} = await startCore(t, "Orientation");
  const sceneId = scene.id;
  const panel = async (x: number, z: number, endX: number, endZ: number, lo = 0, hi = 10) =>
    sheet(await core.surface.patch({sceneId, net: {u: 2, v: 2, degreeU: 1, degreeV: 1,
      poles: [[x,lo,z], [x,hi,z], [endX,lo,endZ], [endX,hi,endZ]]}}));
  const a = await panel(0,0,10,0), b = await panel(10,10,10,0), c = await panel(10,10,20,10);
  const neighbor = await panel(20,10,30,10,2,8);
  const corner = await panel(10,0,20,0,10,20);
  const bodies = [a,c,b], input = {sceneId, bodies, mode: "consistent" as const};
  const before = await Promise.all(bodies.map(r => scene.getProxyFor(r)));
  const count = (await scene.timeline.list()).length;
  for (const bad of [{bodies: [a,c]}, {bodies: [a,corner]}, {bodies: [a,a]}, {reference: neighbor},
    {body: b}, {bodies: [a]}]) {
    await assert.rejects(core.surface.reverseNormals({...input, ...bad}));
  }
  assert.equal((await scene.timeline.list()).length, count);
  const independent = committed(await core.surface.reverseNormals({sceneId, bodies: [a,c]}));
  assert.deepEqual(independent.affectedSurfaces, [a,c]);
  for (const [i,r] of [a,c].entries()) {
    const flipped = await scene.getProxyFor(r);
    assert.ok(flipped.normals.every((n,j) => n === -before[i]!.normals[j]!));
  }
  await scene.history.undo();
  const preview = {preview: true};
  const partial = await core.surface.reverseNormals({...input, bodies: [c,neighbor], flip: true}, preview);
  assert.deepEqual(partial.affectedSurfaces, [c,neighbor]);
  for (const options of [{reference: b}, {flip: true}]) {
    const draft = await core.surface.reverseNormals({...input, ...options}, preview);
    assert.deepEqual(draft.affectedSurfaces, [a,c]);
  }
  const draft = await core.surface.reverseNormals(input, preview);
  assert.deepEqual(draft.affectedSurfaces, [b]);
  assert.deepEqual(await scene.getProxyFor(b), before[2]);
  const feature = committed(await core.surface.reverseNormals(input));
  assert.deepEqual(feature.affectedSurfaces, [b]);
  assert.equal((await scene.timeline.list()).length, count + 1);
  assert.equal((await scene.bodies.all()).length, count);
  assert.deepEqual(await scene.getProxyFor(a), before[0]);
  const after = await scene.getProxyFor(b);
  assert.ok(after.normals.every((n,j) => n === -before[2]!.normals[j]!));
  assert.ok(before[2]!.faces[0]!.faceKeys.every(k => after.faces[0]!.faceKeys.includes(k)));
  assert.equal((await core.surface.reverseNormals(input, preview)).affectedSurfaces?.length ?? 0, 0);
  await scene.discardPreview();
  const edit = committed(await core.surface.reverseNormals({...input, reference: b}, {editFeature: feature.id}));
  assert.deepEqual(edit.affectedSurfaces, [a,c]);
  assert.equal((await scene.timeline.list()).length, count + 1);
  await saved(core, scene);
  const extra = await panel(10,0,20,0);
  await assert.rejects(core.surface.reverseNormals({...input, bodies: [a,b,extra]}), /seam|edge|connected/i);
});

test("Reverse Normals follows circular boundaries", async t => {
  const {core, scene} = await startCore(t, "Circular seam");
  const sceneId = scene.id, profile = path((await circle(scene, 5)).edge);
  const wall = sheet(await core.surface.extrude({sceneId, profile, distance: 10}));
  const cap = sheet(await core.surface.patch({sceneId, boundary: profile}));
  const input = {sceneId, bodies: [wall,cap], mode: "consistent" as const};
  const first = await core.surface.reverseNormals(input, {preview: true});
  await core.surface.reverseNormals({sceneId, body: cap});
  const second = await core.surface.reverseNormals(input, {preview: true});
  assert.deepEqual([...(first.affectedSurfaces ?? []), ...(second.affectedSurfaces ?? [])], [cap]);
});

test("Surface D, imported solid opens and restitches", async (t) => {
  const {core, scene} = await startCore(t, "Imported solid");
  const sceneId = scene.id;
  const source = await core.scene.create("Source");
  const base = await rectangle(source, [-15, -15], [15, 15]);
  const block = await core.solid.extrude(base.profile, {length1: 20});
  const proxy = await source.getProxyFor(block.newSolids[0]!);
  const corners = proxy.edges.filter(
    ({firstPoint, pointCount}) =>
      pointCount === 2 && Math.abs(proxy.edgePoints[3 * firstPoint + 2]! - proxy.edgePoints[3 * firstPoint + 5]!) > 19
  );
  assert.equal(corners.length, 4);
  await core.solid.fillet(
    corners.map((e) => e.edge),
    {radius: 2}
  );
  const hole = await circle(source, 4);
  await core.solid.extrude(hole.profile, {length1: 25, mode: "cut"});
  const expected = 20 * (900 - 16 * Math.PI - 4 * (4 - Math.PI));
  for (const encoding of [undefined, "text", "binary"] as const) {
    const format = encoding ? "brep" : "step";
    const file = await source.export({format, encoding});
    const dest = encoding ? await core.scene.create("BREP import") : scene;
    const sceneId = dest.id;
    const result = committed(
      await core.solid.import({
        sceneId,
        filename: "source." + format,
        format,
        base64: Buffer.from(file.bytes).toString("base64"),
      })
    );
    const target = await dest.bodies.get(result.newSolids[0]!.id);
    const cap = await target.faces.query({normal: [0, 0, 1]}).only();
    const imported = await dest.getProxyFor(result.newSolids[0]!);
    const cut = await core.surface.unstitch({sceneId, edges: [{type: "edge", edge: imported.edges[0]!.edge}]}, {preview: true});
    assert.equal(cut.newSurfaces?.length, 1);
    await dest.discardPreview();
    await assert.rejects(core.surface.reverseNormals({sceneId, body: result.newSolids[0]!}), /Select a surface/);
    const parts = committed(await core.surface.unstitch({sceneId, faces: [cap]})).newSurfaces!;
    assert.equal(parts.length, 2);
    const aligned = await core.surface.reverseNormals({sceneId, bodies: parts, mode: "consistent"}, {preview: true});
    assert.equal(aligned.affectedSurfaces?.length ?? 0, 0);
    await dest.discardPreview();
    for (const body of parts) {
      const properties = await core.surface.properties(body);
      const preview = await core.surface.reverseNormals({sceneId, body}, {preview: true});
      assert.ok("revision" in preview);
      const query = {preview: true, revision: preview.revision};
      const cold = await dest.getProxyFor(body, query);
      const before = await dest.getProxyFor(body);
      const draft = await dest.getProxyFor(body, query);
      assert.deepEqual(draft, cold);
      assert.deepEqual(await dest.getProxyFor(body), before);
      await core.surface.reverseNormals({sceneId, body});
      const flipped = await dest.getProxyFor(body);
      assert.deepEqual(await core.surface.properties(body), properties);
      const reversed = before.triangles.slice();
      for (let i = 0; i < reversed.length; i += 3) {
        [reversed[i + 1], reversed[i + 2]] = [reversed[i + 2]!, reversed[i + 1]!];
      }
      for (const proxy of [draft, flipped]) {
        assert.notEqual(proxy.revision, before.revision);
        assert.deepEqual(proxy.positions, before.positions);
        assert.deepEqual(proxy.edgePoints, before.edgePoints);
        assert.deepEqual(proxy.triangles, reversed);
        assert.equal(proxy.normals.length, before.normals.length);
        assert.ok(proxy.normals.every((n, i) => n === -before.normals[i]!));
        assert.ok(proxy.edges.every(({edge}) => edge.revision === proxy.revision));
        assert.ok(proxy.vertices.every(({vertex}) => vertex.revision === proxy.revision));
      }
      for (const [i, face] of before.faces.entries()) {
        assert.ok(face.faceKeys.every(key => flipped.faces[i]!.faceKeys.includes(key)));
      }
      await core.surface.reverseNormals({sceneId, body});
      const restored = await dest.getProxyFor(body);
      assert.deepEqual(restored.triangles, before.triangles);
      assert.deepEqual(restored.normals, before.normals);
    }
    const rejoined = committed(await core.surface.stitch({sceneId, bodies: parts}));
    const closed = await dest.bodies.get(rejoined.newSolids[0]!.id);
    near(await volume(closed), expected, 0.001);
    const side = await closed.faces.query({normal: [1, 0, 0]}).only();
    const release = committed(await core.surface.unstitch({sceneId, faces: [side]}));
    const net = await core.surface.controlNet(side);
    assert.deepEqual([net.net.u, net.net.v, net.locked.length], [4, 4, 0]);
    const changes = [1, 2].flatMap((u) => [1, 2].map((v) => ({u, v, x: 3})));
    await core.surface.editControlPoints({sceneId, face: side, changes});
    const repaired = committed(await core.surface.stitch({sceneId, bodies: release.newSurfaces!}));
    near(await volume(await dest.bodies.get(repaired.newSolids[0]!.id)), expected + 390, 0.01);
    if (encoding) await dest.close();
  }
  await saved(core, scene, "04-imported-solid");
});

test("Surface E, sculpt a saddle and preserve a rational cylinder during refinement", async (t) => {
  const {core, scene} = await startCore(t, "NURBS playground");
  const sceneId = scene.id;
  const plane = scene.construction.builtin.planes.xy;
  const saddle = sheet(await core.surface.patch({sceneId, grid: {plane, width: 80, height: 60, u: 8, v: 6}}));
  const face = (await (await scene.bodies.get(saddle.id)).faces.all())[0]!;
  const changes = Array.from({length: 48}, (_, k) => {
    const u = Math.floor(k / 6),
      v = k % 6;
    return {u, v, z: (u - 3.5) * (v - 2.5)};
  });
  await core.surface.editControlPoints({sceneId, face, changes});
  const net: SurfaceNet = {
    u: 3,
    v: 2,
    degreeU: 2,
    degreeV: 1,
    poles: [
      [10, 0, 0],
      [10, 0, 20],
      [10, 10, 0],
      [10, 10, 20],
      [0, 10, 0],
      [0, 10, 20],
    ],
    weights: [1, 1, Math.SQRT1_2, Math.SQRT1_2, 1, 1],
  };
  const edited = await core.surface.controlNet(face);
  assert.deepEqual([edited.net.u, edited.net.v], [8, 6]);
  near(edited.net.poles[0]![2], 8.75);
  near(edited.net.poles[5]![2], -8.75);
  for (const point of net.poles) {
    point[0] += 110;
    point[1] += 35;
  }
  const wall = sheet(await core.surface.patch({sceneId, net}));
  near((await core.surface.properties(wall)).areaMm2, 100 * Math.PI, 1e-4);
  const target = (await (await scene.bodies.get(wall.id)).faces.all())[0]!;
  await core.surface.editControlPoints({
    sceneId,
    face: target,
    degreeU: 3,
    degreeV: 3,
    insertU: 0.5,
    insertV: 0.5,
    changes: [],
  });
  near((await core.surface.properties(wall)).areaMm2, 100 * Math.PI, 1e-4);
  await assert.rejects(core.surface.editControlPoints({sceneId, face: target, changes: [{u: 1, v: 1, weight: -1}]}));
  for (const format of ["brep", "step"] as const) {
    const bytes = (await scene.export({format, bodies: [wall]})).bytes;
    const dest = await core.scene.create("Free sheets");
    const restored = sheet(
      await core.surface.import({
        sceneId: dest.id,
        filename: "sheet." + format,
        base64: Buffer.from(bytes).toString("base64"),
      })
    );
    near((await core.surface.properties(restored)).areaMm2, 100 * Math.PI, 1e-4);
    await dest.close();
  }
  await saved(core, scene, "05-nurbs-playground");
});

test("Control points blend grid steps once, smooth simultaneously and replay", async (t) => {
  const {core, scene} = await startCore(t, "Soft control points");
  const sceneId = scene.id, plane = scene.construction.builtin.planes.xy;
  const body = sheet(await core.surface.patch({sceneId, grid: {plane, width: 40, height: 40, u: 7, v: 7}}));
  const face = (await scene.getProxyFor(body)).faces[0]!.face;
  const {layout, normals} = await core.surface.controlNet(face);
  const softSelection = {radius: 2, falloff: "smooth" as const};
  const changes = [2, 4].map(u => ({u, v: 3, normal: "3 mm", softSelection}));
  const input = {sceneId, face, layout, changes};
  const preview = await core.surface.editControlPoints(input, {preview: true});
  assert.ok("revision" in preview && preview.controlNet);
  const poles = preview.controlNet.net.poles;
  const dz = 3 * normals[17]![2];
  near(Math.abs(dz), 3);
  near(poles[17]![2], dz);
  near(poles[24]![2], dz * 20 / 27);
  near(poles[3]![2], dz * 7 / 27);
  near(poles[2]![2], 0);
  const linear = await core.surface.editControlPoints({...input, changes: [
    {u: 3, v: 3, z: 6, softSelection: {radius: 2, falloff: "linear"}, weight: 2}
  ]}, {preview: true});
  assert.ok("revision" in linear && linear.controlNet);
  near(linear.controlNet.net.poles[25]![2], 4);
  near(linear.controlNet.net.weights![25]!, 1);
  const smoothing = {passes: 1, strength: 100};
  const smooth = await core.surface.editControlPoints({...input, changes: [
    {u: 3, v: 3, z: 8, weight: 2, smoothing}, {u: 3, v: 4, smoothing}, {u: 0, v: 0, z: 1, smoothing},
  ]}, {preview: true});
  assert.ok("revision" in smooth && smooth.controlNet);
  near(smooth.controlNet.net.poles[24]![2], 0);
  near(smooth.controlNet.net.poles[25]![2], 2);
  near(smooth.controlNet.net.weights![24]!, 2);
  near(smooth.controlNet.net.poles[0]![2], 1);
  const repeat = await core.surface.editControlPoints({...input, changes: [
    {u: 3, v: 3, z: 8, smoothing: {passes: 2, strength: 50}},
    {u: 0, v: 0, z: 1, smoothing: {...smoothing, preserveBoundary: false}}
  ]}, {preview: true});
  assert.ok("revision" in repeat && repeat.controlNet);
  near(repeat.controlNet.net.poles[24]![2], 2);
  near(repeat.controlNet.net.poles[0]![2], 0);
  await assert.rejects(core.surface.editControlPoints({...input, changes: [{u: 1, v: 1, x: 1, normal: 2}]}), /XYZ/);
  await assert.rejects(core.surface.editControlPoints({...input, changes: [
    {u: 1, v: 1, normal: 1, softSelection: {...softSelection, radius: 0}}
  ]}), /radius/);
  await assert.rejects(core.surface.editControlPoints({...input, changes: [
    {u: 1, v: 1, smoothing: {strength: 120, passes: 1}}
  ]}), /strength/);
  await core.surface.editControlPoints(input);
  assert.deepEqual(await core.surface.controlNet(face), preview.controlNet);
  await core.surface.editControlPoints({sceneId, face, changes: [{u: 2, v: 3, smoothing: {passes: 2, strength: 30}}]});
  await saved(core, scene);
});

test("Control points preview and commit the same face and refined grid", async (t) => {
  const {core, scene} = await startCore(t, "Control points");
  const sceneId = scene.id,
    plane = scene.construction.builtin.planes.xy;
  const body = sheet(await core.surface.patch({sceneId, grid: {plane, width: 40, height: 20}}));
  const face = (await scene.getProxyFor(body)).faces[0]!.face;
  const {layout} = await core.surface.controlNet(face);
  const height = (positions: Float32Array) => Math.max(...positions.filter((_, i) => i % 3 === 2));
  const input = {sceneId, face, layout, changes: [{u: 1, v: 1, z: 8}]};
  const flat = await core.surface.editControlPoints({...input, changes: [{u: 1, v: 1, x: 2}]}, {preview: true});
  assert.ok("revision" in flat);
  near(height((await scene.getProxyFor(body, {preview: true, revision: flat.revision})).positions), 0);
  const preview = await core.surface.editControlPoints(input, {preview: true});
  assert.ok("revision" in preview && preview.controlNet);
  near(preview.controlNet.net.poles[5]![2], 8);
  const rise = height((await scene.getProxyFor(body, {preview: true, revision: preview.revision})).positions);
  near(rise, 8 * (4 / 9) ** 2, 0.02);
  near(height((await scene.getProxyFor(body)).positions), 0);
  await core.surface.editControlPoints(input);
  near(height((await scene.getProxyFor(body)).positions), rise, 0.02);
  assert.deepEqual(await core.surface.controlNet(face), preview.controlNet);
  const refine = {sceneId, face, layout, insertV: 0.5, changes: [{u: 2, v: 4, z: 3}]};
  const refined = await core.surface.editControlPoints(refine, {preview: true});
  assert.ok("revision" in refined && refined.controlNet);
  assert.equal(refined.controlNet.net.v, 5);
  near(refined.controlNet.net.poles[14]![2], 3);
  await core.surface.editControlPoints(refine);
  assert.deepEqual(await core.surface.controlNet(face), refined.controlNet);
  await saved(core, scene);
});

test("Control points distinguish a trimmed-away span from a shared edge", async (t) => {
  const {core, scene} = await startCore(t, "Trimmed control grid");
  const sceneId = scene.id,
    {xy, yz} = scene.construction.builtin.planes;
  const body = sheet(await core.surface.patch({sceneId, grid: {plane: xy, width: 100, height: 40, u: 8, v: 4}}));
  const cut = committed(await scene.construction.create({type: "offsetPlane", support: yz, offset: 40}));
  await core.surface.cutByPlane({sceneId, body, plane: {sceneId, id: cut.id}});
  const face = (await scene.getProxyFor(body)).faces[0]!.face;
  const {inactive, locked} = await core.surface.controlNet(face);
  assert.ok(inactive?.includes(29));
  assert.deepEqual(locked, inactive);
  const faded = await core.surface.editControlPoints({sceneId, face, changes: [
    {u: 1, v: 1, z: 1, softSelection: {radius: 8, falloff: "linear"}}
  ]}, {preview: true});
  assert.ok("revision" in faded && faded.controlNet);
  near(faded.controlNet.net.poles[29]![2], 0);
  const before = await core.surface.properties(body);
  const history = await scene.timeline.list();
  await assert.rejects(
    core.surface.editControlPoints({sceneId, face, changes: [{u: 7, v: 1, z: 8}]}),
    /outside the visible trim/i
  );
  assert.deepEqual(await core.surface.properties(body), before);
  assert.equal((await scene.timeline.list()).length, history.length);
  await core.surface.editControlPoints({sceneId, face, changes: [{u: 1, v: 1, z: 8}]});
  assert.ok((await core.surface.properties(body)).areaMm2 > before.areaMm2 + 1);
});

test("Control points reshape a drilled solid without disturbing its hole", async (t) => {
  const {core, scene} = await startCore(t, "Drilled lid");
  const sceneId = scene.id;
  const rect = await rectangle(scene, [0, 0], [40, 20]);
  const block = committed(await core.solid.extrude(rect.profile, {length1: 20})).newSolids[0]!;
  const solid = await scene.bodies.get(block.id);
  const hole = await circle(scene, 3, [20, 10]);
  await core.solid.extrude(hole.profile, {length1: 30, mode: "cut", targets: [solid]});
  const face = await solid.faces.query({normal: [0, 0, 1]}).only();
  const {net, locked, layout} = await core.surface.controlNet(face);
  const index = net.poles.findIndex((_, i) => !locked.includes(i));
  assert.ok(index >= 0);
  const center = Math.floor(net.u / 2) * net.v + Math.floor(net.v / 2);
  assert.ok(locked.includes(center));
  const lift = (i: number) => ({u: Math.floor(i / net.v), v: i % net.v, z: 3});
  await assert.rejects(core.surface.editControlPoints({sceneId, face, layout, changes: [lift(center)]}), /Unstitch/i);
  const before = await volume(solid);
  await core.surface.editControlPoints({sceneId, face, layout, changes: [lift(index)]});
  assert.ok((await volume(solid)) > before + 0.1);
  const props = await core.surface.properties(block);
  assert.equal(props.freeEdges, 0);
  assert.equal(props.faces, 7);
  const faces = await Promise.all((await solid.faces.all()).map((f) => solid.faces.properties(f)));
  near(faces.find((f) => f.surface === "cylinder")!.areaMm2, 120 * Math.PI, 1e-4);
  await saved(core, scene);
});

test("Control points retain periodic seams, curved trims and solid end caps", async (t) => {
  const {core, scene} = await startCore(t, "Converted cylinders");
  const sceneId = scene.id;
  const c = await circle(scene, 20);
  const wall = sheet(await core.surface.extrude({sceneId, profile: path(c.edge), distance: 30}));
  const sketch = await scene.sketches.create(scene.construction.builtin.planes.xz);
  const hole = await sketch.primitives.add("circle", {center: [0, 15], diameter: 8});
  await sketch.complete();
  await core.surface.trim({sceneId, body: wall, boundary: path(...hole.curves)});
  const face = (await scene.getProxyFor(wall)).faces[0]!.face;
  const before = await core.surface.properties(wall);
  assert.equal(before.freeEdges, 4);
  const input = {sceneId, face, changes: [{u: 1, v: 1, x: 8}]};
  const preview = await core.surface.editControlPoints(input, {preview: true});
  assert.ok("revision" in preview && preview.controlNet?.net.periodicU);
  await core.surface.editControlPoints(input);
  const after = await core.surface.properties(wall);
  assert.equal(after.freeEdges, before.freeEdges);
  assert.equal(after.faces, 1);
  assert.ok(after.areaMm2 > before.areaMm2 + 1);
  const block = committed(await core.solid.extrude(c.profile, {length1: 30})).newSolids[0]!;
  const solid = await scene.bodies.get(block.id);
  const side = (await scene.getProxyFor(block)).faces.find((f) => f.edgeIds.length >= 3)!.face;
  const {net, locked} = await core.surface.controlNet(side);
  assert.equal(locked.length, net.u * 2);
  const {normals} = await core.surface.controlNet(side);
  const curved = await core.surface.editControlPoints({sceneId, face: side, changes: [
    {u: 0, v: 1, normal: 1, softSelection: {radius: 1, falloff: "linear"}}
  ]}, {preview: true});
  assert.ok("revision" in curved && curved.controlNet);
  for (const id of [1, net.v + 1, (net.u - 1) * net.v + 1, ...locked]) {
    const distance = locked.includes(id) ? 0 : id === 1 ? 1 : 0.5;
    for (let k = 0; k < 3; k++)
      near(curved.controlNet.net.poles[id]![k]!, net.poles[id]![k]! + distance * normals[id]![k]!);
  }
  assert.notDeepEqual(normals[1], normals[net.v + 1]);
  const initial = await volume(solid);
  await core.surface.editControlPoints({sceneId, face: side, changes: [{u: 3, v: 1, x: 1}]});
  assert.ok(Math.abs((await volume(solid)) - initial) > 1);
  const cap = await solid.faces.query({normal: [0, 0, 1]}).only();
  near((await solid.faces.properties(cap)).areaMm2, 400 * Math.PI, 1e-4);
  const top = await core.surface.controlNet(cap);
  const i = top.net.poles.findIndex((_, i) => !top.locked.includes(i));
  assert.ok(i >= 0);
  await core.surface.editControlPoints({
    sceneId,
    face: cap,
    changes: [{u: Math.floor(i / top.net.v), v: i % top.net.v, z: 2}],
  });
  assert.equal((await core.surface.properties(block)).freeEdges, 0);
  const report = await scene.timeline.replay({branch: "main", after: null});
  assert.ok(report.success, JSON.stringify(report));
});

test("Control points preserve a transverse bore in a cylindrical solid", async (t) => {
  const {core, scene} = await startCore(t, "Cross-drilled cylinder");
  const sceneId = scene.id;
  const {profile} = await circle(scene, 20);
  const ref = committed(await core.solid.extrude(profile, {length1: 30})).newSolids[0]!;
  const solid = await scene.bodies.get(ref.id);
  const sketch = await scene.sketches.create(scene.construction.builtin.planes.xz);
  await sketch.primitives.add("circle", {center: [0, 15], diameter: 8});
  await sketch.complete();
  await core.solid.extrude(await sketch.regions.only(), {type: "symmetric", length1: 80, mode: "cut", targets: [solid]});
  const proxy = await scene.getProxyFor(ref);
  const side = proxy.faces.find((f) => f.edgeIds.length === 5)!.face;
  const bore = proxy.faces.find((f) => f.edgeIds.length === 3)!.face;
  const area = (await solid.faces.properties(bore)).areaMm2;
  const before = await volume(solid);
  const {net, locked} = await core.surface.controlNet(side);
  const i = net.poles.findIndex((_, i) => !locked.includes(i));
  assert.ok(i >= 0);
  await core.surface.editControlPoints({sceneId, face: side, changes: [{u: Math.floor(i / net.v), v: i % net.v, x: 2}]});
  assert.ok(Math.abs((await volume(solid)) - before) > 1);
  near((await solid.faces.properties(bore)).areaMm2, area, 1e-4);
  assert.equal((await core.surface.properties(ref)).freeEdges, 0);
});

test("Surface F, partial and complete revolutions classify the result", async (t) => {
  const {core, scene} = await startCore(t, "Automatic closure");
  const sceneId = scene.id;
  const sketch = await scene.sketches.create(scene.construction.builtin.planes.xz);
  const arc = await sketch.primitives.add("arc", {center: [0, 0], radius: 10, start: -90, end: 90});
  await sketch.complete();
  const input = {sceneId, profile: path(...arc.curves), axis: {type: "global", axis: "z"} as const};
  const fork = (await scene.timeline.list()).at(-1)!.id;
  const partial = committed(await core.surface.revolve({...input, angle: 270}));
  near((await core.surface.properties(sheet(partial))).areaMm2, 300 * Math.PI, 1e-4);
  const branch = await scene.timeline.branches.create({after: fork, name: "Open hemisphere"});
  const hemisphere = sheet(await core.surface.revolve({...input, angle: 180}));
  near((await core.surface.properties(hemisphere)).areaMm2, 200 * Math.PI, 1e-4);
  await scene.timeline.branches.activate("main");
  near((await core.surface.properties(sheet(partial))).areaMm2, 300 * Math.PI, 1e-4);
  const sphere = committed(await core.surface.revolve({...input, angle: 360}, {editFeature: partial.id}));
  assert.equal(sphere.id, partial.id);
  near(await volume(await scene.bodies.get(sphere.newSolids[0]!.id)), (4000 * Math.PI) / 3, 1e-4);
  const ring = await circle(scene, 2, [20, 0]);
  const torus = committed(
    await core.surface.revolve({sceneId, profile: path(ring.edge), axis: {type: "global", axis: "y"}, angle: 360})
  );
  near(await volume(await scene.bodies.get(torus.newSolids[0]!.id)), 160 * Math.PI ** 2, 1e-4);
  await scene.history.undo();
  assert.equal((await scene.bodies.all()).length, 1);
  await scene.history.redo();
  assert.equal((await scene.bodies.all()).length, 2);
  await scene.timeline.branches.activate(branch.id);
  near((await core.surface.properties(hemisphere)).areaMm2, 200 * Math.PI, 1e-4);
  await scene.timeline.branches.activate("main");
  await saved(core, scene, "06-automatic-closure");
});

test("Surface diagnostics preserve geometry on rejected edits", async (t) => {
  const {core, scene} = await startCore(t, "Stitch diagnostics");
  const sceneId = scene.id;
  const plane = scene.construction.builtin.planes.xy;
  const grid = {plane, width: 40, height: 30};
  const a = sheet(await core.surface.patch({sceneId, grid}));
  const b = sheet(await core.surface.patch({sceneId, grid: {...grid, offset: 8}}));
  const before = await scene.timeline.list();
  await assert.rejects(
    core.surface.patch({
      sceneId,
      net: {
        u: 2,
        v: 2,
        degreeU: 1,
        degreeV: 1,
        poles: [
          [0, 0, 0],
          [0, 20, 0],
          [20, 20, 0],
          [20, 0, 0],
        ],
      },
    })
  );
  await assert.rejects(core.surface.stitch({sceneId, bodies: [a, a]}));
  await assert.rejects(core.surface.stitch({sceneId, bodies: [a, b]}));
  await assert.rejects(core.surface.patch({sceneId, grid: {...grid, width: 0}}));
  await assert.rejects(core.surface.reverseNormals({sceneId, body: a}, {editFeature: before[0]!.id}));
  assert.deepEqual(await scene.timeline.list(), before);
  await saved(core, scene, "07-stitch-diagnostics");
});

test("Surface closure on a closed sweep, five walls, a lid and a removed face", async (t) => {
  const {core, scene} = await startCore(t, "Closure tests");
  const sceneId = scene.id;
  const orbit = await circle(scene, 20);
  const section = await scene.sketches.create(scene.construction.builtin.planes.xz);
  const ring = await section.primitives.add("circle", {center: [20, 0], diameter: 4});
  await section.complete();
  const sweep = {sceneId, profile: path({sceneId, sketchId: section.id, id: ring.id}), path: path(orbit.edge)};
  const rough = await core.surface.sweep({...sweep, draft: true}, {preview: true});
  assert.ok("revision" in rough && rough.newSurfaces?.length === 1 && !rough.newSolids.length);
  await scene.discardPreview();
  assert.equal((await scene.bodies.all()).length, 0);
  const validated = await core.surface.sweep(sweep, {preview: true});
  assert.ok("revision" in validated && validated.newSolids.length === 1);
  const loop = committed(await core.surface.sweep(sweep));
  assert.equal(loop.newSolids.length, 1);
  near(await volume(await scene.bodies.get(loop.newSolids[0]!.id)), 160 * Math.PI ** 2, 1e-4);
  const rect = await rectangle(scene, [0, 0], [12, 8]);
  const profile = path(...rect.lines);
  const side = sheet(await core.surface.extrude({sceneId, profile, distance: 10}));
  const base = sheet(await core.surface.patch({sceneId, boundary: profile}));
  const five = sheet(await core.surface.stitch({sceneId, bodies: [side, base]}));
  const stats = await core.surface.properties(five);
  assert.equal(stats.faces, 5);
  assert.equal(stats.freeEdges, 4);
  const top = sheet(
    await core.surface.patch({sceneId, grid: {plane: scene.construction.builtin.planes.xy, width: 12, height: 8, offset: 10}})
  );
  const closed = committed(await core.surface.stitch({sceneId, bodies: [five, top]}));
  const solid = await scene.bodies.get(closed.newSolids[0]!.id);
  near(await volume(solid), 960);
  const cap = await solid.faces.query({normal: [0, 0, -1]}).only();
  const parts = committed(await core.surface.unstitch({sceneId, faces: [cap]}));
  assert.equal(parts.newSurfaces?.length, 2);
  assert.deepEqual(parts.removedSolids, closed.newSolids);
  const repair = committed(await core.surface.stitch({sceneId, bodies: parts.newSurfaces!}));
  near(await volume(await scene.bodies.get(repair.newSolids[0]!.id)), 960);
});

test("Surface curved extension and connected trim regions", async (t) => {
  const {core, scene} = await startCore(t, "Curved extension");
  const sceneId = scene.id,
    plane = scene.construction.builtin.planes.xy;
  const circleProfile = await circle(scene, 10);
  const tube = sheet(await core.surface.extrude({sceneId, profile: path(circleProfile.edge), distance: 20}));
  const proxy = await scene.getProxyFor(tube);
  assert.equal((await core.surface.properties(tube)).freeEdges, 2);
  const edge = proxy.edges.find((e) => e.closed && proxy.edgePoints[3 * e.firstPoint + 2]! > 19)!;
  const extension = {sceneId, edge: {type: "edge" as const, edge: edge.edge}, distance: 5};
  for (const mode of ["natural", "straight", "tangent"] as const) {
    const preview = await core.surface.extend({...extension, mode}, {preview: true});
    assert.ok("extendHandle" in preview && preview.extendHandle);
    near(preview.extendHandle.origin[2], 25);
    near(preview.extendHandle.direction[2], 1);
  }
  await core.surface.extend(extension);
  near((await core.surface.properties(tube)).areaMm2, 500 * Math.PI, 1e-4);
  const walls = sheet(
    await core.surface.extrude({sceneId, profile: path(...(await rectangle(scene, [2, 2], [42, 22])).lines), distance: 10})
  );
  const cutter = sheet(await core.surface.patch({sceneId, grid: {plane, width: 50, height: 25, offset: 5}}));
  await core.surface.trim({sceneId, body: walls, cutter, keep: [10, 2, 2]});
  const kept = await core.surface.properties(walls);
  assert.equal(kept.faces, 4);
  near(kept.areaMm2, 600);
  near((await core.surface.properties(cutter)).areaMm2, 1250);
});

test("Surface G0 patch replaces a tapered curved wall and follows draft edits", async (t) => {
  const {core, scene} = await startCore(t, "Tapered wall repair");
  const sceneId = scene.id;
  const draft = await scene.parameters.add({name: "draft", formula: "-5", unit: "deg"});
  const sketch = await scene.sketches.create(scene.construction.builtin.planes.xy);
  const arc = await sketch.primitives.add("arc", {center: [0, 0], radius: 20, start: 0, end: 180});
  await sketch.primitives.add("line", {from: [20, 0], to: [20, -25]});
  await sketch.primitives.add("line", {from: [20, -25], to: [-20, -25]});
  await sketch.primitives.add("line", {from: [-20, -25], to: [-20, 0]});
  await sketch.complete();
  const profile = await sketch.regions.only();
  const base = await core.solid.extrude(profile, {length1: 30, taperAngle1: "draft"});
  const original = await volume(await scene.bodies.get(base.newSolids[0]!.id));
  const wall = await base.faces.sideFaces1({profile, edge: arc.curves[0]!}).only();
  const parts = committed(await core.surface.unstitch({sceneId, faces: [wall]})).newSurfaces!;
  const proxies = await Promise.all(parts.map((part) => scene.getProxyFor(part)));
  const proxy = proxies.find((p) => p.faces.length === 5)!;
  const removed = proxies.find((p) => p.faces.length === 1)!.body;
  const originalArea = (await core.surface.properties(removed)).areaMm2;
  await scene.remove([{type: "body", id: removed.id}]);
  const ids = proxy.faces.flatMap((f) => f.edgeIds);
  const rim = proxy.edges.filter(({edge}) => ids.filter((id) => id === edge.edgeId).length === 1);
  assert.equal(rim.length, 4);
  assert.equal(rim.filter((e) => e.pointCount === 2).length, 2);

  const curves = rim.map(({edge}) => ({type: "edge" as const, edge}));
  for (let i = 0; i < curves.length; i++) {
    const boundary = {curves: [...curves.slice(i), ...curves.slice(0, i)], reverse: i % 2 === 1};
    const preview = await core.surface.patch({sceneId, boundary}, {preview: true});
    assert.equal(preview.newSurfaces?.length, 1);
  }
  assert.equal((await scene.bodies.all()).length, 1);
  const patch = sheet(await core.surface.patch({sceneId, boundary: {curves: curves.reverse()}}));
  near((await core.surface.properties(patch)).areaMm2, originalArea, 1e-4);
  const repair = committed(await core.surface.stitch({sceneId, bodies: [proxy.body, patch]}));
  assert.equal(repair.newSolids.length, 1);
  const result = repair.newSolids[0]!;
  assert.equal((await core.surface.properties(result)).freeEdges, 0);
  near(await volume(await scene.bodies.get(result.id)), original, 0.001);
  await scene.parameters.update(draft.id, {name: "draft", formula: "-8"});
  // Integrate the quadratic cross-section area of the drafted rectangle and semicircle.
  const delta = 30 * Math.tan((-8 * Math.PI) / 180);
  const area = (d: number) => 2 * (20 + d) * (25 + d) + (Math.PI / 2) * (20 + d) ** 2;
  near(await volume(await scene.bodies.get(result.id)), 5 * (area(0) + 4 * area(delta / 2) + area(delta)), 0.001);
  await saved(core, scene, "08-tapered-wall-repair");
});

test("Surface G0 patch follows all four curved spline boundaries", async (t) => {
  const {core, scene} = await startCore(t, "Four curved edges");
  const sceneId = scene.id;
  const poles: SurfaceNet["poles"] = [];
  for (const x of [-10, 0, 10]) for (const y of [-10, 0, 10]) poles.push([x, y, (x ? 0 : 6) + (y ? 0 : -4)]);
  const panel = sheet(await core.surface.patch({sceneId, net: {u: 3, v: 3, degreeU: 2, degreeV: 2, poles}}));
  const {edges} = await scene.getProxyFor(panel);
  const boundary: ConstructionPath = {curves: edges.map(({edge}) => ({type: "edge", edge}))};
  const patch = sheet(await core.surface.patch({sceneId, boundary}));
  const proxy = await scene.getProxyFor(patch);
  const {net} = await core.surface.controlNet(proxy.faces[0]!.face);
  assert.deepEqual([net.u, net.v, net.degreeU, net.degreeV], [3, 3, 2, 2]);
  assert.equal(proxy.edges.length, 4);
  for (const edge of proxy.edges) {
    assert.ok(edge.pointCount > 2);
    for (let i = edge.firstPoint; i < edge.firstPoint + edge.pointCount; i++) {
      const x = proxy.edgePoints[3 * i]!,
        y = proxy.edgePoints[3 * i + 1]!,
        z = proxy.edgePoints[3 * i + 2]!;
      near(Math.max(Math.abs(x), Math.abs(y)), 10, 1e-5);
      near(z, 3 * (1 - (x / 10) ** 2) - 2 * (1 - (y / 10) ** 2), 1e-5);
    }
  }
});

test("Surface G0 patch fills a segmented nonplanar opening and stitches every edge", async (t) => {
  const {core, scene} = await startCore(t, "Segmented G0 rim");
  const sceneId = scene.id;
  const rim = [
    [-10, -10, 0], [0, -10, 2], [10, -10, 1], [10, 0, 3],
    [10, 10, -1], [0, 10, 0], [-10, 10, 1], [-10, 0, -2],
  ] as const;
  const sheets: BodyRef[] = [];
  for (let i = 0; i < rim.length; i++) {
    const poles: SurfaceNet["poles"] = [];
    for (const [x, y, z] of [rim[i]!, rim[(i + 1) % rim.length]!]) poles.push([x, y, z], [2 * x, 2 * y, 0]);
    sheets.push(sheet(await core.surface.patch({sceneId, net: {u: 2, v: 2, degreeU: 1, degreeV: 1, poles}})));
  }
  const ring = sheet(await core.surface.stitch({sceneId, bodies: sheets}));
  const proxy = await scene.getProxyFor(ring);
  const ids = proxy.faces.flatMap(f => f.edgeIds);
  const curves = proxy.edges.filter(({edge, firstPoint}) =>
    ids.filter(id => id === edge.edgeId).length === 1 &&
    Math.hypot(proxy.edgePoints[firstPoint * 3]!, proxy.edgePoints[firstPoint * 3 + 1]!) < 15
  ).map(({edge}) => ({type: "edge" as const, edge}));
  assert.equal(curves.length, rim.length);
  const preview = await core.surface.patch({sceneId, boundary: {curves, reverse: true}}, {preview: true});
  assert.equal(preview.newSurfaces?.length, 1);
  const cap = sheet(await core.surface.patch({sceneId, boundary: {curves}, continuity: "g0"}));
  const stats = await core.surface.properties(cap);
  assert.equal(stats.faces, 1);
  assert.equal(stats.freeEdges, rim.length);
  const closed = sheet(await core.surface.stitch({sceneId, bodies: [ring, cap]}));
  assert.equal((await core.surface.properties(closed)).freeEdges, rim.length);
  assert.ok((await scene.timeline.replay({branch: "main", after: null})).success);
  assert.equal((await core.surface.properties(closed)).freeEdges, rim.length);
});

test("Surface Patch reports exact endpoint gaps, branches and separate loops in input order", async (t) => {
  const {core, scene} = await startCore(t, "Patch gaps");
  const sceneId = scene.id;
  const sketch = await scene.sketches.create(scene.construction.builtin.planes.xy);
  const line = async (from: [number, number], to: [number, number]) =>
    (await sketch.primitives.add("line", {from, to})).curves[0]!;
  const a = await line([0, 0], [20, 0]);
  const b = await line([20, 10], [20, 0]);
  const c = await line([0, 10], [20, 10]);
  const d = await line([0, 0], [0, 10]);
  const partial = await line([0, 10], [0, 0.000002]);
  const shortened = await line([0, 7], [16, 10]);
  const branch = await line([20, 0], [25, 1]);
  const ring = (await sketch.primitives.add("circle", {center: [40, 0], diameter: 5})).curves[0]!;
  await sketch.complete();
  const before = await scene.timeline.status();
  const issues = async (...lines: LineRef[]) => {
    try {
      await core.surface.patch({sceneId, boundary: {...path(...lines), reverse: true}}, {preview: true});
    } catch (error) {
      const result = (error as import("@pamatcad/sdk").CoreError).details?.patchIssues;
      assert.ok(result?.length, String(error));
      return result;
    }
    assert.fail("Broken loop unexpectedly produced a Patch preview");
  };
  const [gap] = await issues(b, partial, c, a);
  assert.ok(gap?.kind === "gap" && !gap.candidate);
  near(gap.distanceMm, 0.000002, 1e-12);
  assert.deepEqual([...gap.edges].sort(), [1, 3]);
  const two = await issues(shortened, b, d, a);
  assert.equal(two.length, 2);
  for (const issue of two) {
    assert.ok(issue.kind === "gap" && issue.candidate);
    assert.deepEqual([...issue.edges].sort(), issue.distanceMm === 3 ? [0, 2] : [0, 1]);
  }
  assert.deepEqual(two.flatMap(i => i.kind === "gap" ? [i.distanceMm] : []).sort(), [3, 4]);
  const fork = await issues(a, b, c, d, branch);
  assert.deepEqual(fork.find(i => i.kind === "branch")?.edges, [0, 1, 4]);
  assert.deepEqual(fork.find(i => i.kind === "openEnd")?.edges, [4]);
  const loops = await issues(a, b, c, d, ring);
  assert.equal(loops.length, 2);
  assert.ok(loops.every(i => i.kind === "separateLoop"));
  assert.deepEqual(await scene.timeline.status(), before);
  const cap = sheet(await core.surface.patch({sceneId, boundary: path(c, a, d, b)}));
  near((await core.surface.properties(cap)).areaMm2, 200);
  await saved(core, scene);
});

test("Surface Patch keeps mixed conditions on reordered edges and stitches the raised cap", async (t) => {
  const {core, scene} = await startCore(t, "Mixed Patch");
  const sceneId = scene.id;
  const panel = sheet(
    await core.surface.patch({sceneId, boundary: path(...(await rectangle(scene, [-20, -20], [20, 20])).lines)})
  );
  const hole = path(...(await rectangle(scene, [-10, -10], [10, 10])).lines);
  await core.surface.trim({sceneId, body: panel, boundary: hole});
  const proxy = await scene.getProxyFor(panel);
  const rim = proxy.edges.filter(({firstPoint}) => Math.abs(proxy.edgePoints[3 * firstPoint]!) === 10);
  assert.equal(rim.length, 4);
  const curves = [2, 0, 3, 1].map(i => ({type: "edge" as const, edge: rim[i]!.edge}));
  const boundary = {curves, reverse: true};
  const conditions = [
    {continuity: "g1" as const},
    {continuity: "g0" as const},
    {continuity: "g2" as const, support: proxy.faces[0]!.face},
    {continuity: "g0" as const},
  ];
  await assert.rejects(core.surface.patch({sceneId, boundary, conditions: conditions.slice(1)}), /one Patch condition/);
  await assert.rejects(core.surface.patch({sceneId, boundary: hole, conditions}), /Patch edge 1/);
  const cap = sheet(await core.surface.patch({sceneId, boundary, conditions, points: [[0, 0, 1]]}));
  const mesh = await scene.getProxyFor(cap);
  const {poles} = (await core.surface.controlNet(mesh.faces[0]!.face)).net;
  // G0 pins the boundary row, G1 also pins its neighbor, G2 pins three rows.
  for (const [i, curve] of curves.entries()) {
    const e = proxy.edges.find(e => e.edge.edgeId === curve.edge.edgeId)!;
    const a = 3 * e.firstPoint, b = 3 * (e.firstPoint + e.pointCount - 1);
    const axis = proxy.edgePoints[a] === proxy.edgePoints[b] ? 0 : 1;
    const side = proxy.edgePoints[a + axis]!;
    const moved = poles.filter(p => Math.abs(p[2]) > 1e-6);
    assert.ok(moved.length);
    const first = Math.min(...moved.map(p => Math.abs(p[axis] - side)));
    const rows = new Set(poles.map(p => Math.abs(p[axis] - side)).filter(d => d < first - 1e-6).map(d => d.toFixed(5)));
    assert.equal(rows.size, [2, 1, 3, 1][i]);
  }
  const joined = sheet(await core.surface.stitch({sceneId, bodies: [panel, cap]}));
  const stats = await core.surface.properties(joined);
  assert.equal(stats.freeEdges, 4);
  assert.equal(stats.faces, 2);
  assert.ok(stats.areaMm2 > 1600);
  await saved(core, scene);
});

test("Surface Patch requires an incident support on shared solid edges", async (t) => {
  const {core, scene} = await startCore(t, "Shared Patch edges");
  const sceneId = scene.id;
  const box = await rectangle(scene, [0, 0], [20, 20]);
  const solid = await core.solid.extrude(box.profile, {length1: 10});
  const proxy = await scene.getProxyFor(solid.newSolids[0]!);
  const face = proxy.faces[0]!;
  const curves = proxy.edges.filter(e => face.edgeIds.includes(e.edge.edgeId)).map(e => ({type: "edge" as const, edge: e.edge}));
  const boundary = {curves};
  const other = proxy.faces.find(f => !f.edgeIds.includes(curves[0]!.edge.edgeId))!;
  const rest = curves.slice(1).map(() => ({continuity: "g0" as const}));
  const before = await scene.timeline.status();
  await assert.rejects(core.surface.patch({sceneId, boundary, conditions: [{continuity: "g1"}, ...rest]}), /edge 1 needs an adjoining/);
  await assert.rejects(core.surface.patch({sceneId, boundary, conditions: [{continuity: "g2", support: other.face}, ...rest]}), error => {
    assert.match(String(error), /edge 1 does not belong/);
    assert.deepEqual((error as import("@pamatcad/sdk").CoreError).details?.patchIssues, [{kind: "support", edges: [0]}]);
    return true;
  });
  assert.deepEqual(await scene.timeline.status(), before);
  const cap = sheet(await core.surface.patch({sceneId, boundary, conditions: [{continuity: "g2", support: face.face}, ...rest]}));
  assert.equal((await core.surface.properties(cap)).freeEdges, 4);
  await saved(core, scene);
});

test("Surface Patch edits referenced points and guides, rejects invalid constraints and replays", async (t) => {
  const {core, scene} = await startCore(t, "Patch points and guides");
  const sceneId = scene.id;
  const base = {sceneId, boundary: path(...(await rectangle(scene, [-10, -10], [10, 10])).lines)};
  const sketch = await scene.sketches.create(scene.construction.builtin.planes.xz);
  const point = (await sketch.primitives.add("point", {position: [0, 2]})).points[0]!;
  const arc = await sketch.primitives.add("arc", {center: [0, -24], radius: 26, start: 67.38013505195957, end: 112.61986494804043});
  const line = await sketch.primitives.add("line", {from: [-6, 1], to: [6, 1]});
  const left = await sketch.primitives.add("line", {from: [-6, 1], to: [0, 1]});
  const right = await sketch.primitives.add("line", {from: [0, 1], to: [6, 1]});
  await sketch.complete();
  const transverse = await scene.sketches.create(scene.construction.builtin.planes.yz);
  const cross = await transverse.primitives.add("line", {from: [-6, 1], to: [6, 1]});
  await transverse.complete();
  const mid = committed(await scene.construction.create({type: "midpoint", line: {type: "sketch", curve: line.curves[0]!}}));
  const grid = sheet(await core.surface.patch({sceneId, grid: {plane: scene.construction.builtin.planes.xy, width: 3, height: 3, offset: 3}}));
  const vertex = (await (await scene.bodies.get(grid.id)).vertices.all()).find(v => v.position[0] === 0 && v.position[1] === 0)!;
  const before = await scene.timeline.status();
  await assert.rejects(core.surface.patch({...base, points: [[30, 0, 0]]}), /interior point 1/);
  await assert.rejects(core.surface.patch({...base, guides: [path(...line.curves, ...arc.curves)]}), /guide 1/);
  await assert.rejects(core.surface.patch({...base, points: [[0, 0, 1], [0, 0, 2]]}));
  await assert.rejects(core.surface.patch({...base, guides: [path(...arc.curves), path(...cross.curves)]}), /Patch cannot/);
  assert.deepEqual(await scene.timeline.status(), before);
  const feature = committed(await core.surface.patch({...base, interiorPoints: [{type: "sketch", point}]}));
  const height = async () => {
    const mesh = await scene.getProxyFor(sheet(feature));
    return Math.max(...mesh.positions.filter((_, i) => i % 3 === 2));
  };
  near(await height(), 2, 0.01);
  const edit = {editFeature: feature.id};
  await core.surface.patch({...base, interiorPoints: [{type: "vertex", vertex: vertex.vertex}]}, edit);
  near(await height(), 3, 0.01);
  await core.surface.patch({...base, interiorPoints: [{type: "construction", point: {sceneId, id: mid.id}}]}, edit);
  near(await height(), 1, 0.01);
  await core.surface.patch({...base, guides: [path(...line.curves)]}, edit);
  near(await height(), 1, 0.01);
  await core.surface.patch({...base, guides: [
    {...path(...right.curves, ...left.curves), reverse: true}, path(...cross.curves)
  ]}, edit);
  near(await height(), 1, 0.01);
  await core.surface.patch({...base, guides: [path(...arc.curves)], interiorPoints: [{type: "sketch", point}]}, edit);
  near(await height(), 2, 0.01);
  assert.equal((await core.surface.properties(sheet(feature))).freeEdges, 4);
  await saved(core, scene);
});

test("Surface patch continuity around a trimmed circular opening", async (t) => {
  const {core, scene} = await startCore(t, "Boundary continuity");
  const sceneId = scene.id;
  const panel = sheet(
    await core.surface.patch({sceneId, boundary: path(...(await rectangle(scene, [-20, -20], [20, 20])).lines)})
  );
  const circleProfile = await circle(scene, 5);
  await core.surface.trim({sceneId, body: panel, boundary: path(circleProfile.edge)});
  const proxy = await scene.getProxyFor(panel);
  const rim = proxy.edges.find((e) => e.closed)!;
  const support = proxy.faces[0]!.face;
  for (const continuity of ["g0", "g1", "g2"] as const) {
    const patch = sheet(
      await core.surface.patch({
        sceneId,
        boundary: {curves: [{type: "edge", edge: rim.edge}]},
        supports: [support],
        continuity,
      })
    );
    near((await core.surface.properties(patch)).areaMm2, 25 * Math.PI, 1e-3);
    const sampled = await scene.getProxyFor(patch);
    for (let i = 2; i < sampled.positions.length; i += 3) {
      near(sampled.positions[i]!, 0, 1e-4);
      near(Math.abs(sampled.normals[i]!), 1, 1e-5);
    }
  }
});

test("Surface G1 and G2 patches preserve the curved support across a split trim", async (t) => {
  const {core, scene} = await startCore(t, "Curved seam");
  const sceneId = scene.id;
  // Quadratic Bezier support z = (x² + y²) / 400. Each radial section
  // has nonzero second derivative, so a planar disk cannot pass this test.
  const poles: SurfaceNet["poles"] = [];
  for (const x of [-20, 0, 20]) for (const y of [-20, 0, 20]) poles.push([x, y, (x ? 1 : -1) + (y ? 1 : -1)]);
  const panel = sheet(await core.surface.patch({sceneId, net: {u: 3, v: 3, degreeU: 2, degreeV: 2, poles}}));
  const hole = await circle(scene, 5);
  await core.surface.trim({sceneId, body: panel, boundary: path(hole.edge)});
  const proxy = await scene.getProxyFor(panel);
  const rim = proxy.edges.filter(
    ({firstPoint}) => Math.hypot(proxy.edgePoints[firstPoint * 3]!, proxy.edgePoints[firstPoint * 3 + 1]!) < 6
  );
  assert.equal(rim.length, 2);
  const support = proxy.faces[0]!.face;
  const baseline = (await core.surface.controlNet(support)).net;
  for (const continuity of ["g1", "g2"] as const) {
    const patch = sheet(
      await core.surface.patch({
        sceneId,
        boundary: {curves: rim.map((e) => ({type: "edge", edge: e.edge}))},
        supports: [support],
        continuity,
      })
    );
    const sample = await scene.getProxyFor(patch);
    assert.deepEqual((await core.surface.controlNet(sample.faces[0]!.face)).net, baseline);
    near(
      (await core.surface.properties(patch)).areaMm2,
      ((2 * Math.PI * 200 ** 2) / 3) * ((1 + (5 / 200) ** 2) ** 1.5 - 1),
      1e-4
    );
    for (let i = 0; i < sample.positions.length; i += 3) {
      const x = sample.positions[i]!,
        y = sample.positions[i + 1]!,
        z = sample.positions[i + 2]!;
      near(z, (x * x + y * y) / 400, 1e-5);
      near(sample.normals[i]! / sample.normals[i + 2]!, -x / 200, 1e-5);
      near(sample.normals[i + 1]! / sample.normals[i + 2]!, -y / 200, 1e-5);
    }
  }
  const report = await scene.timeline.replay({branch: "main", after: null});
  assert.ok(report.success, JSON.stringify(report));
});

test("Stitch preserves both bends in the display and picking polyline of a free spline", async (t) => {
  const {core, scene} = await startCore(t, "S-shaped free edge");
  const sceneId = scene.id;
  // Nearly parallel end tangents and an inflection near the midpoint hide both lobes.
  const strip = sheet(await core.surface.patch({sceneId, net: {
    u: 4, v: 2, degreeU: 3, degreeV: 1,
    poles: [[0, 0, 0], [0, 3, 0], [3, 0, 2], [3, 3, 0], [6, 0, -2.08], [6, 3, 0], [9, 0, 0], [9, 3, 0]],
  }}));
  const panel = sheet(await core.surface.patch({sceneId, net: {
    u: 2, v: 2, degreeU: 1, degreeV: 1,
    poles: [[0, 3, 0], [0, 100, 0], [9, 3, 0], [9, 100, 0]],
  }}));
  const check = async (body: BodyRef) => {
    const proxy = await scene.getProxyFor(body);
    const {edgePoints: xyz} = proxy;
    const rim = proxy.edges.find(({firstPoint, pointCount}) =>
      xyz[3 * firstPoint + 1] === 0 && xyz[3 * (firstPoint + pointCount - 1) + 1] === 0);
    assert.ok(rim);
    assert.equal(proxy.faces.filter(f => f.edgeIds.includes(rim.edge.edgeId)).length, 1);
    const heights = Array.from({length: rim.pointCount}, (_, i) => xyz[3 * (rim.firstPoint + i) + 2]!);
    assert.ok(Math.max(...heights) > 0.5 && Math.min(...heights) < -0.5, JSON.stringify(heights));
    const [item] = (await scene.measure([{geometry: {type: "edge", reference: rim.edge}}])).items;
    assert.ok(item?.type === "edge");
    return item.lengthMm;
  };
  const length = await check(strip);
  const joined = sheet(await core.surface.stitch({sceneId, bodies: [strip, panel]}));
  near(await check(joined), length);
  assert.ok((await scene.timeline.replay({branch: "main", after: null})).success);
  near(await check(joined), length);
});

test("Surface stitching respects the requested gap and rejects a triple edge", async (t) => {
  const {core, scene} = await startCore(t, "Sheet seams");
  const sceneId = scene.id;
  const panel = (x: number, y: number, z: number, dx: number, dy: number, dz: number) =>
    core.surface
      .patch({
        sceneId,
        net: {
          u: 2,
          v: 2,
          degreeU: 1,
          degreeV: 1,
          poles: [
            [x, y, z],
            [x, y + 20, z],
            [x + dx, y + dy, z + dz],
            [x + dx, y + dy + 20, z + dz],
          ],
        },
      })
      .then(sheet);
  const a = await panel(0, 0, 0, 20, 0, 0);
  const b = await panel(20, 0, 0, 0, 0, 20);
  const c = await panel(20, 0, 0, 20, 0, -10);
  const d = await panel(20.0002, 0, 0, 0, 0, 20);
  await assert.rejects(core.surface.stitch({sceneId, bodies: [a, b, c]}));
  await assert.rejects(core.surface.stitch({sceneId, bodies: [a, d], tolerance: 0.00001}));
  const stitched = sheet(await core.surface.stitch({sceneId, bodies: [a, d], tolerance: 0.001}));
  const props = await core.surface.properties(stitched);
  assert.equal(props.faces, 2);
  assert.equal(props.freeEdges, 6);
  near(props.areaMm2, 800, 0.01);
});

test("Surface ownership and solid targeting in an active part", async (t) => {
  const {core, scene} = await startCore(t, "Surface part");
  const sceneId = scene.id;
  const plane = scene.construction.builtin.planes.xy;
  const outside = sheet(await core.surface.patch({sceneId, grid: {plane, width: 30, height: 30}}));
  const datum = committed(await scene.construction.create({type: "offsetPlane", support: plane, offset: 10}));
  const part = committed(await scene.parts.apply({type: "create", name: "Cover", parent: null, objects: [datum.id]}));
  await scene.parts.activate(part.id);
  const local = sheet(await core.surface.patch({sceneId, grid: {plane, width: 30, height: 30, offset: 5}}));
  const {profile} = await rectangle(scene, [0, 0], [20, 20]);
  const solid = await core.solid.extrude(profile, {length1: 10});
  const bore = await circle(scene, 3, [10, 10]);
  await assert.rejects(
    core.solid.extrude(bore.profile, {mode: "cut", targets: [await scene.bodies.get(local.id)], length1: 15})
  );
  const cut = await core.solid.extrude(bore.profile, {mode: "cut", length1: 15});
  assert.deepEqual(cut.affectedSolids, solid.newSolids);
  near((await core.surface.properties(local)).areaMm2, 900);
  near(await volume(await scene.bodies.get(solid.newSolids[0]!.id)), 4000 - 90 * Math.PI);
  const owners = (await scene.parts.list()).owners;
  assert.equal(owners[local.id], part.id);
  assert.equal(owners[outside.id], undefined);
  await scene.parts.activate(null);
  const {scene: restored} = await core.scene.open((await scene.save()).file.base64);
  try {
    assert.equal((await restored.parts.list()).owners[local.id], part.id);
    assert.ok((await restored.timeline.replay({branch: "main", after: null})).success);
  } finally {
    await restored.close();
  }
});

test("Extend Natural grows a control grid as one complete rectangular sheet", async (t) => {
  const {core,scene} = await startCore(t,"Extend a grid");
  const sceneId = scene.id;
  const body = sheet(await core.surface.patch({sceneId, grid:{plane:scene.construction.builtin.planes.xy,width:30,height:20}}));
  const edge = {type:"edge" as const,edge:(await scene.getProxyFor(body)).edges[0]!.edge};
  await core.surface.extend({sceneId,edge,distance:3,entireLoop:true});
  const result = await core.surface.properties(body);
  near(result.areaMm2,36*26,1e-4);
  assert.equal(result.faces,1);
  assert.equal(result.freeEdges,4);
  await saved(core,scene);
});

test("Extend an inner circular loop to a cylindrical wall without crossing the axis", async (t) => {
  const {core,scene} = await startCore(t,"Extend circular hole");
  const sceneId = scene.id;
  const {lines} = await rectangle(scene,[-20,-20],[20,20]);
  const body = sheet(await core.surface.patch({sceneId,boundary:path(...lines)}));
  const hole = await circle(scene,10);
  await core.surface.trim({sceneId,body,boundary:path(hole.edge)});
  const edge = {type:"edge" as const,edge:(await scene.getProxyFor(body)).edges.find(e => e.closed)!.edge};
  const plane = {sceneId,id:committed(await scene.construction.create({
    type:"offsetPlane",support:scene.construction.builtin.planes.xy,offset:-10,
  })).id};
  const sketch = await scene.sketches.create(plane);
  const rim = await sketch.primitives.add("circle",{center:[0,0],diameter:12});
  await sketch.complete();
  const tube = sheet(await core.surface.extrude({sceneId,profile:path(...rim.curves),distance:20}));
  await core.surface.extend({sceneId,edge,entireLoop:true,target:{body:tube}});
  near((await core.surface.properties(body)).areaMm2,1600-36*Math.PI,1e-4);
  await saved(core,scene);
});

test("Extend connected edges, outer and inner loops miter without changing the other rim", async (t) => {
  const {core, scene} = await startCore(t, "Extend loops");
  const sceneId = scene.id;
  const outer = await rectangle(scene, [0,0], [40,30]);
  const body = sheet(await core.surface.patch({sceneId, boundary: path(...outer.lines)}));
  const inner = await rectangle(scene, [12,10], [28,20]);
  await core.surface.trim({sceneId, body, boundary: path(...inner.lines)});
  const proxy = await scene.getProxyFor(body);
  const side = (axis: number, x: number) => ({type:"edge" as const, edge: proxy.edges.find(e =>
    proxy.edgePoints[3*e.firstPoint+axis] === x && proxy.edgePoints[3*(e.firstPoint+e.pointCount-1)+axis] === x)!.edge});
  const right = side(0,40), left = side(0,0), top = side(1,30), hole = side(0,12);
  const before = await scene.timeline.status();
  for (const edges of [[left,right],[left,left],[left,hole]])
    await assert.rejects(core.surface.extend({sceneId, edges, distance: 2}), /connected|distinct/);
  await assert.rejects(core.surface.extend({sceneId, edge:hole, entireLoop:true, distance:6}), /collapse/);
  assert.deepEqual(await scene.timeline.status(),before);
  for (const mode of ["natural","tangent","straight"] as const) {
    const preview = await core.surface.extend({sceneId, mode, edges:[top,right], distance:2}, {preview:true});
    assert.ok("extendHandle" in preview && preview.extendHandle);
    near(preview.extendHandle.origin[1],32);
  }
  const chain = committed(await core.surface.extend({sceneId, edges:[left,right,top], distance:2}));
  near((await core.surface.properties(body)).areaMm2,44*32-160);
  const whole = committed(await core.surface.extend({sceneId, edge:right, entireLoop:true, distance:2}, {editFeature:chain.id}));
  near((await core.surface.properties(body)).areaMm2,44*34-160);
  await core.surface.extend({sceneId, edge:hole, entireLoop:true, distance:2}, {editFeature:whole.id});
  const result = await core.surface.properties(body);
  near(result.areaMm2,1200-12*6);
  assert.equal(result.freeEdges,8);
  await saved(core,scene);
});

test("Extend a stitched rim to a moving plane and a bounded sloping face", async (t) => {
  const {core,scene} = await startCore(t,"Extend to plane");
  const sceneId = scene.id;
  const {lines} = await rectangle(scene,[-10,-5],[10,5]);
  const wall = sheet(await core.surface.extrude({sceneId, profile:path(...lines), distance:5}));
  const proxy = await scene.getProxyFor(wall);
  const top = proxy.edges.filter(e => proxy.edgePoints[3*e.firstPoint+2] === 5 &&
    proxy.edgePoints[3*(e.firstPoint+e.pointCount-1)+2] === 5);
  assert.equal(top.length,4);
  const edge = {type:"edge" as const, edge:top[0]!.edge};
  const height = await scene.parameters.add({name:"limit_height",formula:"12",unit:"mm"});
  const plane = {sceneId,id:committed(await scene.construction.create({
    type:"offsetPlane",support:scene.construction.builtin.planes.xy,offset:"limit_height",
  })).id};
  const slope = sheet(await core.surface.patch({sceneId,net:{u:2,v:2,degreeU:1,degreeV:1,
    poles:[[-15,-10,8],[-15,10,8],[15,-10,14],[15,10,14]]}}));
  const face = (await (await scene.bodies.get(slope.id)).faces.all())[0]!;
  const input = {sceneId,edge,entireLoop:true};
  const preview = await core.surface.extend({...input,target:{plane}},{preview:true});
  assert.ok("revision" in preview && !preview.extendHandle);
  assert.deepEqual(new Set(preview.extendEdges), new Set(top.map(e => e.edge.edgeId)));
  await assert.rejects(core.surface.extend({...input,target:{plane},distance:1}), /either/);
  await assert.rejects(core.surface.extend({...input,target:{body:wall}}), /different/);
  await assert.rejects(core.surface.extend({...input,target:{plane:scene.construction.builtin.planes.xy}}), /span|intersect/);
  const feature = committed(await core.surface.extend({...input,target:{plane}}));
  near((await core.surface.properties(wall)).areaMm2,60*12);
  await scene.parameters.update(height.id,{formula:"15"});
  near((await core.surface.properties(wall)).areaMm2,60*15);
  await core.surface.extend({...input,target:{face}}, {editFeature:feature.id});
  near((await core.surface.properties(wall)).areaMm2,60*11);
  near((await core.surface.properties(slope)).areaMm2,20*Math.hypot(30,6));
  await saved(core,scene,"extend-sloped-rim");
});

test("Extend to Object follows the near cylinder contour and rejects partial hits", async (t) => {
  const {core,scene} = await startCore(t,"Extend to curved surface");
  const sceneId = scene.id;
  const {lines} = await rectangle(scene,[0,-5],[10,5]);
  const base = sheet(await core.surface.patch({sceneId,boundary:path(...lines)}));
  const proxy = await scene.getProxyFor(base);
  const edge = {type:"edge" as const,edge:proxy.edges.find(e => proxy.edgePoints[3*e.firstPoint] === 10 &&
    proxy.edgePoints[3*(e.firstPoint+e.pointCount-1)] === 10)!.edge};
  const plane = {sceneId,id:committed(await scene.construction.create({
    type:"offsetPlane",support:scene.construction.builtin.planes.xy,offset:-10,
  })).id};
  const sketch = await scene.sketches.create(plane);
  const rim = await sketch.primitives.add("circle",{center:[30,0],diameter:20});
  await sketch.complete();
  const tube = sheet(await core.surface.extrude({sceneId, profile:path(...rim.curves), distance:20}));
  const solid = (await core.solid.extrude((await circle(scene,10,[30,0])).profile,
    {start:{type:"offset",offset:-5},length1:10})).newSolids[0]!;
  const partial = sheet(await core.surface.patch({sceneId,net:{u:2,v:2,degreeU:1,degreeV:1,
    poles:[[15,-10,-10],[15,-10,10],[15,2,-10],[15,2,10]]}}));
  const before = await scene.timeline.status();
  await assert.rejects(core.surface.extend({sceneId,edge,target:{body:partial}}), (error: unknown) => {
    assert.deepEqual((error as import("@pamatcad/sdk").CoreError).details?.extendEdges, [edge.edge.edgeId]);
    return /span|intersection/.test(String(error));
  });
  assert.deepEqual(await scene.timeline.status(),before);
  const expected = 300 - 5*Math.sqrt(75) - 100*Math.asin(.5);
  const feature = committed(await core.surface.extend({sceneId,edge,target:{body:tube}}));
  near((await core.surface.properties(base)).areaMm2,expected,1e-4);
  near((await core.surface.properties(tube)).areaMm2,400*Math.PI,1e-4);
  await core.surface.extend({sceneId,edge,target:{body:solid}}, {editFeature:feature.id});
  near((await core.surface.properties(base)).areaMm2,expected,1e-4);
  near(await volume(await scene.bodies.get(solid.id)),1000*Math.PI,1e-4);
  await saved(core,scene);
});

test("Extend keeps the cone rim radius in Straight and the wall slope in Tangent", async (t) => {
  const {core, scene} = await startCore(t, "Extend a flared cone");
  const sceneId = scene.id;
  const amount = await scene.parameters.add({name: "reach", formula: "5", unit: "mm"});
  const sketch = await scene.sketches.create(scene.construction.builtin.planes.xz);
  const line = await sketch.primitives.add("line", {from: [10, 0], to: [16, 8]});
  await sketch.complete();
  const cone = sheet(
    await core.surface.revolve({sceneId, profile: path(...line.curves), axis: {type: "global", axis: "z"}, angle: 360})
  );
  await core.surface.reverseNormals({sceneId, body: cone});
  const proxy = await scene.getProxyFor(cone);
  const rim = proxy.edges.find((e) => e.closed && proxy.edgePoints[3 * e.firstPoint + 2] === 8)!;
  const input = {sceneId, edge: {type: "edge" as const, edge: rim.edge}, distance: "reach"};
  for (const mode of ["straight", "natural", "tangent"] as const) {
    const preview = await core.surface.extend({...input, mode}, {preview: true});
    assert.ok("extendHandle" in preview && preview.extendHandle);
    const {
      origin: [x, y, z],
      direction,
    } = preview.extendHandle;
    near(Math.hypot(x, y), mode === "straight" ? 16 : 19);
    near(z, mode === "straight" ? 13 : 12);
    near(direction[2], mode === "straight" ? 1 : 0.8);
    near((await core.surface.properties(cone)).areaMm2, 260 * Math.PI);
    await scene.discardPreview();
  }
  const straight = committed(await core.surface.extend({...input, mode: "straight"}));
  assert.deepEqual(straight.affectedSurfaces, [cone]);
  near((await core.surface.properties(cone)).areaMm2, 420 * Math.PI);
  const joined = await scene.getProxyFor(cone);
  const shared = joined.edges.find((e) => joined.faces.filter((f) => f.edgeIds.includes(e.edge.edgeId)).length === 2)!;
  await assert.rejects(
    core.surface.extend({...input, edge: {type: "edge", edge: shared.edge}, mode: "tangent"}),
    /free edge/
  );
  const edit = committed(await core.surface.extend({...input, mode: "tangent"}, {editFeature: straight.id}));
  assert.equal(edit.id, straight.id);
  near((await core.surface.properties(cone)).areaMm2, 435 * Math.PI);
  await scene.parameters.update(amount.id, {formula: "10"});
  near((await core.surface.properties(cone)).areaMm2, 640 * Math.PI);
  await saved(core, scene);
});

test("Extend Straight accepts optional axis, sketch line and edge directions", async (t) => {
  const {core, scene} = await startCore(t, "Straight extension");
  const sceneId = scene.id;
  const {lines} = await rectangle(scene, [0, 0], [40, 20]);
  const flat = sheet(await core.surface.patch({sceneId, boundary: path(...lines)}));
  const upright = sheet(await core.surface.extrude({sceneId, profile: path(lines[0]!), distance: 15}));
  const panel = await scene.getProxyFor(upright);
  const vertical = panel.edges.find(
    (e) => panel.edgePoints[e.firstPoint * 3 + 2] !== panel.edgePoints[(e.firstPoint + 1) * 3 + 2]
  )!;
  const proxy = await scene.getProxyFor(flat);
  const right = proxy.edges.find(
    (e) => proxy.edgePoints[e.firstPoint * 3] === 40 && proxy.edgePoints[(e.firstPoint + 1) * 3] === 40
  )!;
  const input = {sceneId, edge: {type: "edge" as const, edge: right.edge}, distance: 6};
  const direction = {type: "edge" as const, edge: vertical.edge};
  const before = await scene.timeline.list();
  await assert.rejects(core.surface.extend({...input, mode: "tangent", direction}), /Only Straight/);
  await assert.rejects(core.surface.extend({...input, mode: "straight", direction: {type: "global", axis: "y"}}), /parallel/);
  await assert.rejects(core.surface.extend({...input, mode: "straight", distance: 0}), /positive/);
  assert.deepEqual(await scene.timeline.list(), before);
  for (const mode of ["straight", "tangent", "natural"] as const) {
    const preview = await core.surface.extend({...input, mode}, {preview: true});
    assert.ok("extendHandle" in preview && preview.extendHandle);
    near(preview.extendHandle.origin[0], 46);
    near(preview.extendHandle.direction[0], 1);
  }
  for (const dir of [
    {type: "global", axis: "z"},
    {type: "construction", axis: scene.construction.builtin.axes.z},
    {type: "sketchLine", line: lines[0]!},
    direction,
  ] as const) {
    const preview = await core.surface.extend({...input, mode: "straight", direction: dir}, {preview: true});
    assert.ok("extendHandle" in preview && preview.extendHandle);
    near(Math.abs(preview.extendHandle.direction[dir.type === "sketchLine" ? 0 : 2]), 1);
  }
  const applied = committed(await core.surface.extend({...input, mode: "straight", direction}));
  assert.ok(applied.operation.type === "surfaceExtend" && applied.operation.inputs.direction?.type === "edge");
  assert.ok(applied.operation.inputs.direction.edge.boundary);
  const props = await core.surface.properties(flat);
  near(props.areaMm2, 920);
  assert.equal(props.faces, 2);
  await saved(core, scene);
});

test("Extend Tangent follows the varying tangent plane on a twisted sheet", async (t) => {
  const {core, scene} = await startCore(t, "Freeform extension");
  const sceneId = scene.id;
  // z = xy/20. At x = 0 the edge is straight but the face slope varies from 0 to 1.
  const body = sheet(
    await core.surface.patch({
      sceneId,
      net: {
        u: 2,
        v: 2,
        degreeU: 1,
        degreeV: 1,
        poles: [
          [0, 0, 0],
          [0, 20, 0],
          [30, 0, 0],
          [30, 20, 30],
        ],
      },
    })
  );
  const proxy = await scene.getProxyFor(body);
  const side = proxy.edges.find(
    (e) => proxy.edgePoints[e.firstPoint * 3] === 0 && proxy.edgePoints[(e.firstPoint + 1) * 3] === 0
  )!;
  const input = {sceneId, edge: {type: "edge" as const, edge: side.edge}, distance: 5};
  const straight = await core.surface.extend({...input, mode: "straight"}, {preview: true});
  assert.ok("extendHandle" in straight && straight.extendHandle);
  near(straight.extendHandle.direction[0], -2 / Math.sqrt(5));
  near(straight.extendHandle.direction[2], -1 / Math.sqrt(5));
  const result = committed(await core.surface.extend({...input, mode: "tangent"}));
  assert.deepEqual(result.affectedSurfaces, [body]);
  const extended = await scene.getProxyFor(body);
  const far = extended.edges.find(
    (e) => extended.edgePoints[e.firstPoint * 3]! < -3 && extended.edgePoints[(e.firstPoint + e.pointCount - 1) * 3]! < -3
  )!;
  assert.ok(far.pointCount > 2);
  for (let i = far.firstPoint; i < far.firstPoint + far.pointCount; i++) {
    const x = extended.edgePoints[3 * i]!,
      y = extended.edgePoints[3 * i + 1]!,
      z = extended.edgePoints[3 * i + 2]!;
    near(Math.hypot(x, z), 5, 1e-5);
    near(z, (x * y) / 20, 1e-5);
  }
  assert.equal((await core.surface.properties(body)).freeEdges, 6);
  await saved(core, scene);
});

test("Extend follows both rims of a tapered extrusion and rejects a collapsed arc", async (t) => {
  const {core, scene} = await startCore(t, "Extend tapered tube");
  const sceneId = scene.id;
  const circleProfile = await circle(scene, 20);
  const tube = sheet(
    await core.surface.extrude({sceneId, profile: path(circleProfile.edge), parameters: {length1: 20, taperAngle1: 15}})
  );
  const proxy = await scene.getProxyFor(tube);
  const top = proxy.edges.find((e) => e.closed && proxy.edgePoints[3 * e.firstPoint + 2]! > 19)!;
  const bottom = proxy.edges.find((e) => e.closed && proxy.edgePoints[3 * e.firstPoint + 2]! < 1)!;
  const input = {sceneId, edge: {type: "edge" as const, edge: top.edge}, distance: 5};
  await assert.rejects(
    core.surface.extend({...input, mode: "straight", direction: {type: "global", axis: "x"}}),
    /plane of the rim/
  );
  await assert.rejects(
    core.surface.extend({...input, edge: {type: "edge", edge: bottom.edge}, distance: 80, mode: "tangent"}),
    /axis/
  );
  const angle = Math.PI / 12;
  const radius = 20 + 20 * Math.tan(angle);
  const lower = await core.surface.extend(
    {...input, edge: {type: "edge", edge: bottom.edge}, mode: "tangent"},
    {preview: true}
  );
  assert.ok("extendHandle" in lower && lower.extendHandle);
  near(lower.extendHandle.origin[2], -5 * Math.cos(angle));
  const upper = await core.surface.extend({...input, mode: "tangent"}, {preview: true});
  assert.ok("extendHandle" in upper && upper.extendHandle);
  near(upper.extendHandle.origin[2], 20 + 5 * Math.cos(angle));
  await core.surface.extend({...input, mode: "tangent"});
  const result = await core.surface.properties(tube);
  near(result.areaMm2, Math.PI * (20 + radius + 5 * Math.sin(angle)) * (20 / Math.cos(angle) + 5), 1e-4);
  assert.equal(result.freeEdges, 2);
  assert.equal(result.faces, 1);
});

test("Extend Natural follows the cylinder arc while Tangent adds a flat strip", async (t) => {
  const {core, scene} = await startCore(t, "Extend a quarter cylinder");
  const sceneId = scene.id;
  const sketch = await scene.sketches.create(scene.construction.builtin.planes.xy);
  const arc = await sketch.primitives.add("arc", {center: [0, 0], radius: 10, start: 0, end: 90});
  await sketch.complete();
  const wall = sheet(await core.surface.extrude({sceneId, profile: path(...arc.curves), distance: 20}));
  const proxy = await scene.getProxyFor(wall);
  const edge = proxy.edges.find((e) => e.pointCount === 2 && proxy.edgePoints[3 * e.firstPoint] === 10)!;
  const input = {sceneId, edge: {type: "edge" as const, edge: edge.edge}, distance: 5};
  const natural = await core.surface.extend(input, {preview: true});
  assert.ok("extendHandle" in natural && natural.extendHandle);
  near(natural.extendHandle.origin[0], 10 * Math.cos(0.5));
  near(natural.extendHandle.origin[1], -10 * Math.sin(0.5));
  near(natural.extendHandle.direction[0], -Math.sin(0.5));
  const tangent = await core.surface.extend({...input, mode: "tangent"}, {preview: true});
  assert.ok("extendHandle" in tangent && tangent.extendHandle);
  near(tangent.extendHandle.origin[0], 10);
  near(tangent.extendHandle.origin[1], -5);
  near(tangent.extendHandle.direction[1], -1);
  await core.surface.extend({...input, mode: "tangent"});
  const body = await scene.bodies.get(wall.id);
  const faces = await Promise.all((await body.faces.all()).map((face) => body.faces.properties(face)));
  near(faces.find((f) => f.surface === "plane")!.areaMm2, 100);
  near(faces.find((f) => f.surface === "cylinder")!.areaMm2, 100 * Math.PI);
});

test("Surface Sweep batches disconnected chains, regions and faces in a single feature",async t=>{
  const {core,scene}=await startCore(t,"Sweep batch");
  const {xy,xz}=scene.construction.builtin.planes;
  const section=await scene.sketches.create(xy);
  const a=await section.primitives.add("line",{from:[-6,0],to:[-4,0]});
  const b=await section.primitives.add("line",{from:[-3,0],to:[-1,0]});
  await section.complete();
  const spine=await scene.sketches.create(xz);
  const line=await spine.primitives.add("line",{from:[0,0],to:[0,10]});
  await spine.complete();
  const region=await circle(scene,1,[3,0]), source=await rectangle(scene,[6,0],[8,2]);
  const base=await core.solid.extrude(source.profile,{length1:3});
  const face=await base.faces.startCap({profile:source.profile}).only();
  const input={sceneId:scene.id,profile:path(...a.curves,...b.curves),additionalProfiles:[region.profile,face],
    path:path(...line.curves),parameters:{section:{type:"constant" as const}}};
  const before=await scene.timeline.list();
  const curvesOnly={sceneId:scene.id,profile:input.profile,path:input.path};
  assert.equal((await core.surface.sweep(curvesOnly,{preview:true})).newSurfaces?.length,2);
  await assert.rejects(core.surface.sweep({...input,parameters:{section:{type:"sections",sections:[
    {profile:region.profile,percentage:100}]}}}),/one profile/);
  const result=committed(await core.surface.sweep(input));
  assert.equal(result.newSurfaces?.length,4);
  const areas=await Promise.all(result.newSurfaces!.map(async body=>(await core.surface.properties(body)).areaMm2));
  near(areas.reduce((a,b)=>a+b,0),120+20*Math.PI,1e-4);
  const edit={...input,parameters:{section:{type:"scale" as const,endPercent:75}}};
  const preview=await core.surface.sweep({...edit,draft:true},{preview:true,editFeature:result.id});
  assert.equal(preview.newSurfaces?.length,4);
  assert.equal((await core.surface.sweep(edit,{editFeature:result.id})).newSurfaces?.length,4);
  assert.equal((await scene.timeline.list()).length,before.length+1);
  await saved(core,scene);
});
