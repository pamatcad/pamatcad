import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { unzipSync, zipSync } from "fflate";
import { Core, WebSocketTransport, type BodyProxy, type FaceRef, type Method, type Parameters } from "@pamatcad/sdk";
import { startCore } from "../../../support/core.js";
import { near, volume, rectangle, circle } from "../../../support/extrude.js";

const archive = () => readFile("tests/api/solid/fillet/fixtures/touching-holes.pamatcad");
const keys = (faces: FaceRef[]) => faces.map(f => { assert.ok("faceKey" in f); return f.faceKey; }).sort();

async function plate(core: Core) {
  const { scene } = await core.scene.open((await archive()).toString("base64"));
  const [ref] = await scene.bodies.all(); assert.ok(ref);
  const body = await scene.bodies.get(ref.id), proxy = await scene.getProxyFor(ref);
  const points = (e: BodyProxy["edges"][number]) => Array.from({ length: e.pointCount }, (_, i) =>
    proxy.edgePoints.slice((e.firstPoint + i) * 3, (e.firstPoint + i + 1) * 3));
  const outer = proxy.edges.filter(e => !e.closed && points(e).some(p => Math.abs(p[2]! - 5) < 1e-5) &&
    points(e).every(p => Math.abs(Math.abs(p[0]!) - 20) < 1e-5 || Math.abs(Math.abs(p[1]!) - 10) < 1e-5)).map(e => e.edge);
  const rims = proxy.edges.filter(e => e.closed && points(e).every(p => Math.abs(p[2]! - 5) < 1e-5)).map(e => e.edge);
  assert.equal(outer.length, 8); assert.equal(rims.length, 4);
  const faces = await Promise.all((await body.faces.all()).map(async face => ({ face, properties: await body.faces.properties(face) })));
  const holes = faces.filter(f => f.properties.surface === "cylinder").map(f => f.face);
  const bottom = faces.find(f => f.properties.frame?.normal[2] === -1)!.face;
  return { scene, ref, body, outer, rims, holes, bottom };
}

// Integrate rounded-rectangle sections below the top blends and the spherical
// corner sections above them, then subtract four unchanged R3 through-holes.
function tangentVolume(height: number, radius = 1) {
  return (height - radius) * (800 - (4 - Math.PI) * radius ** 2) +
    radius * (40 - 2 * radius) * (20 - 2 * radius) +
    Math.PI / 2 * radius ** 2 * (60 - 4 * radius) + 2 * Math.PI / 3 * radius ** 3 - 36 * Math.PI * height;
}

test("fillet restores exact hole contact without changing holes, radius or face ancestry", async t => {
  const { core } = await startCore(t, "fillet exact hole contact");
  const { scene, body, ref, outer, holes, bottom } = await plate(core);
  const history = await scene.timeline.list(), initial = await volume(body);
  for (let i = 0; i < 2; i++) {
    const preview = await core.solid.fillet(outer, { radius: 1 }, { preview: true });
    assert.equal((await scene.getProxyFor(ref, { preview: true, revision: preview.revision })).faces.length, 26);
    near(await volume(body), initial); assert.deepEqual(await scene.timeline.list(), history);
    await scene.discardPreview();
  }
  const feature = await core.solid.fillet(outer, { radius: 1 });
  near(await volume(body), tangentVolume(5), 1e-5);
  assert.deepEqual(await scene.bodies.all(), [ref]);
  for (const hole of holes) {
    const properties = await body.faces.properties(hole);
    assert.equal(properties.surface, "cylinder"); near(properties.areaMm2, 2 * Math.PI * 3 * 5);
  }
  near((await body.faces.properties(bottom)).centroid[2], 0);
  const faces = await body.faces.all(), originalKeys = keys(faces);
  // A vertical corner blend survives both the touching and non-touching topology.
  const properties = await Promise.all(faces.map(f => body.faces.properties(f)));
  const corner = faces[properties.findIndex(p => p.surface === "cylinder" && p.centroid[0] > 19 && p.centroid[1] > 9)]!;
  assert.ok(corner);
  const cornerProperties = await body.faces.properties(corner);
  assert.equal(feature.operation.type, "fillet");
  if (feature.operation.type !== "fillet") throw Error("Expected fillet");
  for (const radius of [.9, 1]) {
    await core.solid.fillet(feature.operation.inputs.edges, { radius }, { editFeature: feature.id });
    near(await volume(body), tangentVolume(5, radius), 1e-5);
    assert.equal((await body.faces.properties(corner)).surface, "cylinder");
  }
  assert.deepEqual(keys(await body.faces.all()), originalKeys);
  const base = await scene.features.get("feature-4");
  if (base.operation.type !== "extrude") throw Error("Expected extrusion");
  await core.solid.extrude(base.operation.inputs.profile, { ...base.operation.parameters, length1: 6 }, { editFeature: base.id });
  near(await volume(body), tangentVolume(6), 1e-5);
  for (const hole of holes) near((await body.faces.properties(hole)).areaMm2, 2 * Math.PI * 3 * 6);
  near((await body.faces.properties(corner)).areaMm2, cornerProperties.areaMm2 + Math.PI / 2);
  assert.deepEqual(keys(await body.faces.all()), originalKeys);
  assert.ok((await scene.timeline.recompute({ scope: "active" })).every(r => r.success));
  const saved = await scene.save();
  for (const rebuild of [false, true]) {
    const files = unzipSync(Buffer.from(saved.file.base64, "base64")); if (rebuild) delete files["scene.json"];
    const opened = await core.scene.open(Buffer.from(zipSync(files)).toString("base64"));
    assert.equal(opened.rebuilt, rebuild);
    const restored = await opened.scene.bodies.get(ref.id);
    near(await volume(restored), tangentVolume(6), 1e-5);
    assert.deepEqual(keys(await restored.faces.all()), originalKeys);
    for (const face of [...holes, bottom, corner]) await restored.faces.properties({ ...face, sceneId: opened.scene.id });
  }
});

test("fillet intersects outer and hole rounds with constant radii and repeatable identities", async t => {
  const { core } = await startCore(t, "fillet meeting rounds");
  const { scene, body, ref, outer, rims, holes, bottom } = await plate(core);
  const history = await scene.timeline.list(), initial = await volume(body);
  for (const radius of [.49, .5, 1, 1.1]) {
    const preview = await core.solid.fillet([...outer, ...rims], { radius }, { preview: true });
    assert.ok((await scene.getProxyFor(ref, { preview: true, revision: preview.revision })).faces.length >= 26);
    near(await volume(body), initial); assert.deepEqual(await scene.timeline.list(), history);
    await scene.discardPreview();
  }
  const feature = await core.solid.fillet([...outer, ...rims], { radius: 1.1 });
  // Adaptive volume integration of the independent reference intersection.
  near(await volume(body), 3379.33859, 1e-4);
  assert.deepEqual(await scene.bodies.all(), [ref]);
  const proxy = await scene.getProxyFor(ref);
  const faces = proxy.faces.map(f => f.face).filter(f => "faceKey" in f), expectedKeys = keys(faces);
  const ancestry = (mesh: typeof proxy) => mesh.faces.map(f => [...f.faceKeys].sort().join(",")).sort();
  const expectedAncestry = ancestry(proxy);
  assert.equal(proxy.faces.length, 30); assert.equal(faces.length, 30);
  assert.deepEqual(keys(await body.faces.all()), expectedKeys);
  let roundFaces = 0;
  for (const face of proxy.faces) {
    const properties = await body.faces.properties(face.face);
    // OCCT may also construct nonanalytic corner transition patches. Check the
    // cylindrical strips and unchanged hole walls against exact radii here.
    if (properties.surface !== "cylinder") continue;
    roundFaces++;
    for (const index of new Set(proxy.triangles.slice(face.firstTriangle * 3, (face.firstTriangle + face.triangleCount) * 3))) {
      const x = proxy.positions[index * 3]!, y = proxy.positions[index * 3 + 1]!, z = proxy.positions[index * 3 + 2]!;
      const r = 1.1, dx = Math.abs(x) - (20 - r), dy = Math.abs(y) - (10 - r), dz = z - (5 - r);
      const holeDistance = Math.hypot(Math.abs(x) - 16, Math.abs(y) - 6);
      const errors = [Math.abs(holeDistance - 3), Math.abs(Math.hypot(dx, dz) - r),
        Math.abs(Math.hypot(dy, dz) - r), Math.abs(Math.hypot(dx, dy) - r),
        Math.abs(Math.hypot(dx, dy, dz) - r), Math.abs(Math.hypot(holeDistance - (3 + r), dz) - r)];
      assert.ok(Math.min(...errors) < 1e-4, `Point ${[x, y, z]} left the original hole or R1.1 blend surfaces`);
    }
  }
  assert.ok(roundFaces >= 12);
  const preserved = [...holes, bottom];
  const preservedProperties = await Promise.all(preserved.map(f => body.faces.properties(f)));
  if (feature.operation.type !== "fillet") throw Error("Expected fillet");
  for (const [radius, expected] of [[.5, 3422.8902181161334], [1, 3388.59914], [1.1, 3379.33859]]) {
    await core.solid.fillet(feature.operation.inputs.edges, { radius: radius! }, { editFeature: feature.id });
    near(await volume(body), expected!, 1e-4);
    for (const face of preserved) await body.faces.properties(face);
  }
  const before = await scene.timeline.list(), beforeVolume = await volume(body);
  await assert.rejects(core.solid.fillet(feature.operation.inputs.edges, { radius: 20 }, { editFeature: feature.id }));
  near(await volume(body), beforeVolume); assert.deepEqual(await scene.timeline.list(), before);
  // Reversing the saved selection must not rename split round faces.
  await core.solid.fillet([...feature.operation.inputs.edges].reverse(), { radius: 1.1 }, { editFeature: feature.id });
  assert.deepEqual(ancestry(await scene.getProxyFor(ref)), expectedAncestry); near(await volume(body), beforeVolume, 1e-4);
  for (let i = 0; i < 2; i++) {
    assert.ok((await scene.timeline.recompute({ scope: "active" })).every(r => r.success));
    assert.deepEqual(ancestry(await scene.getProxyFor(ref)), expectedAncestry);
  }
  const saved = await scene.save();
  for (const rebuild of [false, true]) {
    const files = unzipSync(Buffer.from(saved.file.base64, "base64")); if (rebuild) delete files["scene.json"];
    const opened = await core.scene.open(Buffer.from(zipSync(files)).toString("base64"));
    assert.equal(opened.rebuilt, rebuild);
    const restored = await opened.scene.bodies.get(ref.id);
    near(await volume(restored), beforeVolume, 1e-4);
    const restoredProxy = await opened.scene.getProxyFor({ ...ref, sceneId: opened.scene.id });
    assert.deepEqual(ancestry(restoredProxy), expectedAncestry);
    assert.deepEqual(keys(restoredProxy.faces.map(f => f.face).filter(f => "faceKey" in f)), expectedKeys);
    for (let i = 0; i < preserved.length; i++) {
      const properties = await restored.faces.properties({ ...preserved[i]!, sceneId: opened.scene.id });
      assert.equal(properties.surface, preservedProperties[i]!.surface);
      near(properties.areaMm2, preservedProperties[i]!.areaMm2, 1e-4);
    }
    // Resolve each unambiguous generated/split face, not only its group alias.
    for (const face of faces) await restored.faces.properties({ ...face, sceneId: opened.scene.id });
  }
});

test("fillet fallbacks do not fill exterior bosses or remove concave blends", async t => {
  const { core } = await startCore(t, "fillet fallback exclusions");
  const { scene, body, ref } = await plate(core);
  const { profile } = await circle(scene, 2);
  await core.solid.extrude(profile, { start: { type: "offset", offset: 5 }, length1: 3, mode: "join" });
  let proxy = await scene.getProxyFor(ref);
  const bossTop = proxy.edges.find(e => e.closed && Math.abs(proxy.edgePoints[e.firstPoint * 3 + 2]! - 8) < 1e-5)!.edge;
  const history = await scene.timeline.list(), original = await volume(body);
  // Oversized exterior convex circle: cannot masquerade as an inward hole.
  await assert.rejects(core.solid.fillet([bossTop], { radius: 4 }));
  near(await volume(body), original); assert.deepEqual(await scene.timeline.list(), history);
  const { profile: raised } = await rectangle(scene, [-5, -5], [5, 5]);
  await core.solid.extrude(raised, { start: { type: "offset", offset: 5 }, length1: 3, mode: "join" });
  proxy = await scene.getProxyFor(ref);
  const inside = proxy.edges.find(e => e.pointCount === 2 && Array.from({ length: 2 }, (_, i) =>
    proxy.edgePoints.slice((e.firstPoint + i) * 3, (e.firstPoint + i + 1) * 3)).every(p => Math.abs(p[0]! - 5) < 1e-5 && Math.abs(p[2]! - 5) < 1e-5))!.edge;
  const currentOuter = proxy.edges.filter(e => !e.closed && e.pointCount === 2 &&
    Array.from({ length: 2 }, (_, i) => proxy.edgePoints.slice((e.firstPoint + i) * 3, (e.firstPoint + i + 1) * 3))
      .every(p => Math.abs(Math.abs(p[0]!) - 20) < 1e-5 || Math.abs(Math.abs(p[1]!) - 10) < 1e-5) &&
    [0, 1].some(i => Math.abs(proxy.edgePoints[(e.firstPoint + i) * 3 + 2]! - 5) < 1e-5)).map(e => e.edge);
  assert.equal(currentOuter.length, 8);
  const before = await volume(body), beforeHistory = await scene.timeline.list();
  await assert.rejects(core.solid.fillet([...currentOuter, inside], { radius: 1 }));
  near(await volume(body), before); assert.deepEqual(await scene.timeline.list(), beforeHistory);
});

test("saved hole-contact scenario replays public commands through the native CLI server", { skip: process.env.PAMATCAD_TEST_RUNTIME === "wasm" }, async t => {
  const first = await startCore(t, "fillet hole replay"), transport = await WebSocketTransport.connect(first.url); t.after(() => transport.close());
  const commands: { method: Method; params: Parameters<Method> }[] = [], responses: unknown[] = [];
  const core = new Core({ async request(method, params) {
    commands.push(JSON.parse(JSON.stringify({ method, params })));
    const result = await transport.request(method, params); responses.push(result); return result;
  }, close() { transport.close(); } });
  const { scene, body, outer } = await plate(core);
  await core.solid.fillet(outer, { radius: 1 }); await body.properties(); await body.faces.all();
  await scene.timeline.recompute({ scope: "active" }); await body.properties();
  const second = await startCore(t, "fillet hole replay"), replay = await WebSocketTransport.connect(second.url); t.after(() => replay.close());
  const actual = []; for (const command of commands) actual.push(await replay.request(command.method, command.params));
  assert.deepEqual(actual, responses);
});
