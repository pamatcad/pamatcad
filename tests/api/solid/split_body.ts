import assert from "node:assert/strict";
import { test } from "node:test";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import type { BodyRef, FaceRef, Scene, SplitBodyTool } from "@pamatcad/sdk";
import { startCore } from "../../support/core.js";
import { block, near, rectangle, volume } from "../../support/extrude.js";

async function plane(scene: Scene, from: "xy" | "xz" | "yz", offset: number): Promise<SplitBodyTool> {
  const feature = await scene.construction.create({
    type: "offsetPlane", support: scene.construction.builtin.planes[from], offset,
  });
  assert.ok("id" in feature);
  return {type: "plane", plane: {sceneId: scene.id, id: feature.id}};
}

async function totalVolume(scene: Scene, refs: BodyRef[]) {
  const volumes = await Promise.all(refs.map(async ref => volume(await scene.bodies.get(ref.id))));
  return volumes.reduce((sum, value) => sum + value, 0);
}

test("Split Body retains four pieces and their face references through edit and replay", async t => {
  const {core, scene} = await startCore(t, "Split by two construction planes");
  const {ref: target, body, feature: base, profile} = await block(core, scene, 0, 10);
  const top = base.faces.endCap1({profile});
  const x = await plane(scene, "yz", 5);
  const y = await plane(scene, "xz", -5);
  const otherY = await plane(scene, "xz", -7);
  const input = {target, tools: [x, y]};
  const before = await scene.timeline.list();
  const preview = await core.solid.splitBody(input, {preview: true});
  assert.deepEqual(preview.affectedSolids, [target]);
  assert.equal(preview.newSolids.length, 3);
  for (const result of preview.newSolidProperties) near(result.volume.value, 250);
  for (const ref of [target, ...preview.newSolids])
    assert.equal((await scene.getProxyFor(ref, {preview: true, revision: preview.revision})).faces.length, 6);
  assert.deepEqual(await scene.timeline.list(), before);
  near(await volume(body), 1000);

  const split = await core.solid.splitBody(input);
  assert.equal(split.operation.type, "splitBody");
  assert.deepEqual(split.affectedSolids, [target]);
  assert.deepEqual(split.removedSolids, []);
  assert.equal((await top.all()).length, 4);
  const cuts = await scene.features.faces(split.id);
  assert.equal(cuts.length, 8);
  const refs = [target, ...split.newSolids];
  for (const ref of refs) near(await volume(await scene.bodies.get(ref.id)), 250);
  const edited = await core.solid.splitBody({target, tools: [x, otherY]}, {editFeature: split.id});
  assert.equal(edited.id, split.id);
  assert.deepEqual(edited.newSolids, split.newSolids);
  near(await volume(body), 350);
  near(await totalVolume(scene, refs), 1000);
  assert.equal((await top.all()).length, 4);
  const editedCuts = await scene.features.faces(split.id);

  const files = unzipSync(Buffer.from((await scene.save()).file.base64, "base64"));
  delete files["scene.json"];
  const {scene: reopened} = await core.scene.open(Buffer.from(zipSync(files)).toString("base64"));
  try {
    const report = await reopened.timeline.replay({branch: (await reopened.timeline.status()).branch, after: null});
    assert.ok(report.success, JSON.stringify(report.diagnostics));
    near(await totalVolume(reopened, refs), 1000);
    assert.deepEqual(await reopened.features.faces(split.id), editedCuts.map(face => ({...face, sceneId: reopened.id})));
  } finally { await reopened.close(); }
});

test("a small planar face extends across the target and combines with a construction plane", async t => {
  const {core, scene} = await startCore(t, "Split by an offset bounded face");
  const {ref: target} = await block(core, scene, 0, 10);
  const {profile} = await rectangle(scene, [11, 0], [13, 2]);
  const cutter = await core.solid.extrude(profile, {length1: 5});
  const cutterBody = await scene.bodies.get(cutter.newSolids[0]!.id);
  const face = await cutter.faces.endCap1({profile}).only();
  const x = await plane(scene, "yz", 5);
  const split = await core.solid.splitBody({target, tools: [{type: "face", face}, x]});
  assert.equal(split.newSolids.length, 3);
  for (const ref of [target, ...split.newSolids]) near(await volume(await scene.bodies.get(ref.id)), 250);
  near(await volume(cutterBody), 20);
});

test("a wave ending halfway into a cube extends through the rest of the target", async t => {
  const {core, scene} = await startCore(t, "Extend a half-height wave");
  const {ref: target} = await block(core, scene, 0, 10);
  const sketch = await scene.sketches.create(scene.construction.builtin.planes.xy);
  await sketch.primitives.add("spline", {fit: true, points: [[-1, 5], [2, 7], [5, 5], [8, 3], [11, 5]]});
  await sketch.primitives.add("line", {from: [11, 5], to: [11, -1]});
  await sketch.primitives.add("line", {from: [11, -1], to: [-1, -1]});
  await sketch.primitives.add("line", {from: [-1, -1], to: [-1, 5]});
  await sketch.complete();
  const cutter = await core.solid.extrude(await sketch.regions.only(), {length1: 5});
  const source = cutter.newSolids[0]!;
  const sourceBody = await scene.bodies.get(source.id);
  const sourceVolume = await volume(sourceBody);
  const midplane = await plane(scene, "xy", 5);
  let face: FaceRef | undefined;
  for (const candidate of await sourceBody.faces.all()) {
    if ((await sourceBody.faces.properties(candidate)).surface !== "plane") {
      face = candidate;
      break;
    }
  }
  assert.ok(face && "faceKey" in face);
  const original = await scene.getProxyFor(source);
  near(Math.max(...original.vertices.map(vertex => vertex.position[2])), 5);

  const input = {target, tools: [{type: "face" as const, face}]};
  const preview = await core.solid.splitBody(input, {preview: true});
  assert.equal(preview.newSolids.length, 1);
  near(preview.newSolidProperties[0]!.volume.value, 500, 1e-4);
  const split = await core.solid.splitBody(input);
  assert.equal(split.newSolids.length, 1);
  near(await totalVolume(scene, [target, ...split.newSolids]), 1000, 1e-4);
  near(await volume(sourceBody), sourceVolume);
  assert.deepEqual((await scene.getProxyFor(source)).positions, original.positions);

  const cuts = await scene.features.faces(split.id);
  assert.equal(cuts.length, 2);
  for (const cut of cuts) {
    assert.ok("faceKey" in cut);
    const proxy = await scene.getProxyFor({sceneId: scene.id, id: cut.bodyId});
    const surface = proxy.faces.find(face => face.faceKeys.includes(cut.faceKey))!;
    const points = proxy.triangles.slice(surface.firstTriangle * 3, (surface.firstTriangle + surface.triangleCount) * 3);
    const waveAtTop = [...points].filter(index => Math.abs(proxy.positions[index * 3 + 2]! - 10) < 1e-5)
      .map(index => proxy.positions[index * 3 + 1]!);
    assert.ok(waveAtTop.length > 3 && Math.max(...waveAtTop) - Math.min(...waveAtTop) > 3,
      "The new upper edge follows the wave above the source face");
  }
  const files = unzipSync(Buffer.from((await scene.save()).file.base64, "base64"));
  delete files["scene.json"];
  const {scene: reopened} = await core.scene.open(Buffer.from(zipSync(files)).toString("base64"));
  try {
    const report = await reopened.timeline.replay({branch: (await reopened.timeline.status()).branch, after: null});
    assert.ok(report.success, JSON.stringify(report.diagnostics));
    assert.deepEqual(await reopened.features.faces(split.id), cuts.map(cut => ({...cut, sceneId: reopened.id})));
    near(await totalVolume(reopened, [target, ...split.newSolids]), 1000, 1e-4);
  } finally { await reopened.close(); }

  const mixed = await core.solid.splitBody({target, tools: [...input.tools, midplane]}, {editFeature: split.id});
  assert.equal(mixed.newSolids.length, 3, "The midpoint plane does not stop the wave from splitting the upper half");
  near(await totalVolume(scene, [target, ...mixed.newSolids]), 1000, 1e-4);
});

test("missed and tangent cuts preserve the target and a broken split does not stop replay", async t => {
  const {core, scene} = await startCore(t, "Split Body diagnostics");
  const {ref: target, body} = await block(core, scene, 0, 10);
  const tangent = await plane(scene, "xy", 10);
  const beyond = await plane(scene, "xy", 12);
  const before = await scene.timeline.list();
  for (const tool of [tangent, beyond]) {
    await assert.rejects(core.solid.splitBody({target, tools: [tool]}, {preview: true}), /do not divide/);
    await assert.rejects(core.solid.splitBody({target, tools: [tool]}), /do not divide/);
  }
  assert.deepEqual(await scene.timeline.list(), before);
  near(await volume(body), 1000);

  const split = await core.solid.splitBody({target, tools: [await plane(scene, "xy", 5)]});
  const {profile} = await rectangle(scene, [20, 0], [22, 3]);
  const later = await core.solid.extrude(profile, {length1: 2});
  const files = unzipSync(Buffer.from((await scene.save()).file.base64, "base64"));
  const archive = JSON.parse(strFromU8(files["document.json"]!));
  archive.features[split.id].operation.inputs.tools[0].plane.id = "missing-plane";
  files["document.json"] = strToU8(JSON.stringify(archive));
  delete files["scene.json"];
  const {scene: reopened} = await core.scene.open(Buffer.from(zipSync(files)).toString("base64"));
  try {
    const report = await reopened.timeline.replay({branch: (await reopened.timeline.status()).branch, after: null});
    assert.equal(report.success, false);
    assert.ok(report.diagnostics.some(item => item.feature === split.id && item.kind === "failed"));
    assert.ok(report.evaluated.includes(later.id));
    near(await volume(await reopened.bodies.get(target.id)), 1000);
    near(await volume(await reopened.bodies.get(later.newSolids[0]!.id)), 12);
  } finally { await reopened.close(); }
});
