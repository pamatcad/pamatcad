import assert from "node:assert/strict";
import { test } from "node:test";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { Core, WebSocketTransport, type BodyProxy, type ChamferParameters, type FaceRef, type Method, type Parameters, type Scene } from "@pamatcad/sdk";
import { startCore } from "../../support/core.js";
import { block, near, rectangle, volume } from "../../support/extrude.js";
import { slotPlate } from "../../support/fillet.js";

async function corner(core: Core, scene: Scene) {
  const box = await block(core, scene, 0, 10);
  const proxy = await scene.getProxyFor(box.ref);
  const {edge} = proxy.edges.find(({firstPoint, pointCount}) => {
    const points = proxy.edgePoints.slice(firstPoint * 3, (firstPoint + pointCount) * 3);
    return points.every((value, i) => i % 3 === 2 || Math.abs(value) < 1e-8);
  })!;
  const adjacent = proxy.faces.filter(face => face.edgeIds.includes(edge.edgeId));
  assert.equal(adjacent.length, 2);
  return { ...box, edge, adjacent };
}

function meshVolume({positions, triangles}: BodyProxy) {
  let total = 0;
  for (let i = 0; i < triangles.length; i += 3) {
    const [a, b, c] = [triangles[i]!, triangles[i + 1]!, triangles[i + 2]!].map(index =>
      Array.from(positions.slice(index * 3, index * 3 + 3))) as [number[], number[], number[]];
    total += a[0]! * (b[1]! * c[2]! - b[2]! * c[1]!)
      + a[1]! * (b[2]! * c[0]! - b[0]! * c[2]!)
      + a[2]! * (b[0]! * c[1]! - b[1]! * c[0]!);
  }
  return Math.abs(total / 6);
}

function retainsEdge(before: BodyProxy, after: BodyProxy, source: BodyProxy["edges"][number]) {
  const points = before.edgePoints.slice(source.firstPoint * 3, (source.firstPoint + source.pointCount) * 3);
  return after.edges.some(edge => edge.pointCount === source.pointCount && [false, true].some(reverse =>
    points.every((value, i) => {
      const point = Math.floor(i / 3);
      const sample = reverse ? edge.pointCount - 1 - point : point;
      return Math.abs(value - after.edgePoints[(edge.firstPoint + sample) * 3 + i % 3]!) < 1e-5;
    })));
}

const modes: [ChamferParameters, number, number][] = [
  [{type: "equalDistance", distance: 2}, 2, 2],
  [{type: "twoDistances", distance1: 1, distance2: 3}, 1, 3],
  [{type: "distanceAngle", distance: 2, angle: 30}, 2, 2 * Math.tan(Math.PI / 6)],
  [{type: "constantThroat", throat: 2}, 2 * Math.SQRT2, 2 * Math.SQRT2],
  [{type: "throatWithPenetration", offset: 1, throat: 2}, Math.sqrt(3), 3],
];
for (const [parameters, first, second] of modes) test(`chamfer ${parameters.type} builds the expected box section`, async t => {
  const {core, scene} = await startCore(t, "Chamfer mode");
  const {body, ref, edge, adjacent} = await corner(core, scene);
  const expected = 1000 - 5 * first * second;
  const before = await scene.timeline.list();
  const preview = await core.solid.chamfer([{edge}], parameters, {preview: true});
  const proxy = await scene.getProxyFor(ref, {preview: true, revision: preview.revision});
  near(meshVolume(proxy), expected, 1e-4);
  near(await volume(body), 1000);
  assert.deepEqual(await scene.timeline.list(), before);
  const feature = await core.solid.chamfer([{edge}], parameters);
  assert.ok(preview.operation.type === "chamfer" && feature.operation.type === "chamfer");
  const expectedSide = parameters.type === "equalDistance" || parameters.type === "constantThroat"
    ? undefined : adjacent.map(({face}) => face).filter(face => "faceKey" in face)
      .sort((a, b) => a.faceKey < b.faceKey ? -1 : 1)[0];
  assert.deepEqual(preview.operation.inputs.edges[0]!.referenceFace, expectedSide);
  assert.deepEqual(feature.operation.inputs.edges[0]!.referenceFace, expectedSide);
  if (expectedSide) assert.ok(proxy.faces.some(face => face.faceKeys.includes(expectedSide.faceKey)));
  assert.deepEqual(feature.affectedSolids, [ref]);
  near(await volume(body), expected);
  assert.equal((await body.faces.all()).length, 7);
  const bevel = (await scene.features.faces(feature.id))[0]!;
  const surface = await body.faces.properties(bevel);
  assert.equal(surface.surface, "plane");
  near(surface.areaMm2, 10 * Math.hypot(first, second));
});

test("chamfer changes asymmetric side and preserves face names through edit and replay", async t => {
  const {core, scene} = await startCore(t, "Chamfer lifecycle");
  const {body, edge, adjacent} = await corner(core, scene);
  const parameter = await scene.parameters.add({name: "bevel", unit: "mm", formula: "1"});
  const parameters = {type: "twoDistances", distance1: "bevel", distance2: 3} as const;
  const feature = await core.solid.chamfer([{edge}], parameters);
  assert.ok(feature.operation.type === "chamfer");
  const {referenceFace, faces} = feature.operation.inputs.edges[0]!;
  assert.ok(referenceFace && "faceKey" in referenceFace);
  const otherSide = faces!.find(face => "faceKey" in face && face.faceKey !== referenceFace.faceKey)!;
  const [generated] = await scene.features.faces(feature.id);
  assert.ok(generated);
  const first = await body.faces.properties(generated);
  const edit = {editFeature: feature.id};
  await core.solid.chamfer([{edge, referenceFace: otherSide}], parameters, edit);
  const flipped = await body.faces.properties(generated);
  near(flipped.centroid[0], first.centroid[1]);
  near(flipped.centroid[1], first.centroid[0]);
  near(await volume(body), 985);
  const opposite = (await body.faces.all()).find(face => !adjacent.some(side => JSON.stringify(side.face) === JSON.stringify(face))
    && JSON.stringify(face) !== JSON.stringify(generated))!;
  await assert.rejects(core.solid.chamfer([{edge, referenceFace: opposite}], parameters, edit), /adjacent/);
  await assert.rejects(core.solid.chamfer([{edge, referenceFace: otherSide}], {...parameters, distance2: 100}, edit));
  near(await volume(body), 985);
  await scene.parameters.update(parameter.id, {name: "chamfer_size", formula: "2"});
  near(await volume(body), 970);
  const committedBevel = await body.faces.properties(generated);
  assert.ok((await scene.dependencies()).edges.some(edge => edge.source === parameter.id && edge.target === feature.id));

  const saved = (await scene.save()).file.base64;
  const uncached = unzipSync(Buffer.from(saved, "base64"));
  delete uncached["scene.json"];
  for (const archive of [saved, Buffer.from(zipSync(uncached)).toString("base64")]) {
    const {scene: copy} = await core.scene.open(archive);
    try {
      const restored = await copy.bodies.get(body.id);
      near(await volume(restored), 970);
      const restoredBevel = {...generated, sceneId: copy.id};
      const survivingSide: FaceRef = {...referenceFace, sceneId: copy.id};
      assert.equal((await restored.faces.properties(survivingSide)).surface, "plane");
      const before = await restored.faces.properties(restoredBevel);
      before.centroid.forEach((value, i) => near(value, committedBevel.centroid[i]!));
      const result = await copy.timeline.replay({branch: (await copy.timeline.status()).branch, after: null});
      assert.ok(result.success);
      near(await volume(restored), 970);
      const after = await restored.faces.properties(restoredBevel);
      near(after.areaMm2, before.areaMm2);
      after.centroid.forEach((value, i) => near(value, before.centroid[i]!));
      const restoredFeature = await copy.features.get(feature.id);
      assert.ok(restoredFeature.operation.type === "chamfer");
      assert.deepEqual(restoredFeature.operation.inputs.edges[0]!.referenceFace, {...otherSide, sceneId: copy.id});
    } finally { await copy.close(); }
  }
});

test("chamfer propagates across a slot rim from one seed", async t => {
  const { core } = await startCore(t, "Chamfer tangent rim");
  const {scene, ref, body} = await slotPlate(core);
  const proxy = await scene.getProxyFor(ref);
  const edges = [15, 18, 21, 23].map(id => ({
    edge: proxy.edges.find(item => item.edge.edgeId === id)!.edge,
  }));
  const parameters = {type: "equalDistance", distance: 0.5} as const;
  const original = await volume(body);
  const all = await core.solid.chamfer(edges, parameters, {preview: true});
  const allVolume = meshVolume(await scene.getProxyFor(ref, {preview: true, revision: all.revision}));
  const one = await core.solid.chamfer([edges[0]!], parameters);
  near(meshVolume(await scene.getProxyFor(ref)), allVolume, 1e-4);
  assert.ok(await volume(body) < original);
  assert.equal((await scene.features.faces(one.id)).length, 4);
});

test("selected-edge chamfer stops on a tangent rim and preserves its scope through replay", async t => {
  const {core} = await startCore(t, "Chamfer selected slot edges");
  const {scene, ref, body} = await slotPlate(core);
  const proxy = await scene.getProxyFor(ref);
  const rim = [15, 18, 21, 23].map(id => proxy.edges.find(item => item.edge.edgeId === id)!);
  const [first, second, ...unselected] = rim.map(({edge}) => ({edge}));
  const parameters = {type: "equalDistance", distance: 0.5} as const;
  const initial = await volume(body);
  const preview = async (edges: typeof rim[number]["edge"][], edgeScope: "selectedEdges" | "tangentChain") => {
    const result = await core.solid.chamfer(edges.map(edge => ({edge})), parameters, {preview: true, edgeScope});
    return scene.getProxyFor(ref, {preview: true, revision: result.revision});
  };
  const one = await preview([first!.edge], "selectedEdges");
  const two = await preview([first!.edge, second!.edge], "selectedEdges");
  const all = await preview(rim.map(({edge}) => edge), "selectedEdges");
  const chain = await preview([first!.edge], "tangentChain");
  assert.ok(meshVolume(one) > meshVolume(two) && meshVolume(two) > meshVolume(chain));
  near(meshVolume(all), meshVolume(chain), 1e-5);
  near(await volume(body), initial);
  for (const {edge} of unselected) {
    const source = rim.find(item => item.edge.edgeId === edge.edgeId)!;
    assert.ok(retainsEdge(proxy, two, source));
  }
  const asymmetric = {type: "twoDistances", distance1: 0.35, distance2: 0.5} as const;
  await core.solid.chamfer([first!, second!], asymmetric, {preview: true, edgeScope: "selectedEdges"});
  const feature = await core.solid.chamfer([first!, second!], parameters, {edgeScope: "selectedEdges"});
  assert.ok(feature.operation.type === "chamfer");
  assert.equal(feature.operation.inputs.edgeScope, "selectedEdges");
  const expected = await volume(body);
  const files = unzipSync(Buffer.from((await scene.save()).file.base64, "base64"));
  delete files["scene.json"];
  const {scene: reopened} = await core.scene.open(Buffer.from(zipSync(files)).toString("base64"));
  try {
    assert.ok((await reopened.timeline.replay({branch: (await reopened.timeline.status()).branch, after: null})).success);
    near(await volume(await reopened.bodies.get(body.id)), expected, 1e-5);
    const stored = await reopened.features.get(feature.id);
    assert.ok(stored.operation.type === "chamfer");
    assert.equal(stored.operation.inputs.edgeScope, "selectedEdges");
  } finally { await reopened.close(); }
});

async function filletedEnd(core: Core, scene: Scene,
  from: [number, number] = [0, 0], to: [number, number] = [10, 10], height = 10) {
  const {profile} = await rectangle(scene, from, to);
  const [ref] = (await core.solid.extrude(profile, {length1: height})).newSolids;
  assert.ok(ref);
  const body = await scene.bodies.get(ref.id);
  const beforeFillet = await scene.getProxyFor(ref);
  const coordinate = (proxy: BodyProxy, edge: BodyProxy["edges"][number], axis: number) =>
    Array.from({length: edge.pointCount}, (_, point) => proxy.edgePoints[(edge.firstPoint + point) * 3 + axis]!);
  const on = (proxy: BodyProxy, edge: BodyProxy["edges"][number], axis: number, value: number) =>
    coordinate(proxy, edge, axis).every(position => Math.abs(position - value) < 1e-6);
  const filletEdges = beforeFillet.edges.filter(edge => on(beforeFillet, edge, 1, from[1]) &&
    (on(beforeFillet, edge, 0, from[0]) || on(beforeFillet, edge, 2, 0) || on(beforeFillet, edge, 2, height)));
  assert.equal(filletEdges.length, 3);
  await core.solid.fillet(filletEdges.map(({edge}) => edge), {radius: 1});
  const before = await scene.getProxyFor(ref);
  const arcs = before.edges.filter(edge => edge.pointCount > 2 && on(before, edge, 0, to[0]));
  const arc = arcs.find(edge => coordinate(before, edge, 2).every(z => z >= height - 1 - 1e-6));
  assert.ok(arc);
  const straight = before.edges.find(edge => on(before, edge, 0, to[0]) && on(before, edge, 2, height));
  assert.ok(straight);
  const between = before.edges.find(edge => on(before, edge, 0, to[0]) && on(before, edge, 1, from[1]));
  assert.ok(between);
  return {body, ref, before, arcs, arc, straight, between};
}

// Match the reported box placement and dimensions that expose the split failure.
const throatStopBox: [[number, number], [number, number], number] = [
  [-1.7265624999999984, -8.9650390625000007], [9.1748046874999964, 3.9587890624999993], 8,
];

const asymmetricFilletStops = [
  {parameters: {type: "twoDistances", distance1: 2.5, distance2: 1}, axial: 2.5, radial: 1, selectArc: false},
  {parameters: {type: "twoDistances", distance1: 2.5, distance2: 1}, axial: 2.5, radial: 1, selectArc: true},
  {parameters: {type: "distanceAngle", distance: 3, angle: 45}, axial: 3, radial: 3, selectArc: false},
  {parameters: {type: "throatWithPenetration", throat: 2, offset: 1}, axial: Math.sqrt(3), radial: 3, selectArc: false},
] as const;
for (const {parameters, axial, radial, selectArc} of asymmetricFilletStops) {
  test(`${parameters.type} on a 2 mm fillet with the ${selectArc ? "line and arc" : "straight edge"} selected`, async t => {
    const {core, scene} = await startCore(t, "Asymmetric chamfer at a cube fillet");
    const {body, ref} = await block(core, scene, 0, 10);
    const liesOn = (proxy: BodyProxy, edge: BodyProxy["edges"][number], axis: number, value: number) =>
      Array.from({length: edge.pointCount}, (_, point) => proxy.edgePoints[(edge.firstPoint + point) * 3 + axis]!)
        .every(coordinate => Math.abs(coordinate - value) < 1e-6);
    const cube = await scene.getProxyFor(ref);
    const seed = cube.edges.find(edge => liesOn(cube, edge, 1, 0) && liesOn(cube, edge, 2, 10))!;
    await core.solid.fillet([seed.edge], {radius: 2});
    const before = await scene.getProxyFor(ref);
    const onEnd = (edge: BodyProxy["edges"][number]) => liesOn(before, edge, 0, 10);
    const line = before.edges.find(edge => onEnd(edge) && liesOn(before, edge, 2, 10))!;
    const arc = before.edges.find(edge => onEnd(edge) && edge.pointCount > 2)!;
    const vertical = before.edges.find(edge => onEnd(edge) && liesOn(before, edge, 1, 0))!;
    const picked = selectArc ? [line, arc] : [line];
    const supports = (edge: typeof line.edge) => before.faces.filter(face => face.edgeIds.includes(edge.edgeId));
    const end = supports(line.edge).find(face => supports(arc.edge).includes(face))!;
    const edges = picked.map(({edge}) => ({
      edge, referenceFace: supports(edge).find(face => face !== end)!.face,
    }));
    const scope = {edgeScope: "selectedEdges"} as const;
    const original = await volume(body);
    if (parameters.type === "throatWithPenetration") {
      await assert.rejects(core.solid.chamfer(edges, {...parameters, throat: 1}, {...scope, preview: true}), /throat must exceed/);
    }
    const preview = await core.solid.chamfer(edges, parameters, {...scope, preview: true});
    const draft = await scene.getProxyFor(ref, {preview: true, revision: preview.revision});
    near(await volume(body), original);
    assert.ok(retainsEdge(before, draft, vertical));
    if (!selectArc) assert.ok(retainsEdge(before, draft, arc));
    const planeSetback = (x: number, y: number, z: number) =>
      draft.vertices.some(({position}) => Math.hypot(position[0] - x, position[1] - y, position[2] - z) < 1e-6);
    assert.ok(planeSetback(10 - axial, 2, 10));
    assert.ok(planeSetback(10, 2, 10 - radial));

    const feature = await core.solid.chamfer(edges, parameters, scope);
    const generated = await Promise.all((await scene.features.faces(feature.id)).map(face => body.faces.properties(face)));
    const bevel = generated.find(face => face.surface === "plane" && Math.abs(face.centroid[1] - 6) < 1e-6)!;
    near(bevel.centroid[0], 10 - axial / 2);
    near(bevel.centroid[2], 10 - radial / 2);
    near(bevel.areaMm2, 8 * Math.hypot(axial, radial));
    const stop = generated.find(face => face.surface === "plane" && Math.abs(face.centroid[1] - 2) < 1e-6);
    let removed = 8 * axial * radial / 2;
    if (selectArc) {
      assert.equal(stop, undefined, "Compatible bevels have no cap between the straight edge and arc");
      assert.equal(generated.filter(face => face.surface === "cone").length, 1);
      const retainedRadius = 2 - radial;
      removed += Math.PI / 4 * axial * (4 - (4 + 2 * retainedRadius + retainedRadius ** 2) / 3);
    } else {
      assert.ok(stop, "The stop face lies at the original tangent point");
      near(stop.areaMm2, axial * radial / 2);
    }
    near(await volume(body), original - removed, 1e-6);
    near(meshVolume(await scene.getProxyFor(ref)), meshVolume(draft), 1e-6);
    const files = unzipSync(Buffer.from((await scene.save()).file.base64, "base64"));
    delete files["scene.json"];
    const {scene: reopened} = await core.scene.open(Buffer.from(zipSync(files)).toString("base64"));
    try {
      const replay = await reopened.timeline.replay({branch: (await reopened.timeline.status()).branch, after: null});
      assert.ok(replay.success);
      near(await volume(await reopened.bodies.get(body.id)), original - removed, 1e-6);
    } finally { await reopened.close(); }
  });
}

test("constant throat stops a 1.5 mm bevel on the straight edge between two fillet arcs", async t => {
  const {core, scene} = await startCore(t, "Constant throat between two fillets");
  const {body, ref, before, arcs, between} = await filletedEnd(core, scene, ...throatStopBox);
  assert.equal(arcs.length, 2);
  const original = await volume(body);
  const edgeScope = "selectedEdges" as const;
  for (const throat of [1, 1.5, 2]) {
    const preview = await core.solid.chamfer([{edge: between.edge}], {type: "constantThroat", throat}, {edgeScope, preview: true});
    const proxy = await scene.getProxyFor(ref, {preview: true, revision: preview.revision});
    assert.ok(arcs.every(arc => retainsEdge(before, proxy, arc)));
  }
  near(await volume(body), original);

  const throat = 1.5;
  const span = 6;
  const feature = await core.solid.chamfer([{edge: between.edge}], {type: "constantThroat", throat}, {edgeScope});
  assert.deepEqual(feature.affectedSolids, [ref]);
  // The equal right-angle setbacks are throat * sqrt(2), giving cross-section area throat².
  const expected = original - throat ** 2 * span;
  near(await volume(body), expected, 1e-6);
  const faces = await Promise.all((await scene.features.faces(feature.id)).map(face => body.faces.properties(face)));
  assert.ok(faces.some(face => face.surface === "plane" && Math.abs(face.areaMm2 - 2 * throat * span) < 1e-6));
  const files = unzipSync(Buffer.from((await scene.save()).file.base64, "base64"));
  delete files["scene.json"];
  const {scene: reopened} = await core.scene.open(Buffer.from(zipSync(files)).toString("base64"));
  try {
    const restored = await reopened.bodies.get(body.id);
    near(await volume(restored), expected, 1e-6);
    assert.ok((await reopened.timeline.replay({branch: (await reopened.timeline.status()).branch, after: null})).success);
    near(await volume(restored), expected, 1e-6);
    const replayed = await reopened.getProxyFor({...ref, sceneId: reopened.id});
    assert.ok(arcs.every(arc => retainsEdge(before, replayed, arc)));
  } finally { await reopened.close(); }
});

test("a 2 mm constant throat stops two selected straight edges at their unselected fillet arc", async t => {
  const {core, scene} = await startCore(t, "Constant throat stops around an unselected fillet");
  const {body, ref, before, arcs, between, straight} = await filletedEnd(core, scene, ...throatStopBox);
  const edges = [between, straight].map(({edge}) => ({edge}));
  const options = {type: "constantThroat", throat: 2} as const;
  const edgeScope = "selectedEdges" as const;
  const original = await volume(body);
  const preview = await core.solid.chamfer(edges, options, {edgeScope, preview: true});
  const proxy = await scene.getProxyFor(ref, {preview: true, revision: preview.revision});
  assert.equal(arcs.length, 2);
  assert.ok(arcs.every(arc => retainsEdge(before, proxy, arc)));
  near(await volume(body), original);

  const feature = await core.solid.chamfer(edges, options, {edgeScope});
  assert.deepEqual(feature.affectedSolids, [ref]);
  // Both cuts are triangular prisms. Their overlap behind the preserved arc
  // has square sections that shrink from (setback - radius) to zero.
  const [from, to, height] = throatStopBox;
  const setback = options.throat * Math.SQRT2;
  const length = height - 2 + to[1] - from[1] - 1;
  const expected = original - (options.throat ** 2 * length - (setback - 1) ** 3 / 3);
  near(await volume(body), expected, 1e-6);
  const files = unzipSync(Buffer.from((await scene.save()).file.base64, "base64"));
  delete files["scene.json"];
  const {scene: reopened} = await core.scene.open(Buffer.from(zipSync(files)).toString("base64"));
  try {
    assert.ok((await reopened.timeline.replay({branch: (await reopened.timeline.status()).branch, after: null})).success);
    near(await volume(await reopened.bodies.get(body.id)), expected, 1e-6);
    const replayed = await reopened.getProxyFor({...ref, sceneId: reopened.id});
    assert.ok(arcs.every(arc => retainsEdge(before, replayed, arc)));
  } finally { await reopened.close(); }
});

test("constant throat can pass the fillet apex on just the selected arc", async t => {
  const {core, scene} = await startCore(t, "Constant throat beyond the fillet radius");
  const {body, ref, arc} = await filletedEnd(core, scene);
  const original = await volume(body);
  const parameters = {type: "constantThroat", throat: 2} as const;
  const edgeScope = "selectedEdges" as const;
  const preview = await core.solid.chamfer([{edge: arc.edge}], parameters, {edgeScope, preview: true});
  const proxy = await scene.getProxyFor(ref, {preview: true, revision: preview.revision});
  const setback = 2 * Math.SQRT2;
  assert.ok(proxy.vertices.some(({position: [x, y, z]}) =>
    Math.hypot(x - (11 - setback), y - 1, z - 9) < 1e-6));
  // The straight edges on both sides of the arc keep their original endpoints.
  for (const [a, b] of [[[10, 1, 10], [10, 10, 10]], [[10, 0, 1], [10, 0, 9]]]) {
    const matches = (point: number[], start: number) =>
      point.every((coordinate, axis) => Math.abs(proxy.edgePoints[start + axis]! - coordinate) < 1e-6);
    assert.ok(proxy.edges.some(({firstPoint, pointCount}) => {
      const start = firstPoint * 3, end = (firstPoint + pointCount - 1) * 3;
      return (matches(a!, start) && matches(b!, end)) || (matches(b!, start) && matches(a!, end));
    }));
  }
  near(await volume(body), original);

  const feature = await core.solid.chamfer([{edge: arc.edge}], parameters, {edgeScope});
  assert.deepEqual(feature.affectedSolids, [ref]);
  // The removed material is a quarter-cylinder of length setback minus a
  // quarter-cone of height and base radius 1 mm.
  const expected = original - Math.PI / 4 * (setback - 1 / 3);
  near(await volume(body), expected, 1e-5);
  const faces = await Promise.all((await scene.features.faces(feature.id)).map(face => body.faces.properties(face)));
  assert.equal(faces.filter(face => face.surface === "cone").length, 1);
  const files = unzipSync(Buffer.from((await scene.save()).file.base64, "base64"));
  delete files["scene.json"];
  const {scene: reopened} = await core.scene.open(Buffer.from(zipSync(files)).toString("base64"));
  try {
    const restored = await reopened.bodies.get(body.id);
    near(await volume(restored), expected, 1e-5);
    const replay = await reopened.timeline.replay({branch: (await reopened.timeline.status()).branch, after: null});
    assert.ok(replay.success);
    near(await volume(restored), expected, 1e-5);
  } finally { await reopened.close(); }
});

test("equal-distance chamfer meets the end face at exact fillet apices", async t => {
  const {core, scene} = await startCore(t, "Chamfer at the fillet radius");
  const {body, ref, arc, straight} = await filletedEnd(core, scene);
  const original = await volume(body);
  const throat = 0.5 / Math.SQRT2;
  const scope = {preview: true, edgeScope: "selectedEdges"} as const;
  const volumes = [];
  for (const parameters of [{type: "constantThroat", throat}, {type: "equalDistance", distance: 0.5}] as const) {
    const selected = await core.solid.chamfer([{edge: straight.edge}], parameters, scope);
    volumes.push(meshVolume(await scene.getProxyFor(ref, {preview: true, revision: selected.revision})));
  }
  near(volumes[0]!, volumes[1]!, 1e-5);
  const options = {type: "equalDistance", distance: 1} as const;
  const preview = await core.solid.chamfer([{edge: arc.edge}], options, {preview: true});
  const previewBody = await scene.getProxyFor(ref, {preview: true, revision: preview.revision});
  for (const height of [1, 9]) {
    assert.ok(previewBody.vertices.some(({position: [x, y, z]}) =>
      Math.hypot(x - 10, y - 1, z - height) < 1e-6), `Expected a cone apex at [10, 1, ${height}]`);
  }
  near(await volume(body), original);

  const feature = await core.solid.chamfer([{edge: arc.edge}], options);
  assert.deepEqual(feature.affectedSolids, [ref]);
  // Integrate the removed section over the final 1 mm of the box. At depth u
  // into the bevel from its start, the retained section is (10-u) by (10-2u)
  // with two rounded corners of radius 1-u.
  const expected = original - (13 + Math.PI / 3);
  near(await volume(body), expected, 1e-5);
  const faces = await Promise.all((await scene.features.faces(feature.id)).map(face => body.faces.properties(face)));
  assert.equal(faces.filter(face => face.surface === "cone").length, 2);

  const files = unzipSync(Buffer.from((await scene.save()).file.base64, "base64"));
  delete files["scene.json"];
  const {scene: reopened} = await core.scene.open(Buffer.from(zipSync(files)).toString("base64"));
  try {
    const restored = await reopened.bodies.get(body.id);
    near(await volume(restored), expected, 1e-5);
    const replay = await reopened.timeline.replay({branch: (await reopened.timeline.status()).branch, after: null});
    assert.ok(replay.success);
    near(await volume(restored), expected, 1e-5);
  } finally { await reopened.close(); }
});

test("failed archived chamfer preserves the base and replays later geometry", async t => {
  const {core, scene} = await startCore(t, "Chamfer replay diagnostics");
  const {body, edge} = await corner(core, scene);
  const chamfer = await core.solid.chamfer([{edge}], {type: "equalDistance", distance: 1});
  const independent = await rectangle(scene, [20, 0], [22, 3]);
  const later = await core.solid.extrude(independent.profile, {length1: 2, mode: "newBody"});
  const files = unzipSync(Buffer.from((await scene.save()).file.base64, "base64"));
  const doc = JSON.parse(strFromU8(files["document.json"]!));
  doc.features[chamfer.id].operation.parameters.distance = -1;
  files["document.json"] = strToU8(JSON.stringify(doc));
  delete files["scene.json"];
  const {scene: restored} = await core.scene.open(Buffer.from(zipSync(files)).toString("base64"));
  const report = await restored.timeline.replay({branch: (await restored.timeline.status()).branch, after: null});
  assert.equal(report.success, false);
  assert.ok(report.diagnostics.some(d => d.feature === chamfer.id && d.kind === "failed"));
  assert.ok(report.evaluated.includes(later.id));
  near(await volume(await restored.bodies.get(body.id)), 1000);
  near(await volume(await restored.bodies.get(later.newSolids[0]!.id)), 12);
  await restored.close();
});

test("public chamfer commands replay through a fresh CLI", {skip: process.env.PAMATCAD_TEST_RUNTIME === "wasm"}, async t => {
  const commands: {method: Method; params: Parameters<Method>}[] = [];
  const {url} = await startCore(t, "Chamfer command replay");
  const transport = await WebSocketTransport.connect(url);
  t.after(() => transport.close());
  const core = new Core({
    request(method, params) {
      commands.push(JSON.parse(JSON.stringify({method, params})));
      return transport.request(method, params);
    },
    close() { transport.close(); },
  });
  const scene = await core.scene.create("Chamfer public commands");
  const {edge, body} = await corner(core, scene);
  const feature = await core.solid.chamfer([{edge}], {type: "twoDistances", distance1: 1, distance2: 3}, {edgeScope: "selectedEdges"});
  const faces = await scene.features.faces(feature.id);
  const expected = await volume(body);
  const fresh = await startCore(t, "Chamfer command replay");
  const replay = await WebSocketTransport.connect(fresh.url);
  t.after(() => replay.close());
  for (const {method, params} of commands) await replay.request(method, params);
  assert.deepEqual(await replay.request("scene.features.faces", {sceneId: scene.id, id: feature.id}), faces);
  const properties = await replay.request("body.properties", {body: {sceneId: scene.id, id: body.id}});
  near(properties.volume.value, expected);
});
