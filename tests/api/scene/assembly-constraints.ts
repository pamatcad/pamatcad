import assert from "node:assert/strict";
import { test } from "node:test";
import { unzipSync, zipSync } from "fflate";
import type { AlignReference, PartDatum, Scene } from "@pamatcad/sdk";
import { startCore } from "../../support/core.js";
import { block, near } from "../../support/extrude.js";

type Constraint = Parameters<Scene["assembly"]["constraint"]>[0];
const datum = (datum: PartDatum, ...path: string[]): AlignReference => ({ path, geometry: { type: "datum", datum } });

async function preview(scene: Scene, part: string, input: Constraint, freedoms: number) {
  const result = await scene.assembly.constraint({ ...input, preview: true });
  assert.ok("revision" in result);
  const op = result.operation;
  assert.equal(op.type, "assemblyConstraint");
  assert.ok(op.result);
  assert.equal(op.result.freedoms, freedoms, JSON.stringify(input));
  return op.result.placements["|" + part] ?? (await scene.parts.list()).instances[part]!.placement;
}

test("assembly constraint previews project the selected supports and preserve remaining mobility", async t => {
  const { core, scene } = await startCore(t, "Constraint mobility");
  const { ref } = await block(core, scene, 0, 10);
  const part = await scene.parts.apply({ type: "create", name: "Tab", parent: null, frame: { type: "parent" }, objects: [ref.id] });
  assert.ok("id" in part);
  await scene.parts.apply({ type: "place", instances: [part.id], copy: false,
    transform: { type: "move", translation: [3, 4, 5], rotation: [0, 0, 0] } });
  const point = datum("point", part.id), line = datum("z", part.id), face = datum("xy", part.id);
  const p = datum("point"), z = datum("z"), xy = datum("xy");
  const before = await scene.parts.list();
  const check = (input: Constraint, freedoms: number) => preview(scene, part.id, input, freedoms);

  const coincident = await check({ type: "coincident", a: point, b: p }, 3);
  near(Math.hypot(...coincident.map(r => r[3])), 0);
  const onLine = await check({ type: "pointOnLine", a: point, b: z }, 4);
  near(Math.hypot(onLine[0][3], onLine[1][3]), 0);
  near(onLine[2][3], 5);
  near((await check({ type: "pointOnPlane", a: point, b: xy, offset: -2 }, 5))[2][3], -2);
  const inPlane = await check({ type: "lineInPlane", a: line, b: xy, offset: 1 }, 4);
  near(inPlane[2][3], 1);
  near(inPlane[2][2], 0);
  near((await check({ type: "parallel", a: line, b: xy }, 5))[2][2], 0);
  near((await check({ type: "parallel", a: line, b: z, flip: true }, 4))[2][2], -1);
  near((await check({ type: "perpendicular", a: line, b: z }, 5))[2][2], 0);
  near((await check({ type: "perpendicular", a: line, b: xy }, 4))[2][2], 1);
  const mate = await check({ type: "mate", a: face, b: xy, offset: 2 }, 3);
  near(mate[2][2], -1);
  near(mate[2][3], 2);
  near((await check({ type: "flush", a: face, b: xy }, 3))[2][2], 1);
  near((await check({ type: "orientation", a: datum("frame", part.id), b: datum("frame"), flip: true }, 3))[2][2], -1);
  const center = await check({ type: "profileCenter", a: face, b: xy, lockRotation: true, offset: 3 }, 0);
  near(Math.hypot(center[0][3], center[1][3]), 0);
  near(center[2][3], 3);
  for (const angle of [0, 0.001, 60, 90, 180]) {
    const m = await check({ type: "angle", a: line, b: z, angle }, angle % 180 ? 5 : 4);
    near(m[2][2], Math.cos(angle * Math.PI / 180));
  }
  for (const offset of [0, 0.001, 7]) {
    const m = await check({ type: "distance", a: point, b: p, offset }, offset ? 5 : 3);
    near(Math.hypot(...m.map(row => row[3])), offset);
  }
  const radial = await check({ type: "distance", a: line, b: z, offset: 10 }, 3);
  near(Math.hypot(radial[0][3], radial[1][3]), 10);
  near((await check({ type: "distance", a: face, b: p, offset: -2 }, 5))[2][3], 2);

  for (const invalid of [
    { type: "angle", a: line, b: z, angle: -1 }, { type: "angle", a: line, b: z, angle: 190 },
    { type: "angle", a: line, b: z, angle: "3 mm" }, { type: "distance", a: point, b: p, offset: -1 },
    { type: "pointOnPlane", a: line, b: xy }, { type: "coaxial", a: point, b: z },
    { type: "coincident", a: point, b: p, c: p }, { type: "midpoint", a: point, b: p },
    { type: "orientation", a: face, b: xy }, { type: "flush", a: face, b: xy, lockRotation: true },
    { type: "parallel", a: line, b: z, offset: 1 }, { type: "coincident", a: point, b: p, flip: true },
  ] satisfies Constraint[]) await assert.rejects(scene.assembly.constraint(invalid));
  await scene.discardPreview();
  assert.deepEqual(await scene.parts.list(), before);
});

test("assembly coaxial, seat and spin lock compose through edits, suppression, replay and reopening", async t => {
  const { core, scene } = await startCore(t, "Constrained shaft");
  const { ref, body } = await block(core, scene, 0, 10);
  const part = await scene.parts.apply({ type: "create", name: "Shaft", parent: null, frame: { type: "parent" }, objects: [ref.id] });
  assert.ok("id" in part);
  const axis = { type: "coaxial", a: datum("z", part.id), b: datum("z") } as const;
  const seat = { type: "flush", a: datum("xy", part.id), b: datum("xy") } as const;
  const align = await scene.assembly.constraint(axis);
  assert.ok("id" in align && align.operation.type === "assemblyConstraint");
  assert.equal(align.operation.result?.freedoms, 2);
  const seated = await scene.assembly.constraint({ ...seat, offset: "2 mm + 1 mm" });
  assert.ok("id" in seated && seated.operation.type === "assemblyConstraint");
  assert.equal(seated.operation.result?.freedoms, 1);
  const height = async (s = scene) => (await s.parts.list()).instances[part.id]!.placement[2][3];
  near(await height(), 3);
  await preview(scene, part.id, { ...seat, offset: 3 }, 1);
  await scene.discardPreview();
  await assert.rejects(scene.assembly.constraint({ ...seat, offset: 7 }), /constraint|conflict|reach/i);
  near(await height(), 3);
  await scene.assembly.constraint({ ...seat, offset: 8, editFeature: seated.id });
  near(await height(), 8);
  await scene.history.undo();
  near(await height(), 3);
  await scene.history.redo();
  near(await height(), 8);
  await scene.assembly.constraint({ ...seat, suppressed: true, editFeature: seated.id });
  near(await height(), 0);
  await scene.history.undo();
  near(await height(), 8);
  const locked = await scene.assembly.constraint({ ...axis, lockRotation: true, editFeature: align.id });
  assert.ok("id" in locked);
  await preview(scene, part.id, { ...axis, lockRotation: true }, 0);
  await scene.discardPreview();
  near((await body.properties()).volume.value, 1000);
  const saved = (await scene.save()).file.base64;
  const files = unzipSync(Buffer.from(saved, "base64"));
  delete files["scene.json"];
  for (const bytes of [saved, Buffer.from(zipSync(files)).toString("base64")]) {
    const { scene: restored } = await core.scene.open(bytes);
    try {
      near(await height(restored), 8);
      const replay = await restored.timeline.replay({ branch: (await restored.timeline.status()).branch, after: null });
      assert.ok(replay.success, JSON.stringify(replay.diagnostics));
      near(await height(restored), 8);
    } finally { await restored.close(); }
  }
});

test("assembly seats, width, midpoints and symmetry preserve the chosen geometry", async t => {
  const { core, scene } = await startCore(t, "Width and symmetry");
  const { ref, profile, feature } = await block(core, scene, 0, 10);
  const end = await feature.faces.endCap1({ profile }).only();
  const start = await feature.faces.startCap({ profile })!.only();
  const part = await scene.parts.apply({ type: "create", name: "Tab", parent: null, frame: { type: "parent" }, objects: [ref.id] });
  assert.ok("id" in part);
  const top: AlignReference = { path: [part.id], geometry: { type: "plane", plane: end } };
  const bottom: AlignReference = { path: [part.id], geometry: { type: "plane", plane: start } };
  const xy = datum("xy");
  const support = await scene.construction.create({ type: "offsetPlane", support: scene.construction.builtin.planes.xy, offset: 30 });
  assert.ok("id" in support);
  const wall: AlignReference = { geometry: { type: "plane", plane: { sceneId: scene.id, id: support.id } } };
  const check = (input: Constraint, freedoms: number) => preview(scene, part.id, input, freedoms);
  const width = { type: "width", a: bottom, b: top, c: xy, d: wall } as const;
  near((await check(width, 3))[2][3], 10);
  near((await check({ ...width, a: top, b: bottom, offset: 3 }, 3))[2][3], 13);
  await assert.rejects(scene.assembly.constraint({ ...width, offset: 11 }), /fit/i);
  await assert.rejects(scene.assembly.constraint({ ...width, d: xy }), /distinct/i);
  await assert.rejects(scene.assembly.constraint({ ...width, d: datum("yz") }), /parallel/i);
  const insert = { type: "insert", a: datum("z", part.id), b: datum("z"), c: top, d: wall } as const;
  near((await check(insert, 1))[2][3], 20);
  near((await check({ ...insert, flip: true, lockRotation: true, offset: 2 }, 0))[2][3], 42);
  await assert.rejects(scene.assembly.constraint({ ...insert, c: datum("xz", part.id) }), /seat/i);
  await assert.rejects(scene.assembly.constraint({ ...insert, d: undefined }), /reference/i);

  const sketch = await scene.sketches.create(scene.construction.builtin.planes.xy);
  const { points } = await sketch.primitives.add("line", { from: [2, 0], to: [12, 0] });
  await sketch.complete();
  const point = (index: number): AlignReference => ({ geometry: { type: "point", point: { type: "sketch", point: points[index]! } } });
  const a = datum("point", part.id);
  near((await check({ type: "midpoint", a, b: point(0), c: point(1) }, 3))[0][3], 7);
  near((await check({ type: "symmetry", a, b: point(1), c: datum("yz") }, 3))[0][3], -12);
  near((await check({ type: "symmetry", a: datum("xy", part.id), b: wall, c: xy }, 3))[2][3], -30);
  const axis = await check({ type: "symmetry", a: datum("z", part.id), b: datum("x"), c: datum("yz") }, 2);
  near(Math.abs(axis[0][2]), 1);
  await scene.discardPreview();
});

test("distance and angle limits permit reversal at a stop and retain formula bindings", async t => {
  const { core, scene } = await startCore(t, "Constraint limits");
  const { ref } = await block(core, scene, 0, 10);
  const part = await scene.parts.apply({ type: "create", name: "Guide", parent: null, frame: { type: "parent" }, objects: [ref.id] });
  assert.ok("id" in part);
  const angle = { type: "angle", a: datum("z", part.id), b: datum("z") } as const;
  const distance = { type: "distance", a: datum("point", part.id), b: datum("xy") } as const;
  const check = (input: Constraint, freedoms: number) => preview(scene, part.id, input, freedoms);
  near((await check({ ...angle, minAngle: 60, maxAngle: 80 }, 6))[2][2], 0.5);
  near((await check({ ...angle, minAngle: 60, maxAngle: 60 }, 5))[2][2], 0.5);
  near((await check({ ...angle, maxAngle: 0 }, 4))[2][2], 1);
  near((await check({ ...distance, minDistance: -3, maxDistance: 1 }, 6))[2][3], 0);
  near((await check({ ...distance, maxDistance: -3 }, 6))[2][3], -3);
  near((await check({ ...distance, minDistance: 2, maxDistance: 2 }, 5))[2][3], 2);
  await scene.discardPreview();
  for (const invalid of [
    { ...angle, minAngle: 90, maxAngle: 15 }, { ...angle, minAngle: -5 },
    { ...angle, maxAngle: 181 }, { ...angle, maxAngle: 30, angle: 5 },
    { ...distance, minDistance: 5, maxDistance: 1 }, { ...distance, minDistance: 2, offset: 2 },
    { ...distance, minAngle: 30 }, { ...angle, minDistance: 2 },
  ]) await assert.rejects(scene.assembly.constraint(invalid));

  const stop = await scene.parameters.add({ name: "lower_stop", unit: "mm", formula: "2" });
  await scene.assembly.constraint({ ...distance, minDistance: "lower_stop", maxDistance: 10 });
  const height = async () => (await scene.parts.list()).instances[part.id]!.placement[2][3];
  near(await height(), 2);
  await scene.parameters.update(stop.id, { name: "bottom", formula: "3" });
  near(await height(), 3);
  const travel = (z: number, reach: "exact" | "stopAtBoundary") => scene.assembly.move({
    paths: [[part.id]], translation: [0, 0, z], rotation: [0, 0, 0], collision: { mode: "off" }, reach,
  });
  await assert.rejects(travel(12, "exact"));
  near(await height(), 3);
  await travel(12, "stopAtBoundary");
  near(await height(), 10);
  await travel(-1, "exact");
  near(await height(), 9);
});

test("assembly Move finds the first excluded point distance between clear endpoints", async t => {
  const { core, scene } = await startCore(t, "Distance crossing");
  const { ref } = await block(core, scene, 0, 10);
  const part = await scene.parts.apply({ type: "create", name: "Guide", parent: null, frame: { type: "parent" }, objects: [ref.id] });
  assert.ok("id" in part);
  await scene.parts.apply({ type: "place", instances: [part.id], copy: false,
    transform: { type: "move", translation: [0, 0, -10], rotation: [0, 0, 0] } });
  await scene.assembly.constraint({ type: "distance", a: datum("point", part.id), b: datum("point"), minDistance: 5 });
  const move = (dz: number, reach: "exact" | "stopAtBoundary") => scene.assembly.move({
    paths: [[part.id]], translation: [0, 0, dz], rotation: [0, 0, 0], collision: { mode: "off" }, reach,
  });
  const height = async () => (await scene.parts.list()).instances[part.id]!.placement[2][3];
  await assert.rejects(move(40, "exact"));
  near(await height(), -10);
  await move(40, "stopAtBoundary");
  near(await height(), -5);
  await move(-1, "exact");
  near(await height(), -6);
});

test("assembly Move and Drive cannot skip a geometric angle stop on a full turn", async t => {
  const { core, scene } = await startCore(t, "Angle crossing");
  const { ref } = await block(core, scene, 0, 10);
  const part = await scene.parts.apply({ type: "create", name: "Arm", parent: null, frame: { type: "parent" }, objects: [ref.id] });
  assert.ok("id" in part);
  await scene.assembly.constraint({ type: "angle", a: datum("x", part.id), b: datum("x"), maxAngle: 90 });
  const move = (reach: "exact" | "stopAtBoundary") => scene.assembly.move({
    paths: [[part.id]], translation: [0, 0, 0], rotation: [0, 0, 360], collision: { mode: "off" }, reach,
  });
  const sine = async () => (await scene.parts.list()).instances[part.id]!.placement[1][0];
  await assert.rejects(move("exact"));
  await move("stopAtBoundary");
  near(await sine(), 1);
  await scene.history.undo();
  near(await sine(), 0);
  const hinge = await scene.assembly.joint({ type: "revolute", a: datum("frame", part.id), b: datum("frame") });
  assert.ok("id" in hinge);
  const drive = (angle: number, reach: "exact" | "stopAtBoundary") => scene.assembly.drive({
    joint: hinge.id, axis: "rz", angle, collision: { mode: "off" }, reach,
  });
  await assert.rejects(drive(-360, "exact"));
  await drive(-360, "stopAtBoundary");
  near(await sine(), -1);
  await drive(0, "exact");
  near(await sine(), 0);
});
