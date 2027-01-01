import assert from "node:assert/strict";
import { test } from "node:test";
import { commandCapabilities, type SolidPattern, type SolidPatternLayout } from "@pamatcad/sdk";
import { startCore } from "../../support/core.js";
import { circle, rectangle, near, volume } from "../../support/extrude.js";
const rectangular = (count: number, length: number): SolidPatternLayout => ({
  type: "rectangular",
  mode: "spacing",
  directions: [{ axis: { type: "global", axis: "x" }, positive: { count, length } }],
});
test("solid pattern body placements, editing and eligibility", async (t) => {
  const { core, scene } = await startCore(t, "Pattern bodies");
  const block = await core.solid.extrude((await rectangle(scene, [0, 0], [4, 5])).profile, { length1: 2 });
  const source = { kind: "bodies" as const, bodies: block.newSolids };
  const command: SolidPattern = { sceneId: scene.id, source, layout: rectangular(2, 8) };
  const preview = await core.solid.pattern(command, { preview: true });
  assert.equal(preview.newSolids.length, 2);
  assert.equal((await scene.bodies.all()).length, 1);
  const evaluations = (await scene.cache.breakdown()).modelingEvaluations;
  const pattern = await core.solid.pattern(command);
  assert.equal((await scene.cache.breakdown()).modelingEvaluations, evaluations);
  assert.equal(pattern.newSolids.length, 2);
  for (const copy of pattern.newSolids) near(await volume(await scene.bodies.get(copy.id)), 40);
  const updated = { ...command, layout: rectangular(3, 8) };
  await core.solid.pattern(updated, { preview: true, editFeature: pattern.id });
  const editEvaluations = (await scene.cache.breakdown()).modelingEvaluations;
  const edited = await core.solid.pattern(updated, { editFeature: pattern.id });
  assert.equal((await scene.cache.breakdown()).modelingEvaluations, editEvaluations);
  assert.deepEqual(edited.newSolids.slice(0, 2), pattern.newSolids);
  assert.equal(commandCapabilities["solid.fillet"].supportsPatterns, false);
  assert.equal(commandCapabilities["solid.extrude"].supportsPatterns, true);
  await assert.rejects(
    core.solid.pattern({ ...command, source: { kind: "features", features: [pattern.id] } }),
    /support patterns/,
  );
  const circular = await core.solid.pattern(
    { ...command, layout: { type: "circular", axis: { type: "global", axis: "z" }, mode: "full", count: 3 } },
    { preview: true },
  );
  assert.equal(circular.newSolids.length, 3);
  const path = await scene.sketches.create(scene.construction.builtin.planes.xy);
  const line = await path.primitives.add("line", { from: [0, 0], to: [0, 40] });
  await path.complete();
  const along = await core.solid.pattern(
    {
      ...command,
      layout: {
        type: "line",
        path: { curves: [{ type: "sketch", curve: line.curves[0]! }] },
        distance: 15,
        count: 2,
        orientation: "tangent",
        mode: "spacing",
      },
    },
    { preview: true },
  );
  const proxy = await scene.getProxyFor(along.newSolids[1]!, { preview: true, revision: along.revision });
  near(Math.min(...proxy.positions.filter((_, i) => i % 3 === 1)), 30);
});
test("solid pattern auto-join preserves the source and cleans seams in every layout", async (t) => {
  const { core, scene } = await startCore(t, "Pattern auto-join");
  const block = await core.solid.extrude((await rectangle(scene, [0, 0], [4, 4])).profile, { length1: 2 });
  const body = await scene.bodies.get(block.newSolids[0]!.id);
  const other = await core.solid.extrude((await rectangle(scene, [5, 1], [6, 2])).profile, { length1: 3, mode: "newBody" });
  const sketch = await scene.sketches.create(scene.construction.builtin.planes.xy);
  const line = await sketch.primitives.add("line", { from: [0, 0], to: [0, 20] });
  await sketch.complete();
  const command: SolidPattern = {
    sceneId: scene.id, source: { kind: "bodies", bodies: block.newSolids }, autoJoin: true, layout: rectangular(2, 4),
  };
  await assert.rejects(core.solid.pattern({ ...command, source: { kind: "features", features: [block.id] } }), /auto-join/i);
  const circular = { type: "circular", mode: "full", axis: { type: "global", axis: "z" }, count: 3 } as const;
  const layouts: [SolidPatternLayout, number][] = [
    [command.layout, 96],
    [{ type: "line", path: { curves: [{ type: "sketch", curve: line.curves[0]! }] },
      mode: "spacing", orientation: "keep", count: 2, distance: 3 }, 80],
    [circular, 128],
  ];
  let editFeature: string | undefined;
  for (const [layout, expected] of layouts) {
    const preview = await core.solid.pattern({ ...command, layout }, { preview: true, editFeature });
    assert.deepEqual(preview.affectedSolids, block.newSolids);
    assert.deepEqual(preview.newSolids, []);
    const proxy = await scene.getProxyFor(body, { preview: true, revision: preview.revision });
    assert.equal(proxy.faces.length, 6);
    assert.equal(proxy.edges.length, 12);
    const pattern = await core.solid.pattern({ ...command, layout }, { editFeature });
    editFeature = pattern.id;
    assert.deepEqual(pattern.affectedSolids, block.newSolids);
    assert.deepEqual(pattern.newSolids, []);
    assert.equal((await scene.bodies.all()).length, 2);
    near(await volume(body), expected);
    near(await volume(await scene.bodies.get(other.newSolids[0]!.id)), 3);
    const keys = (await scene.getProxyFor(body)).faces.map(face => face.faceKeys).sort();
    assert.ok((await scene.timeline.replay({ branch: "main", after: null })).success);
    assert.deepEqual((await scene.getProxyFor(body)).faces.map(face => face.faceKeys).sort(), keys);
    const { scene: opened } = await core.scene.open((await scene.save()).file.base64);
    const restored = await opened.bodies.get(body.id);
    near(await volume(restored), expected);
    assert.deepEqual((await opened.getProxyFor(restored)).faces.map(face => face.faceKeys).sort(), keys);
    await opened.close();
  }
  const edgeOnly = await core.solid.pattern({ ...command, layout: { ...circular, count: 1 } }, { editFeature });
  assert.equal(edgeOnly.newSolids.length, 1);
  near(await volume(body), 32);
  const off = await core.solid.pattern({ ...command, autoJoin: false }, { editFeature });
  assert.equal(off.newSolids.length, 2);
  near(await volume(body), 32);
  const zero = await core.solid.pattern({ ...command, layout: rectangular(0, 4) }, { editFeature });
  assert.deepEqual(zero.newSolids, []);
  assert.deepEqual(zero.affectedSolids, []);
});
test("solid pattern auto-join handles copy-only groups and multiple sources", async (t) => {
  const { core, scene } = await startCore(t, "Pattern groups");
  const a = await core.solid.extrude((await rectangle(scene, [0, 0], [2, 2])).profile, { length1: 2 });
  const b = await core.solid.extrude((await rectangle(scene, [2, 0], [4, 2])).profile, { length1: 2, mode: "newBody" });
  const command: SolidPattern = {
    sceneId: scene.id, source: { kind: "bodies", bodies: [...b.newSolids, ...a.newSolids] },
    autoJoin: true, layout: rectangular(2, 10),
  };
  const groups = await core.solid.pattern(command);
  assert.equal(groups.newSolids.length, 2);
  assert.deepEqual(groups.affectedSolids, []);
  assert.equal((await scene.bodies.all()).length, 4);
  for (const copy of groups.newSolids) {
    near(await volume(await scene.bodies.get(copy.id)), 16);
    assert.equal((await scene.getProxyFor(copy)).faces.length, 6);
  }
  const editFeature = groups.id;
  const more = await core.solid.pattern({ ...command, layout: rectangular(3, 10) }, { editFeature });
  assert.deepEqual(more.newSolids.slice(0, 2), groups.newSolids);
  const fused = await core.solid.pattern({ ...command, layout: rectangular(2, 1) }, { editFeature });
  assert.deepEqual(fused.newSolids, []);
  assert.deepEqual(fused.removedSolids, b.newSolids);
  assert.deepEqual(fused.affectedSolids, a.newSolids);
  assert.equal((await scene.bodies.all()).length, 1);
  near(await volume(await scene.bodies.get(a.newSolids[0]!.id)), 24);
});
test("solid pattern auto-join leaves a coincident source unchanged", async (t) => {
  const { core, scene } = await startCore(t, "Coincident copies");
  const block = await core.solid.extrude((await rectangle(scene, [-2, -2], [2, 2])).profile, { length1: 2 });
  const result = await core.solid.pattern({
    sceneId: scene.id, source: { kind: "bodies", bodies: block.newSolids }, autoJoin: true,
    layout: { type: "circular", mode: "full", axis: { type: "global", axis: "z" }, count: 3 },
  });
  assert.deepEqual(result.newSolids, []);
  assert.deepEqual(result.affectedSolids, []);
  assert.deepEqual(await scene.bodies.all(), block.newSolids);
  near(await volume(await scene.bodies.get(block.newSolids[0]!.id)), 32);
});
test("solid patterns retain formulas and source geometry at zero copies", async (t) => {
  const { core, scene } = await startCore(t, "Pattern zero");
  const total = await scene.parameters.add({ name: "total", unit: "scalar", formula: "1" });
  const block = await core.solid.extrude((await rectangle(scene, [2, 0], [6, 5])).profile, { length1: 2 });
  const source = { kind: "bodies" as const, bodies: block.newSolids };
  const sketch = await scene.sketches.create(scene.construction.builtin.planes.xy);
  const line = await sketch.primitives.add("line", { from: [0, 0], to: [0, 40] });
  await sketch.complete();
  const count = "total - 1";
  const layouts: SolidPatternLayout[] = [
    { type: "rectangular", mode: "total", directions: [{ axis: { type: "global", axis: "x" }, positive: { count, length: 16 } }] },
    { type: "circular", mode: "partial", axis: { type: "global", axis: "z" }, count, startAngle: 90, endAngle: 180 },
    { type: "line", mode: "total", path: { curves: [{ type: "sketch", curve: line.curves[0]! }] }, count, distance: 20, orientation: "keep" },
  ];
  for (const layout of layouts) {
    const command = { sceneId: scene.id, source, layout };
    assert.deepEqual((await core.solid.pattern(command, { preview: true })).newSolids, []);
    assert.deepEqual((await core.solid.pattern(command)).newSolids, []);
  }
  for (const n of [-1, 1.5, 10001]) {
    await assert.rejects(core.solid.pattern({ sceneId: scene.id, source, layout: rectangular(n, 5) }), /count/);
  }
  for (const n of [3, 2, 1]) {
    await scene.parameters.update(total.id, { formula: String(n) });
    assert.equal((await scene.bodies.all()).length, 1 + 3 * (n - 1));
  }
  near(await volume(await scene.bodies.get(block.newSolids[0]!.id)), 40);
  const { scene: opened } = await core.scene.open((await scene.save()).file.base64);
  assert.equal((await opened.bodies.all()).length, 1);
  await opened.parameters.update(total.id, { formula: "3" });
  assert.ok((await opened.timeline.replay({ branch: "main", after: null })).success);
  const bodies = await opened.bodies.all();
  assert.equal(bodies.length, 7);
  for (const body of bodies) near(await volume(await opened.bodies.get(body.id)), 40);
  await opened.close();
});
test("editing a previewed pattern re-evaluates its dependent pattern", async (t) => {
  const { core, scene } = await startCore(t, "Pattern edit with dependent copy");
  const block = await core.solid.extrude((await rectangle(scene, [0, 0], [4, 5])).profile, { length1: 2 });
  const command: SolidPattern = {
    sceneId: scene.id, source: { kind: "bodies", bodies: block.newSolids }, layout: rectangular(1, 8),
  };
  const first = await core.solid.pattern(command);
  const second = await core.solid.pattern({ ...command, source: { kind: "bodies", bodies: first.newSolids } });
  const updated = { ...command, layout: rectangular(1, 12) };
  await core.solid.pattern(updated, { preview: true, editFeature: first.id });
  const evaluations = (await scene.cache.breakdown()).modelingEvaluations;
  await core.solid.pattern(updated, { editFeature: first.id });
  assert.equal((await scene.cache.breakdown()).modelingEvaluations, evaluations + 1);
  const proxy = await scene.getProxyFor(second.newSolids[0]!);
  near(Math.min(...proxy.positions.filter((_, i) => i % 3 === 0)), 20);
});
test("pattern Apply recomputes after changed inputs, a document revision or discard", async (t) => {
  const { core, scene } = await startCore(t, "Pattern preview lifetime");
  const block = await core.solid.extrude((await rectangle(scene, [0, 0], [4, 5])).profile, { length1: 2 });
  const command: SolidPattern = {
    sceneId: scene.id, source: { kind: "bodies", bodies: block.newSolids }, layout: rectangular(1, 8),
  };
  for (const change of ["inputs", "revision", "discard"] as const) {
    await core.solid.pattern(command, { preview: true });
    if (change === "discard") await scene.discardPreview();
    if (change === "revision") await scene.features.metadata(block.id, { name: "Original block", color: null });
    const evaluations = (await scene.cache.breakdown()).modelingEvaluations;
    const pattern = await core.solid.pattern(change === "inputs" ? { ...command, layout: rectangular(2, 8) } : command);
    assert.equal((await scene.cache.breakdown()).modelingEvaluations, evaluations + 1);
    assert.equal(pattern.newSolids.length, change === "inputs" ? 2 : 1);
  }
});
for (const mode of ["join", "cut"] as const)
  test("solid pattern repeats " + mode + " tool geometry on the current plate", async (t) => {
    const { core, scene } = await startCore(t, "Pattern " + mode);
    const plate = await core.solid.extrude((await rectangle(scene, [0, 0], [40, 10])).profile, {
      length1: 5,
    });
    const target = await scene.bodies.get(plate.newSolids[0]!.id);
    const boss = await core.solid.extrude((await rectangle(scene, [2, 2], [4, 5])).profile, {
      length1: mode === "join" ? 8 : 3,
      mode,
      targets: [target],
    });
    const command: SolidPattern = {
      sceneId: scene.id,
      source: { kind: "features", features: [boss.id] },
      layout: rectangular(2, 10),
    };
    await core.solid.pattern(command, { preview: true });
    const evaluations = (await scene.cache.breakdown()).modelingEvaluations;
    const pattern = await core.solid.pattern(command);
    assert.equal((await scene.cache.breakdown()).modelingEvaluations, evaluations);
    assert.deepEqual(pattern.affectedSolids, plate.newSolids);
    const expected = 2000 + (mode === "join" ? 1 : -1) * 54;
    near(await volume(target), expected);
    const empty = await core.solid.pattern({ ...command, layout: rectangular(0, 10) }, { editFeature: pattern.id });
    assert.deepEqual(empty.affectedSolids, []);
    near(await volume(target), 2000 + (mode === "join" ? 1 : -1) * 18);
    await core.solid.pattern(command, { editFeature: pattern.id });
    near(await volume(target), expected);
    await scene.timeline.replay({ branch: (await scene.timeline.status()).branch, after: null });
    near(await volume(target), expected);
    const reopened = await core.scene.open((await scene.save()).file.base64);
    near(await volume(await reopened.scene.bodies.get(target.id)), expected);
    const edited = await core.solid.pattern(
      { ...command, sceneId: reopened.scene.id, layout: rectangular(3, 10) },
      { editFeature: pattern.id },
    );
    assert.equal(edited.id, pattern.id);
    near(await volume(await reopened.scene.bodies.get(target.id)), 2000 + (mode === "join" ? 1 : -1) * 72);
    await reopened.scene.close();
  });
test("connected pattern Join sources preserve copied face identities on replay", async (t) => {
  const { core, scene } = await startCore(t, "Pattern joined seed");
  const plate = await core.solid.extrude((await rectangle(scene, [0, 0], [30, 10])).profile, { length1: 2 });
  const body = await scene.bodies.get(plate.newSolids[0]!.id);
  const parameters = { start: { type: "offset" as const, offset: 2 }, length1: 2, mode: "join" as const, targets: [body] };
  const first = await core.solid.extrude((await rectangle(scene, [1, 2], [4, 4])).profile, parameters);
  const second = await core.solid.extrude((await rectangle(scene, [3, 2], [6, 4])).profile, parameters);
  const command: SolidPattern = { sceneId: scene.id, source: { kind: "features", features: [first.id, second.id] }, layout: rectangular(2, 10) };
  const preview = await core.solid.pattern(command, { preview: true });
  assert.deepEqual(preview.affectedSolids, plate.newSolids);
  const feature = await core.solid.pattern(command);
  near(await volume(body), 660);
  assert.equal(feature.operation.type, "pattern");
  if (feature.operation.type !== "pattern") throw Error("Expected pattern");
  for (const id of [first.id, second.id]) {
    assert.ok(feature.operation.faceOrigins.some(origin => origin.startsWith(id + "/")));
  }
  const keys = (await scene.getProxyFor(body)).faces.map(face => face.faceKeys).sort();
  await scene.timeline.replay({ branch: (await scene.timeline.status()).branch, after: null });
  assert.deepEqual((await scene.getProxyFor(body)).faces.map(face => face.faceKeys).sort(), keys);
  const opened = await core.scene.open((await scene.save()).file.base64);
  const restored = await opened.scene.bodies.get(body.id);
  near(await volume(restored), 660);
  assert.deepEqual((await opened.scene.getProxyFor(restored)).faces.map(face => face.faceKeys).sort(), keys);
  await opened.scene.close();
});

test("later Join sources cannot bridge an earlier disconnected pattern", async (t) => {
  const { core, scene } = await startCore(t, "Pattern ordered Join");
  const plate = await core.solid.extrude((await rectangle(scene, [0, 0], [30, 10])).profile, { length1: 2 });
  const body = await scene.bodies.get(plate.newSolids[0]!.id);
  const joinAt = (offset: number) => ({ start: { type: "offset" as const, offset }, length1: 2, mode: "join" as const, targets: [body] });
  await core.solid.extrude((await rectangle(scene, [1, 2], [2, 4])).profile, joinAt(2));
  const top = await core.solid.extrude((await rectangle(scene, [1, 2], [4, 4])).profile, joinAt(4));
  const foot = await core.solid.extrude((await rectangle(scene, [2, 2], [4, 4])).profile, joinAt(2));
  const before = await volume(body);
  await assert.rejects(core.solid.pattern({
    sceneId: scene.id, source: { kind: "features", features: [top.id, foot.id] }, layout: rectangular(2, 10),
  }), /connect to a target/);
  near(await volume(body), before);
});

test("pattern Join preserves a single boss across contact and overlapping spacing", async (t) => {
  const { core, scene } = await startCore(t, "Pattern Join contact");
  const plate = await core.solid.extrude((await rectangle(scene, [0, 0], [30, 10])).profile, { length1: 2 });
  const body = await scene.bodies.get(plate.newSolids[0]!.id);
  const boss = await core.solid.extrude((await rectangle(scene, [1, 2], [5, 6])).profile, {
    length1: 2, start: { type: "offset", offset: 2 }, mode: "join", targets: [body],
  });
  const command: SolidPattern = {
    sceneId: scene.id, source: { kind: "features", features: [boss.id] }, layout: rectangular(2, 4),
  };
  const joined = await core.solid.pattern(command);
  assert.deepEqual(joined.affectedSolids, plate.newSolids);
  near(await volume(body), 696);
  const keys = (await scene.getProxyFor(body)).faces.map(face => face.faceKeys).sort();
  await core.solid.pattern({ ...command, layout: rectangular(2, 2) }, { editFeature: joined.id });
  near(await volume(body), 664);
  await core.solid.pattern(command, { editFeature: joined.id });
  await scene.timeline.replay({ branch: (await scene.timeline.status()).branch, after: boss.id });
  near(await volume(body), 696);
  assert.deepEqual((await scene.getProxyFor(body)).faces.map(face => face.faceKeys).sort(), keys);
});

test("pattern Join removes tile seams within the modeling tolerance", async (t) => {
  const { core, scene } = await startCore(t, "Pattern joined tile seams");
  const plate = await core.solid.extrude((await rectangle(scene, [0, -2], [21, 10])).profile, { length1: 2 });
  const ref = plate.newSolids[0]!;
  const body = await scene.bodies.get(ref.id);
  const tile = await core.solid.extrude((await rectangle(scene, [1, 1], [5, 5])).profile, {
    length1: 2, start: { type: "offset", offset: 2 }, mode: "join", targets: [body],
  });
  const direction = await scene.sketches.create(scene.construction.builtin.planes.xy);
  // Eight millimeters of travel moves the last copy only 4e-8 mm sideways.
  const line = await direction.primitives.add("line", { from: [0, 0], to: [1, 5e-9] });
  await direction.complete();
  const axis = await scene.construction.create({
    type: "twoPointAxis",
    points: [{ type: "sketch", point: line.points[0]! }, { type: "sketch", point: line.points[1]! }],
  });
  assert.ok("id" in axis);
  const command: SolidPattern = {
    sceneId: scene.id, source: { kind: "features", features: [tile.id] },
    layout: {
      type: "rectangular", mode: "spacing", directions: [{
        axis: { type: "construction", axis: { sceneId: scene.id, id: axis.id } },
        positive: { count: 2, length: 4 },
      }],
    },
  };
  const before = await scene.getProxyFor(ref);
  const seedWall = (await Promise.all((await body.faces.all()).map(async face => ({
    face, properties: await body.faces.properties(face),
  })))).find(({ properties: { centroid } }) => Math.abs(centroid[1] - 1) < 1e-6 && Math.abs(centroid[2] - 3) < 1e-6);
  assert.ok(seedWall);
  const preview = await core.solid.pattern(command, { preview: true });
  assert.deepEqual(preview.affectedSolids, [ref]);
  const mesh = await scene.getProxyFor(ref, { preview: true, revision: preview.revision });
  assert.equal(mesh.faces.length, 11);
  assert.equal(mesh.edges.length, 24, "Tile boundaries must not split the straight wall edges");
  assert.equal((await scene.getProxyFor(ref)).revision, before.revision);
  await core.solid.pattern(command);
  const current = await scene.getProxyFor(ref);
  const walls = (await Promise.all((await body.faces.all()).map(face => body.faces.properties(face))))
    .filter(face => face.surface === "plane" && Math.abs(face.centroid[2] - 3) < 1e-6);
  assert.equal(walls.length, 4);
  assert.deepEqual(walls.map(face => Math.round(face.areaMm2)).sort((a, b) => a - b), [8, 8, 24, 24]);
  near((await body.faces.properties(seedWall.face)).areaMm2, 24);
  near(await volume(body), 600, 1e-5);
  const keys = current.faces.map(face => face.faceKeys).sort();
  assert.equal((await scene.timeline.replay({ branch: "main", after: axis.id })).success, true);
  const replayed = await scene.getProxyFor(ref);
  assert.deepEqual(replayed.faces.map(face => face.faceKeys).sort(), keys);
  assert.equal(replayed.edges.length, 24);
  const { scene: reopened } = await core.scene.open((await scene.save()).file.base64);
  const saved = await reopened.getProxyFor({ ...ref, sceneId: reopened.id });
  assert.deepEqual(saved.faces.map(face => face.faceKeys).sort(), keys);
  assert.equal(saved.edges.length, 24);
  near((await (await reopened.bodies.get(ref.id)).faces.properties({ ...seedWall.face, sceneId: reopened.id })).areaMm2, 24);
  await reopened.close();
});

test("pattern Join retains intersections between overlapping cylindrical bosses", async (t) => {
  const { core, scene } = await startCore(t, "Pattern intersecting cylinders");
  const plate = await core.solid.extrude((await rectangle(scene, [0, 0], [30, 10])).profile, { length1: 2 });
  const body = await scene.bodies.get(plate.newSolids[0]!.id);
  const radius = 3, spacing = 4;
  const boss = await core.solid.extrude((await circle(scene, radius, [5, 5])).profile, {
    length1: 2, start: { type: "offset", offset: 2 }, mode: "join", targets: [body],
  });
  await core.solid.pattern({
    sceneId: scene.id, source: { kind: "features", features: [boss.id] }, layout: rectangular(2, spacing),
  });
  const lens = 2 * radius ** 2 * Math.acos(spacing / (2 * radius)) - spacing * Math.sqrt(radius ** 2 - (spacing / 2) ** 2);
  near(await volume(body), 600 + 2 * (3 * Math.PI * radius ** 2 - 2 * lens));
});

test("a combined seed cannot hide a Join whose copies add no material", async (t) => {
  const { core, scene } = await startCore(t, "Pattern covered Join");
  const plate = await core.solid.extrude((await rectangle(scene, [0, 0], [30, 10])).profile, { length1: 2 });
  const body = await scene.bodies.get(plate.newSolids[0]!.id);
  const raised = { start: { type: "offset" as const, offset: 2 }, length1: 2, mode: "join" as const, targets: [body] };
  await core.solid.extrude((await rectangle(scene, [10, 4], [28, 6])).profile, raised);
  const first = await core.solid.extrude((await rectangle(scene, [1, 2], [4, 4])).profile, raised);
  const covered = await core.solid.extrude((await rectangle(scene, [1, 4], [4, 6])).profile, raised);
  const before = await volume(body);
  await assert.rejects(core.solid.pattern({
    sceneId: scene.id, source: { kind: "features", features: [first.id, covered.id] }, layout: rectangular(2, 10),
  }), /neither adds material/);
  near(await volume(body), before);
});

test("solid pattern Intersect trims the current body with all repeated tools together", async (t) => {
  const { core, scene } = await startCore(t, "Pattern Intersect");
  const base = await core.solid.extrude((await rectangle(scene, [0, 0], [20, 5])).profile, { length1: 2 });
  const body = await scene.bodies.get(base.newSolids[0]!.id);
  const keep = await core.solid.extrude((await rectangle(scene, [0, 0], [10, 5])).profile, {
    length1: 2,
    mode: "intersect",
    targets: [body],
  });
  near(await volume(body), 100);
  await core.solid.pattern({
    sceneId: scene.id,
    source: { kind: "features", features: [keep.id] },
    layout: rectangular(2, 2),
  });
  near(await volume(body), 80);
});
test("solid pattern mixes features in timeline order and reuses Auto's resolved mode", async (t) => {
  const { core, scene } = await startCore(t, "Pattern Auto");
  const seed = await core.solid.extrude((await rectangle(scene, [0, 0], [6, 6])).profile, { length1: 5 });
  const cut = await core.solid.extrude((await rectangle(scene, [2, 2], [4, 4])).profile, {
    length1: 5,
    mode: "auto",
  });
  const pattern = await core.solid.pattern({
    sceneId: scene.id,
    source: { kind: "features", features: [cut.id, seed.id] },
    layout: rectangular(2, 10),
  });
  assert.equal(pattern.newSolids.length, 2);
  for (const copy of pattern.newSolids) near(await volume(await scene.bodies.get(copy.id)), 160);
  near(await volume(await scene.bodies.get(seed.newSolids[0]!.id)), 160);
});
test(
  "solid pattern public commands replay through a native CLI server",
  { skip: process.env.PAMATCAD_TEST_RUNTIME === "wasm" },
  async (t) => {
    const { Core, WebSocketTransport } = await import("@pamatcad/sdk");
    const { url } = await startCore(t, "Solid pattern CLI");
    const transport = await WebSocketTransport.connect(url);
    const recorded: {
      method: import("@pamatcad/sdk").Method;
      params: import("@pamatcad/sdk").Parameters<import("@pamatcad/sdk").Method>;
      result: unknown;
    }[] = [];
    const core = new Core({
      async request(method, params) {
        const result = await transport.request(method, params);
        recorded.push(structuredClone({ method, params, result }));
        return result;
      },
      close() {
        transport.close();
      },
    });
    t.after(() => core.close());
    const scene = await core.scene.create("Replay pattern");
    const seed = await core.solid.extrude((await rectangle(scene, [0, 0], [2, 4])).profile, { length1: 5 });
    const empty = await core.solid.pattern({
      sceneId: scene.id,
      source: { kind: "features", features: [seed.id] },
      layout: rectangular(0, 6),
    });
    assert.deepEqual(empty.newSolids, []);
    const f = await core.solid.pattern({
      sceneId: scene.id,
      source: { kind: "features", features: [seed.id] },
      layout: rectangular(3, 6),
    }, { editFeature: empty.id });
    near(await volume(await scene.bodies.get(f.newSolids[0]!.id)), 40);
    await core.solid.pattern({
      sceneId: scene.id, source: { kind: "bodies", bodies: seed.newSolids },
      layout: rectangular(2, 2), autoJoin: true,
    });
    near(await volume(await scene.bodies.get(seed.newSolids[0]!.id)), 120);
    const other = await startCore(t, "Solid pattern CLI"),
      replay = await WebSocketTransport.connect(other.url);
    t.after(() => replay.close());
    for (const { method, params, result } of recorded)
      assert.deepEqual(await replay.request(method, params), result);
  },
);
test("solid pattern copies revolved and swept tools and follows source edits", async (t) => {
  const { core, scene } = await startCore(t, "Pattern generators");
  const { profile } = await rectangle(scene, [0, 0], [2, 4]);
  const revolved = await core.solid.revolve(profile, { type: "global", axis: "y" });
  const section = await rectangle(scene, [5, 0], [7, 2]);
  const spine = await scene.sketches.create(scene.construction.builtin.planes.xz);
  const line = await spine.primitives.add("line", { from: [0, 0], to: [0, 6] });
  await spine.complete();
  const sweep = await core.solid.sweep(section.profile, {
    curves: [{ type: "sketch", curve: line.curves[0]! }],
  });
  const args: SolidPattern = {
    sceneId: scene.id,
    source: { kind: "features", features: [revolved.id, sweep.id] },
    layout: rectangular(1, 20),
  };
  const pattern = await core.solid.pattern(args);
  const [a, b] = await Promise.all(pattern.newSolids.map((ref) => scene.bodies.get(ref.id)));
  near(await volume(a!), 16 * Math.PI);
  near(await volume(b!), 24);
  await core.solid.revolve(
    profile,
    { type: "global", axis: "y" },
    { extent: { type: "partial", angle1: 180 } },
    { editFeature: revolved.id },
  );
  near(await volume(a!), 8 * Math.PI);
  near(await volume(b!), 24);
  const { unzipSync, zipSync } = await import("fflate");
  const files = unzipSync(Buffer.from((await scene.save()).file.base64, "base64"));
  delete files["scene.json"];
  const opened = await core.scene.open(Buffer.from(zipSync(files)).toString("base64"));
  assert.equal(opened.rebuilt, true);
  near(await volume(await opened.scene.bodies.get(a!.id)), 8 * Math.PI);
  await opened.scene.close();
});
test("solid pattern signed grid coordinates, circular endpoints and closed path seam", async (t) => {
  const { core, scene } = await startCore(t, "Pattern positions");
  const base = await core.solid.extrude((await rectangle(scene, [1, 1], [2, 3])).profile, { length1: 2 });
  const source = { kind: "bodies" as const, bodies: base.newSolids };
  const preview = (layout: SolidPatternLayout) =>
    core.solid.pattern({ sceneId: scene.id, source, layout }, { preview: true });
  const grid = await preview({
    type: "rectangular",
    mode: "total",
    directions: [
      {
        axis: { type: "global", axis: "x" },
        positive: { count: 2, length: 8 },
        negative: { count: 1, length: 3 },
      },
      { axis: { type: "global", axis: "y" }, reverse: true, positive: { count: 1, length: 5 } },
    ],
  });
  assert.equal(grid.newSolids.length, 7);
  const corners = await Promise.all(
    grid.newSolids.map(async (b) => {
      const mesh = await scene.getProxyFor(b, { preview: true, revision: grid.revision });
      return [0, 1].map((axis) => Math.min(...mesh.positions.filter((_, i) => i % 3 === axis))).join(",");
    }),
  );
  assert.deepEqual(new Set(corners), new Set(["1,-4", "5,1", "5,-4", "9,1", "9,-4", "-2,1", "-2,-4"]));
  const circle = await preview({
    type: "circular",
    mode: "partial",
    axis: { type: "global", axis: "z" },
    startAngle: 0,
    endAngle: -180,
    count: 3,
  });
  assert.equal(circle.newSolids.length, 2);
  const ring = await scene.sketches.create(scene.construction.builtin.planes.xy);
  const curve = await ring.primitives.add("circle", { center: [0, 0], diameter: 10 });
  await ring.complete();
  const path = { curves: [{ type: "sketch" as const, curve: curve.curves[0]! }] };
  const closed = await preview({
    type: "line",
    mode: "total",
    orientation: "tangent",
    count: 2,
    distance: 10 * Math.PI,
    path,
  });
  assert.equal(closed.newSolids.length, 1);
  const mesh = await scene.getProxyFor(closed.newSolids[0]!, { preview: true, revision: closed.revision });
  near(Math.min(...mesh.positions.filter((_, i) => i % 3 === 2)), 0);
  await assert.rejects(
    preview({ type: "line", mode: "total", orientation: "keep", count: 2, distance: 50, path }),
    /exceeds/,
  );
});
