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
  const feature = await core.solid.chamfer([{edge}], {type: "twoDistances", distance1: 1, distance2: 3});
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
