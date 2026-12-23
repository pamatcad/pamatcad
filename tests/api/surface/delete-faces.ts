import assert from "node:assert/strict";
import {test} from "node:test";
import {strFromU8, strToU8, unzipSync, zipSync} from "fflate";
import type {Scene} from "@pamatcad/sdk";
import {startCore} from "../../support/core.js";
import {block, near, volume, rectangle} from "../../support/extrude.js";

async function numbers(scene: Scene) {
  const proxies = await Promise.all((await scene.bodies.all()).map((b) => scene.getProxyFor(b)));
  return proxies.map((p) => p.surfaceNumber!).sort((a, b) => a - b);
}

test("Surface numbers survive removal, editing, reload and migration past single-digit body IDs", async (t) => {
  const {core, scene} = await startCore(t, "Surface numbers");
  const sceneId = scene.id,
    plane = scene.construction.builtin.planes.xy;
  const patch = (offset: number) => core.surface.patch({sceneId, grid: {plane, width: 5, height: 7, offset}});
  const parts = [];
  for (let i = 0; i < 5; i++) {
    const f = await patch(i);
    const ref = f.newSurfaces![0]!;
    parts.push(ref);
    assert.equal((await scene.getProxyFor(ref)).surfaceNumber, i + 1);
  }
  const face = (await scene.getProxyFor(parts[1]!)).faces[0]!.face;
  const before = await scene.timeline.list();
  await assert.rejects(core.surface.deleteFaces({sceneId, faces: []}));
  await assert.rejects(core.surface.deleteFaces({sceneId, faces: [face, face]}));
  assert.deepEqual(await scene.timeline.list(), before);
  await core.surface.deleteFaces({sceneId, faces: [face]});
  await scene.history.undo();
  assert.deepEqual(await numbers(scene), [1, 2, 3, 4, 5]);
  await scene.history.redo();
  await core.surface.reverseNormals({sceneId, body: parts[2]!});
  assert.equal((await scene.getProxyFor(parts[2]!)).surfaceNumber, 3);
  assert.equal((await scene.getProxyFor((await patch(5)).newSurfaces![0]!)).surfaceNumber, 6);
  const archive = (await scene.save()).file.base64;
  const files = unzipSync(Buffer.from(archive, "base64"));
  const doc = JSON.parse(strFromU8(files["document.json"]!));
  delete doc.surfaceNumbers;
  files["document.json"] = strToU8(JSON.stringify(doc));
  for (const base64 of [archive, Buffer.from(zipSync(files)).toString("base64")]) {
    const {scene: copy} = await core.scene.open(base64);
    try {
      const replay = await copy.timeline.replay({branch: "main", after: null});
      assert.ok(replay.success, JSON.stringify(replay));
      assert.deepEqual(await numbers(copy), [1, 3, 4, 5, 6]);
    } finally {
      await copy.close();
    }
  }
});

test("Delete Faces opens a solid, edits the selection, retains surviving faces and permits repair", async (t) => {
  const {core, scene} = await startCore(t, "Open box"),
    sceneId = scene.id;
  const {ref, body} = await block(core, scene, 0, 10);
  const cap = await body.faces.query({normal: [0, 0, 1]}).only();
  const side = await body.faces.query({normal: [1, 0, 0]}).only();
  const count = (await scene.timeline.list()).length;
  const input = {sceneId, faces: [cap]};
  const preview = await core.surface.deleteFaces(input, {preview: true});
  assert.equal(preview.newSurfaces?.length, 1);
  assert.deepEqual(preview.removedSolids, [ref]);
  await scene.discardPreview();
  near(await volume(body), 1000);
  const f = await core.surface.deleteFaces({...input, faces: [cap, side]});
  assert.ok("id" in f && f.operation.type === "surfaceDeleteFaces");
  assert.equal((await scene.timeline.list()).length, count + 1);
  const sheet = f.newSurfaces![0]!;
  near((await core.surface.properties(sheet)).areaMm2, 400);
  const edited = await core.surface.deleteFaces(input, {editFeature: f.id});
  assert.deepEqual(edited.newSurfaces, [sheet]);
  assert.equal((await scene.timeline.list()).length, count + 1);
  const props = await core.surface.properties(sheet);
  near(props.areaMm2, 500);
  assert.equal(props.freeEdges, 4);
  assert.ok((await core.surface.deleteFaces({sceneId, faces: [side]}, {preview: true})).affectedSurfaces?.length);
  await scene.discardPreview();
  const patch = await core.surface.patch({
    sceneId,
    grid: {plane: scene.construction.builtin.planes.xy, width: 10, height: 10, offset: 10},
  });
  const fixed = await core.surface.stitch({sceneId, bodies: [sheet, patch.newSurfaces![0]!]});
  near(await volume(await scene.bodies.get(fixed.newSolids[0]!.id)), 1000);
  assert.ok((await scene.timeline.replay({branch: "main", after: null})).success);
});

test("Delete Faces groups imported solids and sheets in one operation and separates disconnected faces", async (t) => {
  const {core, scene} = await startCore(t, "Disconnected walls"),
    sceneId = scene.id;
  const src = await core.scene.create("Source");
  await block(core, src, 0, 10);
  const file = await src.export({format: "brep", encoding: "binary"});
  await src.close();
  const imported = await core.solid.import({
    sceneId,
    format: "brep",
    filename: "box.brep",
    base64: Buffer.from(file.bytes).toString("base64"),
  });
  const body = await scene.bodies.get(imported.newSolids[0]!.id);
  const cap = await body.faces.query({normal: [0, 0, 1]}).only();
  const {lines} = await rectangle(scene, [20, 0], [30, 10]);
  const walls = (
    await core.surface.extrude({sceneId, profile: {curves: lines.map((curve) => ({type: "sketch", curve}))}, distance: 10})
  ).newSurfaces![0]!;
  const sides = await scene.bodies.get(walls.id);
  const faces = [
    cap,
    await sides.faces.query({normal: [1, 0, 0]}).only(),
    await sides.faces.query({normal: [-1, 0, 0]}).only(),
  ];
  const count = (await scene.timeline.list()).length;
  const result = await core.surface.deleteFaces({sceneId, faces});
  assert.equal((await scene.timeline.list()).length, count + 1);
  assert.equal(result.newSurfaces?.length, 2);
  assert.deepEqual(result.affectedSurfaces, [walls]);
  const areas = await Promise.all(
    (await scene.bodies.all()).map(async (b) => Math.round((await core.surface.properties(b)).areaMm2))
  );
  assert.deepEqual(areas.sort(), [100, 100, 500]);
  await scene.history.undo();
  near(await volume(body), 1000);
  await scene.history.redo();
  assert.equal((await scene.bodies.all()).length, 3);
  assert.ok((await scene.timeline.replay({branch: "main", after: null})).success);
});
