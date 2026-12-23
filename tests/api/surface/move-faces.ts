import assert from "node:assert/strict";
import {test} from "node:test";
import type {SurfaceMoveFaces} from "@pamatcad/sdk";
import {startCore} from "../../support/core.js";
import {block, near, volume} from "../../support/extrude.js";

test("Move Faces detaches a lid, preserves both sides' references and replays its formulas", async (t) => {
  const {core, scene} = await startCore(t, "Move a lid"),
    sceneId = scene.id;
  const lift = await scene.parameters.add({name: "lift", unit: "mm", formula: "3"});
  const {body, ref} = await block(core, scene, 0, 10);
  const top = await body.faces.query({normal: [0, 0, 1]}).only();
  const base = await body.faces.query({normal: [0, 0, -1]}).only();
  const input: SurfaceMoveFaces = {sceneId, faces: [top], translation: [0, 0, "lift"], rotation: [0, 0, 0]};
  const before = await scene.timeline.list();
  for (const faces of [[], [top, top]]) await assert.rejects(core.surface.moveFaces({...input, faces}));
  await assert.rejects(core.surface.moveFaces({...input, translation: [0, 0, "missingLength + 1"]}));
  await assert.rejects(
    core.surface.moveFaces({...input, pivot: {type: "construction", point: {sceneId, id: "missing-point"}}})
  );
  const preview = await core.surface.moveFaces(input, {preview: true});
  assert.ok("revision" in preview);
  assert.deepEqual(preview.removedSolids, [ref]);
  assert.equal(preview.newSurfaces!.length, 2);
  const proxy = await scene.getProxyFor(preview.newSurfaces![1]!, {preview: true, revision: preview.revision});
  assert.ok("faceKey" in top && proxy.faces[0]!.faceKeys.includes(top.faceKey));
  for (const v of proxy.vertices) near(v.position[2], 13);
  await scene.discardPreview();
  assert.deepEqual(await scene.timeline.list(), before);
  near(await volume(body), 1000);
  const move = await core.surface.moveFaces(input);
  assert.ok("id" in move && move.operation.type === "surfaceMoveFaces");
  const [rest, lid] = move.newSurfaces!;
  assert.deepEqual((await scene.getProxyFor(lid!)).positions, proxy.positions);
  assert.equal((await scene.timeline.list()).length, before.length + 1);
  const open = await core.surface.properties(rest!);
  near(open.areaMm2, 500);
  assert.equal(open.freeEdges, 4);
  near((await core.surface.properties(lid!)).areaMm2, 100);
  await scene.history.undo();
  near(await volume(body), 1000);
  await scene.history.redo();
  const edit = await core.surface.moveFaces({...input, translation: [0, 0, "2 * lift"]}, {editFeature: move.id});
  assert.deepEqual(edit.newSurfaces, move.newSurfaces);
  await scene.parameters.update(lift.id, {name: "height", formula: "4"});
  for (const v of (await scene.getProxyFor(lid!)).vertices) near(v.position[2], 18);
  // Both original face references must resolve after the solid was split.
  const both = await core.surface.moveFaces({...input, faces: [top, base], translation: [5, 0, 0]});
  assert.deepEqual(both.affectedSurfaces, [rest, lid]);
  assert.equal(both.newSurfaces!.length, 1);
  const {scene: copy} = await core.scene.open((await scene.save()).file.base64);
  try {
    const report = await copy.timeline.replay({branch: "main", after: null});
    assert.ok(report.success, JSON.stringify(report));
    const points = (await copy.getProxyFor({sceneId: copy.id, id: lid!.id})).vertices;
    near(Math.min(...points.map((v) => v.position[0])), 5);
    for (const v of points) near(v.position[2], 18);
  } finally {
    await copy.close();
  }
});

test("Move Faces copies joined imported faces about a vertex and separates opposite faces", async (t) => {
  const {core, scene} = await startCore(t, "Move joined faces"),
    sceneId = scene.id;
  const src = await core.scene.create("Source");
  await block(core, src, 0, 10);
  const file = await src.export({format: "brep", encoding: "binary"});
  await src.close();
  const imported = await core.solid.import({
    sceneId,
    format: "brep",
    filename: "cube.brep",
    base64: Buffer.from(file.bytes).toString("base64"),
  });
  const ref = imported.newSolids[0]!,
    body = await scene.bodies.get(ref.id);
  const top = await body.faces.query({normal: [0, 0, 1]}).only();
  const right = await body.faces.query({normal: [1, 0, 0]}).only();
  const bottom = await body.faces.query({normal: [0, 0, -1]}).only();
  const proxy = await scene.getProxyFor(ref);
  const pivot = proxy.vertices.find((v) => v.position[0] === 10 && v.position[1] === 0 && v.position[2] === 0)!;
  const input: SurfaceMoveFaces = {
    sceneId,
    faces: [top, right],
    pivot: {type: "vertex", vertex: pivot.vertex},
    translation: ["2 mm", 0, 0],
    rotation: [0, 0, "90 deg"],
  };
  const copy = await core.surface.moveFaces({...input, copy: true});
  assert.equal(copy.newSurfaces!.length, 1);
  assert.deepEqual(copy.removedSolids, []);
  assert.deepEqual(copy.affectedSolids, []);
  near(await volume(body), 1000);
  const joined = copy.newSurfaces![0]!;
  const properties = await core.surface.properties(joined);
  near(properties.areaMm2, 200);
  assert.equal(properties.freeEdges, 6);
  const vertices = (await scene.getProxyFor(joined)).vertices;
  near(Math.min(...vertices.map((v) => v.position[0])), 2);
  near(Math.max(...vertices.map((v) => v.position[0])), 12);
  near(Math.min(...vertices.map((v) => v.position[1])), -10);
  const opposed = await core.surface.moveFaces({...input, faces: [top, bottom]}, {preview: true});
  assert.equal(opposed.newSurfaces!.length, 3);
  await scene.discardPreview();
  const all = await body.faces.all();
  const whole = await core.surface.moveFaces({...input, faces: all}, {preview: true});
  assert.deepEqual(whole.affectedSolids, [ref]);
  assert.equal(whole.newSolids.length, 0);
  await scene.discardPreview();
  const moved = await core.surface.moveFaces(input);
  assert.deepEqual(moved.removedSolids, [ref]);
  assert.equal(moved.newSurfaces!.length, 2);
  const [rest, pair] = moved.newSurfaces!;
  near((await core.surface.properties(rest!)).areaMm2, 400);
  assert.equal((await core.surface.properties(pair!)).freeEdges, 6);
  const report = await scene.timeline.replay({branch: "main", after: null});
  assert.ok(report.success, JSON.stringify(report));
});
