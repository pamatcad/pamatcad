import assert from "node:assert/strict";
import { test } from "node:test";
import { Core, WebSocketTransport, type Method, type Parameters } from "@pamatcad/sdk";
import { startCore } from "../../support/core.js";
import { block, circle, rectangle, near, volume } from "../../support/extrude.js";
import type { BodyProxy, HelixDefinition, Thread } from "@pamatcad/sdk";

const path: HelixDefinition = {
  shape: { type: "circular", axis: { type: "global", axis: "z" }, diameter: 10 },
  extent: { type: "pitchTurns", pitch: 3, turns: 2.5 },
};
test("Helix and Coil retain a construction path across replay", async (t) => {
  const { core, scene } = await startCore(t, "Helix and Coil");
  const helix = await scene.construction.helix(path);
  const items = await scene.construction.list();
  assert.equal(items.helices.length, 1);
  const points = items.helices[0]!.points;
  near(points.at(-1)![2], 7.5);
  near(points.at(-1)![0], -5);
  await assert.rejects(
    core.solid.coil({
      sceneId: scene.id,
      trajectory: { type: "helix", helix: helix.reference },
      section: { type: "circle", diameter: 3 },
    }),
    /overlaps/,
  );
  const preview = await core.solid.coil({
    sceneId: scene.id,
    trajectory: { type: "helix", helix: helix.reference },
    section: { type: "circle", diameter: 1 },
    orientation: "axial",
    rotation: 90,
    placement: "outside",
  }, { preview: true });
  const guide = preview.helicalGuide;
  assert.ok(guide?.section);
  for (const i of [0, 1, 2] as const) {
    near(guide.start[i], points[0]![i]);
    near(guide.end[i], points.at(-1)![i]);
  }
  near(guide.section.origin[0], 5.5);
  near(guide.section.u[2], 1);
  near(guide.section.v[0], -1);
  const result = await core.solid.coil({
    sceneId: scene.id,
    trajectory: { type: "helix", helix: helix.reference },
    section: { type: "circle", diameter: 1 },
  });
  const body = await scene.bodies.get(result.newSolids[0]!.id);
  assert.ok(!("helicalGuide" in result));
  const v = await volume(body);
  assert.ok(Math.abs(v - (Math.PI / 4) * Math.hypot(10 * Math.PI, 3) * 2.5) < 0.02);
  const reopened = (await core.scene.open((await scene.save()).file.base64)).scene;
  await reopened.timeline.replay({ branch: (await reopened.timeline.status()).branch, after: null });
  near(await volume(await reopened.bodies.get(body.id)), v);
});
// References from full intersection checks on the entire solid. A normal
// trapezoid rotates as it travels, so its volume is not a one-turn multiple.
for (const [orientation, expected] of [["normal", 392.3111822561558], ["axial", 392.69908303021435]] as const)
  test(`Coil: full five-turn ${orientation} trapezoid preserves caps and volume through replay`, async t => {
    const {core,scene} = await startCore(t, "Coil clearance");
    const definition: HelixDefinition = {
      shape: {type:"circular", axis:{type:"global",axis:"z"}, diameter:20},
      extent: {type:"pitchHeight", pitch:3, height:15},
    };
    const input = {
      sceneId:scene.id, trajectory:{type:"inline", definition}, orientation,
      section:{type:"trapezoid",width:1.5,topWidth:1,height:1},mode:"newBody",
    } as const;
    const preview = await core.solid.coil(input,{preview:true});
    near(preview.newSolidProperties[0]!.volume.value,expected,1e-4);
    const proxy = await scene.getProxyFor(preview.newSolids[0]!,{preview:true,revision:preview.revision});
    assert.equal(proxy.faces.length,6);
    assert.equal(proxy.edges.length,12);
    assert.equal((await scene.bodies.all()).length,0);
    const committed = await core.solid.coil(input);
    const id = committed.newSolids[0]!.id;
    near(await volume(await scene.bodies.get(id)),expected,1e-4);
    await scene.timeline.replay({branch:(await scene.timeline.status()).branch, after:null});
    near(await volume(await scene.bodies.get(id)),expected,1e-4);
  });

test("Coil rectangle checks all five turns and recovers after a width overlap", async t => {
  const {core,scene} = await startCore(t, "Rectangle clearance");
  const input = (width: number, orientation: "normal" | "axial" = "normal") => ({
    sceneId:scene.id, orientation, section:{type:"rectangle",width,height:1},
    trajectory:{type:"inline", definition:{
      shape:{type:"circular",axis:{type:"global",axis:"z"},diameter:20},
      extent:{type:"pitchHeight",pitch:3,height:15},
    }},
  } as const);
  const length = Math.hypot(100*Math.PI,15);
  for (const width of [2.68,2.70,2.85,2.864]) {
    const preview = await core.solid.coil(input(width),{preview:true});
    near(preview.newSolidProperties[0]!.volume.value,width*length,1e-3);
    const proxy = await scene.getProxyFor(preview.newSolids[0]!,{preview:true,revision:preview.revision});
    assert.equal(proxy.faces.length,6);
    assert.equal(proxy.edges.length,12);
  }
  for (const width of [2.865,3.25]) {
    await assert.rejects(core.solid.coil(input(width),{preview:true}),/overlaps adjacent turns/);
  }
  await assert.rejects(core.solid.coil(input(3.25)),/overlaps adjacent turns/);
  assert.equal((await scene.bodies.all()).length,0);
  const axial = await core.solid.coil(input(3.25,"axial"),{preview:true});
  near(axial.newSolidProperties[0]!.volume.value,3.25*100*Math.PI,1e-3);
  const recovered = await core.solid.coil(input(2.85),{preview:true});
  near(recovered.newSolidProperties[0]!.volume.value,2.85*length,1e-3);
  const result = await core.solid.coil(input(2.85));
  const id = result.newSolids[0]!.id;
  near(await volume(await scene.bodies.get(id)),2.85*length,1e-3);
  await scene.timeline.replay({branch:(await scene.timeline.status()).branch,after:null});
  near(await volume(await scene.bodies.get(id)),2.85*length,1e-3);
});

test("Coil preview promotes one level per edit, keeps repeat reads stable and resets on discard", async t => {
  const {core,scene} = await startCore(t, "Coil preview detail");
  const input = {
    sceneId:scene.id, mode:"newBody", section:{type:"circle", diameter:1},
    trajectory:{type:"inline", definition:{
      shape:{type:"circular",axis:{type:"global",axis:"z"},diameter:20},
      extent:{type:"pitchHeight",pitch:3,height:3},
    }},
  } as const;
  const counts: number[] = [];
  for (let i=0; i<4; i++) {
    if (i===3) await scene.discardPreview();
    const preview = await core.solid.coil(input,{preview:true});
    const ref = preview.newSolids[0]!;
    const query = {preview:true, revision:preview.revision};
    const proxy = await scene.getProxyFor(ref,query);
    if (!i) assert.deepEqual(await scene.getProxyFor(ref,query),proxy);
    assert.equal(proxy.faces.length,3);
    counts.push(proxy.triangles.length/3);
  }
  const [d,c,b,restarted] = counts;
  assert.ok(d! > 0 && d! < c! && c! <= 12_500 && b! > 12_500 && b! <= 50_000, counts.join(", "));
  assert.equal(restarted,d);
  assert.equal((await scene.bodies.all()).length,0);
});

test("Coil preview caps a thin wire and Apply restores full display quality", async t => {
  const {core,scene} = await startCore(t, "Coil triangle limit");
  const input = {
    sceneId:scene.id, mode:"newBody", section:{type:"circle", diameter:1},
    trajectory:{type:"inline", definition:{
      shape:{type:"circular",axis:{type:"global",axis:"z"},diameter:20},
      extent:{type:"pitchHeight",pitch:3,height:15},
    }},
  } as const;
  for (const diameter of [0.5, 1]) {
    await scene.discardPreview();
    const result = await core.solid.coil({...input,section:{type:"circle",diameter}}, {preview:true});
    const proxy = await scene.getProxyFor(result.newSolids[0]!, {preview:true,revision:result.revision});
    assert.ok(proxy.triangles.length>0 && proxy.triangles.length/3<=50_000);
    assert.equal(proxy.faces.length,3);
    assert.equal(proxy.edges.length,3);
    assert.equal(proxy.faces.reduce((total,f)=>total+f.triangleCount,0),proxy.triangles.length/3);
    if (diameter===1) {
      const applied = await core.solid.coil(input);
      const ref = applied.newSolids[0]!;
      const full = await scene.getProxyFor(ref);
      assert.ok(full.triangles.length/3 > 50_000);
      assert.deepEqual(full.edgePoints,proxy.edgePoints);
      assert.deepEqual(full.edges.map(e=>e.edge.edgeId),proxy.edges.map(e=>e.edge.edgeId));
      near(await volume(await scene.bodies.get(ref.id)),result.newSolidProperties[0]!.volume.value);
    }
  }
});

test("Coil cut shares one preview limit across targets in either read order", async t => {
  const {core,scene} = await startCore(t, "Coil cut preview");
  const {profile} = await rectangle(scene,[-12,-12],[12,12]);
  const targets = [];
  for (const offset of [0.25,8]) {
    const part = await core.solid.extrude(profile,{mode:"newBody",start:{type:"offset",offset},length1:6.5});
    targets.push(part.newSolids[0]!);
  }
  const result = await core.solid.coil({
    sceneId:scene.id, mode:"cut", targets, section:{type:"circle", diameter:0.5},
    trajectory:{type:"inline", definition:{
      shape:{type:"circular",axis:{type:"global",axis:"z"},diameter:20},
      extent:{type:"pitchHeight",pitch:3,height:15},
    }},
  },{preview:true});
  assert.equal(result.affectedSolids.length,2);
  const counts = new Map<string,number>();
  for (const ref of [...targets,...targets.reverse()]) {
    const proxy = await scene.getProxyFor(ref,{preview:true,revision:result.revision});
    const n = proxy.triangles.length/3;
    assert.ok(n>0 && n<=25_000);
    if (counts.has(ref.id)) assert.equal(n,counts.get(ref.id));
    counts.set(ref.id,n);
  }
  assert.equal((await scene.bodies.all()).length,2);
});

for (const internal of [false, true])
  test("Thread with printing compensation " + (internal ? "in bore" : "on shaft"), async (t) => {
    const { core, scene } = await startCore(t, "Thread");
    const table = await core.solid.threadCatalog();
    assert.equal(new Set(table.map((f) => f.id)).size, table.length);
    assert.ok(table.every((f) => f.sizes.every((s) => s.pitch > 0 && s.diameter > 0)));
    assert.ok(table.find((f) => f.id === "print45")!.sizes.some((s) => s.diameter === 8 && s.pitch === 2.25));
    const base = internal ? await block(core, scene, 0, 6) : null;
    const { profile } = await circle(scene, 4, [5, 5]);
    const feature = await core.solid.extrude(profile, {
      length1: 6,
      ...(base ? { mode: "cut", targets: [base.body] } : {}),
    });
    const body = base?.body ?? (await scene.bodies.get(feature.newSolids[0]!.id));
    const faces = await body.faces.all();
    const props = await Promise.all(faces.map((f) => body.faces.properties(f)));
    const face = faces[props.findIndex((p) => p.surface === "cylinder")]!;
    const input: Thread = { family: "metric", face, diameter: 8, pitch: 1.25, clearance: 0.06 };
    const before = await volume(body);
    await assert.rejects(core.solid.thread({ ...input, clearance: 1 }), /Clearance/);
    const preview = await core.solid.thread(input, { preview: true });
    assert.equal(preview.operation.type, "thread");
    const guide = preview.helicalGuide;
    assert.ok(guide && !guide.section);
    near(guide.frame.origin[0], 5);
    near(guide.frame.origin[1], 5);
    near(Math.abs(guide.end[2] - guide.start[2]), 6);
    const reversed = await core.solid.thread({
      ...input, reverse: true, startOffset: 1, length: 1.25, starts: 2, cosmetic: true,
    }, { preview: true });
    const other = reversed.helicalGuide;
    assert.ok(other);
    near(other.frame.normal[2], -guide.frame.normal[2]);
    near(other.frame.origin[2], guide.frame.origin[2] + 5 * guide.frame.normal[2]);
    near(other.end[2] - other.start[2], 1.25 * other.frame.normal[2]);
    // At one pitch a two-start thread has completed half a turn.
    near(other.start[0] + other.end[0], 10);
    near(other.start[1] + other.end[1], 10);
    near(await volume(body), before);
    const output = await core.solid.thread(input);
    const after = await volume(body);
    assert.ok(internal ? after > before : after < before);
    await core.solid.thread(
      { ...input, family: "print45", pitch: 2.25, handedness: "left", rootRadius: 0.12, crestRadius: 0.08 },
      { editFeature: output.id },
    );
    const v = await volume(body);
    assert.notEqual(after, v);
    const reopened = (await core.scene.open((await scene.save()).file.base64)).scene;
    await reopened.timeline.replay({ branch: (await reopened.timeline.status()).branch, after: null });
    near(await volume(await reopened.bodies.get(body.id)), v);
  });

// Measure the modeled edges. Adapting a blank changes its volume even if the
// subsequent Boolean never cuts a groove.
for (const [length, handedness, internal] of [
  [6, "right", true],
  [10, "right", true],
  [10.5, "right", true],
  [19.5, "right", true],
  [20, "right", true],
  [20.5, "right", true],
  [21, "right", true],
  [20, "left", true],
  [20, "right", false],
] as const) {
  test(`M16x2 full-length ${handedness} ${internal ? "bore" : "shaft"} ${length} mm`, async (t) => {
    const { core, scene } = await startCore(t, "Full-length thread");
    const plate = internal
      ? await core.solid.extrude((await rectangle(scene, [-13, -13], [13, 13])).profile, { length1: length })
      : undefined;
    const cylinder = await core.solid.extrude((await circle(scene, 8)).profile, {
      length1: length,
      ...(plate ? { mode: "cut", targets: [await scene.bodies.get(plate.newSolids[0]!.id)] } : {}),
    });
    const ref = (plate ?? cylinder).newSolids[0]!;
    const body = await scene.bodies.get(ref.id);
    const faces = await body.faces.all();
    const surfaces = await Promise.all(faces.map((face) => body.faces.properties(face)));
    const face = faces[surfaces.findIndex((f) => f.surface === "cylinder")]!;
    const input: Thread = { face, family: "metric", diameter: 16, pitch: 2, handedness, fit: "match", clearance: 0 };
    const checkThread = ({ edges, edgePoints }: BodyProxy) => {
      const signedLead = handedness === "right" ? 2 : -2;
      for (const radius of [6.917468245, 8]) {
        const helix = edges.some(({ firstPoint, pointCount }) => {
          if (pointCount < 3) return false;
          const begin = firstPoint * 3, end = (firstPoint + pointCount) * 3;
          const z = edgePoints[begin + 2]!;
          if (Math.abs(edgePoints[end - 1]! - z) < 0.5) return false;
          let angle = 0;
          for (let i = begin; i < end; i += 3) {
            const x = edgePoints[i]!, y = edgePoints[i + 1]!;
            if (Math.abs(Math.hypot(x, y) - radius) > 0.001) return false;
            if (i > begin) {
              const px = edgePoints[i - 3]!, py = edgePoints[i - 2]!;
              angle += Math.atan2(px * y - py * x, px * x + py * y);
            }
            if (Math.abs(edgePoints[i + 2]! - z - signedLead * angle / (2 * Math.PI)) > 0.001) return false;
          }
          return true;
        });
        assert.ok(helix, `Missing ${handedness}-hand helical edge at diameter ${2 * radius}`);
      }
    };
    const preview = await core.solid.thread(input, { preview: true });
    checkThread(await scene.getProxyFor(ref, { preview: true, revision: preview.revision }));
    await core.solid.thread(input);
    checkThread(await scene.getProxyFor(ref));
    if (length === 20 && internal && handedness === "right") {
      const reopened = (await core.scene.open((await scene.save()).file.base64)).scene;
      await reopened.timeline.replay({ branch: (await reopened.timeline.status()).branch, after: null });
      checkThread(await reopened.getProxyFor({ ...ref, sceneId: reopened.id }));
      const dest = await core.scene.create("M16 STEP");
      const imported = await core.solid.import({
        sceneId: dest.id, filename: "M16.step", format: "step",
        base64: Buffer.from((await scene.export({ format: "step" })).bytes).toString("base64"),
      });
      checkThread(await dest.getProxyFor(imported.newSolids[0]!));
    }
  });
}

test("Helix contour, variable pitch, conical reversal and point at path", async (t) => {
  const { scene } = await startCore(t, "Spatial curves");
  const { profile } = await rectangle(scene, [-4, -3], [4, 3]);
  const param = await scene.parameters.add({ name: "rise", unit: "mm", formula: "3" });
  const h = await scene.construction.helix({
    shape: { type: "profile", profile },
    extent: {
      type: "variable",
      stations: [
        { turn: 0, pitch: 1 },
        { turn: 2, pitch: "rise" },
      ],
    },
  });
  await scene.construction.helix({
    shape: { type: "profile", profile },
    extent: { type: "pitchTurns", pitch: 1, turns: 1 },
    handedness: "left",
  });
  const [right, left] = (await scene.construction.list()).helices;
  for (const [item, sign] of [
    [right!, 1],
    [left!, -1],
  ] as const) {
    const pts = item.points;
    const area = pts.slice(1).reduce((sum, q, i) => sum + pts[i]![0] * q[1] - q[0] * pts[i]![1], 0);
    assert.ok(area * sign > 0, "contour winding follows handedness");
  }
  const sample = await scene.construction.create({
    type: "pathPoint",
    path: { curves: [{ type: "helix", helix: h.reference }] },
    percentage: 100,
  });
  assert.equal(sample.operation.type, "construction");
  near((await scene.construction.list()).points.at(-1)!.position[2], 4);
  await scene.parameters.update(param.id, { name: "lead", formula: "5" });
  near((await scene.construction.list()).points.at(-1)!.position[2], 6);
  const c = await scene.construction.helix({
    shape: { type: "conical", axis: { type: "global", axis: "z" }, diameter: 8, endDiameter: 4 },
    extent: { type: "heightTurns", height: 4, turns: 2.25 },
    reverse: true,
    handedness: "left",
  });
  const end = (await scene.construction.list()).helices.find((k) => k.reference.id === c.id)!.points.at(-1)!;
  near(end[1], 2);
  near(end[2], -4);
  await assert.rejects(scene.construction.helix({ ...path, extent: { type: "pitchTurns", pitch: 0, turns: 2 } }));
});

test("Coil axial, rectangular, tapered, sketch and multi-turn wire", async (t) => {
  const { core, scene } = await startCore(t, "Coil sections");
  const { profile } = await rectangle(scene, [-0.2, -0.35], [0.2, 0.35]);
  for (const section of [
    { type: "square", size: 0.6 },
    { type: "rectangle", width: 0.8, height: 0.4 },
    { type: "triangle", width: 0.7, height: 1 },
    { type: "trapezoid", width: 0.8, topWidth: 0.4, height: 1 },
    { type: "profile", profile },
  ] as const) {
    const c = await core.solid.coil(
      {
        sceneId: scene.id,
        trajectory: { type: "inline", definition: path },
        section,
        orientation: "axial",
        endScale: 85,
      },
      { preview: true },
    );
    assert.ok(c.newSolidProperties[0]!.volume.value > 0);
    assert.ok(c.helicalGuide?.section);
    near(c.helicalGuide.start[0], 5);
    near(c.helicalGuide.end[2], 7.5);
  }
  await scene.discardPreview();
});

for (const family of ["metric", "tr", "acme", "square", "buttress", "bspp", "npt", "gothic", "ball"])
  test("Thread family " + family + " on a partial span", async (t) => {
    const { core, scene } = await startCore(t, "Thread families");
    const { profile } = await circle(scene, 6);
    const base = await core.solid.extrude(profile, { length1: 9 });
    const body = await scene.bodies.get(base.newSolids[0]!.id);
    const face = await base.faces.sideFaces1({ profile }).only();
    const input = {
      family,
      diameter: 12,
      pitch: 2,
      face,
      length: 6,
      startOffset: 1,
      starts: family === "metric" ? 2 : 1,
      clearance: 0.04,
    };
    await core.solid.thread({ ...input, cosmetic: true });
    const [cosmetic] = (await scene.construction.list()).threadAnnotations;
    near(cosmetic!.lead, input.starts * input.pitch);
    near(cosmetic!.start, 1);
    near(await volume(body), Math.PI * 36 * 9);
    await core.solid.thread(input);
    const v = await volume(body);
    assert.ok(v > 600 && v < Math.PI * 36 * 9);
    if (family === "metric") {
      const bytes = (await scene.export({ format: "step" })).bytes;
      const dest = await core.scene.create("Thread roundtrip");
      const result = await core.solid.import({
        sceneId: dest.id,
        filename: "thread.step",
        format: "step",
        base64: Buffer.from(bytes).toString("base64"),
      });
      near(await volume(await dest.bodies.get(result.newSolids[0]!.id)), v, 0.01);
    }
  });

test("Thread end treatments leave distinct solid volumes", async (t) => {
  const { core, scene } = await startCore(t, "Thread ends");
  const { profile } = await circle(scene, 5);
  const base = await core.solid.extrude(profile, { length1: 7 });
  const face = await base.faces.sideFaces1({ profile }).only();
  const body = await scene.bodies.get(base.newSolids[0]!.id);
  let editFeature: string | undefined;
  const values: Record<string, number> = {};
  for (const startEnd of ["straight", "runout", "rounded", "chamfer", "relief", "auto"] as const) {
    const result = await core.solid.thread(
      { face, diameter: 10, pitch: 2, family: "metric", startEnd },
      { editFeature },
    );
    editFeature = result.id;
    values[startEnd] = await volume(body);
  }
  assert.ok(
    values.runout! > values.straight! &&
      values.straight! > values.rounded! &&
      values.rounded! > values.chamfer! &&
      values.chamfer! > values.relief!,
    JSON.stringify(values),
  );
  near(values.auto!, values.chamfer!);
  await scene.discardPreview();
});

test(
  "Helix, Coil and Thread commands replay on a fresh CLI server",
  { skip: process.env.PAMATCAD_TEST_RUNTIME === "wasm" },
  async (t) => {
    const { url } = await startCore(t, "Helical CLI");
    const transport = await WebSocketTransport.connect(url);
    t.after(() => transport.close());
    const commands: { method: Method; params: Parameters<Method> }[] = [];
    const responses: unknown[] = [];
    const core = new Core({
      async request(method, params) {
        commands.push(JSON.parse(JSON.stringify({ method, params })));
        const result = await transport.request(method, params);
        responses.push(result);
        return result;
      },
      close() {
        transport.close();
      },
    });
    const scene = await core.scene.create("Command replay");
    const helix = await scene.construction.helix({ ...path, extent: { type: "pitchTurns", pitch: 4, turns: 1 } });
    await core.solid.coil({
      sceneId: scene.id,
      trajectory: { type: "helix", helix: helix.reference },
      section: { type: "circle", diameter: 1 },
    });
    const { profile } = await circle(scene, 3);
    const base = await core.solid.extrude(profile, { length1: 3 });
    const face = await base.faces.sideFaces1({ profile }).only();
    await core.solid.thread({ face, diameter: 6, pitch: 1, family: "metric", clearance: 0.03 });
    await scene.dependencies();
    await (await scene.bodies.get(base.newSolids[0]!.id)).properties();
    const replay = await startCore(t, "Helical CLI");
    const target = await WebSocketTransport.connect(replay.url);
    t.after(() => target.close());
    const actual = [];
    for (const c of commands) actual.push(await target.request(c.method, c.params));
    assert.deepEqual(actual, responses);
  },
);

test("Round wall, plane limit, diameter checks and Coil cut", async (t) => {
  const { core, scene } = await startCore(t, "Wall and helix");
  const { profile } = await circle(scene, 4);
  const blank = await core.solid.extrude(profile, { length1: 4 });
  const body = await scene.bodies.get(blank.newSolids[0]!.id);
  const face = await blank.faces.sideFaces1({ profile }).only();
  const cap = await blank.faces.endCap1({ profile }).only();
  const def: HelixDefinition = {
    shape: { type: "round", source: { type: "cylinder", face } },
    extent: { type: "toPlane", pitch: 4, plane: cap },
  };
  const helix = await scene.construction.helix(def);
  const [curve] = (await scene.construction.list()).helices;
  near(curve!.points.at(-1)![2], 4);
  near(Math.hypot(...curve!.points[0]!), 4);
  const input = { face, diameter: 10, pitch: 1.5, family: "metric" };
  await assert.rejects(core.solid.thread({ ...input, fit: "reject" }), /nominal/);
  const fit = await core.solid.thread(
    {
      ...input,
      fit: "preserve",
      leftOffset: 0.02,
      rightOffset: -0.03,
      rootOffset: 0.01,
      leftCrestRadius: 0.02,
      minimumCrest: 0.08,
    },
    { preview: true },
  );
  assert.equal(fit.operation.type, "thread");
  near(fit.operation.section!.major, 8);
  await scene.discardPreview();
  const v = await volume(body);
  await core.solid.coil({
    sceneId: scene.id,
    trajectory: { type: "helix", helix: helix.reference },
    section: { type: "circle", diameter: 0.7 },
    mode: "cut",
    targets: [blank.newSolids[0]!],
  });
  assert.ok((await volume(body)) < v);
});
