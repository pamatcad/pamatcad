import assert from "node:assert/strict";
import {test} from "node:test";
import type {ConstructionPath, LineRef, RevolveExtent} from "@pamatcad/sdk";
import {startCore} from "../../support/core.js";
import {near, rectangle, volume} from "../../support/extrude.js";

const axis = {type: "global", axis: "y"} as const;
function path(...lines: LineRef[]): ConstructionPath {
  return {curves: lines.map((curve) => ({type: "sketch", curve}))};
}

test("Surface Revolve keeps the selected straight taper edge through parameter edits and reload", async (t) => {
  const {core, scene} = await startCore(t, "Tapered axis");
  const sceneId = scene.id;
  const draft = await scene.parameters.add({name: "draft", formula: "8", unit: "deg"});
  const sketch = await scene.sketches.create(scene.construction.builtin.planes.xy);
  const line = await sketch.primitives.add("line", {from: [0, 0], to: [30, 0]});
  const arc = await sketch.primitives.add("arc", {center: [60, 0], radius: 10, start: 0, end: 55});
  await sketch.complete();
  const extrude = await core.surface.extrude({
    sceneId,
    profile: path(...line.curves, ...arc.curves),
    parameters: {length1: 20, taperAngle1: "draft"},
  });
  const [flat, curved] = await Promise.all(extrude.newSurfaces!.map((b) => scene.getProxyFor(b)));
  const edge = flat!.edges.find(
    (e) => flat!.edgePoints[e.firstPoint * 3] === 30 && flat!.edgePoints[e.firstPoint * 3 + 3] === 30
  )!.edge;
  const input = {
    sceneId,
    faces: [flat!.faces[0]!.face],
    axis: {type: "edge" as const, edge},
    parameters: {extent: {type: "partial" as const, angle1: 60}},
  };
  const preview = await core.surface.revolve(input, {preview: true});
  assert.equal(preview.newSurfaces?.length, 1);
  assert.equal((await scene.bodies.all()).length, 2);
  const feature = await core.surface.revolve(input);
  assert.ok("id" in feature && feature.operation.type === "surfaceRevolve");
  assert.ok(feature.operation.inputs.axis.type === "edge" && feature.operation.inputs.axis.edge.boundary);
  const sheet = feature.newSurfaces![0]!;
  const area = (deg: number) => (Math.PI / 3) * (900 + 600 / Math.cos((deg * Math.PI) / 180));
  near((await core.surface.properties(sheet)).areaMm2, area(8), 0.0001);
  const rim = curved!.edges.find((e) => e.pointCount > 2)!.edge;
  await assert.rejects(core.surface.revolve({...input, axis: {type: "edge", edge: rim}}), /straight edge/);
  await scene.parameters.update(draft.id, {formula: "12"});
  near((await core.surface.properties(sheet)).areaMm2, area(12), 0.0001);
  const {scene: copy} = await core.scene.open((await scene.save()).file.base64);
  try {
    const report = await copy.timeline.replay({branch: "main", after: null});
    assert.ok(report.success, JSON.stringify(report));
    const op = (await copy.features.get(feature.id)).operation;
    assert.ok(op.type === "surfaceRevolve");
    near(op.resolvedAxis!.origin[0], 30);
    near(Math.abs(op.resolvedAxis!.direction[1]), Math.sin((12 * Math.PI) / 180));
    near((await core.surface.properties((await copy.bodies.all()).at(-1)!)).areaMm2, area(12), 0.0001);
  } finally {
    await copy.close();
  }
});

test("Surface Revolve sweeps trimmed region and face boundaries, holes and disconnected lines", async (t) => {
  const {core, scene} = await startCore(t, "Boundary sweeps");
  const sceneId = scene.id;
  const sketch = await scene.sketches.create(scene.construction.builtin.planes.xy);
  const rect = await sketch.primitives.add("rectangle", {from: [10, 0], to: [20, 20]});
  const hole = await sketch.primitives.add("circle", {center: [15, 10], diameter: 4});
  const line = await sketch.primitives.add("line", {from: [28, 0], to: [28, 8]});
  await sketch.complete();
  const region = (await sketch.regions.all()).find((r) => r.id.includes(rect.curves[0]!.id) && r.id.includes(hole.id))!;
  const source = await core.solid.extrude(region, {length1: 1});
  const face = await source.faces.startCap({profile: region})!.only();
  const profile = path(...line.curves);
  const turn = await scene.parameters.add({name: "turn", formula: "70", unit: "deg"});
  const strips = [];
  for (const selection of [{regions: [region]}, {faces: [face]}]) {
    const result = await core.surface.revolve({
      sceneId,
      axis,
      ...selection,
      profile,
      parameters: {extent: {type: "partial", sides: "twoSides", angle1: "turn", angle2: 20}},
    });
    assert.equal(result.newSurfaces?.length, 3);
    assert.equal(result.newSolids.length, 0);
    const [strip, outer, inner] = await Promise.all(result.newSurfaces!.map((b) => core.surface.properties(b)));
    strips.push(result.newSurfaces![0]!);
    near(strip!.areaMm2, 112 * Math.PI);
    near(outer!.areaMm2, 450 * Math.PI);
    near(inner!.areaMm2, 30 * Math.PI ** 2);
    assert.deepEqual([outer!.freeEdges, inner!.freeEdges], [8, 2]);
  }
  const full = await core.surface.revolve({sceneId, axis, faces: [face], parameters: {extent: {type: "fullCircle"}}});
  assert.equal(full.newSolids.length, 2);
  near(await volume(await scene.bodies.get(full.newSolids[0]!.id)), 6000 * Math.PI);
  near(await volume(await scene.bodies.get(full.newSolids[1]!.id)), 120 * Math.PI ** 2);
  await scene.parameters.update(turn.id, {name: "swing", formula: "100"});
  const report = await scene.timeline.replay({branch: "main", after: null});
  assert.ok(report.success, JSON.stringify(report));
  for (const strip of strips) near((await core.surface.properties(strip)).areaMm2, (448 * Math.PI) / 3);
  near(await volume(await scene.bodies.get(source.newSolids[0]!.id)), 200 - 4 * Math.PI);
});

test("Surface Revolve signed sides, symmetric angles, legacy edits and invalid inputs", async (t) => {
  const {core, scene} = await startCore(t, "Surface angles");
  const sceneId = scene.id;
  const sketch = await scene.sketches.create(scene.construction.builtin.planes.xy);
  const line = await sketch.primitives.add("line", {from: [10, 0], to: [10, 8]});
  const axle = await sketch.primitives.add("line", {from: [0, 0], to: [0, 8]});
  await sketch.complete();
  const input = {sceneId, profile: path(...line.curves), axis: {type: "sketchLine" as const, line: axle.curves[0]!}};
  const legacy = await core.surface.revolve({...input, angle: -90});
  assert.ok("id" in legacy);
  const sheet = legacy.newSurfaces![0]!;
  for (const [extent, low, high] of [
    [{type: "partial", angle1: -90}, 0, 10],
    [{type: "partial", sides: "twoSides", angle1: 60, angle2: 30}, -5 * Math.sqrt(3), 5],
    [{type: "partial", sides: "twoSides", angle1: -60, angle2: -30}, -5, 5 * Math.sqrt(3)],
    [{type: "partial", sides: "symmetric", angle1: 90, symmetricAngle: "total"}, -Math.sqrt(50), Math.sqrt(50)],
    [{type: "partial", sides: "symmetric", angle1: 45, symmetricAngle: "half"}, -Math.sqrt(50), Math.sqrt(50)],
  ] satisfies [RevolveExtent, number, number][]) {
    const edited = await core.surface.revolve({...input, parameters: {extent}}, {editFeature: legacy.id});
    assert.deepEqual(edited.newSurfaces, [sheet]);
    near((await core.surface.properties(sheet)).areaMm2, 40 * Math.PI);
    const {edgePoints} = await scene.getProxyFor(sheet);
    const z = Array.from(edgePoints).filter((_, i) => i % 3 === 2);
    near(Math.min(...z), low, 1e-5);
    near(Math.max(...z), high, 1e-5);
  }
  const before = await scene.timeline.list();
  for (const extent of [
    {type: "partial", angle1: 0},
    {type: "partial", angle1: 200, sides: "symmetric", symmetricAngle: "half"},
    {type: "partial", angle1: 200, angle2: 190, sides: "twoSides"},
    {type: "partial", angle1: 60, angle2: -30, sides: "twoSides"},
  ] satisfies RevolveExtent[])
    await assert.rejects(core.surface.revolve({...input, parameters: {extent}}));
  await assert.rejects(core.surface.revolve({...input, parameters: {mode: "join"}}));
  await assert.rejects(core.surface.revolve({...input, angle: 90, parameters: {}}));
  assert.deepEqual(await scene.timeline.list(), before);
});

test("Surface Revolve stops all chains together at first body or face contact in either direction", async (t) => {
  const {core, scene} = await startCore(t, "Surface contact");
  const sceneId = scene.id,
    plane = scene.construction.builtin.planes.xy;
  const rect = await rectangle(scene, [0, 1], [20, 8]);
  const s = await scene.sketches.create(plane);
  const lines = [];
  for (const x of [10, 20]) lines.push(await s.primitives.add("line", {from: [x, 1], to: [x, 8]}));
  await s.complete();
  const profile = path(...lines.flatMap((l) => l.curves));
  for (const offset of [-5, 5]) {
    const target = (await core.surface.patch({sceneId, grid: {plane, width: 35, height: 10, offset}})).newSurfaces![0]!;
    const face = (await scene.getProxyFor(target)).faces[0]!.face;
    for (const object of [target, face]) {
      const extent: RevolveExtent = {type: "toObject", object, direction: offset < 0 ? "positive" : "negative"};
      const feature = await core.surface.revolve({sceneId, axis, profile, parameters: {extent}});
      assert.ok(feature.operation.type === "surfaceRevolve");
      near(feature.operation.resolvedAngle!, (Math.asin(0.25) * 180) / Math.PI, 1e-5);
      assert.equal(feature.newSurfaces!.length, 2);
      for (const [i, b] of feature.newSurfaces!.entries())
        near((await core.surface.properties(b)).areaMm2, 70 * (i + 1) * Math.asin(0.25), 1e-5);
      if (object === target) {
        const fixed = await core.surface.revolve({sceneId, axis, regions: [rect.profile], parameters: {extent}});
        assert.ok(fixed.operation.type === "surfaceRevolve");
        near(fixed.operation.resolvedAngle!, feature.operation.resolvedAngle!, 1e-5);
      }
    }
    near((await core.surface.properties(target)).areaMm2, 350);
  }
  const distant = (await core.surface.patch({sceneId, grid: {plane, width: 35, height: 10, offset: 50}})).newSurfaces![0]!;
  await assert.rejects(
    core.surface.revolve({sceneId, axis, profile, parameters: {extent: {type: "toObject", object: distant}}}),
    /cannot be touched/
  );
});
