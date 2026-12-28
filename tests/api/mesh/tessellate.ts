import assert from "node:assert/strict";
import { test } from "node:test";
import { unzipSync, zipSync } from "fflate";
import type { BodyProxy, BodyRef } from "@pamatcad/sdk";
import { startCore } from "../../support/core.js";
import { block, circle } from "../../support/extrude.js";

const low = { surfaceDeviationMm: 0.5, angularDeviationDegrees: 25 };
const high = { surfaceDeviationMm: 0.02, angularDeviationDegrees: 5 };

function assertClosed(proxy: BodyProxy) {
  const edges = new Map<string, number>();
  for (let i = 0; i < proxy.triangles.length; i += 3) {
    for (let j = 0; j < 3; j++) {
      const a = proxy.triangles[i + j]!;
      const b = proxy.triangles[i + (j + 1) % 3]!;
      const key = [Math.min(a, b), Math.max(a, b)].join("-");
      edges.set(key, (edges.get(key) ?? 0) + 1);
    }
  }
  assert.ok(edges.size > 0);
  assert.ok([...edges.values()].every(count => count === 2), "Each welded edge belongs to two triangles");
}

test("Tessellate matches Mesh Export precision and preserves selected bodies through preview and history", async t => {
  const {core, scene} = await startCore(t, "Tessellate preview");
  const box = await block(core, scene, 2, 10);
  const {profile} = await circle(scene, 10, [35, 0]);
  const cylinder = (await core.solid.extrude(profile, {length1: 11, mode: "newBody"})).newSolids[0]!;
  const bodies = [box.ref, cylinder];
  const before = await scene.timeline.list();
  const preview = async (mesh: typeof low) => {
    const file = await scene.export({format: "stl", mesh});
    const result = await core.mesh.tessellate({bodies, mesh}, {preview: true});
    assert.ok("revision" in result && result.operation.type === "meshTessellate");
    assert.equal(result.operation.inputs.keepOriginalBody, true);
    assert.deepEqual(result.removedSolids, []);
    assert.equal(result.newMeshes?.length, 2);
    const proxies = await Promise.all(result.newMeshes!.map(body =>
      scene.getProxyFor(body, {preview: true, revision: result.revision})));
    for (const proxy of proxies) assertClosed(proxy);
    assert.equal(proxies.reduce((n, p) => n + p.triangles.length / 3, 0), Buffer.from(file.bytes).readUInt32LE(80));
    assert.equal(proxies[0]!.triangles.length / 3, 12);
    assert.equal(Math.min(...proxies[0]!.positions.filter((_, i) => i % 3 === 2)), 2);
    const minX = Math.min(...proxies[1]!.positions.filter((_, i) => i % 3 === 0));
    assert.ok(Math.abs(minX - 25) <= mesh.surfaceDeviationMm);
    assert.deepEqual(await scene.timeline.list(), before);
    return proxies[1]!;
  };
  const coarse = await preview(low);
  const fine = await preview(high);
  assert.ok(fine.triangles.length > coarse.triangles.length);
  assert.deepEqual((await preview(low)).triangles, coarse.triangles);
  await scene.discardPreview();
  assert.equal((await scene.bodies.revisions()).length, 2);

  for (const invalid of [{bodies: []}, {bodies: [box.ref, box.ref]}, {bodies: [box.ref, {...cylinder, sceneId: "foreign"}]},
    {bodies: [box.ref, {...cylinder, id: "missing"}]}, {bodies, mesh: {...low, surfaceDeviationMm: 0}},
    {bodies, mesh: {...high, angularDeviationDegrees: 181}}]) {
    await assert.rejects(core.mesh.tessellate({...invalid, keepOriginalBody: false}));
  }
  assert.deepEqual(await scene.timeline.list(), before);
  const created = await core.mesh.tessellate({bodies, mesh: high});
  assert.ok("id" in created);
  assert.equal((await scene.timeline.list()).length, before.length + 1);
  assert.equal((await scene.bodies.revisions()).length, 4);
  assert.deepEqual((await scene.getProxyFor(created.newMeshes![1]!)).triangles, fine.triangles);
  assert.deepEqual(new Set((await scene.timeline.status()).tessellatedSources), new Set(bodies.map(b => b.id)));
  await assert.rejects(core.mesh.tessellate({bodies: [created.newMeshes![0]!]}));
  await scene.history.undo();
  assert.deepEqual(await scene.timeline.list(), before);
  assert.equal((await scene.bodies.revisions()).length, 2);
  assert.deepEqual((await scene.timeline.status()).tessellatedSources ?? [], []);
  await scene.history.redo();
  assert.equal((await scene.timeline.status()).tessellatedSources?.length, 2);
  const replaced = await core.mesh.tessellate({bodies: [cylinder, box.ref], mesh: low, keepOriginalBody: false}, {editFeature: created.id});
  assert.deepEqual(replaced.newMeshes, [...created.newMeshes!].reverse());
  assert.deepEqual(replaced.removedSolids, [cylinder, box.ref]);
  assert.equal((await scene.bodies.revisions()).length, 2);
  await scene.timeline.seek(before.length);
  assert.deepEqual((await scene.bodies.revisions()).map(b => b.body.id).sort(), bodies.map(b => b.id).sort());
  await scene.timeline.seek(before.length + 1);
  assert.deepEqual((await scene.getProxyFor(created.newMeshes![1]!)).triangles, coarse.triangles);
});

test("Tessellate replays from a consumed solid and feeds Move, Simplify and Export after reopening", async t => {
  const {core, scene} = await startCore(t, "Derived mesh");
  const {profile} = await circle(scene, 10);
  const source = await core.solid.extrude(profile, {length1: 12});
  const result = await core.mesh.tessellate({bodies: source.newSolids, mesh: high, keepOriginalBody: false});
  const body: BodyRef = result.newMeshes![0]!;
  await core.mesh.move({sceneId: scene.id, bodies: [body], translation: [0,0,3], rotation: [0,0,0]});
  await core.mesh.simplify({body, targetPolygons: 120, mode: "adaptive", preserveBoundaries: true,
    preserveSharpEdges: false, featureAngle: 45});
  const top = (proxy: BodyProxy) => Math.max(...proxy.positions.filter((_,i) => i % 3 === 2));
  assert.equal(top(await scene.getProxyFor(body)), 15);
  await core.solid.extrude(profile, {length1: 20}, {editFeature: source.id});
  const updated = await scene.getProxyFor(body);
  assert.equal(top(updated), 23);
  const status = await scene.timeline.status();
  assert.ok((await scene.timeline.replay({branch: status.branch, after: null})).success);
  assert.deepEqual((await scene.getProxyFor(body)).triangles, updated.triangles);
  const archive = unzipSync(Buffer.from((await scene.save()).file.base64, "base64"));
  assert.equal(Object.keys(archive).some(path => path.startsWith("imports/")), false);
  const cached = Object.keys(archive).filter(path => path.startsWith("meshes/"));
  assert.equal(cached.length, 2, "Tessellate and Simplify each store one mesh across checkpoints");
  for (const state of ["cached", "corrupt mesh", "missing mesh", "full replay"]) {
    if (state === "corrupt mesh") archive[cached[0]!] = new Uint8Array([0]);
    if (state === "missing mesh") delete archive[cached[0]!];
    if (state === "full replay") delete archive["scene.json"];
    const {scene: opened, rebuilt} = await core.scene.open(Buffer.from(zipSync(archive)).toString("base64"));
    try {
      assert.equal(rebuilt, state !== "cached", state);
      const mesh = await opened.getProxyFor({...body, sceneId: opened.id});
      assert.deepEqual(mesh.positions, updated.positions);
      assert.deepEqual(mesh.triangles, updated.triangles);
      const file = await opened.export({format: "stl"});
      assert.equal(Buffer.from(file.bytes).readUInt32LE(80), mesh.triangles.length / 3);
      assert.deepEqual((await opened.timeline.list()).slice(-3).map(e => e.type), ["meshTessellate", "meshMove", "meshSimplify"]);
    } finally { await opened.close(); }
  }
});

test("Mesh precision drives tessellation and export after rename, replay and reopen", async t => {
  const {core, scene} = await startCore(t, "Live mesh precision");
  const {profile} = await circle(scene, 10);
  const solid = await core.solid.extrude(profile, {length1: 12});
  const precision = await scene.parameters.add({name: "resolution", unit: "scalar", formula: 1});
  const mesh = {surfaceDeviationMm: "0.5 mm / resolution", angularDeviationDegrees: "23 deg / resolution"};
  const result = await core.mesh.tessellate({bodies: solid.newSolids, mesh});
  const body = result.newMeshes![0]!;
  const coarse = await scene.getProxyFor(body);
  const {scene: opened} = await core.scene.open((await scene.save()).file.base64);
  const ref = {...body, sceneId: opened.id};
  await opened.parameters.update(precision.id, {name: "detail", formula: 5});
  const fine = await opened.getProxyFor(ref);
  assertClosed(fine);
  assert.ok(fine.triangles.length > coarse.triangles.length);
  assert.ok("id" in result);
  const operation = (await opened.features.get(result.id)).operation;
  assert.ok(operation.type === "meshTessellate");
  const quality = operation.inputs.mesh!;
  assert.ok(typeof quality.angularDeviationDegrees === "object");
  assert.equal(quality.angularDeviationDegrees.expression, "23 deg / detail");
  assert.equal(quality.angularDeviationDegrees.computed.value, 4.6);
  const file = await opened.export({format: "stl", mesh: quality, scope: {type: "visible", hidden: [body.id]}});
  assert.equal(Buffer.from(file.bytes).readUInt32LE(80), fine.triangles.length / 3);
  assert.ok((await opened.timeline.replay({branch:"main", after:null})).success);
  // Imported BREP and a freshly rebuilt cylinder can use different vertex numbering.
  const rebuilt = await opened.getProxyFor(ref);
  assertClosed(rebuilt);
  assert.equal(rebuilt.triangles.length, fine.triangles.length);
  assert.ok((await opened.timeline.replay({branch:"main", after:null})).success);
  assert.deepEqual((await opened.getProxyFor(ref)).triangles, rebuilt.triangles);
  await opened.parameters.update(precision.id, {formula: 1});
  assert.deepEqual((await opened.getProxyFor(ref)).triangles, coarse.triangles);
  await assert.rejects(opened.export({format:"stl", mesh: {...high, surfaceDeviationMm:"1 deg"}}), /dimension/);
});
