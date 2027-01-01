import assert from "node:assert/strict";
import { test } from "node:test";
import type { Scene } from "@pamatcad/sdk";
import { startCore } from "../../support/core.js";
import { block, circle, near, rectangle } from "../../support/extrude.js";

async function part(scene: Scene, body: string) {
  const item = await scene.parts.apply({
    type: "create", name: "Moving solid", parent: null, objects: [body], frame: {type: "parent"},
  });
  assert.ok("id" in item);
  return item.id;
}

test("assembly interference measures material, contact and clearance between linked copies", async t => {
  const {core, scene} = await startCore(t, "Contact and gap");
  const {ref} = await block(core, scene, 0, 10);
  const source = await part(scene, ref.id);
  const copy = await scene.parts.apply({type: "instance", part: source, parent: null});
  assert.ok("id" in copy);
  const paths = [[copy.id]];
  const translate = (x: number) => scene.parts.apply({
    type: "place", instances: [copy.id], copy: false,
    transform: {type: "move", translation: [x, 0, 0], rotation: [0, 0, 0]},
  });
  const interference = scene.assembly.interference;
  near((await interference())[0]!.volume, 1000);
  const trapped = await scene.assembly.move({
    paths, translation: [30, 0, 0], rotation: [0, 0, 0],
    collision: {mode: "stop"}, reach: "stopAtBoundary", preview: true,
  });
  assert.ok(trapped.operation.type === "assemblyMove" && trapped.operation.result?.stop === "contact");
  near(trapped.operation.result.placements["|" + copy.id]![0][3], 0);
  await scene.discardPreview();
  await translate(8);
  const [overlap] = await interference({paths});
  assert.ok(overlap);
  assert.deepEqual([overlap.a, overlap.b].sort(), ["|" + source, "|" + copy.id].sort());
  assert.equal(overlap.bodyA, ref.id);
  assert.equal(overlap.bodyB, ref.id);
  near(overlap.gap, 0);
  near(overlap.volume, 200);
  await translate(2);
  const [touch] = await interference();
  assert.ok(touch);
  near(touch.volume, 0);
  near(touch.gap, 0);
  await translate(0.5);
  const before = await scene.timeline.status();
  assert.deepEqual(await interference(), []);
  const [gap] = await interference({clearance: "1 mm / 2"});
  assert.ok(gap);
  near(gap.gap, 0.5);
  near(gap.volume, 0);
  near(Math.abs(gap.points[0][0] - gap.points[1][0]), 0.5);
  await assert.rejects(interference({clearance: -1}), /clearance/i);
  for (const invalid of [[], [[]], [["missing"]], [paths[0]!, paths[0]!]]) {
    await assert.rejects(interference({paths: invalid}), /occurrence/i);
  }
  assert.deepEqual(await scene.timeline.status(), before);
});

test("assembly interference distinguishes containment from a body in a cavity", async t => {
  const {core, scene} = await startCore(t, "Solid in hollow block");
  const {body} = await block(core, scene, 0, 10);
  const small = await rectangle(scene, [4, 4], [6, 6]);
  const insert = await core.solid.extrude(small.profile, {
    start: {type: "offset", offset: 4}, length1: 2, mode: "newBody",
  });
  const id = await part(scene, insert.newSolids[0]!.id);
  near((await scene.assembly.interference())[0]!.volume, 8);
  const opening = await rectangle(scene, [3, 3], [7, 7]);
  await core.solid.extrude(opening.profile, {mode: "cut", targets: [body], length1: 10});
  assert.deepEqual(await scene.assembly.interference(), []);
  const [gap] = await scene.assembly.interference({paths: [[id]], clearance: 1.1});
  assert.ok(gap);
  near(gap.gap, 1);
});

test("assembly Move prevents tunnelling through a thin wall and permits reversal", async t => {
  const {core, scene} = await startCore(t, "Carriage and thin wall");
  const mover = await part(scene, (await block(core, scene, 0, 10)).ref.id);
  const wall = await rectangle(scene, [20, 0], [20.1, 10]);
  await core.solid.extrude(wall.profile, {mode: "newBody", length1: 10});
  const move = (x: number, y = 0): Parameters<typeof scene.assembly.move>[0] => ({
    paths: [[mover]], translation: [x, y, 0], rotation: [0, 0, 0],
    reach: "stopAtBoundary", collision: {mode: "stop"},
  });
  const x = async () => (await scene.parts.list()).instances[mover]!.placement[0][3];
  const before = await scene.timeline.list();
  await assert.rejects(scene.assembly.move({...move(150), reach: "exact"}));
  assert.deepEqual(await scene.timeline.list(), before);
  const detect = await scene.assembly.move({...move(150), collision: {mode: "detect"}, preview: true});
  assert.ok(detect.operation.type === "assemblyMove" && detect.operation.result);
  assert.equal(detect.operation.result.contacts.length, 1);
  near(detect.operation.result.placements["|" + mover]![0][3], 150);
  await scene.discardPreview();
  near(await x(), 0);
  await scene.assembly.move({...move(150), collision: {mode: "stop", clearance: 2}});
  near(await x(), 8, 2e-5);
  await scene.history.undo();
  const stopped = await scene.assembly.move(move(150));
  assert.ok(stopped.operation.type === "assemblyMove" && stopped.operation.result?.stop);
  assert.equal(stopped.operation.result.contacts.length, 1);
  near(await x(), 10, 2e-5);
  assert.ok((await scene.assembly.interference()).every(pair => !pair.volume));
  await scene.assembly.move({...move(0, 2), reach: "exact"});
  await scene.assembly.move({...move(-3), reach: "exact"});
  near(await x(), 7, 2e-5);
  const replay = await scene.timeline.replay({branch: (await scene.timeline.status()).branch, after: null});
  assert.ok(replay.success, JSON.stringify(replay.diagnostics));
  near(await x(), 7, 2e-5);
});

test("assembly Move tracks the swept arc even for a complete revolution", async t => {
  const {core, scene} = await startCore(t, "Rotating obstruction");
  const profile = await rectangle(scene, [10, -1], [20, 1]);
  const arm = await core.solid.extrude(profile.profile, {length1: 2});
  const id = await part(scene, arm.newSolids[0]!.id);
  // The leading edge touches the bottom right corner of the stop at 73 degrees.
  const theta = 73 * Math.PI / 180;
  const right = (14 * Math.cos(theta) - 1) / Math.sin(theta);
  const wall = await rectangle(scene, [right - 2, 14], [right, 16]);
  await core.solid.extrude(wall.profile, {length1: 2, mode: "newBody"});
  const result = await scene.assembly.move({
    paths: [[id]], rotation: [0, 0, 360], translation: [0, 0, 0],
    collision: {mode: "stop"}, reach: "stopAtBoundary",
  });
  assert.ok(result.operation.type === "assemblyMove" && result.operation.result?.stop);
  assert.equal(result.operation.result.contacts.length, 1);
  const placement = (await scene.parts.list()).instances[id]!.placement;
  near(placement[1][0], Math.sin(theta), 1e-5);
  near(placement[0][0], Math.cos(theta), 1e-5);
  assert.ok((await scene.assembly.interference()).every(pair => !pair.volume));
  await scene.history.undo();
  const frame = {type: "datum", datum: "frame"} as const;
  const hinge = await scene.assembly.joint({
    a: {path: [id], geometry: frame}, b: {geometry: frame}, type: "revolute",
    coordinates: {rz: {min: 0, max: 110}},
  });
  assert.ok("id" in hinge);
  const driven = await scene.assembly.drive({
    joint: hinge.id, axis: "rz", angle: 120, reach: "stopAtBoundary",
  });
  assert.ok(driven.operation.type === "assemblyDrive" && driven.operation.result?.stop === "contact");
  const angle = driven.operation.result.coordinates[hinge.id]!.rz!;
  near(angle, 73, 1e-4);
  near(angle, Math.atan2(placement[1][0], placement[0][0]) * 180 / Math.PI, 1e-4);
  await scene.assembly.drive({joint: hinge.id, axis: "rz", home: true});
  near((await scene.parts.list()).instances[id]!.placement[0][0], 1);
});

test("Drive checks two fixed axles again when the preview clearance grows", async t => {
  const {core, scene} = await startCore(t, "Eccentric arm and roller");
  const arm = await rectangle(scene, [10, -1], [20, 1]);
  const a = await part(scene, (await core.solid.extrude(arm.profile, {length1: 2})).newSolids[0]!.id);
  const rim = await circle(scene, 1);
  const b = await part(scene, (await core.solid.extrude(rim.profile, {length1: 2, mode: "newBody"})).newSolids[0]!.id);
  const sketch = await scene.sketches.create(scene.construction.builtin.planes.xy);
  const {points} = await sketch.primitives.add("circle", {center: [0, 15], diameter: 2});
  await sketch.complete();
  const geometry = {type: "datum", datum: "frame"} as const;
  const hinge = await scene.assembly.joint({type: "revolute", a: {path: [a], geometry}, b: {geometry}});
  assert.ok("id" in hinge);
  await scene.assembly.joint({type: "revolute", a: {path: [b], geometry},
    b: {geometry: {type: "point", point: {type: "sketch", point: points[0]!}}}});
  const drive = {joint: hinge.id, axis: "rz", angle: 81, reach: "stopAtBoundary", preview: true} as const;
  const clear = await scene.assembly.drive(drive);
  assert.ok(clear.operation.type === "assemblyDrive" && clear.operation.result);
  near(clear.operation.result.coordinates[hinge.id]!.rz!, 81);
  for (const [angle, clearance] of [[81, 0.5], [180, 0]] as const) {
    const hit = await scene.assembly.drive({...drive, angle, collision: {mode: "stop", clearance}});
    assert.ok(hit.operation.type === "assemblyDrive" && hit.operation.result?.stop === "contact");
    near(hit.operation.result.coordinates[hinge.id]!.rz!, Math.acos((2 + clearance) / 15) * 180 / Math.PI, 1e-4);
  }
});

test("assembly Move reports both simultaneous contacts with mirrored stops", async t => {
  const {core, scene} = await startCore(t, "Simultaneous contact");
  const plate = await rectangle(scene, [0, -5], [10, 5]);
  const mover = await part(scene, (await core.solid.extrude(plate.profile, {length1: 4})).newSolids[0]!.id);
  const post = await rectangle(scene, [20, 2], [21, 4]);
  const stop = await part(scene, (await core.solid.extrude(post.profile, {length1: 4, mode: "newBody"})).newSolids[0]!.id);
  const mirror = await scene.parts.apply({
    type: "place", instances: [stop], copy: true,
    transform: {type: "mirror", plane: scene.construction.builtin.planes.xz},
  });
  assert.ok("id" in mirror);
  const move = await scene.assembly.move({
    paths: [[mover]], translation: [40, 0, 0], rotation: [0, 0, 0],
    collision: {mode: "stop"}, reach: "stopAtBoundary",
  });
  assert.ok(move.operation.type === "assemblyMove" && move.operation.result?.stop === "contact");
  const hits = move.operation.result.contacts;
  assert.equal(hits.length, 2);
  assert.deepEqual(new Set(hits.flatMap(hit => [hit.a, hit.b])),
    new Set(["|" + mover, "|" + stop, "|" + mirror.id + "/" + stop]));
  near((await scene.parts.list()).instances[mover]!.placement[0][3], 10, 2e-5);
});

test("a shaft with an integral arm slides on a bored plate and still hits a stop", async t => {
  const {core, scene} = await startCore(t, "Flush crank");
  const journal = await circle(scene, 2);
  const rotor = await core.solid.extrude(journal.profile, {length1: 5});
  const arm = await rectangle(scene, [-1, -1], [12, 1]);
  await core.solid.extrude(arm.profile, {
    start: {type: "offset", offset: 5}, length1: 2, mode: "join",
    targets: [await scene.bodies.get(rotor.newSolids[0]!.id)],
  });
  const id = await part(scene, rotor.newSolids[0]!.id);
  const plate = await rectangle(scene, [-8, -8], [8, 8]);
  const housing = await core.solid.extrude(plate.profile, {length1: 5, mode: "newBody"});
  const bore = await circle(scene, 3);
  await core.solid.extrude(bore.profile, {length1: 5, mode: "cut",
    targets: [await scene.bodies.get(housing.newSolids[0]!.id)]});
  const geometry = {type: "datum", datum: "frame"} as const;
  const hinge = await scene.assembly.joint({type: "revolute", a: {path: [id], geometry}, b: {geometry}});
  assert.ok("id" in hinge);
  const drive = {joint: hinge.id, axis: "rz" as const, angle: 360};
  await assert.rejects(scene.assembly.drive({...drive, collision: {mode: "stop", clearance: 0.1}}));
  for (const [angle, mode] of [[360, "stop"], [-45, "detect"], [0, "stop"]] as const) {
    const result = await scene.assembly.drive({...drive, angle, collision: {mode}});
    assert.ok(result.operation.type === "assemblyDrive" && result.operation.result);
    near(result.operation.result.coordinates[hinge.id]!.rz!, angle);
    assert.equal(result.operation.result.contacts.length, 0);
    const [touch] = await scene.assembly.interference();
    assert.ok(touch);
    near(touch.volume, 0);
    near(touch.gap, 0);
  }
  const post = await rectangle(scene, [-1, 9], [1, 10]);
  const obstacle = await core.solid.extrude(post.profile, {
    start: {type: "offset", offset: 5}, length1: 2, mode: "newBody",
  });
  await assert.rejects(scene.assembly.drive(drive), /collision/i);
  const result = await scene.assembly.drive({...drive, reach: "stopAtBoundary"});
  assert.ok(result.operation.type === "assemblyDrive" && result.operation.result?.stop === "contact");
  const hit = result.operation.result.contacts[0]!;
  assert.ok([hit.bodyA, hit.bodyB].includes(obstacle.newSolids[0]!.id));
  near(result.operation.result.coordinates[hinge.id]!.rz!, 90 - 2 * Math.atan(1 / 9) * 180 / Math.PI, 1e-4);
  await scene.assembly.drive({...drive, angle: 0});
  await scene.assembly.drive({...drive, angle: 90, collision: {mode: "off"}});
  assert.ok((await scene.assembly.interference()).some(p => p.volume > 0));
  await assert.rejects(scene.assembly.drive({...drive, angle: 100}), /collision/i);
});

test("A rectangular slider inherits joint clearance and preserves the Drive override on replay", async t => {
  const {core, scene} = await startCore(t, "Slider defaults");
  const shaft = await part(scene, (await block(core, scene, 0, 4)).ref.id);
  const wall = await rectangle(scene, [2, 2], [8, 8]);
  await core.solid.extrude(wall.profile, {mode: "newBody", start: {type: "offset", offset: 12}, length1: 0.1});
  const geometry = {type: "datum", datum: "frame"} as const;
  const input = {type: "slider" as const, a: {path: [shaft], geometry}, b: {geometry}};
  const gap = await scene.parameters.add({name: "gap", unit: "mm", formula: "1"});
  await assert.rejects(scene.assembly.joint({...input, collision: {mode: "stop", clearance: -1}}), /clearance/i);
  const joint = await scene.assembly.joint({...input, collision: {mode: "stop", clearance: "gap"}});
  assert.ok("id" in joint);
  await scene.parameters.update(gap.id, {name: "spacing", formula: "2"});
  const move = {joint: joint.id, axis: "z", distance: 14, reach: "stopAtBoundary"} as const;
  const preview = await scene.assembly.drive({...move, preview: true});
  assert.ok(preview.operation.type === "assemblyDrive" && preview.operation.result?.stop === "contact");
  near(preview.operation.result.coordinates[joint.id]!.z!, 6, 2e-5);
  const detect = await scene.assembly.drive({...move, preview: true, collision: {mode: "detect"}});
  assert.ok(detect.operation.type === "assemblyDrive" && detect.operation.result?.contacts.length);
  near(detect.operation.result.coordinates[joint.id]!.z!, 14);
  const applied = await scene.assembly.drive({...move, collision: {mode: "stop", clearance: 1}});
  assert.ok(applied.operation.type === "assemblyDrive" && applied.operation.result);
  near(applied.operation.result.coordinates[joint.id]!.z!, 7, 2e-5);
  await scene.assembly.joint({...input, editFeature: joint.id, collision: {mode: "off"}});
  const {scene: restored} = await core.scene.open((await scene.save()).file.base64);
  const replay = await restored.timeline.replay({branch: (await restored.timeline.status()).branch, after: null});
  assert.ok(replay.success, JSON.stringify(replay.diagnostics));
  near((await restored.assembly.inspect()).coordinates[joint.id]!.z!, 7, 2e-5);
  const free = await restored.assembly.drive(move);
  assert.ok(free.operation.type === "assemblyDrive" && free.operation.result);
  near(free.operation.result.coordinates[joint.id]!.z!, 14);
  assert.equal(free.operation.result.contacts.length, 0);
});

test("A Drive recorded without a collision policy keeps its original stop when defaults change", async t => {
  const {core, scene} = await startCore(t, "Implicit collision policy");
  const shaft = await part(scene, (await block(core, scene, 0, 4)).ref.id);
  const wall = await rectangle(scene, [2, 2], [8, 8]);
  await core.solid.extrude(wall.profile, {mode: "newBody", start: {type: "offset", offset: 12}, length1: 1});
  const geometry = {type: "datum", datum: "frame"} as const;
  const input = {type: "slider" as const, a: {path: [shaft], geometry}, b: {geometry}};
  const joint = await scene.assembly.joint(input);
  assert.ok("id" in joint);
  const move = {joint: joint.id, axis: "z", distance: 14, reach: "stopAtBoundary"} as const;
  await scene.assembly.drive(move);
  near((await scene.assembly.inspect()).coordinates[joint.id]!.z!, 8, 2e-5);
  await scene.assembly.joint({...input, editFeature: joint.id, collision: {mode: "off"}});
  near((await scene.assembly.inspect()).coordinates[joint.id]!.z!, 8, 2e-5);
  await scene.assembly.drive(move);
  near((await scene.assembly.inspect()).coordinates[joint.id]!.z!, 14);
});

test("A spinning slot pin cannot sweep through a thin wall between clear endpoints", async t => {
  const {core, scene} = await startCore(t, "Slot travel");
  const pin = await circle(scene, 1);
  const id = await part(scene, (await core.solid.extrude(pin.profile, {length1: 2})).newSolids[0]!.id);
  const wall = await rectangle(scene, [5, -2], [5.1, 2]);
  await core.solid.extrude(wall.profile, {length1: 2, mode: "newBody"});
  const geometry = {type: "datum", datum: "frame"} as const;
  const joint = await scene.assembly.joint({type: "pinSlot", a: {path: [id], geometry}, b: {geometry},
    coordinates: {x: {min: -10, max: 10}}, collision: {mode: "stop", clearance: 0.25}});
  assert.ok("id" in joint);
  for (const x of [3, 10]) {
    const {operation} = await scene.assembly.drive({joint: joint.id, coordinates: {x, rz: 4 * x},
      reach: "stopAtBoundary", preview: true});
    assert.ok(operation.type === "assemblyDrive" && operation.result);
    near(operation.result.coordinates[joint.id]!.x!, Math.min(x, 3.75), 2e-5);
    near(operation.result.coordinates[joint.id]!.rz!, Math.min(4 * x, 15), 1e-4);
  }
  await scene.discardPreview();
});

test("A ball inside a socket retains its clearance through tilt and spin", async t => {
  const {core, scene} = await startCore(t, "Ball clearance");
  const meridian = await scene.sketches.create(scene.construction.builtin.planes.xz);
  await meridian.primitives.add("arc", {center: [0, 0], radius: 2, start: -90, end: 90});
  await meridian.primitives.add("line", {from: [0, 2], to: [0, -2]});
  await meridian.complete();
  const ball = await core.solid.revolve(await meridian.regions.only(), {type: "global", axis: "z"}, {mode: "newBody"});
  const id = await part(scene, ball.newSolids[0]!.id);
  const seat = await rectangle(scene, [-4, -4], [4, 4]);
  const start = {type: "offset" as const, offset: -3};
  const socket = await core.solid.extrude(seat.profile, {length1: 6, start, mode: "newBody"});
  const opening = await circle(scene, 2.4);
  await core.solid.extrude(opening.profile, {length1: 6, start, mode: "cut",
    targets: [await scene.bodies.get(socket.newSolids[0]!.id)]});
  const geometry = {type: "datum", datum: "frame"} as const;
  const joint = await scene.assembly.joint({type: "ball", a: {path: [id], geometry}, b: {geometry}});
  assert.ok("id" in joint);
  const target = {joint: joint.id, coordinates: {rx: 15, ry: -20, rz: 42}, preview: true} as const;
  const clear = await scene.assembly.drive({...target, collision: {mode: "stop", clearance: 0.2}});
  assert.ok(clear.operation.type === "assemblyDrive" && clear.operation.result);
  near(clear.operation.result.coordinates[joint.id]!.rz!, 42);
  await assert.rejects(scene.assembly.drive({...target, collision: {mode: "stop", clearance: 0.5}}), /collision/i);
});

test("Drive checks a loose shaft against the bore clearance and a separate end stop", async t => {
  const {core, scene} = await startCore(t, "Sliding fit");
  const journal = await circle(scene, 2);
  const shaft = await part(scene, (await core.solid.extrude(journal.profile, {length1: 4})).newSolids[0]!.id);
  const sleeve = await rectangle(scene, [-5, -5], [5, 5]);
  const housing = await core.solid.extrude(sleeve.profile, {length1: 12, mode: "newBody"});
  const bore = await circle(scene, 2.4);
  await core.solid.extrude(bore.profile, {length1: 12, mode: "cut",
    targets: [await scene.bodies.get(housing.newSolids[0]!.id)]});
  const cap = await rectangle(scene, [-4, -4], [4, 4]);
  const stop = await core.solid.extrude(cap.profile, {
    start: {type: "offset", offset: 12.5}, length1: 0.1, mode: "newBody",
  });
  const geometry = {type: "datum", datum: "frame"} as const;
  const joint = await scene.assembly.joint({
    type: "cylindrical", a: {path: [shaft], geometry}, b: {geometry}, coordinates: {z: {min: -3, max: 10}},
  });
  assert.ok("id" in joint);
  const drive = async (z: number, rz: number, clearance = 0.2) => {
    const {operation} = await scene.assembly.drive({
      joint: joint.id, coordinates: {z, rz}, collision: {mode: "stop", clearance},
      reach: "stopAtBoundary", preview: true,
    });
    assert.ok(operation.type === "assemblyDrive" && operation.result);
    return operation.result;
  };
  for (const [z, rz] of [[4, 42], [6, 125], [-2, -90]] as const) {
    const result = await drive(z, rz);
    assert.equal(result.contacts.length, 0);
    near(result.coordinates[joint.id]!.z!, z);
    near(result.coordinates[joint.id]!.rz!, rz);
  }
  const tight = await drive(2, 20, 0.5);
  assert.equal(tight.stop, "contact");
  near(tight.coordinates[joint.id]!.z!, 0, 2e-5);
  assert.ok((await drive(8, 40)).contacts.length === 0);
  const blocked = await drive(10, 50);
  assert.equal(blocked.stop, "contact");
  const hit = blocked.contacts[0]!;
  assert.ok([hit.bodyA, hit.bodyB].includes(stop.newSolids[0]!.id));
  near(blocked.coordinates[joint.id]!.z!, 8.3, 2e-5);
  near(blocked.coordinates[joint.id]!.rz!, 41.5, 1e-4);
  await scene.discardPreview();
  near((await scene.parts.list()).instances[shaft]!.placement[2][3], 0);
});

test("Drive checks an eccentric cylinder between clear endpoints", async t => {
  const {core, scene} = await startCore(t, "Off-axis pin");
  const pin = await circle(scene, 1, [10, 0]);
  const id = await part(scene, (await core.solid.extrude(pin.profile, {length1: 2})).newSolids[0]!.id);
  const wall = await rectangle(scene, [-2, 8], [2, 12]);
  await core.solid.extrude(wall.profile, {length1: 2, mode: "newBody"});
  const geometry = {type: "datum", datum: "frame"} as const;
  const hinge = await scene.assembly.joint({type: "revolute", a: {path: [id], geometry}, b: {geometry}});
  assert.ok("id" in hinge);
  const hit = await scene.assembly.drive({joint: hinge.id, axis: "rz", angle: 180, reach: "stopAtBoundary"});
  assert.ok(hit.operation.type === "assemblyDrive" && hit.operation.result?.stop === "contact");
  const angle = Math.acos(0.3) * 180 / Math.PI;
  near(hit.operation.result.coordinates[hinge.id]!.rz!, angle, 1e-4);
  await scene.history.undo();
  const disc = await circle(scene, 2);
  const wheel = await core.solid.extrude(disc.profile, {
    length1: 1, start: {type: "offset", offset: 10}, mode: "newBody",
  });
  const input = await part(scene, wheel.newSolids[0]!.id);
  const driver = await scene.assembly.joint({type: "revolute", a: {path: [input], geometry}, b: {geometry}});
  assert.ok("id" in driver);
  await scene.assembly.motionLink({driver: driver.id, follower: hinge.id, ratio: 2});
  const linked = await scene.assembly.drive({joint: driver.id, axis: "rz", angle: 90, reach: "stopAtBoundary"});
  assert.ok(linked.operation.type === "assemblyDrive" && linked.operation.result?.stop === "contact");
  near(linked.operation.result.coordinates[driver.id]!.rz!, angle / 2, 1e-4);
  near(linked.operation.result.coordinates[hinge.id]!.rz!, angle, 1e-4);
});

test("assembly exact-fit shaft spins and slides in a bore while respecting a thin end stop", async t => {
  const {core, scene} = await startCore(t, "Axial contact");
  const journal = await circle(scene, 2);
  const shaft = await part(scene, (await core.solid.extrude(journal.profile, {length1: 4})).newSolids[0]!.id);
  const sleeve = await rectangle(scene, [-5, -5], [5, 5]);
  await core.solid.extrude(sleeve.profile, {length1: 12, mode: "newBody"});
  const bore = await circle(scene, 2);
  await core.solid.extrude(bore.profile, {length1: 12, mode: "cut"});
  const cap = await rectangle(scene, [-4, -4], [4, 4]);
  await core.solid.extrude(cap.profile, {start: {type: "offset", offset: 12.5}, length1: 0.1, mode: "newBody"});
  const move = (dz: number, spin: number, reach: "exact" | "stopAtBoundary") => scene.assembly.move({
    paths: [[shaft]], translation: [0, 0, dz], rotation: [0, 0, spin], collision: {mode: "stop"}, reach,
  });
  const z = async () => (await scene.parts.list()).instances[shaft]!.placement[2][3];
  await move(0, 360, "exact");
  await move(3, 0, "exact");
  near(await z(), 3);
  const stop = await move(100, 0, "stopAtBoundary");
  assert.ok(stop.operation.type === "assemblyMove" && stop.operation.result?.stop === "contact");
  near(await z(), 8.5, 2e-5);
  await move(-2, 0, "exact");
  near(await z(), 6.5, 2e-5);
});
