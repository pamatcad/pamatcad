import assert from "node:assert/strict";
import {test} from "node:test";
import type {ConstructionPath, Scene, SurfaceLoftSection} from "@pamatcad/sdk";
import {startCore} from "../../support/core.js";
import {near, block, volume} from "../../support/extrude.js";

async function plane(scene: Scene, z: number) {
  const xy = scene.construction.builtin.planes.xy;
  if (!z) return xy;
  const offset = await scene.construction.create({type: "offsetPlane", support: xy, offset: z});
  assert.ok("id" in offset);
  return {sceneId: scene.id, id: offset.id};
}

test("Surface Loft preserves open endpoints and multiple rails, manual matching, G1 and G2", async (t) => {
  const {core, scene} = await startCore(t, "Open Loft"),
    sceneId = scene.id;
  const sections: ConstructionPath[] = [];
  for (const z of [0, 10, 20]) {
    const sk = await scene.sketches.create(await plane(scene, z));
    const a = await sk.primitives.add("line", {from: [0, 0], to: [4, 0]});
    const b = await sk.primitives.add("line", {from: [4, 0], to: [10, 0]});
    await sk.complete();
    sections.push({curves: [...a.curves, ...b.curves].map((curve) => ({type: "sketch", curve}))});
  }
  const railSketch = await scene.sketches.create(scene.construction.builtin.planes.xz);
  const rails: ConstructionPath[] = [];
  for (const x of [0, 3, 10]) {
    const line = await railSketch.primitives.add("line", {from: [x, 0], to: [x, 20]});
    rails.push({curves: [{type: "sketch", curve: line.curves[0]!}]});
  }
  await railSketch.complete();
  const input = {sceneId, sections, rails};
  const preview = await core.surface.loft(input, {preview: true});
  assert.ok(preview.operation.type === "surfaceLoft");
  for (const row of preview.operation.connections!) {
    assert.equal(row[0]!.parameter, 0);
    assert.equal(row.at(-1)!.parameter, 1);
    assert.equal(row.filter((p) => p.guided).length, 3);
  }
  const reversed = await core.surface.loft(
    {...input, sections: sections.map((s) => ({...s, reverse: true}))},
    {preview: true}
  );
  assert.ok(reversed.operation.type === "surfaceLoft");
  for (const row of reversed.operation.connections!) {
    near(row[0]!.position[0], 10);
    near(row.at(-1)!.position[0], 0);
    assert.equal(row.filter((p) => p.guided).length, 3);
  }
  const f = await core.surface.loft(input);
  assert.ok("id" in f);
  const ref = f.newSurfaces![0]!;
  near((await core.surface.properties(ref)).areaMm2, 200);
  for (const continuity of ["g1", "g2"] as const) {
    const changed = await core.surface.loft(
      {sceneId, sections: sections.map((s) => ({...s, continuity}))},
      {editFeature: f.id}
    );
    assert.deepEqual(changed.newSurfaces, [ref]);
    near((await core.surface.properties(ref)).areaMm2, 200, 1e-4);
  }
  const points: [number, number][] = [
    [0, 0],
    [0.5, 0.75],
    [1, 1],
  ];
  const changed = await core.surface.loft(
    {sceneId, sections: [sections[0]!, {...sections[1]!, points}, sections[2]!]},
    {editFeature: f.id}
  );
  assert.ok(changed.operation.type === "surfaceLoft");
  near(changed.operation.connections![1]!.find((c) => c.source === 0.5)!.position[0], 7);
  const before = await scene.timeline.list();
  await assert.rejects(core.surface.loft({...input, rails: [rails[0]!, rails[0]!]}));
  await assert.rejects(
    core.surface.loft({
      sceneId,
      sections: [
        sections[0]!,
        {
          ...sections[1]!,
          points: [
            [0.2, 0.7],
            [0.6, 0.3],
          ],
        },
      ],
    })
  );
  assert.deepEqual(await scene.timeline.list(), before);
  const {scene: copy} = await core.scene.open((await scene.save()).file.base64);
  try {
    const report = await copy.timeline.replay({branch: "main", after: null});
    assert.ok(report.success, JSON.stringify(report));
    const op = (await copy.features.get(f.id)).operation;
    assert.ok(op.type === "surfaceLoft");
    assert.ok("curves" in op.inputs.sections[1]!);
    assert.deepEqual(op.inputs.sections[1].points, points);
  } finally {
    await copy.close();
  }
});

test("Surface Loft from a face, region and closed chain has no caps and keeps legacy inputs editable", async (t) => {
  const {core, scene} = await startCore(t, "Boundary Loft"),
    sceneId = scene.id;
  const {body} = await block(core, scene, -5, 5);
  const face = await body.faces.query({normal: [0, 0, 1]}).only();
  const paths: ConstructionPath[] = [];
  const sections: SurfaceLoftSection[] = [{profile: face}];
  for (const z of [10, 20]) {
    const sk = await scene.sketches.create(await plane(scene, z));
    const rect = await sk.primitives.add("rectangle", {from: [0, 0], to: [10, 10]});
    await sk.complete();
    const path: ConstructionPath = {curves: rect.lines.map((curve) => ({type: "sketch", curve}))};
    paths.push(path);
    sections.push(z === 10 ? {profile: await sk.regions.only()} : path);
  }
  const result = await core.surface.loft({sceneId, sections});
  assert.equal(result.newSolids.length, 0);
  assert.ok(result.operation.type === "surfaceLoft");
  assert.equal(result.operation.connections!.length, 3);
  const sheet = result.newSurfaces![0]!;
  const props = await core.surface.properties(sheet);
  near(props.areaMm2, 800);
  assert.equal(props.freeEdges, 8);
  const legacy = await core.surface.loft({sceneId, sections: paths, smooth: true});
  assert.ok("id" in legacy);
  const changed = await core.surface.loft({sceneId, sections: [...sections].reverse()}, {editFeature: legacy.id});
  near((await core.surface.properties(changed.newSurfaces![0]!)).areaMm2, 800);
  const edge = (await scene.getProxyFor(sheet)).edges[0]!.edge;
  await assert.rejects(
    core.surface.loft({sceneId, sections: [sections[0]!, {curves: [{type: "edge", edge}]}]}),
    /open or all closed/
  );
  const tilt = await scene.construction.create({
    type: "offsetPlane",
    support: scene.construction.builtin.planes.xz,
    offset: 40,
  });
  assert.ok("id" in tilt);
  const end = await scene.sketches.create({sceneId, id: tilt.id});
  await end.primitives.add("rectangle", {from: [0, 40], to: [10, 50]});
  await end.complete();
  const turn = await core.surface.loft({
    sceneId,
    sections: [...sections, {profile: await end.regions.only()}].map((s) => ({...s, continuity: "g2" as const})),
  });
  const bent = await core.surface.properties(turn.newSurfaces![0]!);
  assert.equal(bent.freeEdges, 8);
  assert.ok(bent.areaMm2 > 800);
  assert.ok((await scene.timeline.replay({branch: "main", after: null})).success);
});

test("Surface Loft pairs opposite edges of an unstitched cube and blends outward from its walls", async (t) => {
  const {core, scene} = await startCore(t, "Open cube"),
    sceneId = scene.id;
  const {body} = await block(core, scene, 0, 10);
  const side = await body.faces.query({normal: [1, 0, 0]}).only();
  const front = await body.faces.query({normal: [0, -1, 0]}).only();
  const top = await body.faces.query({normal: [0, 0, 1]}).only();
  const split = await core.surface.unstitch({sceneId, faces: [side, front, top]});
  const parts = await Promise.all(split.newSurfaces!.map((ref) => scene.getProxyFor(ref)));
  await core.surface.deleteFaces({sceneId, faces: [parts[0]!.faces[0]!.face, parts[2]!.faces[0]!.face]});
  const sections = [parts[3]!, parts[1]!].map((wall) => {
    const upright = wall.edges.find(({firstPoint}) => {
      const i = firstPoint * 3,
        p = wall.edgePoints;
      return p[i] === 10 && p[i + 3] === 10 && Math.abs(p[i + 2]! - p[i + 5]!) === 10;
    });
    assert.ok(upright);
    return {curves: [{type: "edge" as const, edge: upright.edge}]};
  });
  const flat = await core.surface.loft({sceneId, sections});
  assert.ok("id" in flat && flat.operation.type === "surfaceLoft");
  const sheet = flat.newSurfaces![0]!;
  near((await core.surface.properties(sheet)).areaMm2, 100);
  const [first, second] = flat.operation.connections!;
  assert.deepEqual(
    first!.map((c) => c.position[2]),
    second!.map((c) => c.position[2])
  );
  // An explicit choice must survive, even when it would cross the connections.
  await assert.rejects(core.surface.loft({sceneId, sections: [sections[0]!, {...sections[1]!, reverse: false}]}));
  const flipped = await core.surface.loft(
    {
      sceneId,
      sections: [
        {...sections[0]!, reverse: true},
        {...sections[1]!, reverse: false},
      ],
    },
    {preview: true}
  );
  assert.ok(flipped.operation.type === "surfaceLoft");
  near(flipped.operation.connections![0]![0]!.position[2], first![1]!.position[2]);
  await scene.discardPreview();
  for (const continuity of ["g1", "g2"] as const) {
    const order = continuity === "g1" ? sections : [...sections].reverse();
    const input = {sceneId, sections: order.map((s) => ({...s, continuity}))};
    const preview = await core.surface.loft(input, {preview: true, editFeature: flat.id});
    const applied = await core.surface.loft(input, {editFeature: flat.id});
    assert.ok(preview.operation.type === "surfaceLoft" && applied.operation.type === "surfaceLoft");
    assert.deepEqual(preview.operation.connections, applied.operation.connections);
    assert.deepEqual(applied.newSurfaces, [sheet]);
    const {net} = await core.surface.controlNet((await scene.getProxyFor(sheet)).faces[0]!.face);
    // At either end the first control leg points out along +X. For G2 the
    // second leg must also remain in the wall plane (constant Y).
    for (let i = 0; i < net.u; i++) {
      const row = net.poles.slice(i * net.v, (i + 1) * net.v);
      for (const controls of [row, [...row].reverse()]) {
        const [a, b, c] = controls;
        near(a![0], 10);
        assert.ok(b![0] > a![0]);
        near(b![1], a![1]);
        near(b![2], a![2]);
        if (continuity === "g2") near(c![1], a![1]);
        else assert.ok(Math.abs(c![1] - a![1]) > 1e-4);
      }
    }
  }
  const props = await core.surface.properties(sheet);
  assert.ok(props.areaMm2 > 100 && props.freeEdges === 4);
  const {scene: copy} = await core.scene.open((await scene.save()).file.base64);
  try {
    const report = await copy.timeline.replay({branch: "main", after: null});
    assert.ok(report.success, JSON.stringify(report));
    const op = (await copy.features.get(flat.id)).operation;
    assert.ok(op.type === "surfaceLoft");
    assert.deepEqual(
      op.inputs.sections.map((s) => "curves" in s && s.reverse),
      [false, true]
    );
    near((await core.surface.properties({sceneId: copy.id, id: sheet.id})).areaMm2, props.areaMm2);
  } finally {
    await copy.close();
  }
});

test("Surface Loft matches tangent planes and normal curvature at both sides of a cylindrical gap", async (t) => {
  const {core, scene} = await startCore(t, "Cylindrical gap"),
    sceneId = scene.id;
  const sketch = await scene.sketches.create(scene.construction.builtin.planes.xy);
  const a = await sketch.primitives.add("arc", {center: [0, 0], radius: 20, start: 45, end: 315});
  await sketch.complete();
  const wall = await core.surface.extrude({
    sceneId,
    profile: {curves: a.curves.map((curve) => ({type: "sketch", curve}))},
    distance: 10,
  });
  const p = await scene.getProxyFor(wall.newSurfaces![0]!);
  const sections = p.edges
    .filter((e) => e.pointCount === 2)
    .map(({edge}, i) => ({curves: [{type: "edge" as const, edge}], reverse: i === 1}));
  assert.equal(sections.length, 2);
  const g0 = await core.surface.loft({sceneId, sections});
  assert.ok("id" in g0);
  const sheet = g0.newSurfaces![0]!;
  near((await core.surface.properties(sheet)).areaMm2, 200 * Math.sqrt(2));
  for (const [start, end] of [
    ["g1", "g1"],
    ["g1", "g2"],
    ["g2", "g0"],
    ["g2", "g2"],
  ] as const) {
    const inputs = {sceneId, sections: sections.map((s, i) => ({...s, continuity: i ? end : start}))};
    const preview = await core.surface.loft(inputs, {editFeature: g0.id, preview: true});
    assert.ok("revision" in preview);
    const changed = await core.surface.loft(inputs, {editFeature: g0.id});
    assert.deepEqual(changed.newSurfaces, [sheet]);
    const proxy = await scene.getProxyFor(sheet);
    const {net} = await core.surface.controlNet(proxy.faces[0]!.face);
    // Each seam runs parallel to Z. Recover the first two derivatives of
    // the transverse Bezier curve at both ends directly from its poles.
    assert.equal(net.v, net.degreeV + 1);
    for (const i of [0, net.u - 1]) {
      const row = net.poles.slice(i * net.v, (i + 1) * net.v);
      for (const [condition, controls] of [
        [start, row],
        [end, [...row].reverse()],
      ] as const) {
        if (condition === "g0") continue;
        const a = controls[0]!,
          b = controls[1]!,
          c = controls[2]!,
          n = net.degreeV;
        const dx = n * (b[0] - a[0]),
          dy = n * (b[1] - a[1]);
        near(Math.hypot(a[0], a[1]), 20);
        near(dx * a[0] + dy * a[1], 0, 1e-5);
        assert.ok(Math.hypot(dx, dy) > 1);
        const ddx = n * (n - 1) * (c[0] - 2 * b[0] + a[0]),
          ddy = n * (n - 1) * (c[1] - 2 * b[1] + a[1]);
        const curvature = -(a[0] * ddx + a[1] * ddy) / (20 * (dx * dx + dy * dy));
        if (condition === "g2") near(curvature, 1 / 20);
        if (start === "g1" && end === "g1") assert.ok(Math.abs(curvature - 1 / 20) > 0.001);
      }
    }
  }
  const area = (await core.surface.properties(sheet)).areaMm2;
  const {scene: copy} = await core.scene.open((await scene.save()).file.base64);
  try {
    const replay = await copy.timeline.replay({branch: "main", after: null});
    assert.ok(replay.success, JSON.stringify(replay));
    near((await core.surface.properties({sceneId: copy.id, id: sheet.id})).areaMm2, area);
  } finally {
    await copy.close();
  }
});

test("Surface Loft requires a choice for a shared edge and keeps the selected wall through edits", async (t) => {
  const {core, scene} = await startCore(t, "Loft wall choice");
  const sceneId = scene.id;
  const xy = scene.construction.builtin.planes.xy;
  const sketch = await scene.sketches.create(xy);
  const a = await sketch.primitives.add("line", {from: [0, 12], to: [0, 0]});
  const b = await sketch.primitives.add("line", {from: [0, 0], to: [12, 0]});
  await sketch.complete();
  const src = await core.surface.extrude({
    sceneId,
    profile: {curves: [...a.curves, ...b.curves].map((curve) => ({type: "sketch", curve}))},
    distance: 15,
  });
  const xz = await scene.construction.create({
    type: "offsetPlane",
    support: scene.construction.builtin.planes.xz,
    offset: 10,
  });
  assert.ok("id" in xz);
  const target = await scene.sketches.create({sceneId, id: xz.id});
  const line = await target.primitives.add("line", {from: [-10, 0], to: [-10, 15]});
  await target.complete();
  const p = await scene.getProxyFor(src.newSurfaces![0]!);
  const edge = p.edges.find((e) => p.faces.every((face) => face.edgeIds.includes(e.edge.edgeId)))!.edge;
  const section = {curves: [{type: "edge" as const, edge}], continuity: "g2" as const};
  const end = {reverse: true, curves: [{type: "sketch" as const, curve: line.curves[0]!}]};
  const before = await scene.timeline.list();
  await assert.rejects(core.surface.loft({sceneId, sections: [section, end]}), /adjoining face/);
  assert.deepEqual(await scene.timeline.list(), before);
  let editFeature: string | undefined;
  const normals = [];
  for (const f of p.faces) {
    const result = await core.surface.loft({sceneId, sections: [{...section, supports: [f.face]}, end]}, {editFeature});
    assert.ok("id" in result);
    editFeature = result.id;
    const loft = await scene.getProxyFor(result.newSurfaces![0]!);
    normals.push(loft.normals.slice(0, 3));
    await assert.rejects(
      core.surface.loft({sceneId, sections: [{...section, supports: [loft.faces[0]!.face]}, end]}),
      /adjoining face/
    );
  }
  const [aNormal, bNormal] = normals;
  near(aNormal![0]! * bNormal![0]! + aNormal![1]! * bNormal![1]! + aNormal![2]! * bNormal![2]!, 0);
  assert.equal((await scene.timeline.list()).length, before.length + 1);
  const replay = await scene.timeline.replay({branch: "main", after: null});
  assert.ok(replay.success, JSON.stringify(replay));
  const op = (await scene.features.get(editFeature!)).operation;
  assert.ok(op.type === "surfaceLoft" && "curves" in op.inputs.sections[0]!);
  assert.deepEqual(op.inputs.sections[0].supports, [p.faces[1]!.face]);

  // Both panels of the open rim have a wall. Only their common corner
  // should take its tangent from the intersection of those two walls.
  const upper = await scene.sketches.create(await plane(scene, 30));
  const l = await upper.primitives.add("line", {from: [-4, 14], to: [-4, -4]});
  const r = await upper.primitives.add("line", {from: [-4, -4], to: [14, -4]});
  await upper.complete();
  const current = await scene.getProxyFor(p.body);
  const rim = current.edges.filter(
    (e) => current.edgePoints[e.firstPoint * 3 + 2] === 15 && current.edgePoints[e.firstPoint * 3 + 5] === 15
  );
  const extended = await core.surface.loft({
    sceneId,
    sections: [
      {curves: rim.map((e) => ({type: "edge", edge: e.edge})), continuity: "g2", reverse: true},
      {curves: [...l.curves, ...r.curves].map((curve) => ({type: "sketch", curve})), reverse: true},
    ],
  });
  const stats = await core.surface.properties(extended.newSurfaces![0]!);
  assert.equal(stats.faces, 2);
  assert.equal(stats.freeEdges, 6);

  const lower = await scene.sketches.create(await plane(scene, 15));
  const continuation = await lower.primitives.add("line", {from: [0, 0], to: [12, 0]});
  await lower.complete();
  const upright = rim.find(
    (e) => current.edgePoints[e.firstPoint * 3] === 0 && current.edgePoints[e.firstPoint * 3 + 3] === 0
  )!;
  const mixed = await core.surface.loft({
    sceneId,
    sections: [
      {
        curves: [
          {type: "edge", edge: upright.edge},
          {type: "sketch", curve: continuation.curves[0]!},
        ],
        continuity: "g2",
      },
      {curves: [...l.curves, ...r.curves].map((curve) => ({type: "sketch", curve}))},
    ],
  });
  assert.equal((await core.surface.properties(mixed.newSurfaces![0]!)).freeEdges, 6);
});

test("Surface Loft scales tangent reach and preserves fixed rail intersections", async t => {
  const {core,scene}=await startCore(t,"Loft influence");
  const sceneId=scene.id;
  const rows: ConstructionPath[]=[];
  for(const [z,y] of [[0,0],[10,6],[20,0]] as const){
    const sketch=await scene.sketches.create(await plane(scene,z));
    const line=await sketch.primitives.add("line",{from:[-8,y],to:[8,y]});
    await sketch.complete();
    rows.push({curves:[{type:"sketch",curve:line.curves[0]!}]});
  }
  for(const continuity of ["g1","g2"] as const){
    const areas=[];
    for(const strength of [50,100,150]){
      const feature=await core.surface.loft({sceneId,sections:rows.map(row=>({...row,continuity,strength}))});
      assert.ok(feature.operation.type==="surfaceLoft");
      const links=feature.operation.connections!;
      assert.deepEqual(links.map(row=>row[0]!.tangents!.length),[1,2,1]);
      for(const row of links)for(const [,v] of row[0]!.tangents!)near(Math.hypot(...v),Math.hypot(10,6)*strength/300,1e-5);
      areas.push((await core.surface.properties(feature.newSurfaces![0]!)).areaMm2);
    }
    assert.ok(Math.abs(areas[2]!-areas[0]!)>0.1);
    const base=await core.surface.loft({sceneId,sections:rows.map(row=>({...row,continuity}))});
    near((await core.surface.properties(base.newSurfaces![0]!)).areaMm2,areas[1]!,1e-5);
  }
  const influence=await scene.parameters.add({name:"pull",formula:"50",unit:"scalar"});
  const driven=await core.surface.loft({sceneId,sections:[rows[0]!,{...rows[1]!,continuity:"g2",strength:"pull"},rows[2]!]});
  const sheet=driven.newSurfaces![0]!;
  const area=async()=> (await core.surface.properties(sheet)).areaMm2;
  const initial=await area();
  await scene.parameters.update(influence.id,{name:"reach",formula:"150"});
  const edited=await area();
  assert.ok(Math.abs(edited-initial)>0.1);
  await scene.history.undo();
  near(await area(),initial,1e-5);
  await scene.history.redo();
  near(await area(),edited,1e-5);
  for(const strength of [-5,0])await assert.rejects(core.surface.loft({sceneId,sections:[{...rows[0]!,continuity:"g1",strength},rows[1]!]}),/positive/);
  await assert.rejects(core.surface.loft({sceneId,sections:[{...rows[0]!,strength:50},rows[1]!]}),/G1 or G2/);
  const sk=await scene.sketches.create(scene.construction.builtin.planes.xz);
  const rail=await sk.primitives.add("line",{from:[-8,0],to:[-8,20]});
  await sk.complete();
  const result=await core.surface.loft({sceneId,sections:[{...rows[0]!,continuity:"g1",strength:"75 * 2"},rows[2]!],
    rails:[{curves:[{type:"sketch",curve:rail.curves[0]!}]}]});
  assert.ok(result.operation.type==="surfaceLoft");
  for(const row of result.operation.connections!)near(row.find(p=>p.guided)!.position[0],-8);
  near((await core.surface.properties(result.newSurfaces![0]!)).areaMm2,320,1e-4);
});

test("Surface Loft accepts sharp referenced ends, checks guides and closes two tips",async t=>{
  const {core,scene}=await startCore(t,"Loft tips");
  const sceneId=scene.id;
  const section=await scene.sketches.create(await plane(scene,0));
  await section.primitives.add("circle",{center:[0,0],diameter:10});
  await section.complete();
  const profile={profile:await section.regions.only()};
  const sk=await scene.sketches.create(scene.construction.builtin.planes.xz);
  const point=(await sk.primitives.add("point",{position:[0,10]})).points[0]!;
  const line=await sk.primitives.add("line",{from:[-5,-10],to:[5,-10]});
  const rail=await sk.primitives.add("line",{from:[5,0],to:[0,10]});
  await sk.complete();
  const mid=await scene.construction.create({type:"midpoint",line:{type:"sketch",curve:line.curves[0]!}});
  assert.ok("id" in mid);
  const start:SurfaceLoftSection={point:{type:"construction",point:{sceneId,id:mid.id}}};
  const tip:SurfaceLoftSection={point:{type:"sketch",point}};
  const open:ConstructionPath={curves:[{type:"sketch",curve:line.curves[0]!}]};
  const triangle=await core.surface.loft({sceneId,sections:[open,tip]});
  near((await core.surface.properties(triangle.newSurfaces![0]!)).areaMm2,100,1e-4);
  const vertex=(await (await scene.bodies.get(triangle.newSurfaces![0]!.id)).vertices.all()).find(v=>v.position[2]>9)!;
  const cone=await core.surface.loft({sceneId,sections:[{point:{type:"vertex",vertex:vertex.vertex}},profile],
    rails:[{curves:[{type:"sketch",curve:rail.curves[0]!}]}]});
  near((await core.surface.properties(cone.newSurfaces![0]!)).areaMm2,Math.PI*5*Math.hypot(5,10),0.002);
  const double=await core.surface.loft({sceneId,sections:[start,profile,tip]});
  near(await volume(await scene.bodies.get(double.newSolids[0]!.id)),Math.PI*500/3,0.01);
  assert.ok("id" in double);
  const changed=await core.surface.loft({sceneId,sections:[start,{...profile,continuity:"g2",strength:"50 + 25"},tip]},{editFeature:double.id});
  assert.ok(changed.operation.type==="surfaceLoft");
  assert.equal(changed.operation.connections![1]![0]!.tangents!.length,2);
  const before=await scene.timeline.list();
  await assert.rejects(core.surface.loft({sceneId,sections:[profile,tip,profile]}),/start or end/);
  await assert.rejects(core.surface.loft({sceneId,sections:[start,tip]}),/curve or profile/);
  await assert.rejects(core.surface.loft({sceneId,sections:[profile,tip],rails:[open]}),/rail/i);
  assert.deepEqual(await scene.timeline.list(),before);
  const {scene:copy}=await core.scene.open((await scene.save()).file.base64);
  try{
    const report=await copy.timeline.replay({branch:"main",after:null});
    assert.ok(report.success,JSON.stringify(report));
    const id=changed.newSolids[0]!.id;
    near(await volume(await copy.bodies.get(id)),await volume(await scene.bodies.get(id)),1e-4);
  }finally{await copy.close();}
});
