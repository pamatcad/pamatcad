import assert from "node:assert/strict";
import { test } from "node:test";
import { strFromU8, unzipSync, zipSync } from "fflate";
import { Core, WebSocketTransport, type Method, type Parameters, type FaceRef } from "@pamatcad/sdk";
import { startCore } from "../../../support/core.js";
import { near, volume, rectangle, circle } from "../../../support/extrude.js";

import { slotPlate } from "../../../support/fillet.js";

async function slot(core: Core) {
  const setup = await slotPlate(core);
  const { scene, ref, body } = setup;
  const proxy = await scene.getProxyFor(ref);
  const points = (e: typeof proxy.edges[number]) => Array.from({ length: e.pointCount }, (_, i) =>
    proxy.edgePoints.slice((e.firstPoint + i) * 3, (e.firstPoint + i + 1) * 3));
  const top = proxy.edges.filter(e => points(e).every(p => Math.abs(p[2]! - 5) < 1e-5));
  const curved = top.filter(e => e.pointCount > 2);
  const straight = top.filter(e => e.pointCount === 2 && Math.abs(points(e)[0]![0]! - points(e)[1]![0]!) < 1e-5 &&
    Math.abs(points(e)[0]![1]! - points(e)[1]![1]!) < 5);
  assert.equal(top.length, 8); assert.equal(curved.length, 2); assert.equal(straight.length, 2);
  const left = straight.sort((a, b) => points(a)[0]![0]! - points(b)[0]![0]!)[0]!;
  const upper = curved.sort((a, b) => Math.max(...points(b).map(p => p[1]!)) - Math.max(...points(a).map(p => p[1]!)))[0]!;
  const faces = await body.faces.all();
  const bottom = (await Promise.all(faces.map(async face => ({ face, p: await body.faces.properties(face) }))))
    .find(f => f.p.frame?.normal[2] === -1)!.face;
  return { ...setup, proxy, points, top, curved, straight, left, upper, bottom };
}

const keys = (proxy: Awaited<ReturnType<typeof slot>>["proxy"]) => proxy.faces.map(f => {
  assert.ok("faceKey" in f.face); return f.face.faceKey;
}).sort();

test("saved slot rounds at exact contact and overlap, retaining references through edits and reopening", async t => {
  const { core } = await startCore(t, "slot exact-contact fillets");
  const { scene, ref, body, top, bottom } = await slot(core);
  const initial = await volume(body), history = await scene.timeline.list();
  for (const radius of [1, 2.9, 3, 3.1]) {
    const preview = await core.solid.fillet(top.map(e => e.edge), { radius }, { preview: true });
    assert.equal((await scene.getProxyFor(ref, { preview: true, revision: preview.revision })).faces.length, 18);
    near(await volume(body), initial); assert.deepEqual(await scene.timeline.list(), history);
    await scene.discardPreview();
  }
  const feature = await core.solid.fillet(top.map(e => e.edge), { radius: 3 });
  near(await volume(body), 2062.92943, 1e-4);
  assert.deepEqual(await scene.bodies.all(), [ref]);
  const expected = keys(await scene.getProxyFor(ref)), references = await body.faces.all();
  if (feature.operation.type !== "fillet") throw Error("Expected fillet");
  for (const [radius, expectedVolume] of [[2.9, 2076.92314], [3.1, 2048.59252], [3, 2062.92943]]) {
    await core.solid.fillet([...feature.operation.inputs.edges].reverse(), { radius: radius! }, { editFeature: feature.id });
    near(await volume(body), expectedVolume!, 1e-4);
    assert.deepEqual(keys(await scene.getProxyFor(ref)), expected);
    for (const face of references) await body.faces.properties(face);
  }
  const base = (await scene.timeline.list()).find(f => f.type === "extrude"); assert.ok(base);
  // Edit the setup extrusion through its public feature definition.
  const extrusion = await scene.features.get(base.id);
  if (extrusion.operation.type !== "extrude") throw Error("Expected extrusion");
  await core.solid.extrude(extrusion.operation.inputs.profile, { ...extrusion.operation.parameters, length1: 6 }, { editFeature: extrusion.id });
  const expectedVolume = 2062.92943 + initial / 5;
  near(await volume(body), expectedVolume, 1e-4);
  near((await body.faces.properties(bottom)).centroid[2], 0);
  for (let i = 0; i < 2; i++) {
    assert.ok((await scene.timeline.recompute({ scope: "active" })).every(r => r.success));
    assert.deepEqual(keys(await scene.getProxyFor(ref)), expected);
  }
  const saved = await scene.save();
  for (const rebuild of [false, true]) {
    const files = unzipSync(Buffer.from(saved.file.base64, "base64")); if (rebuild) delete files["scene.json"];
    const opened = await core.scene.open(Buffer.from(zipSync(files)).toString("base64"));
    assert.equal(opened.rebuilt, rebuild);
    const restored = await opened.scene.bodies.get(ref.id);
    near(await volume(restored), expectedVolume, 1e-4);
    assert.deepEqual(keys(await opened.scene.getProxyFor({ ...ref, sceneId: opened.scene.id })), expected);
    for (const face of references) await restored.faces.properties({ ...face, sceneId: opened.scene.id });
  }
});

test("selected slot pieces stop sharply and leave every unselected tangent piece unchanged", async t => {
  const { core } = await startCore(t, "slot selected-only fillets");
  for (const selection of ["straight", "arc", "pair", "triple", "opposite", "outer"] as const) {
    const { scene, ref, body, points, top, straight, curved, left, upper } = await slot(core);
    const edges = selection === "triple" ? [left, ...curved] : selection === "outer" ? top.filter(e => e !== straight[1]) : selection === "straight" ? [left] : selection === "arc" ? [upper] : selection === "pair" ? [left, upper] : straight;
    const unselected = [...straight, ...curved].filter(e => !edges.includes(e));
    const initial = await volume(body), length = Math.abs(points(left)[0]![1]! - points(left)[1]![1]!);
    const history = await scene.timeline.list();
    const preview = await core.solid.fillet(edges.map(e => e.edge), { radius: 1 }, { preview: true });
    assert.ok((await scene.getProxyFor(ref, { preview: true, revision: preview.revision })).faces.length >= 13);
    near(await volume(body), initial); assert.deepEqual(await scene.timeline.list(), history);
    await scene.discardPreview();
    const feature = await core.solid.fillet(edges.map(e => e.edge), { radius: 1 });
    if (feature.operation.type !== "fillet") throw Error("Expected fillet");
    assert.equal(feature.operation.inputs.edges.length, edges.length);
    let stopReferences: FaceRef[] | undefined;
    for (const radius of [1, selection === "triple" ? 2 : 3, 1]) {
      await core.solid.fillet([...feature.operation.inputs.edges].reverse(), { radius }, { editFeature: feature.id });
      // Integrate the circular cross-section along a line or half-circle. The
      // arc term includes its radial Jacobian, not an approximated sweep length.
      const lineRemoved = length * radius ** 2 * (1 - Math.PI / 4);
      const arcRemoved = Math.PI * (3 * radius ** 2 * (1 - Math.PI / 4) + radius ** 3 * (5 / 3 - Math.PI / 2) / 2);
      const removed = edges.filter(e => straight.includes(e)).length * lineRemoved +
        edges.filter(e => curved.includes(e)).length * arcRemoved;
      near(await volume(body), selection === "outer" ? (radius === 1 ? 2264.88085805 : 2062.92943) + lineRemoved : initial - removed, 1e-4);
      const proxy = await scene.getProxyFor(ref);
      // Full original edge samples must still exist on the unselected rim.
      for (const edge of unselected) for (const point of points(edge)) assert.ok(proxy.edges.some(e =>
        Array.from({ length: e.pointCount }, (_, i) => proxy.edgePoints.slice((e.firstPoint + i) * 3, (e.firstPoint + i + 1) * 3))
          .some(p => Math.hypot(...p.map((v, i) => v - point[i]!)) < 1e-5)), `Unselected edge ${edge.edge.edgeId} changed`);
      const properties = await Promise.all(proxy.faces.map(f => body.faces.properties(f.face)));
      const caps = properties.filter(p => p.surface === "plane" && Math.abs(p.areaMm2 - radius ** 2 * (1 - Math.PI / 4)) < 1e-5);
      assert.equal(caps.length, selection === "opposite" ? 4 : 2);
      stopReferences ??= proxy.faces.filter((_, i) => caps.includes(properties[i]!)).map(f => f.face);
      for (const cap of stopReferences) near((await body.faces.properties(cap)).areaMm2, radius ** 2 * (1 - Math.PI / 4), 1e-5);
      keys(proxy);
    }
    const before = await volume(body), beforeHistory = await scene.timeline.list(), expected = keys(await scene.getProxyFor(ref));
    await assert.rejects(core.solid.fillet(feature.operation.inputs.edges, { radius: 20 }, { editFeature: feature.id }));
    near(await volume(body), before); assert.deepEqual(await scene.timeline.list(), beforeHistory);
    assert.ok((await scene.timeline.recompute({ scope: "active" })).every(r => r.success));
    assert.deepEqual(keys(await scene.getProxyFor(ref)), expected);
    const saved = await scene.save();
    for (const rebuild of [false, true]) {
      const files = unzipSync(Buffer.from(saved.file.base64, "base64")); if (rebuild) delete files["scene.json"];
      const opened = await core.scene.open(Buffer.from(zipSync(files)).toString("base64"));
      const restored = await opened.scene.bodies.get(ref.id);
      near(await volume(restored), before, 1e-5);
      assert.deepEqual(keys(await opened.scene.getProxyFor({ ...ref, sceneId: opened.scene.id })), expected);
    }
  }
});

test("pre-batching coincident-plane cap ancestry survives edits and reopening", async t => {
  const { core } = await startCore(t, "fillet cap identity compatibility");
  const { scene, ref, body, feature: base, profile, rim, top, straight } = await slot(core);
  // The old archive attributed this cap to the first endpoint of the lower
  // semicircle: top + left straight side + lower arc, even at its other end.
  const supports = await Promise.all([
    base.faces.endCap1({ profile }).only(),
    base.faces.sideFaces1({ profile, edge: rim.curves[2]! }).only(),
    base.faces.sideFaces1({ profile, edge: rim.curves[1]! }).only(),
  ]);
  const edges = top.filter(e => e !== straight[1]).map(e => e.edge);
  assert.equal(edges.length, 7);
  const fillet = await core.solid.fillet(edges, { radius: 3 });
  near(await volume(body), 2071.05903614, 1e-4);
  const archive = Buffer.from((await scene.save()).file.base64, "base64");
  const definitions = JSON.parse(strFromU8(unzipSync(archive)["document.json"]!)).faceDefinitions;
  const expected = { type: "fillet", feature: fillet.id, corner: true,
    supports: supports.map(f => { assert.ok("faceKey" in f); return f.faceKey; }).sort() };
  const matches = Object.entries(definitions).filter(([, d]) => JSON.stringify(d) === JSON.stringify(expected));
  assert.equal(matches.length, 1, "The legacy endpoint's source-face ancestry must remain available");
  const faceKey = matches[0]![0];
  await scene.close();
  for (const discardCache of [false, true]) {
    const files = unzipSync(archive); if (discardCache) delete files["scene.json"];
    const { scene } = await core.scene.open(Buffer.from(zipSync(files)).toString("base64"));
    const body = await scene.bodies.get(ref.id), feature = await scene.features.get(fillet.id);
    if (feature.operation.type !== "fillet") throw Error("Expected saved fillet");
    const cap = { sceneId: scene.id, bodyId: ref.id, faceKey };
    near(await volume(body), 2071.05903614, 1e-4);
    for (const radius of [3, 1, 3]) {
      await core.solid.fillet([...feature.operation.inputs.edges].reverse(), { radius }, { editFeature: feature.id });
      const properties = await body.faces.properties(cap);
      assert.equal(properties.surface, "plane");
      near(properties.areaMm2, radius ** 2 * (1 - Math.PI / 4), 1e-5);
      near(properties.centroid[1], -3.15486200466943, 1e-5);
    }
    assert.ok((await scene.timeline.recompute({ scope: "active" })).every(r => r.success));
    await body.faces.properties(cap);
    await scene.close();
  }
});

test("batched slot stops preserve selected-only geometry in a rotated sketch plane", async t => {
  const { core, scene } = await startCore(t, "rotated fillet stops");
  const sketch = await scene.sketches.create(scene.construction.builtin.planes.yz);
  await sketch.primitives.add("rectangle", { from: [-20, -10], to: [20, 10] });
  await sketch.primitives.add("slot", { from: [-8, 0], to: [8, 0], radius: 3 });
  await sketch.complete();
  const profile = (await sketch.getProxy()).regions.find(r => r.holes.length)!.region;
  const base = await core.solid.extrude(profile, { length1: 5 });
  const ref = base.newSolids[0]!, body = await scene.bodies.get(ref.id), proxy = await scene.getProxyFor(ref);
  const cap = await base.faces.endCap1({ profile }).only(); assert.ok("faceKey" in cap);
  const boundary = proxy.faces.find(f => f.faceKeys.includes(cap.faceKey))!.edgeIds;
  const top = proxy.edges.filter(e => boundary.includes(e.edge.edgeId));
  const points = (e: typeof top[number]) => Array.from({ length: e.pointCount }, (_, i) =>
    proxy.edgePoints.slice((e.firstPoint + i) * 3, (e.firstPoint + i + 1) * 3));
  const straight = top.find(e => e.pointCount === 2 && Math.abs(Math.hypot(...points(e)[0]!.map((v, i) => v - points(e)[1]![i]!)) - 16) < 1e-5)!;
  const arc = top.find(e => e.pointCount > 2 && Math.max(...points(e).map(p => p[1]!)) > 10)!;
  assert.ok(straight && arc);
  const initial = await volume(body), feature = await core.solid.fillet([straight.edge, arc.edge], { radius: 1 });
  const expected = initial - 16 * (1 - Math.PI / 4) - Math.PI * (3 * (1 - Math.PI / 4) + (5 / 3 - Math.PI / 2) / 2);
  near(await volume(body), expected, 1e-5);
  const named = keys(await scene.getProxyFor(ref));
  if (feature.operation.type !== "fillet") throw Error("Expected fillet");
  await core.solid.fillet([...feature.operation.inputs.edges].reverse(), { radius: 1 }, { editFeature: feature.id });
  assert.deepEqual(keys(await scene.getProxyFor(ref)), named);
  near(await volume(body), expected, 1e-5);
});

test("through-cutout fallback follows an elliptical boundary in different sketch planes", async t => {
  const { core, scene } = await startCore(t, "ellipse fillet support");
  const volumes: number[] = [];
  for (const plane of [scene.construction.builtin.planes.xy, scene.construction.builtin.planes.yz]) {
    const sketch = await scene.sketches.create(plane);
    await sketch.primitives.add("rectangle", { from: [-10, -6], to: [10, 6] });
    await sketch.primitives.add("ellipse", { center: [-5, 3], major: 4, minor: 2 });
    await sketch.complete();
    const profile = (await sketch.getProxy()).regions.find(r => r.holes.length)!.region;
    const feature = await core.solid.extrude(profile, { length1: 5 });
    const ref = feature.newSolids[0]!, body = await scene.bodies.get(ref.id), proxy = await scene.getProxyFor(ref);
    const cap = await feature.faces.endCap1({ profile }).only(); assert.ok("faceKey" in cap);
    const top = proxy.faces.find(f => f.faceKeys.includes(cap.faceKey))!;
    assert.equal(top.edgeIds.length, 5);
    await core.solid.fillet(proxy.edges.filter(e => top.edgeIds.includes(e.edge.edgeId)).map(e => e.edge), { radius: 1 });
    volumes.push(await volume(body)); keys(await scene.getProxyFor(ref));
    assert.ok(volumes.at(-1)! < (240 - 8 * Math.PI) * 5);
  }
  near(volumes[0]!, volumes[1]!, 1e-4);
});

test("unsupported blind and tapered cutouts fail without filling their geometry", async t => {
  const { core } = await startCore(t, "fillet cutout exclusions");
  for (const kind of ["blind", "tapered"] as const) {
    const scene = await core.scene.create(kind), plate = await rectangle(scene);
    const feature = await core.solid.extrude(plate.profile, { length1: 5 });
    const ref = feature.newSolids[0]!, body = await scene.bodies.get(ref.id);
    const hole = await circle(scene, 3, [4, 4]);
    await core.solid.extrude(hole.profile, { mode: "cut", start: { type: "offset", offset: 5 },
      length1: kind === "blind" ? -1 : -5, ...(kind === "tapered" ? { taperAngle1: 5 } : {}) });
    const proxy = await scene.getProxyFor(ref), original = await volume(body), history = await scene.timeline.list();
    const edges = proxy.edges.filter(e => Array.from({ length: e.pointCount }, (_, i) => proxy.edgePoints[(e.firstPoint + i) * 3 + 2]!)
      .every(z => Math.abs(z - 5) < 1e-5)).map(e => e.edge);
    assert.equal(edges.length, 5);
    await assert.rejects(core.solid.fillet(edges, { radius: 2 }));
    near(await volume(body), original); assert.deepEqual(await scene.timeline.list(), history);
    assert.deepEqual(keys(await scene.getProxyFor(ref)), keys(proxy));
  }
});

test("slot contact and sharp stops replay the same public commands through the native CLI", { skip: process.env.PAMATCAD_TEST_RUNTIME === "wasm" }, async t => {
  const first = await startCore(t, "slot fillet replay"), transport = await WebSocketTransport.connect(first.url); t.after(() => transport.close());
  const commands: { method: Method; params: Parameters<Method> }[] = [], responses: unknown[] = [];
  const core = new Core({ async request(method, params) {
    commands.push(JSON.parse(JSON.stringify({ method, params })));
    const result = await transport.request(method, params); responses.push(result); return result;
  }, close() { transport.close(); } });
  for (const partial of [false, true]) {
    const { scene, ref, body, left, top } = await slot(core);
    await core.solid.fillet((partial ? [left] : top).map(e => e.edge), { radius: 3 });
    await body.properties(); await body.faces.all();
    await scene.timeline.recompute({ scope: "active" }); await scene.getProxyFor(ref);
  }
  const second = await startCore(t, "slot fillet replay"), replay = await WebSocketTransport.connect(second.url); t.after(() => replay.close());
  const actual = []; for (const command of commands) actual.push(await replay.request(command.method, command.params));
  assert.deepEqual(actual, responses);
});
