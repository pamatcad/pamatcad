import assert from "node:assert/strict";
import {test} from "node:test";
import type {AlignReference, AssemblyResult, Scene} from "@pamatcad/sdk";
import {startCore} from "../../support/core.js";
import {near} from "../../support/extrude.js";

async function part(scene: Scene, name: string) {
  const plane = await scene.construction.create({
    type: "offsetPlane", support: scene.construction.builtin.planes.xy, offset: 0,
  });
  assert.ok("id" in plane);
  const p = await scene.parts.apply({type: "create", objects: [plane.id], name, parent: null});
  assert.ok("id" in p);
  return p.id;
}

const frame = (...path: string[]): AlignReference => ({path, geometry: {type: "datum", datum: "frame"}});

async function wheel(scene: Scene, name: string, reference = frame(), max?: number) {
  const id = await part(scene, name);
  const joint = await scene.assembly.joint({
    type: "revolute", a: frame(id), b: reference, coordinates: max === undefined ? undefined : {rz: {max}},
  });
  assert.ok("id" in joint);
  return joint.id;
}

test("Motion Link preserves signed winding, phase and back-drive across a parameter rename and replay", async t => {
  const {scene, core} = await startCore(t, "Rotational transmission");
  const driver = await wheel(scene, "Motor"), follower = await wheel(scene, "Output");
  const ratio = await scene.parameters.add({name: "reduction", unit: "scalar", formula: "2"});
  const link = {driver, follower, ratio: "-1 / reduction", phase: "15 deg"};
  const preview = await scene.assembly.motionLink({...link, preview: true});
  assert.equal(preview.operation.type, "assemblyMotionLink");
  assert.equal(preview.operation.result!.freedoms, 1);
  await scene.discardPreview();
  assert.equal((await scene.assembly.inspect()).freedoms, 2);
  await scene.assembly.motionLink(link);
  await scene.assembly.drive({joint: driver, axis: "rz", angle: 900});
  near((await scene.assembly.inspect()).coordinates[follower]!.rz!, -435);
  await scene.parameters.update(ratio.id, {name: "gearing", formula: "4"});
  near((await scene.assembly.inspect()).coordinates[follower]!.rz!, -210);
  await scene.assembly.drive({joint: follower, axis: "rz", angle: 105});
  near((await scene.assembly.inspect()).coordinates[driver]!.rz!, -360);
  await scene.history.undo();
  near((await scene.assembly.inspect()).coordinates[driver]!.rz!, 900);
  await scene.history.redo();
  const {scene: reopened} = await core.scene.open((await scene.save()).file.base64);
  const replay = await reopened.timeline.replay({branch: (await reopened.timeline.status()).branch, after: null});
  assert.ok(replay.success, JSON.stringify(replay.diagnostics));
  const current = await reopened.assembly.inspect();
  near(current.coordinates[driver]!.rz!, -360);
  near(current.coordinates[follower]!.rz!, 105);
});

test("Motion Link enforces the follower stop, allows reversal and releases on suppression", async t => {
  const {scene} = await startCore(t, "Limited output");
  const driver = await wheel(scene, "Input"), follower = await wheel(scene, "Follower", frame(), 60);
  const inputs = {driver, follower, ratio: 2};
  const link = await scene.assembly.motionLink(inputs);
  assert.ok("id" in link);
  const editFeature = link.id;
  await scene.assembly.motionLink({...inputs, editFeature, suppressed: true});
  assert.equal((await scene.assembly.inspect()).freedoms, 2);
  await scene.assembly.motionLink({...inputs, editFeature, ratio: 3, suppressed: false});
  const drive = {joint: driver, axis: "rz" as const, angle: 90};
  const before = await scene.timeline.list();
  await assert.rejects(scene.assembly.drive(drive));
  assert.deepEqual(await scene.timeline.list(), before);
  const partial = await scene.assembly.drive({...drive, reach: "stopAtBoundary"});
  assert.equal(partial.operation.type, "assemblyDrive");
  assert.ok(partial.operation.result!.stop);
  near(partial.operation.result!.coordinates[driver]!.rz!, 20);
  near(partial.operation.result!.coordinates[follower]!.rz!, 60);
  await scene.assembly.drive({...drive, angle: 5});
  near((await scene.assembly.inspect()).coordinates[follower]!.rz!, 15);
});

test("Motion Link rejects invalid joint references, ratios, duplicate links and closed cycles atomically", async t => {
  const {scene} = await startCore(t, "Invalid transmission");
  const a = await wheel(scene, "A"), b = await wheel(scene, "B"), c = await wheel(scene, "C");
  const slide = await scene.assembly.joint({type: "slider", a: frame(await part(scene, "Slide")), b: frame()});
  assert.ok("id" in slide);
  const link = {driver: a, follower: b, ratio: 2};
  for (const invalid of [{ratio: 0}, {ratio: "1 mm"}, {driver: "missing"}, {follower: a}, {follower: slide.id}]) {
    await assert.rejects(scene.assembly.motionLink({...link, ...invalid}));
  }
  await scene.assembly.motionLink(link);
  await scene.assembly.motionLink({driver: b, follower: c, ratio: -1});
  const before = await scene.timeline.list();
  await assert.rejects(scene.assembly.motionLink(link));
  await assert.rejects(scene.assembly.motionLink({driver: c, follower: a, ratio: -0.5}));
  assert.deepEqual(await scene.timeline.list(), before);
});

test("Guided Chain preserves each shared pin at half pitch, tooth handoff, reversal and full circuit", async t => {
  const {scene} = await startCore(t, "Four-tooth guide");
  const support = await part(scene, "Axle");
  await scene.parts.apply({type: "place", instances: [support], copy: false,
    transform: {type: "move", translation: [8, 0, 0], rotation: [0, 0, 0]}});
  await scene.parts.apply({type: "ground", instance: support, grounded: true});
  const driver = await wheel(scene, "Driver", frame(support)), idler = await wheel(scene, "Idler");
  await scene.assembly.motionLink({driver, follower: idler, ratio: 1});
  const shoe = await part(scene, "Shoe");
  const paths = [[shoe]];
  while (paths.length < 8) {
    const copy = await scene.parts.apply({type: "instance", part: shoe, parent: null});
    assert.ok("id" in copy);
    paths.push([copy.id]);
  }
  const guide = {driver, idler, paths, pitch: 4, teeth: 4, offset: "3 mm"};
  const before = await scene.timeline.list();
  for (const invalid of [{pitch: 0}, {pitch: 3}, {teeth: 2}, {teeth: 5}, {teeth: 4.5}, {idler: driver},
    {paths: paths.slice(1)}, {paths: [[shoe], ...paths.slice(0, -1)]}]) {
    await assert.rejects(scene.assembly.guidedChain({...guide, ...invalid}));
  }
  assert.deepEqual(await scene.timeline.list(), before);
  const check = (result: AssemblyResult, x: number, y: number) => {
    const links = paths.map(([id]) => result.placements["|" + id]!);
    near(links[0]![0][3], x);
    near(links[0]![1][3], y);
    for (const [i, link] of links.entries()) {
      near(link[2][3], 3);
      near(link[2][2], 1);
      near(Math.hypot(link[0][0], link[1][0]), 1);
      const next = links[(i + 1) % links.length]!;
      for (const k of [0, 1, 2] as const) {
        near(link[k][3] + 2 * link[k][0], next[k][3] - 2 * next[k][0]);
      }
    }
  };
  const preview = await scene.assembly.guidedChain({...guide, phase: 45, preview: true});
  assert.equal(preview.operation.type, "assemblyGuidedChain");
  check(preview.operation.result!, 4, -2);
  await scene.discardPreview();
  const chain = await scene.assembly.guidedChain(guide);
  assert.ok("id" in chain);
  const radius = 4 / Math.sqrt(2);
  check(await scene.assembly.inspect(), 2, -radius);
  await assert.rejects(scene.assembly.guidedChain(guide));
  for (const [angle, x, y] of [[45, 4, -2], [90, 6, -radius], [-45, 0, -2], [720, 2, -radius]] as const) {
    await scene.assembly.drive({joint: driver, axis: "rz", angle});
    check(await scene.assembly.inspect(), x, y);
  }
});
