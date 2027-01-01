import assert from "node:assert/strict";
import { test } from "node:test";
import { startCore } from "../../support/core.js";
import { near } from "../../support/extrude.js";
import { mkdtemp, readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Core, WebSocketTransport, type Transport, type Method, type Parameters } from "@pamatcad/sdk";

test("positioned split cuts one crossing only, retains other intersections and rejects invalid picks atomically", async t => {
  const { scene } = await startCore(t, "split-position");
  const s = await scene.sketches.create(scene.construction.builtin.planes.xy);
  const a = await s.primitives.add("line", { from: [0,0], to: [30,0] });
  const b = await s.primitives.add("line", { from: [10,-10], to: [10,10] });
  const c = await s.primitives.add("line", { from: [20,-10], to: [20,10] });
  const refs = [...a.curves,...b.curves,...c.curves], before = await s.state();
  for (const operation of [{ type: "split" as const, position: [4,4] as [number,number] }, { type: "split" as const, position: [10,0] as [number,number], tolerance: -1 }]) {
    await assert.rejects(s.modifyCurves(refs,operation)); assert.deepEqual(await s.state(),before);
  }
  const preview = await s.modifyCurves(refs,{type:"split",position:[10,0]},{preview:true});
  assert.deepEqual(await s.state(),before); await scene.discardPreview();
  const split = await s.modifyCurves(refs,{type:"split",position:[10,0]}); assert.deepEqual(split,preview);
  assert.equal(split.created.length,4); assert.equal(split.removed.length,2);
  let state=await s.state(); assert.deepEqual(state.entities.find(e=>e.reference.id===c.id),before.entities.find(e=>e.reference.id===c.id));
  const all=state.entities.filter(e=>e.geometry.type!=="point").map(e=>e.reference);
  await assert.rejects(s.modifyCurves(all,{type:"split",position:[10,0]}),/split|intersection/);
  assert.deepEqual(await s.state(),state);
  await s.modifyCurves(all,{type:"split",position:[20,0]});
  state=await s.state(); assert.equal(state.entities.filter(e=>e.geometry.type==="line").length,7);
});

test("positioned split on a circle cuts only the chosen crossing and preserves exact geometry", async t => {
  const { scene } = await startCore(t,"split-circle-position");
  const s=await scene.sketches.create(scene.construction.builtin.planes.xy);
  const circle=await s.primitives.add("circle",{center:[0,0],diameter:20});
  const line=await s.primitives.add("line",{from:[0,-15],to:[0,15]});
  const result=await s.modifyCurves([...circle.curves,...line.curves],{type:"split",position:[0,10]});
  assert.equal(result.created.length,4);
  const state=await s.state(), arcs=state.entities.filter(e=>e.geometry.type==="arc"); assert.equal(arcs.length,2);
  for(const arc of arcs) if(arc.geometry.type==="arc") near(arc.geometry.radius,10);
  assert.equal(state.entities.filter(e=>e.geometry.type==="line").length,2);
  await s.recompute(); assert.deepEqual((await s.state()).entities,state.entities);
});

test("offset open lines and reversed arcs uses the sketch plane and preserves source geometry", async t => {
  const {scene}=await startCore(t,"offset-open");
  for(const plane of [scene.construction.builtin.planes.xy,scene.construction.builtin.planes.yz]) {
    const s=await scene.sketches.create(plane);
    const line=await s.primitives.add("line",{from:[0,0],to:[20,0]}),arc=await s.primitives.add("arc",{center:[30,0],radius:10,start:90,end:0});
    const before=await s.state();
    const parallel=await s.modifyCurves(line.curves,{type:"offset",distance1:"2 mm"});assert.equal(parallel.created.length,1);
    const circular=await s.modifyCurves(arc.curves,{type:"offset",distance1:"2 mm"});assert.equal(circular.created.length,1);
    const state=await s.state();
    for(const ref of [...line.points,...line.curves,...arc.points,...arc.curves]) assert.deepEqual(state.entities.find(e=>e.reference.id===ref.id),before.entities.find(e=>e.reference.id===ref.id));
    const geometry=state.entities.find(e=>e.reference.id===parallel.created[0]!.id)!.geometry;assert.equal(geometry.type,"line");
    if(geometry.type==="line") for(const id of [geometry.from,geometry.to]) {const p=state.entities.find(e=>e.reference.id===id)!.geometry;if(p.type!=="point")assert.fail();near(p.position[1],2);}
    const offsetArc=state.entities.find(e=>e.reference.id===circular.created[0]!.id)!.geometry;assert.equal(offsetArc.type,"arc");if(offsetArc.type==="arc")near(offsetArc.radius,8);
    await s.recompute();assert.deepEqual((await s.state()).entities,state.entities);await s.cancel();
  }
});

for (const neighbor of ["line", "arc", "spline"] as const) test(`fillet retains an editable formula and tangent ${neighbor} connections`, async t => {
  const { scene }=await startCore(t,"fillet-"+neighbor), s=await scene.sketches.create(scene.construction.builtin.planes.xy);
  const a=await s.primitives.add("line",{from:[0,0],to:[20,0]});
  const b=neighbor==="line" ? await s.primitives.add("line",{from:[20,0],to:[20,20]}) : neighbor==="arc" ? await s.primitives.add("arc",{center:[30,0],radius:10,start:180,end:90}) : await s.primitives.add("spline",{points:[[20,0],[20,7],[24,14],[25,20]],fit:false});
  const before=await s.state();
  await s.modifyCurves([a.curves[0]!,b.curves[0]!],{type:"fillet",radius:"2 mm"},{preview:true}); assert.deepEqual(await s.state(),before); await scene.discardPreview();
  await s.modifyCurves([a.curves[0]!,b.curves[0]!],{type:"fillet",radius:"2 mm"});
  let state=await s.state(); const radius=state.dimensions.find(d=>d.kind==="radius")!; assert.ok(radius); near(radius.computed.value,2);
  const curve=radius.parameters.curve!;
  assert.equal(state.constraints.filter(c=>c.kind==="tangent"&&c.parameters.curves?.some(r=>r.id===curve.id)).length,2);
  const ids=state.entities.map(e=>e.reference.id);
  const other=await s.primitives.add("line",{from:[-10,-10],to:[-6,-10]});
  await s.constraints.add("fix",{curves:other.curves});
  const driven=await s.dimensions.add("length",{line:other.curves[0],mode:"driven",name:"reference"});
  const source=`sketches[${s.id}]dimension[${driven.id}] / 2`;
  await s.dimensions.update(radius.id,{value:source});
  await s.modifyCurves([curve],{type:"fillet",radius:"3 mm",dimension:radius.id});
  state=await s.state(); near(state.dimensions.find(d=>d.id===radius.id)!.computed.value,3);
  assert.ok(ids.every(id=>state.entities.some(e=>e.reference.id===id)));
  for(let i=0;i<3;i++){ await s.recompute(); assert.deepEqual((await s.state()).entities,state.entities); }
  state=await s.state();
  await assert.rejects(s.modifyCurves([curve],{type:"fillet",radius:-2,dimension:radius.id})); assert.deepEqual(await s.state(),state);
  await s.complete(); await s.edit(); assert.deepEqual((await s.state()).entities,state.entities);
  await s.dimensions.update(radius.id,{value:source}); near((await s.state()).dimensions.find(d=>d.id===radius.id)!.computed.value,2);
});

test("filleted rectangle remains exactly extrudable and radius edits preserve its region", async t => {
  const { core,scene }=await startCore(t,"fillet-region"),s=await scene.sketches.create(scene.construction.builtin.planes.xy);
  const rectangle=await s.primitives.add("rectangle",{from:[0,0],to:[20,20]});
  await s.modifyCurves(rectangle.lines,{type:"fillet",radius:2});
  const state=await s.state(); assert.equal(state.dimensions.length,4);
  const proxy=await s.getProxy(); assert.equal(proxy.regions.length,1);
  for(let i=0;i<3;i++){await s.recompute();assert.deepEqual((await s.state()).entities,state.entities);}
  await s.complete(); await scene.timeline.seek((await scene.timeline.status()).head); const solid=await core.solid.extrude(await s.regions.only(),{length1:2}),body=await scene.bodies.get(solid.newSolids[0]!.id);
  near((await body.properties()).volume.value,2*(400-4*(4-Math.PI)),1e-5);
});

test("resizing a filleted grid preserves the origin offsets and quarter turns", async t => {
  const { core, scene } = await startCore(t, "fillet-grid");
  const counts = await scene.parameters.apply({
    expectedRevision: (await scene.parameters.list()).revision, remove: [], replaceUsed: false,
    parameters: ["cells_x", "cells_y"].map(name => ({ id: null, name, unit: "scalar", formula: 5 })),
  });
  const s = await scene.sketches.create(scene.construction.builtin.planes.xy);
  const rect = await s.primitives.add("rectangle", { from: [0.25, 0.25], to: [209.75, 209.75] });
  await s.modifyCurves(rect.lines, { type: "fillet", radius: 3.75 });
  const initial = await s.state();
  const [bottom, right, top, left] = rect.lines.map(line => initial.constraints.find(c =>
    c.kind === "collinear" && c.parameters.curves?.some(r => r.id === line.id)
  )!.parameters.curves!.find(r => r.id !== line.id)!);
  await s.dimensions.add("distance", { curves: [left!, right!], value: "42 mm * cells_x - 0.5 mm", mode: "driving" });
  for (const line of [left!, bottom!]) {
    await s.dimensions.add("distance", { points: [s.origin], line, value: 0.25, mode: "driving" });
  }
  await s.dimensions.add("distance", { curves: [top!, bottom!], value: "42 mm * cells_y - 0.5 mm", mode: "driving" });
  await s.complete();
  const solid = await core.solid.extrude(await s.regions.only(), { length1: 1 });
  for (const count of [2, 5, 2]) {
    await scene.parameters.apply({
      expectedRevision: (await scene.parameters.list()).revision, remove: [], replaceUsed: false,
      parameters: counts.parameters.map(({ id, name, unit }) => ({ id, name, unit, formula: count })),
    });
    for (const replay of [false, true]) {
      if (replay) assert.ok((await scene.timeline.replay({ branch: "main", after: null })).success);
      const state = await s.state();
      assert.equal(state.status.degreesOfFreedom, 0);
      const corner = state.entities.find(e => e.reference.id === rect.points[0]!.id)!.geometry;
      assert.ok(corner.type === "point");
      for (const coordinate of corner.position) near(coordinate, 0.25);
      const arcs = state.entities.map(e => e.geometry).filter(g => g.type === "arc");
      assert.equal(arcs.length, 4);
      for (const arc of arcs) {
        near(arc.radius, 3.75);
        near(Math.abs(arc.end - arc.start), Math.PI / 2);
      }
      assert.equal((await s.getProxy()).regions.length, 1);
      const body = await scene.bodies.get(solid.newSolids[0]!.id);
      near((await body.properties()).volume.value, (42 * count - 0.5) ** 2 - (4 - Math.PI) * 3.75 ** 2, 1e-5);
    }
  }
  // The unsigned inset still allows the other side when a signed dimension requires it.
  await s.edit();
  const across = await s.dimensions.add("horizontalDistance", {
    points: [s.origin, rect.points[0]!], value: -0.25, mode: "driving",
  });
  near(across.computed.value, -0.25);
  await s.cancel();
});

test("saved Fillet units and bindings survive previews, updates and repeated shape evaluation", async t => {
  const { core, scene } = await startCore(t, "saved-fillet-formulas");
  const inches = await core.scene.create("fillet-inches", { length: "in", angle: "deg" });
  const saved = await inches.evaluateFormula("0.2", { expectedDimension: "length" });
  const sketch = await scene.sketches.create(scene.construction.builtin.planes.xy);
  const rectangle = await sketch.primitives.add("rectangle", { from: [0, 0], to: [20, 20] });
  const before = await sketch.state();
  await sketch.modifyCurves(rectangle.lines, { type: "fillet", radius: saved }, { preview: true });
  for (const d of (await sketch.state({ preview: true })).dimensions) near(d.computed.value, 5.08);
  assert.deepEqual(await sketch.state(), before);
  await scene.discardPreview();
  await sketch.modifyCurves(rectangle.lines, { type: "fillet", radius: saved });
  const dimensions = (await sketch.state()).dimensions;
  assert.equal(dimensions.length, 4);
  for (const d of dimensions) {
    near(d.computed.value, 5.08);
    assert.deepEqual(d.parameters.value, saved);
  }
  await sketch.complete();
  const solid = await core.solid.extrude(await sketch.regions.only(), { length1: 2 });
  const body = await scene.bodies.get(solid.newSolids[0]!.id);
  near((await body.properties()).volume.value, 2 * (400 - (4 - Math.PI) * 5.08 ** 2), 1e-5);
  await sketch.edit();
  const parameter = await scene.parameters.add({ name: "fillet_radius", unit: "in", formula: "0.1" });
  const bound = await scene.evaluateFormula("fillet_radius", { expectedDimension: "length" });
  await scene.parameters.update(parameter.id, { name: "corner_radius" });
  for (const d of dimensions) await sketch.modifyCurves([d.parameters.curve!], { type: "fillet", dimension: d.id, radius: bound });
  await scene.parameters.update(parameter.id, { formula: "0.15" });
  const state = await sketch.state();
  for (const d of state.dimensions) near(d.computed.value, 3.81);
  for (const e of state.entities) if (e.geometry.type === "arc") near(e.geometry.radius, 3.81);
  for (let i = 0; i < 3; i++) { await sketch.recompute(); assert.deepEqual((await sketch.state()).entities, state.entities); }
  await sketch.complete(); await scene.timeline.seek((await scene.timeline.status()).head);
  const volume = (await body.properties()).volume.value;
  assert.ok(volume > 0);
  for (let i = 0; i < 3; i++) {
    await scene.timeline.recompute({ scope: "active" });
    near((await body.properties()).volume.value, volume);
  }
});

test("interactive fillet, linked offset and positioned split replay public commands with identical geometry", { skip: process.env.PAMATCAD_TEST_RUNTIME === "wasm" }, async t => {
  const commands: { method: Method; params: Parameters<Method> }[] = [], responses: unknown[] = [];
  const { url } = await startCore(t, "interactive-edit-replay");
  const transport = await WebSocketTransport.connect(url); t.after(() => transport.close());
  const core = new Core({ async request(method, params) {
    commands.push(JSON.parse(JSON.stringify({ method, params })));
    const result = await transport.request(method, params); responses.push(result); return result;
  }, close() { transport.close(); } });
  const scene = await core.scene.create("interactive-edit-replay"), s = await scene.sketches.create(scene.construction.builtin.planes.xy);
  const rectangle = await s.primitives.add("rectangle", { from: [0,0], to: [20,20] });
  const inches = await core.scene.create("replay-inch-formula", { length: "in", angle: "deg" });
  const saved = await inches.evaluateFormula("0.2", { expectedDimension: "length" });
  await s.modifyCurves(rectangle.lines, { type: "fillet", radius: saved });
  const radius = (await s.state()).dimensions[0]!;
  await s.dimensions.update(radius.id, { value: "2.5 mm" }); await s.recompute(); await s.getProxy();
  const a = await s.primitives.add("line", { from: [30,0], to: [40,10], construction: true });
  const b = await s.primitives.add("line", { from: [30,10], to: [40,0], construction: true });
  await s.modifyCurves([...a.curves,...b.curves], { type: "split", position: [35,5] });
  const source = await s.primitives.add("circle", { center: [60,60], diameter: 10, construction: true });
  const offset = await s.modifyCurves(source.curves, { type: "offset", distance1: "2 mm" });
  await s.construction(offset.created, true);
  const definition = (await s.state()).offsets[0]!;
  await s.modifyCurves(source.curves, { type: "offset", id: definition.id, distance1: "3 mm" });
  await s.drag(source.curves[0]!, { position: [66,60] }); await s.recompute();
  await s.modifyCurves([], { type: "offsetAnnotation", id: definition.id, side: 0, position: [60,72] });
  await s.state();
  await s.complete(); const solid = await core.solid.extrude(await s.regions.only(), { length1: 2 });
  await (await scene.bodies.get(solid.newSolids[0]!.id)).properties();
  const directory = await mkdtemp(join(tmpdir(), "pamatcad-interactive-edit-")); t.after(() => rm(directory, { recursive: true, force: true }));
  const file = join(directory, "commands.jsonl"); await writeFile(file, commands.map((command,i)=>JSON.stringify({jsonrpc:"2.0",id:i+1,...command})).join("\n"));
  const replay = await startCore(t, "interactive-edit-replay"), target = await WebSocketTransport.connect(replay.url); t.after(()=>target.close());
  const actual=[];
  for(const line of (await readFile(file,"utf8")).split("\n")) { const command=JSON.parse(line) as typeof commands[number]; actual.push(await target.request(command.method,command.params)); }
  assert.deepEqual(actual,responses);
});

test("Remove trims one line interval, preserves cutters and endpoints, and supports preview and repeated clicks", async t => {
  const { scene } = await startCore(t, "remove-line");
  const sketch = await scene.sketches.create(scene.construction.builtin.planes.xy);
  const line = await sketch.primitives.add("line", { from: [0, 0], to: [30, 0], construction: true });
  const cutters = [];
  for (const x of [10, 20]) cutters.push(await sketch.primitives.add("line", { from: [x, -5], to: [x, 5] }));
  const fixed = await sketch.constraints.add("fix", { curves: cutters.flatMap(c => c.curves) });
  const before = await sketch.state();
  const operation = { type: "remove", position: [15, 0] } as const;
  const preview = await sketch.modifyCurves(line.curves, { ...operation, position: [...operation.position] }, { preview: true });
  assert.equal(preview.created.length, 2);
  assert.deepEqual(await sketch.state(), before);
  await scene.discardPreview();
  await assert.rejects(sketch.state({ preview: true }), /cached/);
  const result = await sketch.modifyCurves(line.curves, { ...operation, position: [...operation.position] });
  assert.deepEqual(result, preview);
  let state = await sketch.state();
  for (const ref of [...line.points, ...cutters.flatMap(c => [...c.points, ...c.curves])])
    assert.deepEqual(state.entities.find(e => e.reference.id === ref.id), before.entities.find(e => e.reference.id === ref.id));
  assert.ok(state.constraints.some(c => c.id === fixed.id));
  const segments = result.created.map(ref => {
    const e = state.entities.find(e => e.reference.id === ref.id)!;
    assert.ok(e.construction);
    if (e.geometry.type !== "line") assert.fail("Expected retained line");
    return [e.geometry.from, e.geometry.to].map(id => {
      const p = state.entities.find(e => e.reference.id === id)!.geometry;
      if (p.type !== "point") assert.fail("Expected endpoint");
      return p.position[0];
    }).sort((a, b) => a - b);
  }).sort((a, b) => a[0]! - b[0]!);
  assert.deepEqual(segments, [[0, 10], [20, 30]]);
  for (const ref of result.created) await sketch.modifyCurves([ref], { type: "remove", position: [0, 0] });
  state = await sketch.state();
  assert.ok(line.points.every(p => !state.entities.some(e => e.reference.id === p.id)));
  assert.deepEqual(state.entities.filter(e => e.geometry.type === "line").map(e => e.reference.id).sort(), cutters.flatMap(c => c.curves.map(r => r.id)).sort());
});

test("Remove rejects ambiguous, point, multiple and dimension-dependent targets atomically", async t => {
  const { scene } = await startCore(t, "remove-invalid");
  const sketch = await scene.sketches.create(scene.construction.builtin.planes.xy);
  const line = await sketch.primitives.add("line", { from: [0, 0], to: [30, 0] });
  const cutter = await sketch.primitives.add("line", { from: [10, -5], to: [10, 5] });
  const before = await sketch.state();
  await assert.rejects(sketch.modifyCurves(line.curves, { type: "remove", position: [10, 0] }), /intersection/);
  await assert.rejects(sketch.modifyCurves(line.points, { type: "remove", position: [0, 0] }), /one curve/);
  await assert.rejects(sketch.modifyCurves([line.points[0]!], { type: "remove", position: [0, 0] }), /curve/);
  await assert.rejects(sketch.modifyCurves([...line.curves, ...cutter.curves], { type: "remove", position: [0, 0] }), /one curve/);
  await assert.rejects(sketch.modifyCurves([], { type: "remove", position: [0, 0] }), /one curve/);
  assert.deepEqual(await sketch.state(), before);
  const dimension = await sketch.dimensions.add("length", { line: line.curves[0], name: "span", mode: "driving", value: 30 });
  await sketch.dimensions.add("length", { line: cutter.curves[0], mode: "driving", value: "span / 3" });
  const dependent = await sketch.state();
  await assert.rejects(sketch.modifyCurves(line.curves, { type: "remove", position: [5, 0] }), /referenced dimension/);
  assert.deepEqual(await sketch.state(), dependent);
  await sketch.dimensions.remove(dependent.dimensions.find(d => d.id !== dimension.id)!.id);
  const result = await sketch.modifyCurves(line.curves, { type: "remove", position: [10 - 1e-4, 0] });
  assert.deepEqual(result.removedDimensions, [dimension.id]);
  assert.equal(result.created.length, 1);
});

for (const kind of ["circle", "ellipse"] as const) {
  test(`Remove keeps an exact ${kind} half across its seam on a rotated sketch plane`, async t => {
    const { core, scene } = await startCore(t, "remove-" + kind);
    const sketch = await scene.sketches.create(scene.construction.builtin.planes.yz);
    const curve = kind === "circle"
      ? await sketch.primitives.add("circle", { center: [0, 0], diameter: 20 })
      : await sketch.primitives.add("ellipse", { center: [0, 0], major: 10, minor: 5 });
    const height = kind === "circle" ? 10 : 5;
    const cutter = await sketch.primitives.add("line", { from: [0, -height], to: [0, height] });
    const before = await sketch.state();
    const result = await sketch.modifyCurves([curve.curves[0]!], { type: "remove", position: [-10, 0] });
    assert.equal(result.created.length, 1, "Artificial seam must not split the retained interval");
    const state = await sketch.state();
    assert.deepEqual(state.entities.find(e => e.reference.id === cutter.curves[0]!.id), before.entities.find(e => e.reference.id === cutter.curves[0]!.id));
    const proxy = await sketch.getProxy();
    assert.equal(proxy.regions.length, 1);
    const retained = proxy.curves.find(c => c.entity.id === result.created[0]!.id)!;
    for (const p of retained.points) {
      near((p[1] / 10) ** 2 + (p[2] / height) ** 2, 1);
      assert.ok(p[1] >= -1e-6, "Retain the right half in the YZ sketch frame");
    }
    for (let repeat = 0; repeat < 3; repeat++) { await sketch.recompute(); assert.deepEqual((await sketch.state()).entities, state.entities); }
    await sketch.complete(); await sketch.edit(); assert.deepEqual((await sketch.state()).entities, state.entities); await sketch.complete(); await scene.timeline.seek((await scene.timeline.status()).head);
    const solid = await core.solid.extrude(await sketch.regions.only(), { length1: 2 });
    const body = await scene.bodies.get(solid.newSolids[0]!.id);
    assert.equal((await body.faces.all()).length, 4);
    if (kind === "circle") near((await body.properties()).volume.value, Math.PI * 100, 1e-5);
  });
}

test("Remove handles isolated curves, a single closed-curve intersection and tangency", async t => {
  const { scene } = await startCore(t, "remove-whole");
  for (const kind of ["line", "circle", "ellipse", "spline", "tangent", "seam"] as const) {
    const sketch = await scene.sketches.create(scene.construction.builtin.planes.xy);
    const curve = kind === "line" ? await sketch.primitives.add("line", { from: [0, 0], to: [10, 0] })
      : kind === "ellipse" ? await sketch.primitives.add("ellipse", { center: [0, 0], major: 10, minor: 5 })
      : kind === "spline" ? await sketch.primitives.add("spline", { points: [[0, 0], [10, 0], [10, 10], [0, 10]], closed: true })
      : await sketch.primitives.add("circle", { center: [0, 0], diameter: 20 });
    const cutter = kind === "tangent" ? await sketch.primitives.add("line", { from: [-20, 10], to: [20, 10] })
      : kind === "seam" ? await sketch.primitives.add("line", { from: [10, 0], to: [20, 0] }) : undefined;
    const result = await sketch.modifyCurves([curve.curves[0]!], { type: "remove", position: [0, -10] });
    assert.deepEqual(result.created, [], kind);
    const state = await sketch.state();
    assert.equal(state.entities.length, cutter ? 4 : 1, kind + " cleans up owned helpers and unused points");
    assert.ok(state.entities.some(e => e.reference.id === "origin"));
    await sketch.cancel();
  }
});

test("Remove trims arcs and fit/control splines while excluding their protected helper polygons", async t => {
  const { scene } = await startCore(t, "remove-open-curves");
  for (const kind of ["arc", "fit", "control", "closed-fit", "closed-control"] as const) {
    const sketch = await scene.sketches.create(scene.construction.builtin.planes.xy);
    const closed = kind.startsWith("closed");
    const curve = kind === "arc" ? await sketch.primitives.add("arc", { center: [10, 0], radius: 10, start: 0, end: 180 })
      : await sketch.primitives.add("spline", { points: closed ? [[0, 0], [20, 0], [20, 20], [0, 20]] : [[0, 0], [5, 10], [15, 10], [20, 0]], fit: kind.endsWith("fit"), closed });
    const cutter = await sketch.primitives.add("line", { from: [10, -10], to: [10, 30] });
    const before = await sketch.state();
    if (kind !== "arc") {
      await assert.rejects(sketch.modifyCurves([before.splines[0]!.envelope[0]!], { type: "remove", position: [0, 0] }), /construction/);
      assert.deepEqual(await sketch.state(), before);
    }
    const result = await sketch.modifyCurves([curve.curves[0]!], { type: "remove", position: [20, 5] });
    assert.ok(result.created.length >= 1 && result.created.length <= 2, kind);
    const proxy = await sketch.getProxy();
    const kept = proxy.curves.filter(c => result.created.some(r => r.id === c.entity.id));
    assert.ok(kept.every(c => c.points.every(p => p[0] <= 10 + 1e-6)), kind);
    assert.ok(kept.some(c => c.points.some(p => p[0] < 5)), kind);
    const state = await sketch.state();
    assert.deepEqual(state.entities.find(e => e.reference.id === cutter.curves[0]!.id), before.entities.find(e => e.reference.id === cutter.curves[0]!.id));
    assert.ok(before.splines.flatMap(s => s.envelope).every(r => !state.entities.some(e => e.reference.id === r.id)));
    await sketch.recompute(); assert.deepEqual(await sketch.getProxy(), proxy);
    await sketch.cancel();
  }
});

test("Remove uses projected boundaries without changing their read-only geometry", async t => {
  const { core, scene } = await startCore(t, "remove-projection");
  const source = await scene.sketches.create(scene.construction.builtin.planes.xy);
  await source.primitives.add("rectangle", { from: [0, 0], to: [10, 10] }); await source.complete();
  const profile = await source.regions.only(), solid = await core.solid.extrude(profile, { length1: 2 });
  const sketch = await scene.sketches.create(scene.construction.builtin.planes.xy);
  await sketch.projections.add({ type: "face", reference: await solid.faces.endCap1({ profile }).only() });
  const line = await sketch.primitives.add("line", { from: [-5, 5], to: [15, 5] });
  const before = await sketch.state(), projected = before.entities.filter(e => e.projected);
  await assert.rejects(sketch.modifyCurves([projected.find(e => e.geometry.type === "line")!.reference], { type: "remove", position: [0, 5] }), /read-only/);
  assert.deepEqual(await sketch.state(), before);
  const result = await sketch.modifyCurves(line.curves, { type: "remove", position: [5, 5] });
  assert.equal(result.created.length, 2);
  assert.deepEqual((await sketch.state()).entities.filter(e => e.projected), projected);
});

test("arc deletion cleanup and its surviving exact shape replay the same public commands", { skip: process.env.PAMATCAD_TEST_RUNTIME === "wasm" }, async t => {
  const commands: { jsonrpc: "2.0"; id: number; method: Method; params: Parameters<Method> }[] = [];
  const responses: unknown[] = [], snapshots = [];
  for (let repeat = 0; repeat < 2; repeat++) {
    const { url } = await startCore(t, "arc-delete-replay");
    const transport = await WebSocketTransport.connect(url); t.after(() => transport.close());
    const recording: Transport = { async request(method, params) {
      if (repeat === 0) commands.push(JSON.parse(JSON.stringify({ jsonrpc: "2.0", id: commands.length + 1, method, params })));
      const result = await transport.request(method, params);
      if (repeat === 0) responses.push(result);
      return result;
    }, close() { transport.close(); } };
    const core = new Core(recording), scene = await core.scene.create("Arc cleanup");
    const sketch = await scene.sketches.create(scene.construction.builtin.planes.xy);
    const arc = await sketch.primitives.add("arc", { center: [0, 0], radius: 5, start: 0, end: 180 });
    await sketch.dimensions.add("radius", { curve: arc.curves[0], value: 5, mode: "driving" });
    await sketch.primitives.add("circle", { center: [40, 0], diameter: 8 });
    await sketch.remove([arc.curves[0]!.id]);
    const state = await sketch.state();
    assert.ok(arc.points.every(r => !state.entities.some(e => e.reference.id === r.id)));
    await sketch.recompute(); await sketch.recompute();
    await sketch.complete(); await sketch.edit(); assert.deepEqual((await sketch.state()).entities, state.entities); await sketch.complete(); await scene.timeline.seek((await scene.timeline.status()).head);
    const result = await core.solid.extrude(await sketch.regions.only(), { length1: 2 });
    const body = await scene.bodies.get(result.newSolids[0]!.id), properties = await body.properties();
    near(properties.volume.value, 32 * Math.PI);
    snapshots.push({ state: await sketch.state(), proxy: await scene.getProxyFor(result.newSolids[0]!), properties });
  }
  assert.deepEqual(snapshots[0], snapshots[1]);
  const directory = await mkdtemp(join(tmpdir(), "pamatcad-arc-delete-replay-")); t.after(() => rm(directory, { recursive: true, force: true }));
  const file = join(directory, "commands.jsonl"); await writeFile(file, commands.map(command => JSON.stringify(command)).join("\n"));
  const { url } = await startCore(t, "arc-delete-replay"), transport = await WebSocketTransport.connect(url); t.after(() => transport.close());
  const replayed = [];
  for (const line of (await readFile(file, "utf8")).split("\n")) {
    const command = JSON.parse(line) as typeof commands[number]; replayed.push(await transport.request(command.method, command.params));
  }
  assert.deepEqual(replayed, responses);
});

test("Remove produces a repeatable exact extrusion and replays captured public commands through the CLI", { skip: process.env.PAMATCAD_TEST_RUNTIME === "wasm" }, async t => {
  const commands: { jsonrpc: "2.0"; id: number; method: Method; params: Parameters<Method> }[] = [];
  const responses: unknown[] = [], snapshots = [];
  for (let repeat = 0; repeat < 2; repeat++) {
    const { url } = await startCore(t, "remove-replay");
    const transport = await WebSocketTransport.connect(url); t.after(() => transport.close());
    const recording: Transport = { async request(method, params) {
      if (repeat === 0) commands.push(JSON.parse(JSON.stringify({ jsonrpc: "2.0", id: commands.length + 1, method, params })));
      const result = await transport.request(method, params);
      if (repeat === 0) responses.push(result);
      return result;
    }, close() { transport.close(); } };
    const core = new Core(recording), scene = await core.scene.create("Trim rectangle");
    const sketch = await scene.sketches.create(scene.construction.builtin.planes.xy);
    const bottom = (await sketch.primitives.add("line", { from: [-5, 0], to: [15, 0] })).curves[0]!;
    for (const [from, to] of [[[0, 0], [0, 10]], [[0, 10], [10, 10]], [[10, 10], [10, 0]]] as [[number, number], [number, number]][])
      await sketch.primitives.add("line", { from, to });
    await sketch.modifyCurves([bottom], { type: "remove", position: [-2, 0] });
    const state = await sketch.state();
    // Find the right overhang among the retained intervals from the first removal.
    const right = state.entities.find(e => e.geometry.type === "line" && [e.geometry.from, e.geometry.to].some(id => {
      const p = state.entities.find(e => e.reference.id === id)!.geometry;
      return p.type === "point" && p.position[0] === 15;
    }))!;
    await sketch.modifyCurves([right.reference], { type: "remove", position: [12, 0] });
    await sketch.complete();
    const result = await core.solid.extrude(await sketch.regions.only(), { length1: 3 });
    const body = await scene.bodies.get(result.newSolids[0]!.id);
    near((await body.properties()).volume.value, 300);
    assert.equal((await body.faces.all()).length, 6);
    snapshots.push({ state: await sketch.state(), proxy: await scene.getProxyFor(result.newSolids[0]!), properties: await body.properties() });
  }
  assert.deepEqual(snapshots[0], snapshots[1]);
  const directory = await mkdtemp(join(tmpdir(), "pamatcad-remove-replay-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const file = join(directory, "remove.jsonl");
  await writeFile(file, commands.map(command => JSON.stringify(command)).join("\n"));
  const { url } = await startCore(t, "remove-replay");
  const transport = await WebSocketTransport.connect(url); t.after(() => transport.close());
  const replayed = [];
  for (const line of (await readFile(file, "utf8")).split("\n")) {
    const command = JSON.parse(line) as typeof commands[number];
    replayed.push(await transport.request(command.method, command.params));
  }
  assert.deepEqual(replayed, responses);
});
test("split intersects ordinary lines and preserves unrelated entity IDs", async (t) => {
  const { scene } = await startCore(t, "split-sketch");
  const sketch = await scene.sketches.create(scene.construction.builtin.planes.xy);
  const a = await sketch.primitives.add("line", { from: [0, 0], to: [10, 10] });
  const b = await sketch.primitives.add("line", { from: [0, 10], to: [10, 0] });
  const other = await sketch.primitives.add("circle", { center: [30, 30], diameter: 4 });
  const result = await sketch.modifyCurves([...a.curves, ...b.curves], { type: "split" });
  assert.equal(result.removed.length, 2);
  assert.equal(result.created.length, 4);
  const state = await sketch.state();
  assert.ok(state.entities.some(e => e.reference.id === other.curves[0]!.id));
  const lines = state.entities.filter(e => result.created.some(r => r.id === e.reference.id));
  assert.equal(lines.length, 4);
  for (const e of lines) {
    assert.equal(e.geometry.type, "line");
    if (e.geometry.type !== "line") {
      continue;
    }
    const g = e.geometry;
    const p = state.entities.find(p => p.reference.id === g.from)!, q = state.entities.find(p => p.reference.id === g.to)!;
    assert.equal(p.geometry.type, "point");
    assert.equal(q.geometry.type, "point");
    if (p.geometry.type === "point" && q.geometry.type === "point") {
      near(Math.hypot(q.geometry.position[0] - p.geometry.position[0], q.geometry.position[1] - p.geometry.position[1]), Math.sqrt(50));
    }
  }
});
test("offset a circle on both sides without changing its source", async (t) => {
  const { scene } = await startCore(t, "offset-sketch");
  const sketch = await scene.sketches.create(scene.construction.builtin.planes.xy);
  const circle = await sketch.primitives.add("circle", { center: [0, 0], diameter: 20 });
  const result = await sketch.modifyCurves(circle.curves, { type: "offset", distance1: "2 mm", distance2: "3 mm" });
  assert.deepEqual(result.removed, []);
  assert.equal(result.created.length, 2);
  const radii = (await sketch.state()).entities.filter(e => e.geometry.type === "circle").map(e => e.geometry.type === "circle" ? e.geometry.radius : 0).sort((a, b) => a - b);
  assert.deepEqual(radii.map(r => Math.round(r)), [7, 10, 12]);
});
test("round a corner with one radius and retain exact arcs", async (t) => {
  const { scene } = await startCore(t, "round-sketch");
  const sketch = await scene.sketches.create(scene.construction.builtin.planes.xy);
  const a = await sketch.primitives.add("line", { from: [0, 0], to: [10, 0] });
  const b = await sketch.primitives.add("line", { from: [10, 0], to: [10, 10] });
  const result = await sketch.modifyCurves([...a.curves, ...b.curves], { type: "rounding", radius: 2 });
  assert.equal(result.removed.filter(r => [...a.curves, ...b.curves].some(c => c.id === r.id)).length, 2);
  assert.equal(result.created.length, 3);
  const state = await sketch.state();
  assert.ok(!state.entities.some(e => e.geometry.type === "point" && e.geometry.position[0] === 10 && e.geometry.position[1] === 0), "Rounding removes the obsolete corner points");
  const arc = state.entities.find(e => e.geometry.type === "arc")!;
  assert.ok(arc);
  if (arc.geometry.type === "arc") {
    near(arc.geometry.radius, 2);
  }
});
test("move, rotate and scale copies retain source geometry and internal dimension bindings", async (t) => {
  const { scene } = await startCore(t, "transform-sketch");
  const sketch = await scene.sketches.create(scene.construction.builtin.planes.xy);
  const circle = await sketch.primitives.add("circle", { center: [10, 0], diameter: 10 });
  await sketch.dimensions.add("radius", { curve: circle.curves[0], name: "radius", mode: "driving", value: 5 });
  const copy = await sketch.transform({ entities: circle.curves, copy: true, pivot: [0, 0], translation: [0, 10], angle: 90, scale: "4/2" });
  const state = await sketch.state();
  const source = state.entities.find(e => e.reference.id === circle.curves[0]!.id)!, target = state.entities.find(e => e.reference.id === copy[0]!.id)!;
  if (source.geometry.type !== "circle" || target.geometry.type !== "circle") {
    assert.fail("Expected two circles");
  }
  near(source.geometry.radius, 5);
  near(target.geometry.radius, 10);
  const targetGeometry = target.geometry;
  const center = state.entities.find(e => e.reference.id === targetGeometry.center)!;
  if (center.geometry.type !== "point") {
    assert.fail("Expected center");
  }
  near(center.geometry.position[0], 0);
  near(center.geometry.position[1], 30);
  assert.equal(state.dimensions.length, 2);
});
for (const kind of ["parallel", "collinear", "concentric", "horizontal", "vertical"] as const) test(`${kind} groups solve atomically and survive reopen`, async t => {
  const { core, scene } = await startCore(t, "group-" + kind);
  const sketch = await scene.sketches.create(scene.construction.builtin.planes.xy);
  const add = sketch.primitives.add;
  const align = kind === "horizontal" || kind === "vertical";
  const members = align ? [
    await add("point", { position: [1, 2] }),
    await add("point", { position: [8, 6] }),
    await add("point", { position: [14, 12] }),
  ] : kind === "concentric" ? [
    await add("circle", { center: [1, 2], diameter: 4 }),
    await add("arc", { center: [2, 3], radius: 5, start: 10, end: 100 }),
    await add("ellipse", { center: [4, 5], major: 12, minor: 9 }),
  ] : [
    await add("line", { from: [1, 2], to: [11, 2] }),
    await add("line", { from: [26, 6], to: [16, 5] }),
    await add("line", { from: [31, 8], to: [41, 6] }),
  ];
  const role = align ? "points" : "curves";
  // The ellipse also returns its two construction axes.
  const refs = members.map(m => m[role][0]!);
  const extra = await add("line", { from: [-20, 0], to: [-10, 0] });
  await sketch.constraints.add("fix", { [role]: refs.slice(0, 1) });
  const conflict = await sketch.constraints.add("fix", { [role]: refs.slice(-1) });
  const fixed = await sketch.state();
  await assert.rejects(sketch.constraints.add(kind, { [role]: refs }));
  assert.deepEqual(await sketch.state(), fixed);
  await sketch.constraints.remove(conflict.id);
  const before = await sketch.state();
  await assert.rejects(sketch.constraints.add(kind, { [role]: refs.slice(0, 1) }));
  await assert.rejects(sketch.constraints.add(kind, align
    ? { points: refs, curves: extra.curves } : { points: extra.points, curves: refs }));
  if (kind === "parallel") await assert.rejects(sketch.constraints.add("perpendicular", { curves: refs }));
  assert.deepEqual(await sketch.state(), before);
  const group = await sketch.constraints.add(kind, { [role]: refs });
  const state = await sketch.state();
  assert.deepEqual(state.constraints.filter(c => c.kind === kind), [group]);
  assert.deepEqual(group.parameters[role], refs);
  const reduction = kind === "collinear" || kind === "concentric" ? 4 : 2;
  assert.equal(state.status.degreesOfFreedom, before.status.degreesOfFreedom - reduction);
  for (const ref of refs) {
    const g = state.entities.find(e => e.reference.id === ref.id)!.geometry;
    const ids = g.type === "line" ? [g.from, g.to] : "center" in g ? [g.center] : [ref.id];
    const positions = ids.map(id => {
      const p = state.entities.find(e => e.reference.id === id)!.geometry;
      if (p.type !== "point") assert.fail("Expected point");
      return p.position;
    });
    if (kind === "parallel") near(positions[0]![1], positions[1]![1]);
    else for (const [x, y] of positions) {
      if (kind === "vertical" || kind === "concentric") near(x, 1);
      if (kind !== "vertical") near(y, 2);
    }
  }
  assert.deepEqual(await sketch.constraints.add(kind, { [role]: [...refs].reverse() }), group);
  assert.deepEqual(await sketch.state(), state);
  for (let i = 0; i < 2; i++) {
    await sketch.recompute();
    assert.deepEqual((await sketch.state()).entities, state.entities);
  }
  await sketch.complete();
  const opened = await core.scene.open((await scene.save()).file.base64);
  try {
    const restored = await opened.scene.sketches.get(sketch.id);
    await restored.edit(); await restored.recompute();
    const loaded = await restored.state();
    assert.deepEqual(loaded.constraints.find(c => c.id === group.id)?.parameters[role]?.map(r => r.id), refs.map(r => r.id));
    for (const { reference, geometry } of state.entities) {
      const restoredGeometry = loaded.entities.find(e => e.reference.id === reference.id)!.geometry;
      assert.equal(restoredGeometry.type, geometry.type);
      if (geometry.type === "point" && restoredGeometry.type === "point") {
        near(restoredGeometry.position[0], geometry.position[0]);
        near(restoredGeometry.position[1], geometry.position[1]);
      }
    }
    await restored.complete();
  } finally { await opened.scene.close(); }
});

test("Equal groups four circles atomically and preserves exact shapes through reopen and save", async t => {
  const { core, scene } = await startCore(t, "equal-circles");
  const sketch = await scene.sketches.create(scene.construction.builtin.planes.xy);
  const circles = [];
  for (let i = 0; i < 4; i++) circles.push(await sketch.primitives.add("circle", { center: [i * 20, 0], diameter: 10 + i * 2 }));
  const curves = circles.flatMap(c => c.curves);
  const unrelated = await sketch.primitives.add("point", { position: [-20, 20] });
  await sketch.dimensions.add("radius", { curve: curves[0], mode: "driving", value: 5 });
  const before = await sketch.state();
  const equal = await sketch.constraints.add("equal", { curves });
  const state = await sketch.state();
  assert.equal(state.constraints.filter(c => c.kind === "equal").length, 1);
  assert.deepEqual(equal.parameters.curves, curves);
  assert.equal(state.status.degreesOfFreedom, before.status.degreesOfFreedom - 3);
  for (const entity of state.entities) {
    if (entity.geometry.type === "circle") near(entity.geometry.radius, 5);
    if (entity.geometry.type === "point") assert.deepEqual(entity.geometry, before.entities.find(e => e.reference.id === entity.reference.id)!.geometry);
  }
  assert.deepEqual(state.entities.find(e => e.reference.id === unrelated.points[0]!.id), before.entities.find(e => e.reference.id === unrelated.points[0]!.id));
  const proxy = await sketch.getProxy();
  assert.deepEqual(await sketch.constraints.add("equal", { curves: [...curves].reverse() }), equal);
  assert.deepEqual(await sketch.state(), state);
  for (let repeat = 0; repeat < 2; repeat++) {
    await sketch.recompute();
    assert.deepEqual((await sketch.state()).entities, state.entities);
    assert.deepEqual(await sketch.getProxy(), proxy);
  }
  await sketch.complete(); await sketch.edit();
  assert.deepEqual(await sketch.constraints.add("equal", { curves }), equal);
  await sketch.complete();
  const regions = await sketch.regions.all(); assert.equal(regions.length, 4);
  for (const region of regions) {
    const result = await core.solid.extrude(region, { length1: 2 });
    near((await (await scene.bodies.get(result.newSolids[0]!.id)).properties()).volume.value, 50 * Math.PI);
  }
  const opened = await core.scene.open((await scene.save()).file.base64);
  try {
    const restored = await opened.scene.sketches.get(sketch.id);
    const constraints = (await restored.state()).constraints;
    assert.equal(constraints.length, 1);
    assert.deepEqual(constraints[0]!.parameters.curves!.map(c => c.id), curves.map(c => c.id));
    await restored.edit(); await restored.recompute(); await restored.complete();
    for (const body of await opened.scene.bodies.all()) near((await (await opened.scene.bodies.get(body.id)).properties()).volume.value, 50 * Math.PI);
  } finally { await opened.scene.close(); }
});

for (const kind of ["lines", "circular"] as const) test(`Equal supports ${kind} groups and manual recompute`, async t => {
  const { scene } = await startCore(t, "equal-" + kind);
  const sketch = await scene.sketches.create(scene.construction.builtin.planes.xy);
  const primitives = [];
  for (let i = 0; i < 4; i++) primitives.push(await (kind === "lines"
    ? sketch.primitives.add("line", { from: [0, i * 20], to: [10 + i, i * 20] })
    : i % 2 ? sketch.primitives.add("arc", { center: [i * 20, 0], radius: 5 + i, start: 20, end: 140 })
      : sketch.primitives.add("circle", { center: [i * 20, 0], diameter: 10 + i * 2 })));
  const curves = primitives.flatMap(p => p.curves);
  await sketch.dimensions.add(kind === "lines" ? "length" : "radius", { ...(kind === "lines" ? { line: curves[0] } : { curve: curves[0] }), mode: "driving", value: 5 });
  // Existing pairs remain valid before extending to a group with deferred solving.
  await sketch.constraints.add("equal", { curves: curves.slice(0, 2) });
  await sketch.settings({ autoRecompute: false });
  const equal = await sketch.constraints.add("equal", { curves });
  assert.equal((await sketch.state()).status.state, "stale");
  await sketch.recompute();
  const state = await sketch.state();
  for (const ref of curves) {
    const g = state.entities.find(e => e.reference.id === ref.id)!.geometry;
    if (g.type === "line") {
      const points = [g.from, g.to].map(id => { const p = state.entities.find(e => e.reference.id === id)!.geometry; if (p.type !== "point") assert.fail(); return p.position; });
      near(Math.hypot(points[1]![0] - points[0]![0], points[1]![1] - points[0]![1]), 5);
    } else if (g.type === "circle" || g.type === "arc") near(g.radius, 5);
    else assert.fail("Unexpected Equal operand");
  }
  assert.deepEqual(await sketch.constraints.add("equal", { curves: [...curves].reverse() }), equal);
  assert.deepEqual(await sketch.state(), state);
});

test("Equal rejects incompatible operands and conflicting group radii without partial changes", async t => {
  const { scene } = await startCore(t, "equal-conflicts");
  const sketch = await scene.sketches.create(scene.construction.builtin.planes.xy);
  const curves = [];
  for (let i = 0; i < 4; i++) curves.push((await sketch.primitives.add("circle", { center: [i * 20, 0], diameter: 10 + i * 2 })).curves[0]!);
  const line = await sketch.primitives.add("line", { from: [0, 20], to: [10, 20] });
  await sketch.dimensions.add("radius", { curve: curves[0], mode: "driving", value: 5 });
  const conflicting = await sketch.dimensions.add("radius", { curve: curves[3], mode: "driving", value: 8 });
  const state = await sketch.state(), proxy = await sketch.getProxy();
  for (const parameters of [{ curves: [] }, { curves: curves.slice(0, 1) }, { curves: [...curves, ...line.curves] }, { curves, points: line.points }, { curves }]) {
    await assert.rejects(sketch.constraints.add("equal", parameters));
    assert.deepEqual(await sketch.state(), state);
    assert.deepEqual(await sketch.getProxy(), proxy);
  }
  await sketch.dimensions.remove(conflicting.id);
  await sketch.constraints.add("equal", { curves });
  for (const entity of (await sketch.state()).entities) if (entity.geometry.type === "circle") near(entity.geometry.radius, 5);
});

test("Equal and alignment groups repeat through saved public commands on the CLI", { skip: process.env.PAMATCAD_TEST_RUNTIME === "wasm" }, async t => {
  const commands: { jsonrpc: "2.0"; id: number; method: Method; params: Parameters<Method> }[] = [], responses: unknown[] = [];
  const { url } = await startCore(t, "equal-replay"), transport = await WebSocketTransport.connect(url);
  t.after(() => transport.close());
  const recording: Transport = { async request(method, params) {
    commands.push(JSON.parse(JSON.stringify({ jsonrpc: "2.0", id: commands.length + 1, method, params })));
    const result = await transport.request(method, params); responses.push(result); return result;
  }, close() { transport.close(); } };
  const core = new Core(recording), scene = await core.scene.create("Equal replay");
  const sketch = await scene.sketches.create(scene.construction.builtin.planes.xy), curves = [];
  for (let i = 0; i < 4; i++) curves.push((await sketch.primitives.add("circle", { center: [i * 20, 0], diameter: 10 + i })).curves[0]!);
  await sketch.dimensions.add("radius", { curve: curves[0], mode: "driving", value: 5 });
  await sketch.constraints.add("equal", { curves }); await sketch.recompute(); await sketch.state(); await sketch.complete();
  for (const region of await sketch.regions.all()) {
    const result = await core.solid.extrude(region, { length1: 2 });
    near((await (await scene.bodies.get(result.newSolids[0]!.id)).properties()).volume.value, 50 * Math.PI);
  }
  const alignment = await scene.sketches.create(scene.construction.builtin.planes.xy);
  const lines = [], circles = [], row = [], column = [];
  for (let i = 0; i < 3; i++) {
    lines.push((await alignment.primitives.add("line", { from: [20 * i, i], to: [20 * i + 10, 2 * i] })).curves[0]!);
    circles.push((await alignment.primitives.add("circle", { center: [i, 20], diameter: 4 + 4 * i })).curves[0]!);
    row.push((await alignment.primitives.add("point", { position: [10 * i, 30 + i] })).points[0]!);
    column.push((await alignment.primitives.add("point", { position: [30 + i, 10 * i] })).points[0]!);
  }
  await alignment.constraints.add("parallel", { curves: lines });
  await alignment.constraints.add("collinear", { curves: lines });
  await alignment.constraints.add("concentric", { curves: circles });
  await alignment.constraints.add("horizontal", { points: row });
  await alignment.constraints.add("vertical", { points: column });
  await alignment.recompute(); await alignment.state(); await alignment.complete();
  const { regions } = await alignment.getProxy();
  assert.equal(regions.length, 3);
  const disk = regions.find(r => !r.holes.length)!;
  const extrusion = await core.solid.extrude(disk.region, { length1: 2 });
  near((await (await scene.bodies.get(extrusion.newSolids[0]!.id)).properties()).volume.value, 8 * Math.PI);
  const directory = await mkdtemp(join(tmpdir(), "pamatcad-equal-replay-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const file = join(directory, "equal.jsonl"); await writeFile(file, commands.map(command => JSON.stringify(command)).join("\n"));
  const replay = await startCore(t, "equal-replay"), target = await WebSocketTransport.connect(replay.url);
  t.after(() => target.close());
  const replayed = [];
  for (const line of (await readFile(file, "utf8")).split("\n")) {
    const command = JSON.parse(line) as typeof commands[number]; replayed.push(await target.request(command.method, command.params));
  }
  assert.deepEqual(replayed, responses);
});

test("manual recomputation exposes stale state and per-entity degrees of freedom", async (t) => {
  const { scene } = await startCore(t, "sketch-dof");
  const sketch = await scene.sketches.create(scene.construction.builtin.planes.xy);
  const line = await sketch.primitives.add("line", { from: [0, 0], to: [10, 0] });
  let state = await sketch.state();
  assert.equal(state.status.entities.find(e => e.entity.id === line.curves[0]!.id)?.degreesOfFreedom, 4);
  await sketch.constraints.add("coincident", { points: [sketch.origin, line.points[0]!] });
  state = await sketch.state();
  assert.equal(state.status.entities.find(e => e.entity.id === line.curves[0]!.id)?.degreesOfFreedom, 2);
  await sketch.settings({ autoRecompute: false });
  await sketch.constraints.add("horizontal", { curves: line.curves });
  assert.equal((await sketch.state()).status.state, "stale");
  await sketch.recompute();
  state = await sketch.state();
  assert.equal(state.status.entities.find(e => e.entity.id === line.curves[0]!.id)?.degreesOfFreedom, 1);
});
test("a transform blocked by orientation constraints fails atomically", async (t) => {
  const { scene } = await startCore(t, "constrained-transform");
  const sketch = await scene.sketches.create(scene.construction.builtin.planes.xy);
  const rectangle = await sketch.primitives.add("rectangle", { from: [0, 0], to: [10, 10] });
  const before = await sketch.state();
  const transform = { entities: rectangle.curves, pivot: [0, 0] as [number, number], angle: 45 };
  await assert.rejects(sketch.transform(transform), /Constraints prevent the requested transform/);
  assert.deepEqual(await sketch.state(), before);
  await sketch.constraints.remove(before.constraints.find(c => c.kind === "horizontal")!.id);
  await sketch.transform(transform);
  const after = await sketch.state();
  const points = rectangle.points.map(r => after.entities.find(e => e.reference.id === r.id)!.geometry);
  assert.ok(points.every(g => g.type === "point"));
  assert.ok(points.some(g => g.type === "point" && Math.abs(g.position[1] - Math.sqrt(200)) < 1e-7));
});

test("repeated perpendicular constraints return the original without mutating the sketch or preview", async t => {
  const { scene } = await startCore(t, "duplicate-perpendicular");
  const sketch = await scene.sketches.create(scene.construction.builtin.planes.xy);
  const rectangle = await sketch.primitives.add("rectangle", { from: [0, 0], to: [10, 10] });
  const parameters = { curves: [rectangle.curves[0]!, rectangle.curves[1]!] };
  const original = await sketch.constraints.add("perpendicular", parameters);
  const before = await sketch.state(), proxy = await sketch.getProxy();
  const draft = await sketch.primitives.add("point", { position: [30, 40] }, { preview: true });
  const preview = await sketch.state({ preview: true });
  assert.deepEqual(await sketch.constraints.add("perpendicular", parameters), original);
  assert.deepEqual(await sketch.constraints.add("perpendicular", { curves: [...parameters.curves].reverse() }), original);
  assert.deepEqual(await sketch.state(), before);
  assert.deepEqual(await sketch.getProxy(), proxy);
  assert.deepEqual(await sketch.state({ preview: true }), preview);
  const committed = await sketch.primitives.add("point", { position: [30, 40] });
  assert.deepEqual(committed, draft, "Duplicates must not consume IDs");
  // An implied but distinct perpendicular pair still has its own identity.
  const distinct = await sketch.constraints.add("perpendicular", { curves: [rectangle.curves[3]!, rectangle.curves[0]!] });
  assert.notEqual(distinct.id, original.id);
  await sketch.settings({ autoRecompute: false });
  const manual = await sketch.state();
  assert.deepEqual(await sketch.constraints.add("perpendicular", parameters), original);
  assert.deepEqual(await sketch.state(), manual);
  await assert.rejects(sketch.constraints.add("perpendicular", { curves: [{ ...parameters.curves[0]!, sketchId: "missing" }, parameters.curves[1]!] }), /belong/);
  assert.deepEqual(await sketch.state(), manual);
  await sketch.complete();
  await assert.rejects(sketch.constraints.add("perpendicular", parameters), /complete/);
  await sketch.edit();
  const reopened = await sketch.state();
  assert.deepEqual(await sketch.constraints.add("perpendicular", parameters), original);
  assert.deepEqual(await sketch.state(), reopened);
});

test("repeated fixed constraints retain their ID and fixed values", async t => {
  const { scene } = await startCore(t, "duplicate-fix");
  const sketch = await scene.sketches.create(scene.construction.builtin.planes.xy);
  const line = await sketch.primitives.add("line", { from: [3, 4], to: [13, 4] });
  const original = await sketch.constraints.add("fix", { points: line.points });
  const before = await sketch.state(), proxy = await sketch.getProxy();
  assert.deepEqual(await sketch.constraints.add("fix", { points: line.points }), original);
  assert.deepEqual(await sketch.constraints.add("fix", { points: [...line.points].reverse() }), original);
  assert.deepEqual(await sketch.state(), before);
  assert.deepEqual(await sketch.getProxy(), proxy);
  await sketch.drag(line.points[0]!, [20, 20]);
  assert.deepEqual((await sketch.state()).entities, before.entities);
  const curveFix = await sketch.constraints.add("fix", { curves: line.curves });
  assert.notEqual(curveFix.id, original.id);
  assert.deepEqual(await sketch.constraints.add("fix", { curves: line.curves }), curveFix);
  await sketch.complete(); await scene.timeline.seek((await scene.timeline.status()).head);
  await sketch.edit();
  const reopened = await sketch.state();
  assert.deepEqual(await sketch.constraints.add("fix", { points: line.points }), original);
  assert.deepEqual(await sketch.state(), reopened);
});


test("fillet preserves rectangle dimensions and constraints through width and radius edits", async t => {
  const {core,scene}=await startCore(t,"dimensioned-round");
  const s=await scene.sketches.create(scene.construction.builtin.planes.xy);
  const rect=await s.primitives.add("rectangle",{from:[0,0],to:[20,12]});
  const width=await s.dimensions.add("length",{line:rect.lines[0]!,value:20,mode:"driving"});
  const height=await s.dimensions.add("length",{line:rect.lines[1]!,value:12,mode:"driving"});
  const before=await s.state();
  await s.modifyCurves(rect.lines,{type:"fillet",radius:2},{preview:true});
  assert.deepEqual(await s.state(),before);await scene.discardPreview();
  const result=await s.modifyCurves(rect.lines,{type:"fillet",radius:2});
  assert.deepEqual(result.removedConstraints,[]);assert.deepEqual(result.removedDimensions,[]);
  let state=await s.state();
  for(const c of before.constraints)assert.deepEqual(state.constraints.find(v=>v.id===c.id),c);
  await s.dimensions.update(width.id,{value:24});
  for(const d of state.dimensions.filter(d=>d.kind==="radius"))await s.dimensions.update(d.id,{value:3});
  state=await s.state();
  near(state.dimensions.find(d=>d.id===height.id)!.computed.value,12);
  await s.complete();const f=await core.solid.extrude(await s.regions.only(),{length1:1});
  near((await(await scene.bodies.get(f.newSolids[0]!.id)).properties()).volume.value,24*12-4*(9-9*Math.PI/4),1e-5);
});
