import assert from "node:assert/strict";
import {test} from "node:test";
import {mkdir, writeFile} from "node:fs/promises";
import {join} from "node:path";
import {unzipSync, zipSync} from "fflate";
import type {BodyRef, Core, Scene, Feature, FeaturePreview, ConstructionPath, LineRef, SurfaceNet} from "@pamatcad/sdk";
import {startCore} from "../../support/core.js";
import {circle, near, rectangle, volume} from "../../support/extrude.js";

function path(...lines: LineRef[]): ConstructionPath {
  return {curves: lines.map((curve) => ({type: "sketch", curve}))};
}
function committed(result: Feature | FeaturePreview) {
  assert.ok("id" in result);
  return result;
}
function sheet(result: Feature | FeaturePreview) {
  const ref = committed(result).newSurfaces?.[0];
  assert.ok(ref);
  return ref;
}
async function saved(core: Core, scene: Scene, name?: string) {
  const archive = (await scene.save()).file.base64;
  const dir = process.env.PAMATCAD_SURFACE_EXAMPLES;
  if (dir && name) {
    await mkdir(dir, {recursive: true});
    await writeFile(join(dir, name + ".pamatcad"), Buffer.from(archive, "base64"));
  }
  const files = unzipSync(Buffer.from(archive, "base64"));
  for (const key of Object.keys(files))
    if (key === "scene.json" || key === "references.json" || key.startsWith("brep/")) delete files[key];
  const refs = await scene.bodies.all();
  const expected = await Promise.all(refs.map(async (body) => core.surface.properties(body)));
  const volumes = await Promise.all(
    refs.map(async (ref, i) => (expected[i]!.freeEdges ? undefined : volume(await scene.bodies.get(ref.id))))
  );
  await scene.history.undo();
  await scene.history.redo();
  assert.deepEqual(
    (await scene.bodies.all()).map((b) => b.id),
    refs.map((b) => b.id)
  );
  for (const base64 of [archive, Buffer.from(zipSync(files)).toString("base64")]) {
    const {scene: copy} = await core.scene.open(base64);
    try {
      assert.equal((await copy.timeline.list()).length, (await scene.timeline.list()).length);
      const {head} = await copy.timeline.status();
      for (let iteration = 0; iteration < 2; iteration++) {
        if (iteration) {
          await copy.timeline.seek(0);
          assert.equal((await copy.bodies.all()).length, 0);
          await copy.timeline.seek(head);
        }
        const bodies = await copy.bodies.all();
        assert.equal(bodies.length, refs.length);
        for (let i = 0; i < bodies.length; i++) {
          const actual = await core.surface.properties(bodies[i]!);
          near(actual.areaMm2, expected[i]!.areaMm2, 1e-4);
          assert.equal(actual.freeEdges, expected[i]!.freeEdges);
          assert.equal(actual.faces, expected[i]!.faces);
          if (volumes[i] !== undefined) near(await volume(await copy.bodies.get(bodies[i]!.id)), volumes[i]!, 0.001);
        }
        const report = await copy.timeline.replay({branch: "main", after: null});
        assert.ok(report.success, JSON.stringify(report));
      }
    } finally {
      await copy.close();
    }
  }
}
test("Surface A, curved enclosure follows the height through solid hole cut", async (t) => {
  const {core, scene} = await startCore(t, "Freeform enclosure");
  const sceneId = scene.id,
    plane = scene.construction.builtin.planes.xy;
  const height = await scene.parameters.add({name: "height", formula: "60", unit: "mm"});
  const {lines} = await rectangle(scene, [0, 0], [40, 20]);
  const profile = path(...lines);
  const draft = await core.surface.extrude({sceneId, profile, distance: "height"}, {preview: true});
  assert.ok("revision" in draft);
  assert.equal(draft.newSurfaces?.length, 1);
  assert.equal(draft.newSolids.length, 0);
  assert.equal((await scene.bodies.all()).length, 0);
  await scene.discardPreview();
  const walls = sheet(await core.surface.extrude({sceneId, profile, distance: "height"}));
  const sides = await scene.bodies.get(walls.id);
  await assert.rejects(sides.properties());
  const stats = await core.surface.properties(walls);
  near(stats.areaMm2, 7200);
  assert.equal(stats.faces, 4);
  assert.equal(stats.freeEdges, 8);
  const floor = sheet(await core.surface.patch({sceneId, boundary: profile}));
  const lid = sheet(await core.surface.patch({sceneId, grid: {plane, width: 40, height: 20, offset: "height"}}));
  const lidFace = (await (await scene.bodies.get(lid.id)).faces.all())[0]!;
  const joined = committed(await core.surface.stitch({sceneId, bodies: [walls, floor, lid]}));
  assert.equal(joined.removedSurfaces?.length, 3);
  assert.equal(joined.newSolids.length, 1);
  const ref = joined.newSolids[0]!;
  const body = await scene.bodies.get(ref.id);
  near(await volume(body), 48000, 0.001);
  const grid = await core.surface.controlNet(lidFace);
  assert.equal(grid.locked.length, 12);
  await assert.rejects(core.surface.editControlPoints({sceneId, face: lidFace, changes: [{u: 0, v: 1, z: 2}]}));
  const changes = [1, 2].flatMap((u) => [1, 2].map((v) => ({u, v, z: 8})));
  await core.surface.editControlPoints({sceneId, face: lidFace, changes});
  near(await volume(body), 49600, 0.01);
  const detached = committed(await core.surface.unstitch({sceneId, faces: [lidFace]}));
  assert.equal(detached.newSurfaces?.length, 2);
  const back = committed(await core.surface.stitch({sceneId, bodies: detached.newSurfaces!})).newSolids[0]!;
  const solid = await scene.bodies.get(back.id);
  near(await volume(solid), 49600, 0.01);
  const bottom = await solid.faces.query({normal: [0, 0, -1]}).only();
  const hole = await scene.sketches.create(bottom);
  const frame = (await hole.getProxy()).frame;
  const project = (axis: number[]) => axis.reduce((sum, c, i) => sum + c * ([20, 10, 0][i]! - frame.origin[i]!), 0);
  await hole.primitives.add("circle", {center: [project(frame.u), project(frame.v)], diameter: 4});
  await hole.complete();
  await core.solid.extrude(await hole.regions.only(), {length1: -10, mode: "cut", targets: [solid]});
  near(await volume(solid), 49600 - 40 * Math.PI, 0.01);
  await scene.parameters.update(height.id, {formula: "75"});
  near(await volume(solid), 61600 - 40 * Math.PI, 0.01);
  const faces = await Promise.all((await solid.faces.all()).map((face) => solid.faces.properties(face)));
  const wall = faces.find((p) => p.surface === "cylinder");
  const end = faces.find((p) => p.surface === "plane" && Math.abs(p.centroid[2] - 10) < 1e-5);
  assert.ok(wall && end);
  near(end.areaMm2, 4 * Math.PI, 1e-5);
  near(end.centroid[0], 20);
  near(end.centroid[1], 10);
  near(wall.areaMm2, 40 * Math.PI, 1e-5);
  near(wall.centroid[2], 5);
  await saved(core, scene, "01-freeform-enclosure");
});

test("Surface C, trimmed sheet extends, splits and rejoins", async (t) => {
  const {core, scene} = await startCore(t, "Trim and extend");
  const sceneId = scene.id;
  const {lines} = await rectangle(scene, [0, 0], [100, 60]);
  const body = sheet(await core.surface.patch({sceneId, boundary: path(...lines)}));
  const hole = await circle(scene, 10, [25, 30]);
  await core.surface.trim({sceneId, body, boundary: path(hole.edge)});
  near((await core.surface.properties(body)).areaMm2, 6000 - 100 * Math.PI);
  const proxy = await scene.getProxyFor(body);
  const right = proxy.edges.find(
    (e) => proxy.edgePoints[3 * e.firstPoint] === 100 && proxy.edgePoints[3 * (e.firstPoint + e.pointCount - 1)] === 100
  )!;
  await core.surface.extend({sceneId, edge: {type: "edge", edge: right.edge}, distance: 20});
  near((await core.surface.properties(body)).areaMm2, 7200 - 100 * Math.PI);
  const offset = await scene.parameters.add({name: "split", unit: "mm", formula: "60"});
  const c = committed(
    await scene.construction.create({type: "offsetPlane", support: scene.construction.builtin.planes.yz, offset: "split"})
  );
  const cut = committed(await core.surface.cutByPlane({sceneId, body, plane: {sceneId, id: c.id}}));
  near((await core.surface.properties(body)).areaMm2, 3600 - 100 * Math.PI);
  await scene.parameters.update(offset.id, {formula: "70"});
  near((await core.surface.properties(body)).areaMm2, 4200 - 100 * Math.PI);
  const second = sheet(cut);
  near((await core.surface.properties(second)).areaMm2, 3000);
  const merged = sheet(await core.surface.stitch({sceneId, bodies: [body, second]}));
  near((await core.surface.properties(merged)).areaMm2, 7200 - 100 * Math.PI);
  await saved(core, scene, "03-trim-and-extend");
});

test("Surface B, revolved inlet, transition loft and swept outlet", async (t) => {
  const {core, scene} = await startCore(t, "Transition duct");
  const sceneId = scene.id;
  const {xy, xz, yz} = scene.construction.builtin.planes;
  const meridian = await scene.sketches.create(xz);
  const line = await meridian.primitives.add("line", {from: [10, 0], to: [10, 20]});
  await meridian.complete();
  const inlet = sheet(
    await core.surface.revolve({sceneId, profile: path(...line.curves), axis: {type: "global", axis: "z"}, angle: 360})
  );
  const radius = await scene.parameters.add({name: "outlet_radius", formula: "15", unit: "mm"});
  async function ring(z: number, section: "inlet" | "outlet", end = false) {
    const support = end ? yz : xy;
    const plane = z
      ? {sceneId, id: committed(await scene.construction.create({type: "offsetPlane", support, offset: z})).id}
      : support;
    const sketch = await scene.sketches.create(plane);
    const {id, curves} = await sketch.primitives.add("circle", {
      center: end ? [0, 90] : [0, 0],
      diameter: section === "outlet" ? 30 : 20,
    });
    if (section === "outlet")
      await sketch.dimensions.add("radius", {curve: curves[0]!, mode: "driving", value: "outlet_radius"});
    await sketch.complete();
    return path({sceneId, sketchId: sketch.id, id});
  }
  const a = await ring(20, "inlet"),
    b = await ring(50, "outlet");
  const transition = sheet(await core.surface.loft({sceneId, sections: [a, b]}));
  const spine = await scene.sketches.create(xz);
  const elbow = await spine.primitives.add("arc", {center: [40, 50], radius: 40, start: 90, end: 180});
  await spine.complete();
  const bend = sheet(await core.surface.sweep({sceneId, profile: b, path: {...path(...elbow.curves), reverse: true}}));
  const bottom = sheet(await core.surface.patch({sceneId, boundary: await ring(0, "inlet")}));
  const outlet = sheet(await core.surface.patch({sceneId, boundary: await ring(40, "outlet", true)}));
  const body = committed(await core.surface.stitch({sceneId, bodies: [inlet, transition, bend, bottom, outlet]}));
  assert.equal(body.newSolids.length, 1);
  const solid = await scene.bodies.get(body.newSolids[0]!.id);
  near(await volume(solid), 6750 * Math.PI + 4500 * Math.PI ** 2, 0.01);
  await scene.parameters.update(radius.id, {formula: "12"});
  near(await volume(solid), 5640 * Math.PI + 2880 * Math.PI ** 2, 0.01);
  await scene.parameters.update(radius.id, {formula: "15"});
  near(await volume(solid), 6750 * Math.PI + 4500 * Math.PI ** 2, 0.01);
  await saved(core, scene, "02-transition-duct");
});

test("Surface D, imported solid opens and restitches", async (t) => {
  const {core, scene} = await startCore(t, "Imported solid");
  const sceneId = scene.id;
  const source = await core.scene.create("Source");
  const base = await rectangle(source, [-15, -15], [15, 15]);
  const block = await core.solid.extrude(base.profile, {length1: 20});
  const proxy = await source.getProxyFor(block.newSolids[0]!);
  const corners = proxy.edges.filter(
    ({firstPoint, pointCount}) =>
      pointCount === 2 && Math.abs(proxy.edgePoints[3 * firstPoint + 2]! - proxy.edgePoints[3 * firstPoint + 5]!) > 19
  );
  assert.equal(corners.length, 4);
  await core.solid.fillet(
    corners.map((e) => e.edge),
    {radius: 2}
  );
  const hole = await circle(source, 4);
  await core.solid.extrude(hole.profile, {length1: 25, mode: "cut"});
  const expected = 20 * (900 - 16 * Math.PI - 4 * (4 - Math.PI));
  for (const encoding of [undefined, "text", "binary"] as const) {
    const format = encoding ? "brep" : "step";
    const file = await source.export({format, encoding});
    const dest = encoding ? await core.scene.create("BREP import") : scene;
    const sceneId = dest.id;
    const result = committed(
      await core.solid.import({
        sceneId,
        filename: "source." + format,
        format,
        base64: Buffer.from(file.bytes).toString("base64"),
      })
    );
    const target = await dest.bodies.get(result.newSolids[0]!.id);
    const cap = await target.faces.query({normal: [0, 0, 1]}).only();
    const parts = committed(await core.surface.unstitch({sceneId, faces: [cap]})).newSurfaces!;
    assert.equal(parts.length, 2);
    for (let i = 0; i < 2; i++) await core.surface.reverseNormals({sceneId, body: parts[0]!});
    const rejoined = committed(await core.surface.stitch({sceneId, bodies: parts}));
    const closed = await dest.bodies.get(rejoined.newSolids[0]!.id);
    near(await volume(closed), expected, 0.001);
    const side = await closed.faces.query({normal: [1, 0, 0]}).only();
    const release = committed(await core.surface.unstitch({sceneId, faces: [side]}));
    const net = await core.surface.controlNet(side);
    assert.deepEqual([net.net.u, net.net.v, net.locked.length], [4, 4, 0]);
    const changes = [1, 2].flatMap((u) => [1, 2].map((v) => ({u, v, x: 3})));
    await core.surface.editControlPoints({sceneId, face: side, changes});
    const repaired = committed(await core.surface.stitch({sceneId, bodies: release.newSurfaces!}));
    near(await volume(await dest.bodies.get(repaired.newSolids[0]!.id)), expected + 390, 0.01);
    if (encoding) await dest.close();
  }
  await saved(core, scene, "04-imported-solid");
});

test("Surface E, sculpt a saddle and preserve a rational cylinder during refinement", async (t) => {
  const {core, scene} = await startCore(t, "NURBS playground");
  const sceneId = scene.id;
  const plane = scene.construction.builtin.planes.xy;
  const saddle = sheet(await core.surface.patch({sceneId, grid: {plane, width: 80, height: 60, u: 8, v: 6}}));
  const face = (await (await scene.bodies.get(saddle.id)).faces.all())[0]!;
  const changes = Array.from({length: 48}, (_, k) => {
    const u = Math.floor(k / 6),
      v = k % 6;
    return {u, v, z: (u - 3.5) * (v - 2.5)};
  });
  await core.surface.editControlPoints({sceneId, face, changes});
  const net: SurfaceNet = {
    u: 3,
    v: 2,
    degreeU: 2,
    degreeV: 1,
    poles: [
      [10, 0, 0],
      [10, 0, 20],
      [10, 10, 0],
      [10, 10, 20],
      [0, 10, 0],
      [0, 10, 20],
    ],
    weights: [1, 1, Math.SQRT1_2, Math.SQRT1_2, 1, 1],
  };
  const edited = await core.surface.controlNet(face);
  assert.deepEqual([edited.net.u, edited.net.v], [8, 6]);
  near(edited.net.poles[0]![2], 8.75);
  near(edited.net.poles[5]![2], -8.75);
  for (const point of net.poles) {
    point[0] += 110;
    point[1] += 35;
  }
  const wall = sheet(await core.surface.patch({sceneId, net}));
  near((await core.surface.properties(wall)).areaMm2, 100 * Math.PI, 1e-4);
  const target = (await (await scene.bodies.get(wall.id)).faces.all())[0]!;
  await core.surface.editControlPoints({
    sceneId,
    face: target,
    degreeU: 3,
    degreeV: 3,
    insertU: 0.5,
    insertV: 0.5,
    changes: [],
  });
  near((await core.surface.properties(wall)).areaMm2, 100 * Math.PI, 1e-4);
  await assert.rejects(core.surface.editControlPoints({sceneId, face: target, changes: [{u: 1, v: 1, weight: -1}]}));
  for (const format of ["brep", "step"] as const) {
    const bytes = (await scene.export({format, bodies: [wall]})).bytes;
    const dest = await core.scene.create("Free sheets");
    const restored = sheet(
      await core.surface.import({
        sceneId: dest.id,
        filename: "sheet." + format,
        base64: Buffer.from(bytes).toString("base64"),
      })
    );
    near((await core.surface.properties(restored)).areaMm2, 100 * Math.PI, 1e-4);
    await dest.close();
  }
  await saved(core, scene, "05-nurbs-playground");
});

test("Control points preview and commit the same face and refined grid", async (t) => {
  const {core, scene} = await startCore(t, "Control points");
  const sceneId = scene.id,
    plane = scene.construction.builtin.planes.xy;
  const body = sheet(await core.surface.patch({sceneId, grid: {plane, width: 40, height: 20}}));
  const face = (await scene.getProxyFor(body)).faces[0]!.face;
  const {layout} = await core.surface.controlNet(face);
  const height = (positions: Float32Array) => Math.max(...positions.filter((_, i) => i % 3 === 2));
  const input = {sceneId, face, layout, changes: [{u: 1, v: 1, z: 8}]};
  const flat = await core.surface.editControlPoints({...input, changes: [{u: 1, v: 1, x: 2}]}, {preview: true});
  assert.ok("revision" in flat);
  near(height((await scene.getProxyFor(body, {preview: true, revision: flat.revision})).positions), 0);
  const preview = await core.surface.editControlPoints(input, {preview: true});
  assert.ok("revision" in preview && preview.controlNet);
  near(preview.controlNet.net.poles[5]![2], 8);
  const rise = height((await scene.getProxyFor(body, {preview: true, revision: preview.revision})).positions);
  near(rise, 8 * (4 / 9) ** 2, 0.02);
  near(height((await scene.getProxyFor(body)).positions), 0);
  await core.surface.editControlPoints(input);
  near(height((await scene.getProxyFor(body)).positions), rise, 0.02);
  assert.deepEqual(await core.surface.controlNet(face), preview.controlNet);
  const refine = {sceneId, face, layout, insertV: 0.5, changes: [{u: 2, v: 4, z: 3}]};
  const refined = await core.surface.editControlPoints(refine, {preview: true});
  assert.ok("revision" in refined && refined.controlNet);
  assert.equal(refined.controlNet.net.v, 5);
  near(refined.controlNet.net.poles[14]![2], 3);
  await core.surface.editControlPoints(refine);
  assert.deepEqual(await core.surface.controlNet(face), refined.controlNet);
  await saved(core, scene);
});

test("Control points distinguish a trimmed-away span from a shared edge", async (t) => {
  const {core, scene} = await startCore(t, "Trimmed control grid");
  const sceneId = scene.id,
    {xy, yz} = scene.construction.builtin.planes;
  const body = sheet(await core.surface.patch({sceneId, grid: {plane: xy, width: 100, height: 40, u: 8, v: 4}}));
  const cut = committed(await scene.construction.create({type: "offsetPlane", support: yz, offset: 40}));
  await core.surface.cutByPlane({sceneId, body, plane: {sceneId, id: cut.id}});
  const face = (await scene.getProxyFor(body)).faces[0]!.face;
  const {inactive, locked} = await core.surface.controlNet(face);
  assert.ok(inactive?.includes(29));
  assert.deepEqual(locked, inactive);
  const before = await core.surface.properties(body);
  const history = await scene.timeline.list();
  await assert.rejects(
    core.surface.editControlPoints({sceneId, face, changes: [{u: 7, v: 1, z: 8}]}),
    /outside the visible trim/i
  );
  assert.deepEqual(await core.surface.properties(body), before);
  assert.equal((await scene.timeline.list()).length, history.length);
  await core.surface.editControlPoints({sceneId, face, changes: [{u: 1, v: 1, z: 8}]});
  assert.ok((await core.surface.properties(body)).areaMm2 > before.areaMm2 + 1);
});

test("Control points reshape a drilled solid without disturbing its hole", async (t) => {
  const {core, scene} = await startCore(t, "Drilled lid");
  const sceneId = scene.id;
  const rect = await rectangle(scene, [0, 0], [40, 20]);
  const block = committed(await core.solid.extrude(rect.profile, {length1: 20})).newSolids[0]!;
  const solid = await scene.bodies.get(block.id);
  const hole = await circle(scene, 3, [20, 10]);
  await core.solid.extrude(hole.profile, {length1: 30, mode: "cut", targets: [solid]});
  const face = await solid.faces.query({normal: [0, 0, 1]}).only();
  const {net, locked, layout} = await core.surface.controlNet(face);
  const index = net.poles.findIndex((_, i) => !locked.includes(i));
  assert.ok(index >= 0);
  const center = Math.floor(net.u / 2) * net.v + Math.floor(net.v / 2);
  assert.ok(locked.includes(center));
  const lift = (i: number) => ({u: Math.floor(i / net.v), v: i % net.v, z: 3});
  await assert.rejects(core.surface.editControlPoints({sceneId, face, layout, changes: [lift(center)]}), /Unstitch/i);
  const before = await volume(solid);
  await core.surface.editControlPoints({sceneId, face, layout, changes: [lift(index)]});
  assert.ok((await volume(solid)) > before + 0.1);
  const props = await core.surface.properties(block);
  assert.equal(props.freeEdges, 0);
  assert.equal(props.faces, 7);
  const faces = await Promise.all((await solid.faces.all()).map((f) => solid.faces.properties(f)));
  near(faces.find((f) => f.surface === "cylinder")!.areaMm2, 120 * Math.PI, 1e-4);
  await saved(core, scene);
});

test("Control points retain periodic seams, curved trims and solid end caps", async (t) => {
  const {core, scene} = await startCore(t, "Converted cylinders");
  const sceneId = scene.id;
  const c = await circle(scene, 20);
  const wall = sheet(await core.surface.extrude({sceneId, profile: path(c.edge), distance: 30}));
  const sketch = await scene.sketches.create(scene.construction.builtin.planes.xz);
  const hole = await sketch.primitives.add("circle", {center: [0, 15], diameter: 8});
  await sketch.complete();
  await core.surface.trim({sceneId, body: wall, boundary: path(...hole.curves)});
  const face = (await scene.getProxyFor(wall)).faces[0]!.face;
  const before = await core.surface.properties(wall);
  assert.equal(before.freeEdges, 4);
  const input = {sceneId, face, changes: [{u: 1, v: 1, x: 8}]};
  const preview = await core.surface.editControlPoints(input, {preview: true});
  assert.ok("revision" in preview && preview.controlNet?.net.periodicU);
  await core.surface.editControlPoints(input);
  const after = await core.surface.properties(wall);
  assert.equal(after.freeEdges, before.freeEdges);
  assert.equal(after.faces, 1);
  assert.ok(after.areaMm2 > before.areaMm2 + 1);
  const block = committed(await core.solid.extrude(c.profile, {length1: 30})).newSolids[0]!;
  const solid = await scene.bodies.get(block.id);
  const side = (await scene.getProxyFor(block)).faces.find((f) => f.edgeIds.length >= 3)!.face;
  const {net, locked} = await core.surface.controlNet(side);
  assert.equal(locked.length, net.u * 2);
  const initial = await volume(solid);
  await core.surface.editControlPoints({sceneId, face: side, changes: [{u: 3, v: 1, x: 1}]});
  assert.ok(Math.abs((await volume(solid)) - initial) > 1);
  const cap = await solid.faces.query({normal: [0, 0, 1]}).only();
  near((await solid.faces.properties(cap)).areaMm2, 400 * Math.PI, 1e-4);
  const top = await core.surface.controlNet(cap);
  const i = top.net.poles.findIndex((_, i) => !top.locked.includes(i));
  assert.ok(i >= 0);
  await core.surface.editControlPoints({
    sceneId,
    face: cap,
    changes: [{u: Math.floor(i / top.net.v), v: i % top.net.v, z: 2}],
  });
  assert.equal((await core.surface.properties(block)).freeEdges, 0);
  const report = await scene.timeline.replay({branch: "main", after: null});
  assert.ok(report.success, JSON.stringify(report));
});

test("Control points preserve a transverse bore in a cylindrical solid", async (t) => {
  const {core, scene} = await startCore(t, "Cross-drilled cylinder");
  const sceneId = scene.id;
  const {profile} = await circle(scene, 20);
  const ref = committed(await core.solid.extrude(profile, {length1: 30})).newSolids[0]!;
  const solid = await scene.bodies.get(ref.id);
  const sketch = await scene.sketches.create(scene.construction.builtin.planes.xz);
  await sketch.primitives.add("circle", {center: [0, 15], diameter: 8});
  await sketch.complete();
  await core.solid.extrude(await sketch.regions.only(), {type: "symmetric", length1: 80, mode: "cut", targets: [solid]});
  const proxy = await scene.getProxyFor(ref);
  const side = proxy.faces.find((f) => f.edgeIds.length === 5)!.face;
  const bore = proxy.faces.find((f) => f.edgeIds.length === 3)!.face;
  const area = (await solid.faces.properties(bore)).areaMm2;
  const before = await volume(solid);
  const {net, locked} = await core.surface.controlNet(side);
  const i = net.poles.findIndex((_, i) => !locked.includes(i));
  assert.ok(i >= 0);
  await core.surface.editControlPoints({sceneId, face: side, changes: [{u: Math.floor(i / net.v), v: i % net.v, x: 2}]});
  assert.ok(Math.abs((await volume(solid)) - before) > 1);
  near((await solid.faces.properties(bore)).areaMm2, area, 1e-4);
  assert.equal((await core.surface.properties(ref)).freeEdges, 0);
});

test("Surface F, partial and complete revolutions classify the result", async (t) => {
  const {core, scene} = await startCore(t, "Automatic closure");
  const sceneId = scene.id;
  const sketch = await scene.sketches.create(scene.construction.builtin.planes.xz);
  const arc = await sketch.primitives.add("arc", {center: [0, 0], radius: 10, start: -90, end: 90});
  await sketch.complete();
  const input = {sceneId, profile: path(...arc.curves), axis: {type: "global", axis: "z"} as const};
  const fork = (await scene.timeline.list()).at(-1)!.id;
  const partial = committed(await core.surface.revolve({...input, angle: 270}));
  near((await core.surface.properties(sheet(partial))).areaMm2, 300 * Math.PI, 1e-4);
  const branch = await scene.timeline.branches.create({after: fork, name: "Open hemisphere"});
  const hemisphere = sheet(await core.surface.revolve({...input, angle: 180}));
  near((await core.surface.properties(hemisphere)).areaMm2, 200 * Math.PI, 1e-4);
  await scene.timeline.branches.activate("main");
  near((await core.surface.properties(sheet(partial))).areaMm2, 300 * Math.PI, 1e-4);
  const sphere = committed(await core.surface.revolve({...input, angle: 360}, {editFeature: partial.id}));
  assert.equal(sphere.id, partial.id);
  near(await volume(await scene.bodies.get(sphere.newSolids[0]!.id)), (4000 * Math.PI) / 3, 1e-4);
  const ring = await circle(scene, 2, [20, 0]);
  const torus = committed(
    await core.surface.revolve({sceneId, profile: path(ring.edge), axis: {type: "global", axis: "y"}, angle: 360})
  );
  near(await volume(await scene.bodies.get(torus.newSolids[0]!.id)), 160 * Math.PI ** 2, 1e-4);
  await scene.history.undo();
  assert.equal((await scene.bodies.all()).length, 1);
  await scene.history.redo();
  assert.equal((await scene.bodies.all()).length, 2);
  await scene.timeline.branches.activate(branch.id);
  near((await core.surface.properties(hemisphere)).areaMm2, 200 * Math.PI, 1e-4);
  await scene.timeline.branches.activate("main");
  await saved(core, scene, "06-automatic-closure");
});

test("Surface diagnostics preserve geometry on rejected edits", async (t) => {
  const {core, scene} = await startCore(t, "Stitch diagnostics");
  const sceneId = scene.id;
  const plane = scene.construction.builtin.planes.xy;
  const grid = {plane, width: 40, height: 30};
  const a = sheet(await core.surface.patch({sceneId, grid}));
  const b = sheet(await core.surface.patch({sceneId, grid: {...grid, offset: 8}}));
  const before = await scene.timeline.list();
  await assert.rejects(
    core.surface.patch({
      sceneId,
      net: {
        u: 2,
        v: 2,
        degreeU: 1,
        degreeV: 1,
        poles: [
          [0, 0, 0],
          [0, 20, 0],
          [20, 20, 0],
          [20, 0, 0],
        ],
      },
    })
  );
  await assert.rejects(core.surface.stitch({sceneId, bodies: [a, a]}));
  await assert.rejects(core.surface.stitch({sceneId, bodies: [a, b]}));
  await assert.rejects(core.surface.patch({sceneId, grid: {...grid, width: 0}}));
  await assert.rejects(core.surface.reverseNormals({sceneId, body: a}, {editFeature: before[0]!.id}));
  assert.deepEqual(await scene.timeline.list(), before);
  await saved(core, scene, "07-stitch-diagnostics");
});

test("Surface closure on a closed sweep, five walls, a lid and a removed face", async (t) => {
  const {core, scene} = await startCore(t, "Closure tests");
  const sceneId = scene.id;
  const orbit = await circle(scene, 20);
  const section = await scene.sketches.create(scene.construction.builtin.planes.xz);
  const ring = await section.primitives.add("circle", {center: [20, 0], diameter: 4});
  await section.complete();
  const loop = committed(
    await core.surface.sweep({sceneId, profile: path({sceneId, sketchId: section.id, id: ring.id}), path: path(orbit.edge)})
  );
  assert.equal(loop.newSolids.length, 1);
  near(await volume(await scene.bodies.get(loop.newSolids[0]!.id)), 160 * Math.PI ** 2, 1e-4);
  const rect = await rectangle(scene, [0, 0], [12, 8]);
  const profile = path(...rect.lines);
  const side = sheet(await core.surface.extrude({sceneId, profile, distance: 10}));
  const base = sheet(await core.surface.patch({sceneId, boundary: profile}));
  const five = sheet(await core.surface.stitch({sceneId, bodies: [side, base]}));
  const stats = await core.surface.properties(five);
  assert.equal(stats.faces, 5);
  assert.equal(stats.freeEdges, 4);
  const top = sheet(
    await core.surface.patch({sceneId, grid: {plane: scene.construction.builtin.planes.xy, width: 12, height: 8, offset: 10}})
  );
  const closed = committed(await core.surface.stitch({sceneId, bodies: [five, top]}));
  const solid = await scene.bodies.get(closed.newSolids[0]!.id);
  near(await volume(solid), 960);
  const cap = await solid.faces.query({normal: [0, 0, -1]}).only();
  const parts = committed(await core.surface.unstitch({sceneId, faces: [cap]}));
  assert.equal(parts.newSurfaces?.length, 2);
  assert.deepEqual(parts.removedSolids, closed.newSolids);
  const repair = committed(await core.surface.stitch({sceneId, bodies: parts.newSurfaces!}));
  near(await volume(await scene.bodies.get(repair.newSolids[0]!.id)), 960);
});

test("Surface curved extension and connected trim regions", async (t) => {
  const {core, scene} = await startCore(t, "Curved extension");
  const sceneId = scene.id,
    plane = scene.construction.builtin.planes.xy;
  const circleProfile = await circle(scene, 10);
  const tube = sheet(await core.surface.extrude({sceneId, profile: path(circleProfile.edge), distance: 20}));
  const proxy = await scene.getProxyFor(tube);
  assert.equal((await core.surface.properties(tube)).freeEdges, 2);
  const edge = proxy.edges.find((e) => e.closed && proxy.edgePoints[3 * e.firstPoint + 2]! > 19)!;
  const extension = {sceneId, edge: {type: "edge" as const, edge: edge.edge}, distance: 5};
  for (const mode of ["natural", "straight", "tangent"] as const) {
    const preview = await core.surface.extend({...extension, mode}, {preview: true});
    assert.ok("extendHandle" in preview && preview.extendHandle);
    near(preview.extendHandle.origin[2], 25);
    near(preview.extendHandle.direction[2], 1);
  }
  await core.surface.extend(extension);
  near((await core.surface.properties(tube)).areaMm2, 500 * Math.PI, 1e-4);
  const walls = sheet(
    await core.surface.extrude({sceneId, profile: path(...(await rectangle(scene, [2, 2], [42, 22])).lines), distance: 10})
  );
  const cutter = sheet(await core.surface.patch({sceneId, grid: {plane, width: 50, height: 25, offset: 5}}));
  await core.surface.trim({sceneId, body: walls, cutter, keep: [10, 2, 2]});
  const kept = await core.surface.properties(walls);
  assert.equal(kept.faces, 4);
  near(kept.areaMm2, 600);
  near((await core.surface.properties(cutter)).areaMm2, 1250);
});

test("Surface G0 patch replaces a tapered curved wall and follows draft edits", async (t) => {
  const {core, scene} = await startCore(t, "Tapered wall repair");
  const sceneId = scene.id;
  const draft = await scene.parameters.add({name: "draft", formula: "-5", unit: "deg"});
  const sketch = await scene.sketches.create(scene.construction.builtin.planes.xy);
  const arc = await sketch.primitives.add("arc", {center: [0, 0], radius: 20, start: 0, end: 180});
  await sketch.primitives.add("line", {from: [20, 0], to: [20, -25]});
  await sketch.primitives.add("line", {from: [20, -25], to: [-20, -25]});
  await sketch.primitives.add("line", {from: [-20, -25], to: [-20, 0]});
  await sketch.complete();
  const profile = await sketch.regions.only();
  const base = await core.solid.extrude(profile, {length1: 30, taperAngle1: "draft"});
  const original = await volume(await scene.bodies.get(base.newSolids[0]!.id));
  const wall = await base.faces.sideFaces1({profile, edge: arc.curves[0]!}).only();
  const parts = committed(await core.surface.unstitch({sceneId, faces: [wall]})).newSurfaces!;
  const proxies = await Promise.all(parts.map((part) => scene.getProxyFor(part)));
  const proxy = proxies.find((p) => p.faces.length === 5)!;
  const removed = proxies.find((p) => p.faces.length === 1)!.body;
  const originalArea = (await core.surface.properties(removed)).areaMm2;
  await scene.remove([{type: "body", id: removed.id}]);
  const ids = proxy.faces.flatMap((f) => f.edgeIds);
  const rim = proxy.edges.filter(({edge}) => ids.filter((id) => id === edge.edgeId).length === 1);
  assert.equal(rim.length, 4);
  assert.equal(rim.filter((e) => e.pointCount === 2).length, 2);

  const curves = rim.map(({edge}) => ({type: "edge" as const, edge}));
  for (let i = 0; i < curves.length; i++) {
    const boundary = {curves: [...curves.slice(i), ...curves.slice(0, i)], reverse: i % 2 === 1};
    const preview = await core.surface.patch({sceneId, boundary}, {preview: true});
    assert.equal(preview.newSurfaces?.length, 1);
  }
  assert.equal((await scene.bodies.all()).length, 1);
  const patch = sheet(await core.surface.patch({sceneId, boundary: {curves: curves.reverse()}}));
  near((await core.surface.properties(patch)).areaMm2, originalArea, 1e-4);
  const repair = committed(await core.surface.stitch({sceneId, bodies: [proxy.body, patch]}));
  assert.equal(repair.newSolids.length, 1);
  const result = repair.newSolids[0]!;
  assert.equal((await core.surface.properties(result)).freeEdges, 0);
  near(await volume(await scene.bodies.get(result.id)), original, 0.001);
  await scene.parameters.update(draft.id, {name: "draft", formula: "-8"});
  // Integrate the quadratic cross-section area of the drafted rectangle and semicircle.
  const delta = 30 * Math.tan((-8 * Math.PI) / 180);
  const area = (d: number) => 2 * (20 + d) * (25 + d) + (Math.PI / 2) * (20 + d) ** 2;
  near(await volume(await scene.bodies.get(result.id)), 5 * (area(0) + 4 * area(delta / 2) + area(delta)), 0.001);
  await saved(core, scene, "08-tapered-wall-repair");
});

test("Surface G0 patch follows all four curved spline boundaries", async (t) => {
  const {core, scene} = await startCore(t, "Four curved edges");
  const sceneId = scene.id;
  const poles: SurfaceNet["poles"] = [];
  for (const x of [-10, 0, 10]) for (const y of [-10, 0, 10]) poles.push([x, y, (x ? 0 : 6) + (y ? 0 : -4)]);
  const panel = sheet(await core.surface.patch({sceneId, net: {u: 3, v: 3, degreeU: 2, degreeV: 2, poles}}));
  const {edges} = await scene.getProxyFor(panel);
  const boundary: ConstructionPath = {curves: edges.map(({edge}) => ({type: "edge", edge}))};
  const patch = sheet(await core.surface.patch({sceneId, boundary}));
  const proxy = await scene.getProxyFor(patch);
  const {net} = await core.surface.controlNet(proxy.faces[0]!.face);
  assert.deepEqual([net.u, net.v, net.degreeU, net.degreeV], [3, 3, 2, 2]);
  assert.equal(proxy.edges.length, 4);
  for (const edge of proxy.edges) {
    assert.ok(edge.pointCount > 2);
    for (let i = edge.firstPoint; i < edge.firstPoint + edge.pointCount; i++) {
      const x = proxy.edgePoints[3 * i]!,
        y = proxy.edgePoints[3 * i + 1]!,
        z = proxy.edgePoints[3 * i + 2]!;
      near(Math.max(Math.abs(x), Math.abs(y)), 10, 1e-5);
      near(z, 3 * (1 - (x / 10) ** 2) - 2 * (1 - (y / 10) ** 2), 1e-5);
    }
  }
});

test("Surface patch continuity around a trimmed circular opening", async (t) => {
  const {core, scene} = await startCore(t, "Boundary continuity");
  const sceneId = scene.id;
  const panel = sheet(
    await core.surface.patch({sceneId, boundary: path(...(await rectangle(scene, [-20, -20], [20, 20])).lines)})
  );
  const circleProfile = await circle(scene, 5);
  await core.surface.trim({sceneId, body: panel, boundary: path(circleProfile.edge)});
  const proxy = await scene.getProxyFor(panel);
  const rim = proxy.edges.find((e) => e.closed)!;
  const support = proxy.faces[0]!.face;
  for (const continuity of ["g0", "g1", "g2"] as const) {
    const patch = sheet(
      await core.surface.patch({
        sceneId,
        boundary: {curves: [{type: "edge", edge: rim.edge}]},
        supports: [support],
        continuity,
      })
    );
    near((await core.surface.properties(patch)).areaMm2, 25 * Math.PI, 1e-3);
    const sampled = await scene.getProxyFor(patch);
    for (let i = 2; i < sampled.positions.length; i += 3) {
      near(sampled.positions[i]!, 0, 1e-4);
      near(Math.abs(sampled.normals[i]!), 1, 1e-5);
    }
  }
});

test("Surface G1 and G2 patches preserve the curved support across a split trim", async (t) => {
  const {core, scene} = await startCore(t, "Curved seam");
  const sceneId = scene.id;
  // Quadratic Bezier support z = (x² + y²) / 400. Each radial section
  // has nonzero second derivative, so a planar disk cannot pass this test.
  const poles: SurfaceNet["poles"] = [];
  for (const x of [-20, 0, 20]) for (const y of [-20, 0, 20]) poles.push([x, y, (x ? 1 : -1) + (y ? 1 : -1)]);
  const panel = sheet(await core.surface.patch({sceneId, net: {u: 3, v: 3, degreeU: 2, degreeV: 2, poles}}));
  const hole = await circle(scene, 5);
  await core.surface.trim({sceneId, body: panel, boundary: path(hole.edge)});
  const proxy = await scene.getProxyFor(panel);
  const rim = proxy.edges.filter(
    ({firstPoint}) => Math.hypot(proxy.edgePoints[firstPoint * 3]!, proxy.edgePoints[firstPoint * 3 + 1]!) < 6
  );
  assert.equal(rim.length, 2);
  const support = proxy.faces[0]!.face;
  const baseline = (await core.surface.controlNet(support)).net;
  for (const continuity of ["g1", "g2"] as const) {
    const patch = sheet(
      await core.surface.patch({
        sceneId,
        boundary: {curves: rim.map((e) => ({type: "edge", edge: e.edge}))},
        supports: [support],
        continuity,
      })
    );
    const sample = await scene.getProxyFor(patch);
    assert.deepEqual((await core.surface.controlNet(sample.faces[0]!.face)).net, baseline);
    near(
      (await core.surface.properties(patch)).areaMm2,
      ((2 * Math.PI * 200 ** 2) / 3) * ((1 + (5 / 200) ** 2) ** 1.5 - 1),
      1e-4
    );
    for (let i = 0; i < sample.positions.length; i += 3) {
      const x = sample.positions[i]!,
        y = sample.positions[i + 1]!,
        z = sample.positions[i + 2]!;
      near(z, (x * x + y * y) / 400, 1e-5);
      near(sample.normals[i]! / sample.normals[i + 2]!, -x / 200, 1e-5);
      near(sample.normals[i + 1]! / sample.normals[i + 2]!, -y / 200, 1e-5);
    }
  }
  const report = await scene.timeline.replay({branch: "main", after: null});
  assert.ok(report.success, JSON.stringify(report));
});

test("Surface stitching respects the requested gap and rejects a triple edge", async (t) => {
  const {core, scene} = await startCore(t, "Sheet seams");
  const sceneId = scene.id;
  const panel = (x: number, y: number, z: number, dx: number, dy: number, dz: number) =>
    core.surface
      .patch({
        sceneId,
        net: {
          u: 2,
          v: 2,
          degreeU: 1,
          degreeV: 1,
          poles: [
            [x, y, z],
            [x, y + 20, z],
            [x + dx, y + dy, z + dz],
            [x + dx, y + dy + 20, z + dz],
          ],
        },
      })
      .then(sheet);
  const a = await panel(0, 0, 0, 20, 0, 0);
  const b = await panel(20, 0, 0, 0, 0, 20);
  const c = await panel(20, 0, 0, 20, 0, -10);
  const d = await panel(20.0002, 0, 0, 0, 0, 20);
  await assert.rejects(core.surface.stitch({sceneId, bodies: [a, b, c]}));
  await assert.rejects(core.surface.stitch({sceneId, bodies: [a, d], tolerance: 0.00001}));
  const stitched = sheet(await core.surface.stitch({sceneId, bodies: [a, d], tolerance: 0.001}));
  const props = await core.surface.properties(stitched);
  assert.equal(props.faces, 2);
  assert.equal(props.freeEdges, 6);
  near(props.areaMm2, 800, 0.01);
});

test("Surface ownership and solid targeting in an active part", async (t) => {
  const {core, scene} = await startCore(t, "Surface part");
  const sceneId = scene.id;
  const plane = scene.construction.builtin.planes.xy;
  const outside = sheet(await core.surface.patch({sceneId, grid: {plane, width: 30, height: 30}}));
  const datum = committed(await scene.construction.create({type: "offsetPlane", support: plane, offset: 10}));
  const part = committed(await scene.parts.apply({type: "create", name: "Cover", parent: null, objects: [datum.id]}));
  await scene.parts.activate(part.id);
  const local = sheet(await core.surface.patch({sceneId, grid: {plane, width: 30, height: 30, offset: 5}}));
  const {profile} = await rectangle(scene, [0, 0], [20, 20]);
  const solid = await core.solid.extrude(profile, {length1: 10});
  const bore = await circle(scene, 3, [10, 10]);
  await assert.rejects(
    core.solid.extrude(bore.profile, {mode: "cut", targets: [await scene.bodies.get(local.id)], length1: 15})
  );
  const cut = await core.solid.extrude(bore.profile, {mode: "cut", length1: 15});
  assert.deepEqual(cut.affectedSolids, solid.newSolids);
  near((await core.surface.properties(local)).areaMm2, 900);
  near(await volume(await scene.bodies.get(solid.newSolids[0]!.id)), 4000 - 90 * Math.PI);
  const owners = (await scene.parts.list()).owners;
  assert.equal(owners[local.id], part.id);
  assert.equal(owners[outside.id], undefined);
  await scene.parts.activate(null);
  const {scene: restored} = await core.scene.open((await scene.save()).file.base64);
  try {
    assert.equal((await restored.parts.list()).owners[local.id], part.id);
    assert.ok((await restored.timeline.replay({branch: "main", after: null})).success);
  } finally {
    await restored.close();
  }
});

test("Extend keeps the cone rim radius in Straight and the wall slope in Tangent", async (t) => {
  const {core, scene} = await startCore(t, "Extend a flared cone");
  const sceneId = scene.id;
  const amount = await scene.parameters.add({name: "reach", formula: "5", unit: "mm"});
  const sketch = await scene.sketches.create(scene.construction.builtin.planes.xz);
  const line = await sketch.primitives.add("line", {from: [10, 0], to: [16, 8]});
  await sketch.complete();
  const cone = sheet(
    await core.surface.revolve({sceneId, profile: path(...line.curves), axis: {type: "global", axis: "z"}, angle: 360})
  );
  await core.surface.reverseNormals({sceneId, body: cone});
  const proxy = await scene.getProxyFor(cone);
  const rim = proxy.edges.find((e) => e.closed && proxy.edgePoints[3 * e.firstPoint + 2] === 8)!;
  const input = {sceneId, edge: {type: "edge" as const, edge: rim.edge}, distance: "reach"};
  for (const mode of ["straight", "natural", "tangent"] as const) {
    const preview = await core.surface.extend({...input, mode}, {preview: true});
    assert.ok("extendHandle" in preview && preview.extendHandle);
    const {
      origin: [x, y, z],
      direction,
    } = preview.extendHandle;
    near(Math.hypot(x, y), mode === "straight" ? 16 : 19);
    near(z, mode === "straight" ? 13 : 12);
    near(direction[2], mode === "straight" ? 1 : 0.8);
    near((await core.surface.properties(cone)).areaMm2, 260 * Math.PI);
    await scene.discardPreview();
  }
  const straight = committed(await core.surface.extend({...input, mode: "straight"}));
  assert.deepEqual(straight.affectedSurfaces, [cone]);
  near((await core.surface.properties(cone)).areaMm2, 420 * Math.PI);
  const joined = await scene.getProxyFor(cone);
  const shared = joined.edges.find((e) => joined.faces.filter((f) => f.edgeIds.includes(e.edge.edgeId)).length === 2)!;
  await assert.rejects(
    core.surface.extend({...input, edge: {type: "edge", edge: shared.edge}, mode: "tangent"}),
    /free edge/
  );
  const edit = committed(await core.surface.extend({...input, mode: "tangent"}, {editFeature: straight.id}));
  assert.equal(edit.id, straight.id);
  near((await core.surface.properties(cone)).areaMm2, 435 * Math.PI);
  await scene.parameters.update(amount.id, {formula: "10"});
  near((await core.surface.properties(cone)).areaMm2, 640 * Math.PI);
  await saved(core, scene);
});

test("Extend Straight accepts optional axis, sketch line and edge directions", async (t) => {
  const {core, scene} = await startCore(t, "Straight extension");
  const sceneId = scene.id;
  const {lines} = await rectangle(scene, [0, 0], [40, 20]);
  const flat = sheet(await core.surface.patch({sceneId, boundary: path(...lines)}));
  const upright = sheet(await core.surface.extrude({sceneId, profile: path(lines[0]!), distance: 15}));
  const panel = await scene.getProxyFor(upright);
  const vertical = panel.edges.find(
    (e) => panel.edgePoints[e.firstPoint * 3 + 2] !== panel.edgePoints[(e.firstPoint + 1) * 3 + 2]
  )!;
  const proxy = await scene.getProxyFor(flat);
  const right = proxy.edges.find(
    (e) => proxy.edgePoints[e.firstPoint * 3] === 40 && proxy.edgePoints[(e.firstPoint + 1) * 3] === 40
  )!;
  const input = {sceneId, edge: {type: "edge" as const, edge: right.edge}, distance: 6};
  const direction = {type: "edge" as const, edge: vertical.edge};
  const before = await scene.timeline.list();
  await assert.rejects(core.surface.extend({...input, mode: "tangent", direction}), /Only Straight/);
  await assert.rejects(core.surface.extend({...input, mode: "straight", direction: {type: "global", axis: "y"}}), /parallel/);
  await assert.rejects(core.surface.extend({...input, mode: "straight", distance: 0}), /positive/);
  assert.deepEqual(await scene.timeline.list(), before);
  for (const mode of ["straight", "tangent", "natural"] as const) {
    const preview = await core.surface.extend({...input, mode}, {preview: true});
    assert.ok("extendHandle" in preview && preview.extendHandle);
    near(preview.extendHandle.origin[0], 46);
    near(preview.extendHandle.direction[0], 1);
  }
  for (const dir of [
    {type: "global", axis: "z"},
    {type: "construction", axis: scene.construction.builtin.axes.z},
    {type: "sketchLine", line: lines[0]!},
    direction,
  ] as const) {
    const preview = await core.surface.extend({...input, mode: "straight", direction: dir}, {preview: true});
    assert.ok("extendHandle" in preview && preview.extendHandle);
    near(Math.abs(preview.extendHandle.direction[dir.type === "sketchLine" ? 0 : 2]), 1);
  }
  const applied = committed(await core.surface.extend({...input, mode: "straight", direction}));
  assert.ok(applied.operation.type === "surfaceExtend" && applied.operation.inputs.direction?.type === "edge");
  assert.ok(applied.operation.inputs.direction.edge.boundary);
  const props = await core.surface.properties(flat);
  near(props.areaMm2, 920);
  assert.equal(props.faces, 2);
  await saved(core, scene);
});

test("Extend Tangent follows the varying tangent plane on a twisted sheet", async (t) => {
  const {core, scene} = await startCore(t, "Freeform extension");
  const sceneId = scene.id;
  // z = xy/20. At x = 0 the edge is straight but the face slope varies from 0 to 1.
  const body = sheet(
    await core.surface.patch({
      sceneId,
      net: {
        u: 2,
        v: 2,
        degreeU: 1,
        degreeV: 1,
        poles: [
          [0, 0, 0],
          [0, 20, 0],
          [30, 0, 0],
          [30, 20, 30],
        ],
      },
    })
  );
  const proxy = await scene.getProxyFor(body);
  const side = proxy.edges.find(
    (e) => proxy.edgePoints[e.firstPoint * 3] === 0 && proxy.edgePoints[(e.firstPoint + 1) * 3] === 0
  )!;
  const input = {sceneId, edge: {type: "edge" as const, edge: side.edge}, distance: 5};
  const straight = await core.surface.extend({...input, mode: "straight"}, {preview: true});
  assert.ok("extendHandle" in straight && straight.extendHandle);
  near(straight.extendHandle.direction[0], -2 / Math.sqrt(5));
  near(straight.extendHandle.direction[2], -1 / Math.sqrt(5));
  const result = committed(await core.surface.extend({...input, mode: "tangent"}));
  assert.deepEqual(result.affectedSurfaces, [body]);
  const extended = await scene.getProxyFor(body);
  const far = extended.edges.find(
    (e) => extended.edgePoints[e.firstPoint * 3]! < -3 && extended.edgePoints[(e.firstPoint + e.pointCount - 1) * 3]! < -3
  )!;
  assert.ok(far.pointCount > 2);
  for (let i = far.firstPoint; i < far.firstPoint + far.pointCount; i++) {
    const x = extended.edgePoints[3 * i]!,
      y = extended.edgePoints[3 * i + 1]!,
      z = extended.edgePoints[3 * i + 2]!;
    near(Math.hypot(x, z), 5, 1e-5);
    near(z, (x * y) / 20, 1e-5);
  }
  assert.equal((await core.surface.properties(body)).freeEdges, 6);
  await saved(core, scene);
});

test("Extend follows both rims of a tapered extrusion and rejects a collapsed arc", async (t) => {
  const {core, scene} = await startCore(t, "Extend tapered tube");
  const sceneId = scene.id;
  const circleProfile = await circle(scene, 20);
  const tube = sheet(
    await core.surface.extrude({sceneId, profile: path(circleProfile.edge), parameters: {length1: 20, taperAngle1: 15}})
  );
  const proxy = await scene.getProxyFor(tube);
  const top = proxy.edges.find((e) => e.closed && proxy.edgePoints[3 * e.firstPoint + 2]! > 19)!;
  const bottom = proxy.edges.find((e) => e.closed && proxy.edgePoints[3 * e.firstPoint + 2]! < 1)!;
  const input = {sceneId, edge: {type: "edge" as const, edge: top.edge}, distance: 5};
  await assert.rejects(
    core.surface.extend({...input, mode: "straight", direction: {type: "global", axis: "x"}}),
    /plane of the rim/
  );
  await assert.rejects(
    core.surface.extend({...input, edge: {type: "edge", edge: bottom.edge}, distance: 80, mode: "tangent"}),
    /axis/
  );
  const angle = Math.PI / 12;
  const radius = 20 + 20 * Math.tan(angle);
  const lower = await core.surface.extend(
    {...input, edge: {type: "edge", edge: bottom.edge}, mode: "tangent"},
    {preview: true}
  );
  assert.ok("extendHandle" in lower && lower.extendHandle);
  near(lower.extendHandle.origin[2], -5 * Math.cos(angle));
  const upper = await core.surface.extend({...input, mode: "tangent"}, {preview: true});
  assert.ok("extendHandle" in upper && upper.extendHandle);
  near(upper.extendHandle.origin[2], 20 + 5 * Math.cos(angle));
  await core.surface.extend({...input, mode: "tangent"});
  const result = await core.surface.properties(tube);
  near(result.areaMm2, Math.PI * (20 + radius + 5 * Math.sin(angle)) * (20 / Math.cos(angle) + 5), 1e-4);
  assert.equal(result.freeEdges, 2);
  assert.equal(result.faces, 1);
});

test("Extend Natural follows the cylinder arc while Tangent adds a flat strip", async (t) => {
  const {core, scene} = await startCore(t, "Extend a quarter cylinder");
  const sceneId = scene.id;
  const sketch = await scene.sketches.create(scene.construction.builtin.planes.xy);
  const arc = await sketch.primitives.add("arc", {center: [0, 0], radius: 10, start: 0, end: 90});
  await sketch.complete();
  const wall = sheet(await core.surface.extrude({sceneId, profile: path(...arc.curves), distance: 20}));
  const proxy = await scene.getProxyFor(wall);
  const edge = proxy.edges.find((e) => e.pointCount === 2 && proxy.edgePoints[3 * e.firstPoint] === 10)!;
  const input = {sceneId, edge: {type: "edge" as const, edge: edge.edge}, distance: 5};
  const natural = await core.surface.extend(input, {preview: true});
  assert.ok("extendHandle" in natural && natural.extendHandle);
  near(natural.extendHandle.origin[0], 10 * Math.cos(0.5));
  near(natural.extendHandle.origin[1], -10 * Math.sin(0.5));
  near(natural.extendHandle.direction[0], -Math.sin(0.5));
  const tangent = await core.surface.extend({...input, mode: "tangent"}, {preview: true});
  assert.ok("extendHandle" in tangent && tangent.extendHandle);
  near(tangent.extendHandle.origin[0], 10);
  near(tangent.extendHandle.origin[1], -5);
  near(tangent.extendHandle.direction[1], -1);
  await core.surface.extend({...input, mode: "tangent"});
  const body = await scene.bodies.get(wall.id);
  const faces = await Promise.all((await body.faces.all()).map((face) => body.faces.properties(face)));
  near(faces.find((f) => f.surface === "plane")!.areaMm2, 100);
  near(faces.find((f) => f.surface === "cylinder")!.areaMm2, 100 * Math.PI);
});
