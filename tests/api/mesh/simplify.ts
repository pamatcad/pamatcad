import assert from "node:assert/strict";
import { test } from "node:test";
import { unzipSync, zipSync } from "fflate";
import type { Feature, MeshSimplify } from "@pamatcad/sdk";
import { startCore } from "../../support/core.js";

function grid(size: number, extra: string[] = []) {
  const lines = ["o Grid"];
  for (let y = 0; y <= size; ++y) for (let x = 0; x <= size; ++x) {
    lines.push(`v ${x} ${y} 0`);
    if (x && y) {
      const i = y * (size + 1) + x + 1;
      lines.push(`f ${i-size-2} ${i-size-1} ${i}`, `f ${i-size-2} ${i} ${i-1}`);
    }
  }
  return { filename: "grid.obj", format: "obj" as const, base64: Buffer.from([...lines, ...extra].join("\n")).toString("base64") };
}

test("Simplify Mesh preserves identity, placement and the import through preview, edit and replay", async t => {
  const { core, scene } = await startCore(t, "Simplify");
  const imported = await core.mesh.import({ sceneId: scene.id, ...grid(24, ["o Second", "f 1 2 26"]) });
  const body = imported.newMeshes![0]!, other = imported.newMeshes![1]!;
  await core.mesh.move({ sceneId: scene.id, bodies: [body], translation: [0,0,9], rotation: [0,0,0] });
  const input: MeshSimplify = { body, targetPolygons: 576, mode: "adaptive",
    preserveBoundaries: true, preserveSharpEdges: true, featureAngle: 45 };
  const original = await scene.getProxyFor(body);
  const preview = await core.mesh.simplify(input, { preview: true });
  assert.ok("revision" in preview && preview.operation.type === "meshSimplify");
  assert.deepEqual(preview.affectedMeshes, [body]);
  const stats = { openEdges: 96, nonManifoldEdges: 0, components: 1 };
  assert.deepEqual(preview.operation.diagnostics, [stats, stats]);
  const ghost = await scene.getProxyFor(body, { preview: true, revision: preview.revision });
  assert.ok(Math.abs(ghost.triangles.length / 3 - 576) <= 2);
  assert.ok(ghost.positions.every((p,i) => i % 3 !== 2 || p === 9));
  await scene.discardPreview();
  assert.deepEqual((await scene.getProxyFor(body)).triangles, original.triangles);
  assert.equal((await scene.timeline.list()).length, 2);
  const feature = await core.mesh.simplify(input);
  assert.ok("id" in feature);
  assert.deepEqual((await scene.getProxyFor(body)).triangles, ghost.triangles);
  assert.equal((await scene.getProxyFor(other)).triangles.length, 3);
  await scene.history.undo();
  assert.deepEqual((await scene.getProxyFor(body)).triangles, original.triangles);
  await scene.history.redo();
  assert.deepEqual((await scene.getProxyFor(body)).triangles, ghost.triangles);
  const edited = { ...input, targetPolygons: 421, mode: "uniform" as const, toleranceMm: 1,
    optimizePositions: true, removeFragments: true };
  const limited = await core.mesh.simplify({ ...edited, toleranceMm: 0.1 }, { preview: true, editFeature: feature.id });
  assert.ok("revision" in limited);
  const constrained = await scene.getProxyFor(body, { preview: true, revision: limited.revision });
  await core.mesh.simplify(edited, { editFeature: feature.id });
  const result = await scene.getProxyFor(body);
  assert.equal(result.meshName, "Grid");
  assert.ok(Math.abs(result.triangles.length / 3 - edited.targetPolygons) <= 2);
  assert.ok(constrained.triangles.length > result.triangles.length);
  assert.deepEqual((await scene.timeline.list()).map(e => e.type), ["meshImport", "meshMove", "meshSimplify"]);
  await scene.timeline.seek(2);
  assert.deepEqual((await scene.getProxyFor(body)).triangles, original.triangles);
  await scene.timeline.seek(3);
  await core.mesh.simplify({ ...input, targetPolygons: 210 });
  const second = await scene.getProxyFor(body);
  assert.ok(second.triangles.length < result.triangles.length);
  const archive = unzipSync(Buffer.from((await scene.save()).file.base64, "base64"));
  assert.equal(Object.keys(archive).filter(k => k.startsWith("imports/")).length, 1);
  const meshes = Object.keys(archive).filter(path => path.startsWith("meshes/"));
  assert.equal(meshes.length, 2, "Each Simplify result is stored once across checkpoints");
  await scene.close();
  for (const state of ["cached", "missing mesh", "full replay"]) {
    if (state === "missing mesh") delete archive[meshes[0]!];
    if (state === "full replay") delete archive["scene.json"];
    const { scene: opened, rebuilt } = await core.scene.open(Buffer.from(zipSync(archive)).toString("base64"));
    try {
      assert.equal(rebuilt, state !== "cached", state);
      const reopenedBody = { ...body, sceneId: opened.id };
      for (const [after, expected] of [[4, second], [3, result], [2, original], [3, result], [4, second]] as const) {
        await opened.timeline.seek(after);
        const proxy = await opened.getProxyFor(reopenedBody);
        assert.deepEqual(proxy.triangles, expected.triangles);
        assert.deepEqual(proxy.positions, expected.positions);
      }
      const op: Feature["operation"] = (await opened.features.get(feature.id)).operation;
      assert.ok(op.type === "meshSimplify");
      assert.deepEqual(op.inputs, { ...edited, body: reopenedBody });
    } finally { await opened.close(); }
  }
});

test("Simplify Mesh enforces both minimums on output and accepts non-manifold input", async t => {
  const { core, scene } = await startCore(t, "Scan");
  for (const size of [12, 73]) {
    const source = grid(size, [
      "v 0 0 4", "f 1 2 -1", "v 0 0 -4", "f 2 1 -1",
      "v 0 0 10", "v 0 1 10", "v 1 0 10", "v 0 0 11",
      "f -4 -3 -2", "f -4 -2 -1", "f -4 -1 -3", "f -1 -2 -3",
      "o Tiny", `f 1 2 ${size+2}`,
    ]);
    const imported = await core.mesh.import({ sceneId: scene.id, ...source });
    const body = imported.newMeshes![0]!;
    const count = 2 * size * size + 6;
    const min = Math.max(100, Math.ceil(count / 100));
    const input: MeshSimplify = { body, targetPolygons: min, mode: "adaptive",
      preserveBoundaries: false, preserveSharpEdges: false, featureAngle: 45 };
    for (const invalid of [{ targetPolygons: min - 1 }, { targetPolygons: count + 1 },
      { body: imported.newMeshes![1]! }, { toleranceMm: 0 }, { featureAngle: 181 }]) {
      await assert.rejects(core.mesh.simplify({ ...input, ...invalid }));
    }
    const result = await core.mesh.simplify(input);
    assert.ok(result.operation.type === "meshSimplify");
    assert.equal(result.operation.diagnostics?.[0].nonManifoldEdges, 1);
    assert.equal(result.operation.diagnostics?.[1].components, 2);
    const proxy = await scene.getProxyFor(body);
    assert.equal(proxy.positions.filter((v, i) => i % 3 === 2 && v >= 10).length, 4);
    const n = proxy.triangles.length / 3;
    assert.ok(n >= min && n <= min + 4, `expected a result near the floor of ${min} triangles, got ${n}`);
  }
});

test("Simplify and region formulas keep references across parameter edits and archive replay", async t => {
  const {core, scene} = await startCore(t, "Mesh parameters");
  const limit = await scene.parameters.add({name:"deviation", unit:"mm", formula:1});
  const angle = await scene.parameters.add({name:"crease", unit:"deg", formula:45});
  const body = (await core.mesh.import({sceneId:scene.id, ...grid(24)})).newMeshes![0]!;
  const simplified = await core.mesh.simplify({body, targetPolygons:421, mode:"uniform", preserveBoundaries:true,
    preserveSharpEdges:true, featureAngle:"crease", toleranceMm:"deviation", optimizePositions:true, removeFragments:true});
  const original = await scene.getProxyFor(body);
  const regions = await core.mesh.generateRegions({body, method:"angular", angleDegrees:"crease / 2", toleranceMm:"deviation / 10"});
  const {scene: opened} = await core.scene.open((await scene.save()).file.base64);
  await opened.parameters.update(angle.id, {name:"sharp", formula:60});
  await opened.parameters.update(limit.id, {name:"limit", formula:0.1});
  const ref = {...body, sceneId:opened.id};
  const updated = await opened.getProxyFor(ref);
  assert.ok(updated.triangles.length > original.triangles.length);
  assert.ok("id" in simplified && "id" in regions);
  const a = (await opened.features.get(simplified.id)).operation;
  const b = (await opened.features.get(regions.id)).operation;
  assert.ok(a.type === "meshSimplify" && b.type === "meshGenerateRegions");
  assert.ok(typeof a.inputs.toleranceMm === "object" && typeof b.inputs.angleDegrees === "object");
  assert.equal(a.inputs.toleranceMm.expression, "limit");
  assert.equal(b.inputs.angleDegrees.expression, "sharp / 2");
  assert.equal(b.inputs.angleDegrees.computed.value, 30);
  assert.ok((await opened.timeline.replay({branch:"main", after:null})).success);
  assert.deepEqual((await opened.getProxyFor(ref)).triangles, updated.triangles);
});
