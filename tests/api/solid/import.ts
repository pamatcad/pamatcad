import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { strFromU8, unzipSync, zipSync } from "fflate";
import type { BodyRef, Core, ImportSolidFormat, Scene } from "@pamatcad/sdk";
import { startCore } from "../../support/core.js";
import { block, near, rectangle, volume } from "../../support/extrude.js";

async function importFromFile(t: TestContext, core: Core, scene: Scene, filename: string, format: ImportSolidFormat, bytes: Uint8Array) {
  const directory = await mkdtemp(join(tmpdir(), "pamatcad-import-"));
  t.after(() => rm(directory, {recursive: true, force: true}));
  const path = join(directory, filename);
  await writeFile(path, bytes);
  const feature = await core.solid.import({sceneId: scene.id, filename, format, base64: (await readFile(path)).toString("base64")});
  await rm(path);
  await assert.rejects(readFile(path), {code: "ENOENT"});
  return feature;
}

function withoutCache(files: Record<string, Uint8Array>) {
  const source = Object.fromEntries(Object.entries(files).filter(([path]) =>
    path !== "scene.json" && path !== "references.json" && !path.startsWith("brep/")));
  return Buffer.from(zipSync(source)).toString("base64");
}

async function removeFeature(scene: Scene, id: string) {
  const action = {type: "delete"} as const;
  const impact = await scene.timeline.inspectChange(id, action);
  assert.equal(impact.allowed, true);
  await scene.timeline.applyChange(id, action, impact.revision);
}

const formats = [
  {label: "STEP", filename: "box.step", format: "step"},
  {label: "binary BREP", filename: "binary.brep", format: "brep"},
  {label: "text BREP", filename: "text.brep", format: "brep"},
] as const;
for (const {label, filename, format} of formats) {
  test(`Import ${label} embeds the source and removes it when deleting the feature`, async t => {
    const {core, scene} = await startCore(t, "Import " + label);
    const source = await core.scene.create("Source box");
    await block(core, source, 0, 10);
    let bytes: Uint8Array;
    if (format === "step") {
      bytes = (await source.export({format: "step"})).bytes;
    } else if (label === "binary BREP") {
      bytes = await readFile("tests/fixtures/import-box-binary.brep");
    } else {
      const members = unzipSync(Buffer.from((await source.save()).file.base64, "base64"));
      bytes = members[Object.keys(members).find(path => path.startsWith("brep/"))!]!;
      assert.match(strFromU8(bytes), /CASCADE Topology V/);
    }
    await source.close();
    const feature = await importFromFile(t, core, scene, filename, format, bytes);
    assert.equal(feature.operation.type, "importSolid");
    assert.deepEqual(await scene.timeline.list(), [{id: feature.id, type: "importSolid"}]);
    assert.equal(feature.newSolids.length, 1);
    near(await volume(await scene.bodies.get(feature.newSolids[0]!.id)), 1000);
    const document = unzipSync(Buffer.from((await scene.save()).file.base64, "base64"));
    const digest = createHash("sha256").update(bytes).digest("hex");
    const asset = `imports/${digest}.${format}`;
    assert.deepEqual(document[asset], new Uint8Array(bytes));
    const stored = JSON.parse(strFromU8(document["document.json"]!)).features[feature.id].operation;
    assert.equal(stored.inputs.asset, digest);
    assert.equal(stored.inputs.filename, filename);
    assert.equal(stored.inputs.base64, undefined);
    assert.equal(stored.inputs.source, undefined);

    const {scene: reopened} = await core.scene.open(withoutCache(document));
    try {
      const [restored] = await reopened.bodies.all();
      assert.equal(restored?.id, feature.newSolids[0]!.id);
      near(await volume(await reopened.bodies.get(restored!.id)), 1000);
      await removeFeature(reopened, feature.id);
      assert.deepEqual(await reopened.bodies.all(), []);
      const saved = unzipSync(Buffer.from((await reopened.save()).file.base64, "base64"));
      assert.equal(Object.keys(saved).some(path => path.startsWith("imports/")), false);
      await reopened.history.undo();
      near(await volume(await reopened.bodies.get(restored!.id)), 1000);
      assert.ok(unzipSync(Buffer.from((await reopened.save()).file.base64, "base64"))[asset]);
    } finally { await reopened.close(); }
  });
}

test("multi-body STEP replays Join and Cut on imported geometry", async t => {
  const {core, scene} = await startCore(t, "Machined import");
  const source = await core.scene.create("Two STEP solids");
  await block(core, source, 0, 10);
  const remote = await rectangle(source, [20, 0], [24, 5]);
  await core.solid.extrude(remote.profile, {length1: 3, mode: "newBody"});
  const geometry = (await source.export({format: "step"})).bytes;
  await source.close();
  const imported = await importFromFile(t, core, scene, "two-bodies.step", "step", geometry);
  assert.equal(imported.newSolids.length, 2);
  const bodies = await Promise.all(imported.newSolids.map(async ref => ({
    ref, size: await volume(await scene.bodies.get(ref.id)),
  })));
  const [small, large] = bodies.sort((a, b) => a.size - b.size);
  near(small!.size, 60);
  near(large!.size, 1000);
  const minX = async (target: Scene, ref: BodyRef) => {
    const proxy = await target.getProxyFor({...ref, sceneId: target.id});
    return proxy.vertices.reduce((minimum, {position}) => Math.min(minimum, position[0]), Infinity);
  };
  near(await minX(scene, small!.ref), 20);
  near(await minX(scene, large!.ref), 0);

  const body = await scene.bodies.get(large!.ref.id);
  const faces = await Promise.all((await body.faces.all()).map(async face => ({
    face, properties: await body.faces.properties(face),
  })));
  const top = faces.find(({properties}) => properties.frame?.normal[2] === 1 && properties.centroid[2] === 10);
  assert.ok(top);
  const joined = await core.solid.extrude(top.face, {length1: 2, mode: "join", targets: [body]});
  assert.deepEqual(joined.affectedSolids, [large!.ref]);
  near(await volume(body), 1200);
  const hole = await rectangle(scene, [2, 2], [4, 4]);
  const cut = await core.solid.extrude(hole.profile, {length1: 12, mode: "cut", targets: [body]});
  assert.deepEqual(cut.affectedSolids, [large!.ref]);
  near(await volume(body), 1152);
  const independent = await rectangle(scene, [40, 0], [42, 2]);
  const independentSolid = await core.solid.extrude(independent.profile, {length1: 1, mode: "newBody"});
  const members = unzipSync(Buffer.from((await scene.save()).file.base64, "base64"));
  for (const archive of [Buffer.from(zipSync(members)).toString("base64"), withoutCache(members)]) {
    const {scene: reopened} = await core.scene.open(archive);
    try {
      const replay = await reopened.timeline.replay({branch: (await reopened.timeline.status()).branch, after: null});
      assert.equal(replay.success, true, JSON.stringify(replay.diagnostics));
      assert.equal((await reopened.bodies.all()).length, 3);
      near(await minX(reopened, small!.ref), 20);
      near(await volume(await reopened.bodies.get(small!.ref.id)), 60);
      near(await volume(await reopened.bodies.get(large!.ref.id)), 1152);
      for (const id of [joined.id, cut.id]) {
        assert.deepEqual((await reopened.features.get(id)).affectedSolids.map(ref => ref.id), [large!.ref.id]);
      }
    } finally { await reopened.close(); }
  }

  const asset = Object.keys(members).find(path => path.startsWith("imports/"))!;
  members[asset] = new Uint8Array([0, 1, 2]);
  const {scene: damaged} = await core.scene.open(Buffer.from(zipSync(members)).toString("base64"));
  try {
    const status = await damaged.timeline.status();
    const diagnostics = status.branches.find(branch => branch.id === status.branch)!.diagnostics;
    assert.ok(diagnostics.some(item => item.feature === imported.id && /missing or corrupt/.test(item.message)));
    assert.ok(diagnostics.some(item => item.feature === joined.id));
    assert.deepEqual((await damaged.bodies.all()).map(ref => ref.id), [independentSolid.newSolids[0]!.id]);
    near(await volume(await damaged.bodies.get(independentSolid.newSolids[0]!.id)), 4);
  } finally { await damaged.close(); }
});

test("identical imports share one archive member until the last reference is deleted", async t => {
  const {core, scene} = await startCore(t, "Shared import source");
  const base64 = (await readFile("tests/fixtures/import-box-binary.brep")).toString("base64");
  const input = {sceneId: scene.id, filename: "box.brep", base64, format: "brep"} as const;
  await assert.rejects(core.solid.import({...input, base64: Buffer.from("invalid").toString("base64")}), /readable geometry/);
  assert.deepEqual(await scene.timeline.list(), []);
  const first = await core.solid.import(input);
  const second = await core.solid.import({...input, filename: "copy.brep"});
  const embeddedFiles = async () => Object.keys(unzipSync(Buffer.from((await scene.save()).file.base64, "base64")))
    .filter(path => path.startsWith("imports/"));
  assert.equal((await embeddedFiles()).length, 1);
  await removeFeature(scene, first.id);
  assert.equal((await embeddedFiles()).length, 1);
  near(await volume(await scene.bodies.get(second.newSolids[0]!.id)), 1000);
  await removeFeature(scene, second.id);
  assert.deepEqual(await embeddedFiles(), []);
});
