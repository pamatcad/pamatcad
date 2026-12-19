import assert from "node:assert/strict";
import { test } from "node:test";
import { strFromU8, unzipSync } from "fflate";
import type { Core, ExportOptions, Scene } from "@pamatcad/sdk";
import { startCore } from "../../support/core.js";
import { block, near, rectangle } from "../../support/extrude.js";

async function roundTrip(core: Core, source: Scene, options: ExportOptions & {format: "step" | "brep"}) {
  const file = await source.export(options);
  const target = await core.scene.create("Export round trip");
  try {
    const feature = await core.solid.import({sceneId: target.id, filename: "export." + options.format,
      format: options.format, base64: Buffer.from(file.bytes).toString("base64")});
    const bodies = await Promise.all(feature.newSolids.map(async ref => ({
      volume: (await (await target.bodies.get(ref.id)).properties()).volume.value,
      x: Math.min(...(await target.getProxyFor(ref)).vertices.map(vertex => vertex.position[0])),
    })));
    return { file, bodies: bodies.sort((a, b) => a.x - b.x) };
  } finally { await target.close(); }
}

test("export STEP schemas and both BREP encodings keep body volumes and positions", async t => {
  const {core, scene} = await startCore(t, "Two export solids");
  await block(core, scene, 0, 10);
  const second = await rectangle(scene, [22, 0], [25, 4]);
  await core.solid.extrude(second.profile, {length1: 5, mode: "newBody"});
  const choices = [
    {format: "step", stepSchema: "ap242", header: /AP242_MANAGED_MODEL/},
    {format: "step", stepSchema: "ap214", header: /AUTOMOTIVE_DESIGN/},
    {format: "brep", encoding: "text", header: /CASCADE Topology V/},
    {format: "brep", encoding: "binary", header: /Open CASCADE Topology/},
  ] as const;
  for (const {header, ...options} of choices) {
    const {file, bodies} = await roundTrip(core, scene, {...options, scope: {type: "all"}});
    assert.match(strFromU8(file.bytes.slice(0, 1024)), header);
    assert.equal(bodies.length, 2);
    near(bodies[0]!.volume, 1000); near(bodies[0]!.x, 0);
    near(bodies[1]!.volume, 60); near(bodies[1]!.x, 22);
  }
});

test("export nested occurrences preserves placement, names, visibility and deduplicates selected bodies", async t => {
  const {core, scene} = await startCore(t, "Assembly export");
  const part = async (name: string, parent: string | null) => {
    await scene.parts.activate(parent);
    const datum = await scene.construction.create({type: "offsetPlane", support: scene.construction.builtin.planes.xy, offset: 0});
    assert.ok("id" in datum);
    const result = await scene.parts.apply({type: "create", name, parent, objects: [datum.id]});
    assert.ok("id" in result);
    return result.id;
  };
  const parent = await part("Upper assembly", null);
  const child = await part("Nested component", parent);
  await scene.parts.activate(child);
  const {ref} = await block(core, scene, 0, 10);
  await scene.parts.activate(null);
  const copy = await scene.parts.apply({type: "instance", part: parent, parent: null});
  assert.ok("id" in copy);
  await scene.parts.apply({type: "place", instances: [copy.id], copy: false,
    transform: {type: "move", translation: [30, 0, 0], rotation: [0, 0, 0]}});
  const first = `|${parent}|${child}`, second = `|${copy.id}|${child}`;
  const all = await roundTrip(core, scene, {format: "step", scope: {type: "selected", targets: [
    {type: "part", occurrence: "|" + parent}, {type: "body", id: ref.id, occurrence: first},
    {type: "part", occurrence: "|" + copy.id},
  ]}});
  assert.deepEqual(all.bodies.map(body => body.x), [0, 30]);
  assert.match(strFromU8(all.file.bytes), /Upper assembly/);
  assert.match(strFromU8(all.file.bytes), /Nested component/);
  const exact = await roundTrip(core, scene, {format: "brep", scope: {type: "selected", targets: [
    {type: "body", id: ref.id, occurrence: second},
  ]}});
  assert.deepEqual(exact.bodies.map(body => body.x), [30]);
  const visible = await roundTrip(core, scene, {format: "brep", scope: {type: "visible", hidden: ["|" + copy.id]}});
  assert.deepEqual(visible.bodies.map(body => body.x), [0]);
  const mirror = await scene.parts.apply({type: "place", instances: [parent], copy: true,
    transform: {type: "mirror", plane: scene.construction.builtin.planes.yz}});
  assert.ok("id" in mirror);
  const mirroredScope: NonNullable<ExportOptions["scope"]> = {
    type: "selected", targets: [{type: "part", occurrence: `|${mirror.id}/${parent}`}],
  };
  const reflected = await roundTrip(core, scene, {format: "step", scope: mirroredScope});
  assert.equal(reflected.bodies.length, 1);
  near(reflected.bodies[0]!.x, -10);
  near(reflected.bodies[0]!.volume, 1000);
  const mesh = unzipSync((await scene.export({format: "3mf", scope: mirroredScope})).bytes);
  assert.match(strFromU8(mesh["3D/3dmodel.model"]!), /<vertex x="-10"/);
  await assert.rejects(scene.export({format: "obj", scope: {type: "selected", targets: []}}), /No committed bodies/);
  await assert.rejects(scene.export({format: "obj", scope: {type: "selected", targets: [
    {type: "body", id: ref.id, occurrence: "|missing"},
  ]}}), /selection no longer exists/);
});

test("export mixed scopes skips meshes for CAD and includes every placed object for mesh formats", async t => {
  const {core, scene} = await startCore(t, "Mixed export");
  const source = await block(core, scene, 0, 10);
  const mesh = (await core.mesh.tessellate({bodies: [source.ref], keepOriginalBody: false})).newMeshes![0]!;
  const meshTarget = {type: "body" as const, id: mesh.id};
  await assert.rejects(scene.export({format: "step", scope: {type: "all"}}), /No committed bodies/);
  const solid = await block(core, scene, 20, 10);
  await block(core, scene, 40, 10);
  const solidTarget = {type: "body" as const, id: solid.ref.id};
  for (const format of ["step", "brep"] as const) {
    const mixed = await roundTrip(core, scene, {format, scope: {type: "selected", targets: [meshTarget, solidTarget]}});
    assert.equal(mixed.bodies.length, 1);
    near(mixed.bodies[0]!.volume, 1000);
    assert.equal((await roundTrip(core, scene, {format, scope: {type: "all"}})).bodies.length, 2);
    await assert.rejects(scene.export({format, scope: {type: "selected", targets: [meshTarget]}}), /No committed bodies/);
    await assert.rejects(scene.export({format, scope: {type: "selected", targets: [solidTarget, {...meshTarget, id: "missing"}]}}),
      /selection no longer exists/);
  }
  const before = await scene.timeline.list();
  for (const format of ["stl", "obj", "3mf"] as const) {
    const options = {format, scope: {type: "all" as const}};
    const {bytes} = await scene.export(options);
    assert.deepEqual((await scene.export(options)).bytes, bytes);
    if (format === "stl") assert.equal(Buffer.from(bytes).readUInt32LE(80), 36);
    if (format === "obj") {
      const obj = strFromU8(bytes);
      assert.equal([...obj.matchAll(/^o /gm)].length, 3);
      for (const z of [0, 20, 40]) assert.ok(obj.includes(`v 0 0 ${z}\n`));
    }
    if (format === "3mf") assert.equal([...strFromU8(unzipSync(bytes)["3D/3dmodel.model"]!).matchAll(/<item objectid=/g)].length, 3);
  }
  assert.deepEqual(await scene.timeline.list(), before);
});

test("export independent meshes as text and binary STL, indexed OBJ and watertight 3MF", async t => {
  const {core, scene} = await startCore(t, "Mesh precision");
  await block(core, scene, 0, 10);
  const sketch = await scene.sketches.create(scene.construction.builtin.planes.xy);
  await sketch.primitives.add("circle", {center: [35, 0], diameter: 20});
  await sketch.complete();
  await core.solid.extrude(await sketch.regions.only(), {length1: 11, mode: "newBody"});
  const mesh = {surfaceDeviationMm: 0.02, angularDeviationDegrees: 5};
  const low = await scene.export({format: "stl", mesh: {surfaceDeviationMm: 0.5, angularDeviationDegrees: 25}});
  const high = await scene.export({format: "stl", mesh});
  const count = (bytes: Uint8Array) => Buffer.from(bytes).readUInt32LE(80);
  assert.ok(count(high.bytes) > count(low.bytes));
  assert.equal(high.bytes.length, 84 + 50 * count(high.bytes));
  const text = strFromU8((await scene.export({format: "stl", encoding: "text", mesh})).bytes);
  assert.match(text, /^solid PamatCAD\n/);
  assert.equal([...text.matchAll(/facet normal/g)].length, count(high.bytes));
  const obj = strFromU8((await scene.export({format: "obj", mesh})).bytes);
  assert.equal([...obj.matchAll(/^o /gm)].length, 2);
  assert.equal([...obj.matchAll(/^f /gm)].length, count(high.bytes));
  assert.match(obj, /^v 10 10 10$/m);
  const threeMf = await scene.export({format: "3mf", mesh});
  const files = unzipSync(threeMf.bytes);
  assert.deepEqual(Object.keys(files), ["[Content_Types].xml", "_rels/.rels", "3D/3dmodel.model"]);
  const model = strFromU8(files["3D/3dmodel.model"]!);
  assert.match(model, /unit="millimeter"/);
  assert.equal([...model.matchAll(/<item objectid=/g)].length, 2);
  assert.equal([...model.matchAll(/<triangle v1=/g)].length, count(high.bytes));
  assert.deepEqual((await scene.export({format: "3mf", mesh})).bytes, threeMf.bytes);
  await assert.rejects(scene.export({format: "stl", mesh: {...mesh, surfaceDeviationMm: 0}}), /Surface deviation/);
});
