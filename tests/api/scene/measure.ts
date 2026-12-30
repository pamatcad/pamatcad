import assert from "node:assert/strict";
import { test } from "node:test";
import type { BodyProxy, MeasurePick } from "@pamatcad/sdk";
import { startCore } from "../../support/core.js";
import { block, circle, near } from "../../support/extrude.js";

function vertex(proxy: BodyProxy, position: [number, number, number]): MeasurePick {
  const match = proxy.vertices.find(item => item.position.every((x, i) => Math.abs(x - position[i]!) < 1e-8));
  assert.ok(match, `Missing vertex ${position}`);
  return { geometry: { type: "vertex", reference: match.vertex } };
}

test("Measure reports point distances by axis and ordered projected angles", async t => {
  const { core, scene } = await startCore(t, "Measure points");
  const { ref } = await block(core, scene, 0, 10);
  const proxy = await scene.getProxyFor(ref);
  const origin = vertex(proxy, [0, 0, 0]), diagonal = vertex(proxy, [10, 10, 10]);
  const b = vertex(proxy, [10, 0, 0]);
  const result = await scene.measure([origin, b, diagonal]);
  assert.deepEqual(result.pairs.map(pair => pair.items), [[0, 1], [1, 2]]);
  assert.deepEqual(result.pairs[1]!.componentsMm, [0, 10, 10]);
  near(result.pairs[1]!.shortest.distanceMm, Math.sqrt(200));
  assert.equal(result.pairs[1]!.longest, null);
  assert.deepEqual(result.angle, {
    points: [[0, 0, 0], [10, 0, 0], [10, 10, 10]],
    degrees: 90, xyDegrees: 90, xzDegrees: 90, yzDegrees: null,
  });
  assert.equal((await scene.measure([b, b])).pairs[0]!.shortest.distanceMm, 0);
});

test("Measure snaps mixed hits to geometry and preserves the scene", async t => {
  const { core, scene } = await startCore(t, "Measure mixed");
  const { ref, feature, profile } = await block(core, scene, 0, 10);
  const proxy = await scene.getProxyFor(ref);
  const edge = proxy.edges.find(item => {
    const first = item.firstPoint * 3, end = first + item.pointCount * 3;
    return proxy.edgePoints.slice(first, end).every((x, i) => i % 3 === 0 || Math.abs(x) < 1e-8);
  });
  assert.ok(edge);
  const top = await feature.faces.endCap1({ profile }).only();
  const timeline = await scene.timeline.list(), revisions = await scene.bodies.revisions();
  const result = await scene.measure([
    { geometry: { type: "edge", reference: edge.edge }, hit: [5, -2, 0] },
    { geometry: { type: "face", reference: top }, hit: [5, 5, 12] },
    vertex(proxy, [10, 0, 10]),
  ]);
  assert.equal(result.items[0]?.type, "edge");
  near(result.items[0].lengthMm, 10);
  assert.equal(result.items[1]?.type, "face");
  near(result.items[1].areaMm2, 100);
  assert.equal(result.items[1].surface, "plane");
  assert.ok(result.items.every(item => !("radiusMm" in item)));
  assert.deepEqual(result.pairs[0]!.componentsMm, [0, 0, 10]);
  near(result.pairs[0]!.shortest.distanceMm, 10);
  near(result.pairs[0]!.longest!.distanceMm, Math.sqrt(300));
  assert.ok(result.pairs[0]!.longest!.endpoints.every((point, index) => point[2] === index * 10));
  near(result.pairs[1]!.shortest.distanceMm, 0);
  assert.ok(result.angle);
  assert.deepEqual(result.angle.points, [[5, 0, 0], [5, 5, 10], [10, 0, 10]]);
  near(result.angle.degrees!, Math.acos(25 / Math.sqrt(125 * 50)) * 180 / Math.PI);
  near(result.angle.xyDegrees!, 45);
  near(result.angle.xzDegrees!, 90);
  near(result.angle.yzDegrees!, Math.acos(5 / Math.sqrt(125)) * 180 / Math.PI);
  assert.deepEqual(await scene.timeline.list(), timeline);
  assert.deepEqual(await scene.bodies.revisions(), revisions);
});

test("Measure reports full circle lengths and distances and rejects stale topology", async t => {
  const { core, scene } = await startCore(t, "Measure circle");
  const { profile, edge: sketchEdge } = await circle(scene, 4);
  const feature = await core.solid.extrude(profile, { length1: 5 });
  const body = feature.newSolids[0]!;
  const proxy = await scene.getProxyFor(body);
  const rim = proxy.edges.find(item => item.closed &&
    Math.abs(proxy.edgePoints[item.firstPoint * 3 + 2]! - 5) < 1e-8);
  assert.ok(rim);
  const sketch = await scene.sketches.create(scene.construction.builtin.planes.xy);
  const point = await sketch.primitives.add("point", { position: [0, 0] });
  const offAxis = await sketch.primitives.add("point", { position: [0, 3] });
  await sketch.complete();
  const edge: MeasurePick = { geometry: { type: "edge", reference: rim.edge } };
  const sketchPoint: MeasurePick = { geometry: {
    type: "sketchPoint", reference: { sceneId: scene.id, sketchId: sketch.id, id: point.id },
  } };
  const result = await scene.measure([edge, sketchPoint]);
  const item = result.items[0];
  assert.ok(item?.type === "edge");
  near(item.lengthMm, 8 * Math.PI);
  near(item.radiusMm!, 4);
  const wall = await feature.faces.sideFaces1({ profile, edge: sketchEdge }).only();
  const [face] = (await scene.measure([{ geometry: { type: "face", reference: wall } }])).items;
  assert.ok(face?.type === "face");
  assert.equal(face.surface, "cylinder");
  near(face.areaMm2, 40 * Math.PI);
  near(face.radiusMm!, 4);
  near(result.pairs[0]!.shortest.distanceMm, Math.sqrt(41));
  const coaxial = result.pairs[0]!.longest;
  assert.ok(coaxial);
  near(coaxial.distanceMm, Math.sqrt(41));
  const [x, y, z] = coaxial.endpoints[0];
  near(Math.hypot(x, y), 4);
  near(z, 5);
  const displaced: MeasurePick = { geometry: {
    type: "sketchPoint", reference: { sceneId: scene.id, sketchId: sketch.id, id: offAxis.id },
  } };
  const reverse = (await scene.measure([displaced, edge])).pairs[0]!;
  near(reverse.shortest.distanceMm, Math.sqrt(26));
  assert.ok(reverse.longest);
  near(reverse.longest.distanceMm, Math.sqrt(74));
  assert.deepEqual(reverse.longest.endpoints[0], [0, 3, 0]);
  reverse.longest.endpoints[1].forEach((value, i) => near(value, [0, -4, 5][i]!));
  await assert.rejects(scene.measure([]), /one and three/);
  await core.solid.extrude(profile, { length1: 8 }, { editFeature: feature.id });
  await assert.rejects(scene.measure([edge]), /stale/);
});

test("Measure respects the trim of a circular arc", async t => {
  const { core, scene } = await startCore(t, "Measure arc");
  const xy = scene.construction.builtin.planes.xy;
  const sketch = await scene.sketches.create(xy);
  const curve = await sketch.primitives.add("arc", { center: [0, 0], radius: 4, start: 0, end: 90 });
  await sketch.primitives.add("line", { from: [0, 4], to: [0, 0] });
  await sketch.primitives.add("line", { from: [0, 0], to: [4, 0] });
  await sketch.complete();
  const profile = await sketch.regions.only();
  const extrusion = await core.solid.extrude(profile, { length1: 5 });
  const wall = await extrusion.faces.sideFaces1({ profile, edge: curve.curves[0]! }).only();
  const [face] = (await scene.measure([{ geometry: { type: "face", reference: wall } }])).items;
  assert.ok(face?.type === "face");
  near(face.radiusMm!, 4);
  const proxy = await scene.getProxyFor(extrusion.newSolids[0]!);
  const arc = proxy.edges.find(item => {
    if (item.closed || item.pointCount < 3) return false;
    for (let i = item.firstPoint * 3; i < (item.firstPoint + item.pointCount) * 3; i += 3) {
      if (Math.abs(Math.hypot(proxy.edgePoints[i]!, proxy.edgePoints[i + 1]!) - 4) > 1e-5 ||
          Math.abs(proxy.edgePoints[i + 2]! - 5) > 1e-8) return false;
    }
    return true;
  });
  assert.ok(arc);
  const points = await scene.sketches.create(xy);
  const interior = await points.primitives.add("point", { position: [-3, -4] });
  const endpoint = await points.primitives.add("point", { position: [3, 0] });
  await points.complete();
  for (const [id, expected, length] of [
    [interior.id, [2.4, 3.2, 5], Math.sqrt(106)],
    [endpoint.id, [0, 4, 5], Math.sqrt(50)],
  ] as const) {
    const result = await scene.measure([
      { geometry: { type: "edge", reference: arc.edge } },
      { geometry: { type: "sketchPoint", reference: { sceneId: scene.id, sketchId: points.id, id } } },
    ]);
    const item = result.items[0];
    assert.ok(item?.type === "edge");
    near(item.lengthMm, 2 * Math.PI);
    near(item.radiusMm!, 4);
    const longest = result.pairs[0]!.longest;
    assert.ok(longest);
    near(longest.distanceMm, length);
    longest.endpoints[0].forEach((value, i) => near(value, expected[i]!));
  }
});

test("Measure finds the longest distance on the outer rim of a flat annulus", async t => {
  const { core, scene } = await startCore(t, "Measure annulus");
  const xy = scene.construction.builtin.planes.xy;
  const sketch = await scene.sketches.create(xy);
  await sketch.primitives.add("circle", { center: [0, 0], diameter: 20 });
  const hole = await sketch.primitives.add("circle", { center: [0, 0], diameter: 12 });
  await sketch.complete();
  const ring = (await sketch.getProxy()).regions?.find(region => region.holes.length === 1)?.region;
  assert.ok(ring);
  const extrusion = await core.solid.extrude(ring, { length1: 5 });
  const wall = await extrusion.faces.sideFaces1({ profile: ring, edge: hole.curves[0]! }).only();
  const [inner] = (await scene.measure([{ geometry: { type: "face", reference: wall } }])).items;
  assert.ok(inner?.type === "face");
  near(inner.radiusMm!, 6);
  const face: MeasurePick = { geometry: {
    type: "face", reference: await extrusion.faces.endCap1({ profile: ring }).only(),
  } };
  const points = await scene.sketches.create(xy);
  const offAxis = await points.primitives.add("point", { position: [3, 4] });
  const onAxis = await points.primitives.add("point", { position: [0, 0] });
  await points.complete();
  const pick = (id: string): MeasurePick => ({
    geometry: { type: "sketchPoint", reference: { sceneId: scene.id, sketchId: points.id, id } },
  });

  const direct = (await scene.measure([pick(offAxis.id), face])).pairs[0]!;
  near(direct.shortest.distanceMm, Math.sqrt(26));
  assert.ok(direct.longest);
  near(direct.longest.distanceMm, Math.sqrt(250));
  assert.deepEqual(direct.longest.endpoints[0], [3, 4, 0]);
  direct.longest.endpoints[1].forEach((value, i) => near(value, [-6, -8, 5][i]!));
  const reversed = (await scene.measure([face, pick(offAxis.id)])).pairs[0]!;
  assert.deepEqual(reversed.longest?.endpoints, [...direct.longest.endpoints].reverse());

  const coaxial = (await scene.measure([pick(onAxis.id), face])).pairs[0]!;
  assert.ok(coaxial.longest);
  near(coaxial.longest.distanceMm, Math.sqrt(125));
  const [x, y, z] = coaxial.longest.endpoints[1];
  near(Math.hypot(x, y), 10);
  near(z, 5);
});

test("Measure checks curved face interiors and rejects extrema outside the trim", async t => {
  const { core, scene } = await startCore(t, "Measure hemisphere");
  const xy = scene.construction.builtin.planes.xy;
  const meridian = await scene.sketches.create(scene.construction.builtin.planes.xz);
  await meridian.primitives.add("arc", { center: [0, 0], radius: 10, start: -90, end: 0 });
  await meridian.primitives.add("line", { from: [10, 0], to: [0, 0] });
  await meridian.primitives.add("line", { from: [0, 0], to: [0, -10] });
  await meridian.complete();
  const feature = await core.solid.revolve(await meridian.regions.only(), { type: "global", axis: "z" });
  const body = await scene.bodies.get(feature.newSolids[0]!.id);
  const faces = await body.faces.all();
  const properties = await Promise.all(faces.map(face => body.faces.properties(face)));
  const curved = faces[properties.findIndex(item => item.surface !== "plane")];
  assert.ok(curved);
  for (const z of [12, -12]) {
    const plane = await scene.construction.create({ type: "offsetPlane", support: xy, offset: z });
    assert.ok("id" in plane);
    const sketch = await scene.sketches.create({ sceneId: scene.id, id: plane.id });
    const point = await sketch.primitives.add("point", { position: [3, 4] });
    await sketch.complete();
    const result = await scene.measure([
      { geometry: { type: "face", reference: curved } },
      { geometry: { type: "sketchPoint", reference: { sceneId: scene.id, sketchId: sketch.id, id: point.id } } },
    ]);
    const longest = result.pairs[0]!.longest;
    assert.ok(longest);
    near(longest.distanceMm, z > 0 ? 23 : Math.sqrt(369));
    const expected = z > 0 ? [-30 / 13, -40 / 13, -120 / 13] : [-6, -8, 0];
    longest.endpoints[0].forEach((value, i) => near(value, expected[i]!));
  }
});

test("Measure finds the farthest point on a toroidal face", async t => {
  const { core, scene } = await startCore(t, "Measure torus");
  const { profile } = await circle(scene, 2, [8, 0]);
  const torus = await core.solid.revolve(profile, { type: "global", axis: "y" });
  const body = await scene.bodies.get(torus.newSolids[0]!.id);
  const [face] = await body.faces.all();
  assert.ok(face);
  const sketch = await scene.sketches.create(scene.construction.builtin.planes.xz);
  const point = await sketch.primitives.add("point", { position: [3, 4] });
  await sketch.complete();
  const result = await scene.measure([
    { geometry: { type: "face", reference: face } },
    { geometry: { type: "sketchPoint", reference: { sceneId: scene.id, sketchId: sketch.id, id: point.id } } },
  ]);
  const longest = result.pairs[0]!.longest;
  assert.ok(longest);
  near(longest.distanceMm, 15);
  longest.endpoints[0].forEach((value, i) => near(value, [-6, 0, -8][i]!));
});
