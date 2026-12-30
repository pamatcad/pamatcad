import assert from "node:assert/strict";
import type { Body, Core, Scene, Sketch, SketchEntityRef } from "@pamatcad/sdk";

type XY = [number, number];

/** Four axles, equal end wheels and a rigid, pin-indexed return loop. */
export async function trackedDrive(core: Core, scene: Scene) {
  const pitch = 12, teeth = 12, span = 144;
  const axles: XY[] = [[span, 0], [0, 0], [44, -11], [100, -11]];
  const xy = scene.construction.builtin.planes.xy;
  const radial = (radius: number, degrees: number): XY => {
    const theta = degrees * Math.PI / 180;
    return [radius * Math.cos(theta), radius * Math.sin(theta)];
  };
  const polygon = async (sketch: Sketch, vertices: XY[]) => {
    for (const [i, from] of vertices.entries()) {
      await sketch.primitives.add("line", {from, to: vertices[(i + 1) % vertices.length]!});
    }
  };
  const pad = async (sketch: Sketch, offset: number, length1: number, target?: Body) => {
    await sketch.complete();
    // The plate and wheel outlines enclose every other region in their sketch.
    const {regions} = await sketch.getProxy();
    const outline = regions.find(r => r.holes.length === regions.length - 1);
    assert.ok(outline, "Expected one outline with non-intersecting through holes");
    const feature = await core.solid.extrude(outline.region, {
      start: {type: "offset", offset}, length1,
      ...(target ? {mode: "join", targets: [target]} : {mode: "newBody"}),
    });
    return target ?? await scene.bodies.get(feature.newSolids[0]!.id);
  };
  const part = async (name: string, body: Body, color: string, sketches: Sketch[], backing?: Body) => {
    const {material} = await body.physicalProperties();
    await body.setMaterial({...material, name, collection: "Undercarriage", id: "track/" + name,
      appearance: {...material.appearance, color, roughness: 0.43, metalness: 0.35}});
    const feature = await scene.parts.apply({
      type: "create", name, parent: null, frame: {type: "parent"},
      objects: [body.id, ...(backing ? [backing.id] : []), ...sketches.map(s => s.id)],
    });
    assert.ok("id" in feature);
    return feature.id;
  };
  const plate = await scene.sketches.create(xy, {name: "Chassis and axle bores"});
  await polygon(plate, [[-13, -9], [-4, -18], [148, -18], [157, -9],
    [157, 8], [149, 16], [-5, 16], [-13, 8]]);
  const centers: SketchEntityRef[] = [];
  for (const center of axles) {
    const hole = await plate.primitives.add("circle", {center, diameter: 5});
    centers.push(hole.points[0]!);
  }
  for (const x of [25, 72, 119]) {
    await plate.primitives.add("circle", {center: [x, 6], diameter: 4});
  }
  for (const x of [35, 83]) {
    await plate.primitives.add("slot", {from: [x, 6], to: [x + 26, 6], radius: 4});
  }
  const frame = await part("Chassis", await pad(plate, -6, 6), "#4A5E71", [plate]);
  await scene.parts.apply({type: "ground", instance: frame, grounded: true});

  const wheel = async (index: number, name: string, color: string) => {
    const profile = await scene.sketches.create(xy, {name: name + " web"});
    const small = index > 1;
    if (index === 0) {
      // Each tooth is centered between two nominal guide pins.
      const points: XY[] = [];
      for (let i = 0; i < teeth; i++) {
        const a = i * 360 / teeth;
        points.push(radial(18.9, a + 5), radial(23.6, a + 11), radial(23.6, a + 19), radial(18.9, a + 25));
      }
      await polygon(profile, points);
    } else {
      await profile.primitives.add("circle", {center: [0,0], diameter: small ? 20 : 44});
    }
    const count = small ? 3 : 6;
    for (let i = 0; i < count; i++) {
      await profile.primitives.add("circle", {center: radial(small ? 6.5 : 12.5, 360*i/count + 15),
        diameter: small ? 3.2 : 8});
    }
    const rim = await pad(profile, 1, 5);
    const hub = await scene.sketches.create(xy, {name: name + " hub"});
    await hub.primitives.add("circle", {center: [0,0], diameter: small ? 8 : 13});
    await pad(hub, 6, 1, rim);
    const nut = await scene.sketches.create(xy, {name: name + " axle head"});
    await polygon(nut, Array.from({length: 6}, (_, i) => radial(small ? 2.7 : 4, i*60)));
    await pad(nut, 7, 1, rim);
    const id = await part(name, rim, color, [profile, hub, nut]);
    const joint = await scene.assembly.joint({
      type: "revolute", name: name + " axle",
      a: {path: [id], geometry: {type: "datum", datum: "frame"}},
      b: {path: [frame], geometry: {type: "point", point: {type: "sketch", point: centers[index]!}}},
    });
    assert.ok("id" in joint);
    return joint.id;
  };
  const driver = await wheel(0, "Drive sprocket", "#E37428");
  const idler = await wheel(1, "Idler", "#18968E");
  const rollers = [await wheel(2, "Left support", "#91B6CA"), await wheel(3, "Right support", "#91B6CA")];
  await scene.assembly.motionLink({name: "Idler synchronization", driver, follower: idler, ratio: 1});
  for (const [i, follower] of rollers.entries()) {
    await scene.assembly.motionLink({name: "Roller " + (i + 1), driver, follower, ratio: teeth*pitch/(2*Math.PI*10)});
  }

  // The local frame is midway between the two hinge pins. Place the side
  // plates in front of the wheels so only the pitch guide transmits motion.
  const shoe = async (name: string, color: string) => {
    const tread = await scene.sketches.create(xy, {name: name + " pad"});
    await polygon(tread, [[-6.2,-2.5],[-6.2,-4.2],[-5.6,-4.8],[-3.4,-4.8],[-3.1,-5.7],
      [0.5,-5.7],[0.8,-4.8],[2.9,-4.8],[3.5,-4.2],[3.5,-2.5]]);
    const sole = await pad(tread, 10.5, 4.5);
    const lug = await scene.sketches.create(xy, {name: name + " side plate"});
    await polygon(lug, [[-7.65,-0.65],[-6.6,-1.7],[-5.6,-1.7],[-5.6,-4.2],[2.9,-4.2],
      [3.5,-3.6],[3.5,1.1],[2.8,1.8],[-6.6,1.8],[-7.65,0.65]]);
    await pad(lug, 15, 2, sole);
    // The tongue overlaps the next shoe behind its side plate. Leave a
    // running gap at the pivot so the solids can articulate freely.
    const tongue = await scene.sketches.create(xy, {name: name + " inner link"});
    await polygon(tongue, [[0,-3.5],[2.5,-3.5],[2.5,-1.45],[6.5,-1.45],
      [7.4,-0.55],[7.4,0.55],[6.5,1.45],[0.8,1.45],[0,0.65]]);
    const backing = await pad(tongue, 8.5, 2);
    const pin = await scene.sketches.create(xy, {name: name + " pin"});
    await pin.primitives.add("circle", {center: [-pitch/2,0], diameter: 2});
    await pad(pin, 17, 0.9, sole);
    return part(name, sole, color, [tread, lug, tongue, pin], backing);
  };
  const shoes = [await shoe("Index shoe", "#FFB927"), await shoe("Track shoe", "#72889B")];
  while (shoes.length < teeth + 2 * span / pitch) {
    const copy = await scene.parts.apply({type: "instance", part: shoes[1]!, parent: null});
    assert.ok("id" in copy);
    shoes.push(copy.id);
  }
  await scene.assembly.guidedChain({name: "Track", driver, idler, paths: shoes.map(id => [id]), pitch, teeth});
  return {driver, idler, rollers, shoes};
}
