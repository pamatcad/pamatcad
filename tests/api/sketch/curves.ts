import assert from "node:assert/strict";
import { test } from "node:test";
import { startCore } from "../../support/core.js";
import { near } from "../../support/extrude.js";
test("a centered rotated rectangle retains its center and decomposes into four lines", async (t) => {
  const { core, scene } = await startCore(t, "centered-rectangle");
  const sketch = await scene.sketches.create(scene.construction.builtin.planes.yz);
  const rectangle = await sketch.primitives.add("rectangle", { from: [20, 30], to: [25, 33], centered: true, angle: 35 });
  const state = await sketch.state();
  const points = rectangle.points.slice(0, 8).map(r => state.entities.find(e => e.reference.id === r.id)!).map(e => { if (e.geometry.type !== "point") {
    assert.fail("Expected endpoint");
  } return e.geometry.position; });
  near(points.reduce((n, p) => n + p[0], 0) / 8, 20);
  near(points.reduce((n, p) => n + p[1], 0) / 8, 30);
  assert.equal(rectangle.lines.length, 4);
  assert.equal(rectangle.curves.length, 6);
  assert.equal(rectangle.points.length, 9);
  assert.equal(state.entities.filter(e => rectangle.curves.some(r => r.id === e.reference.id) && e.construction).length, 2);
  const center = state.entities.find(e => e.reference.id === rectangle.points[8]!.id)!;
  assert.deepEqual(center.geometry, { type: "point", position: [20, 30] });
  assert.equal(center.construction, true);
  await sketch.complete();
  const result = await core.solid.extrude(await sketch.regions.only(), { length1: 2 });
  near((await (await scene.bodies.get(result.newSolids[0]!.id)).properties()).volume.value, 120);
});
test("an arc and its chord form an exact semicircular profile with a formula angle", async (t) => {
  const { core, scene } = await startCore(t, "arc-profile");
  const sketch = await scene.sketches.create(scene.construction.builtin.planes.xy);
  const arc = await sketch.primitives.add("arc", { center: [0, 0], radius: 10, start: 0, end: 180 });
  await sketch.constraints.add("fix", { points: [arc.points[0]!] });
  await sketch.dimensions.add("radius", { curve: arc.curves[0], value: 10, mode: "driving" });
  const angle = await sketch.dimensions.add("angle", { curve: arc.curves[0], value: "360 deg / 2", mode: "driving" });
  near(angle.computed.value, 180);
  await sketch.primitives.add("line", { from: [-10, 0], to: [10, 0] });
  await sketch.complete();
  const result = await core.solid.extrude(await sketch.regions.only(), { length1: 2 });
  near((await (await scene.bodies.get(result.newSolids[0]!.id)).properties()).volume.value, Math.PI * 100);
});
test("closed fit splines interpolate their fit points and create exact extrusion profiles", async (t) => {
  const { core, scene } = await startCore(t, "fit-spline");
  const sketch = await scene.sketches.create(scene.construction.builtin.planes.xy);
  const spline = await sketch.primitives.add("spline", { points: [[0, 0], [10, 0], [12, 8], [0, 10]], fit: true, closed: true });
  const proxy = await sketch.getProxy();
  assert.equal(proxy.regions.length, 1);
  assert.equal(proxy.curves.filter(c => !c.construction)[0]!.entity.id, spline.curves[0]!.id);
  await sketch.complete();
  const result = await core.solid.extrude(await sketch.regions.only(), { length1: 1 });
  assert.ok((await (await scene.bodies.get(result.newSolids[0]!.id)).properties()).volume.value > 90);
});
test("closed control splines retain their shared endpoint when dragged", async (t) => {
  const { core, scene } = await startCore(t, "control-spline");
  const sketch = await scene.sketches.create(scene.construction.builtin.planes.xy);
  const spline = await sketch.primitives.add("spline", { points: [[0, 0], [10, 0], [12, 8], [0, 10]], closed: true });
  assert.equal(spline.points.length, 5);
  assert.equal(spline.constraints.length, 0);
  assert.equal(spline.points[0]!.id, spline.points.at(-1)!.id);
  await sketch.drag(spline.points[0]!, [-2, -2]);
  await sketch.complete();
  const result = await core.solid.extrude(await sketch.regions.only(), { length1: 1 });
  assert.ok((await (await scene.bodies.get(result.newSolids[0]!.id)).properties()).volume.value > 0);
});
test("ellipse semiaxes accept formulas and update the profile area", async (t) => {
  const { core, scene } = await startCore(t, "ellipse-dimensions");
  const sketch = await scene.sketches.create(scene.construction.builtin.planes.xy);
  const ellipse = await sketch.primitives.add("ellipse", { center: [0, 0], major: 10, minor: 5 });
  await sketch.dimensions.add("majorRadius", { curve: ellipse.curves[0], name: "major", value: 10, mode: "driving" });
  await sketch.dimensions.add("minorRadius", { curve: ellipse.curves[0], value: "major / 4", mode: "driving" });
  await sketch.complete();
  const result = await core.solid.extrude(await sketch.regions.only(), { length1: 1 });
  near((await (await scene.bodies.get(result.newSolids[0]!.id)).properties()).volume.value, Math.PI * 25);
});
test("symmetry, line tangency and point-on-ellipse constraints solve perturbed input", async (t) => {
  const { scene } = await startCore(t, "geometric-constraints");
  const sketch = await scene.sketches.create(scene.construction.builtin.planes.xy);
  const axis = await sketch.primitives.add("line", { from: [0, -10], to: [0, 10] });
  await sketch.constraints.add("fix", { curves: axis.curves });
  const a = await sketch.primitives.add("point", { position: [-5, 2] }), b = await sketch.primitives.add("point", { position: [4, 3] });
  await sketch.constraints.add("fix", { points: a.points });
  await sketch.constraints.add("symmetric", { points: [a.points[0]!, b.points[0]!], curves: axis.curves });
  const circle = await sketch.primitives.add("circle", { center: [4, 4], diameter: 6 });
  await sketch.dimensions.add("radius", { curve: circle.curves[0], mode: "driving", value: 3 });
  await sketch.constraints.add("tangent", { curves: [axis.curves[0]!, circle.curves[0]!] });
  const ellipse = await sketch.primitives.add("ellipse", { center: [30, 0], major: 10, minor: 5 });
  await sketch.constraints.add("fix", { curves: ellipse.curves });
  const p = await sketch.primitives.add("point", { position: [40.1, 0.1] });
  await sketch.constraints.add("pointOnCurve", { points: p.points, curves: [ellipse.curves[0]!] });
  const state = await sketch.state();
  const point = (id: string) => { const e = state.entities.find(e => e.reference.id === id)!; if (e.geometry.type !== "point") {
    assert.fail("Expected point");
  } return e.geometry.position; };
  near(point(b.points[0]!.id)[0], 5);
  near(point(b.points[0]!.id)[1], 2);
  near(Math.abs(point(circle.points[0]!.id)[0]), 3);
  const [x, y] = point(p.points[0]!.id);
  near(((x - 30) / 10) ** 2 + (y / 5) ** 2, 1);
  const before = await sketch.getProxy();
  await sketch.recompute();
  assert.deepEqual(await sketch.getProxy(), before);
});

test("centered rectangle helpers follow resizing and survive timeline recomputation", async t => {
  const { core, scene } = await startCore(t, "rectangle-center-helpers");
  const sketch = await scene.sketches.create(scene.construction.builtin.planes.xy);
  const rectangle = await sketch.primitives.add("rectangle", { from: [0, 0], to: [5, 3], centered: true });
  const center = rectangle.points[8]!;
  await sketch.constraints.add("coincident", { points: [center, sketch.origin] });
  await sketch.drag(rectangle.points[4]!, [8, 4]);
  const state = await sketch.state();
  const point = (id: string) => { const g = state.entities.find(e => e.reference.id === id)!.geometry; if (g.type !== "point") throw new Error("point"); return g.position; };
  near(point(center.id)[0], 0); near(point(center.id)[1], 0);
  near(point(rectangle.points[0]!.id)[0], -8); near(point(rectangle.points[0]!.id)[1], -4);
  for (const diagonal of rectangle.curves.slice(4)) {
    const e = state.entities.find(e => e.reference.id === diagonal.id)!;
    assert.equal(e.construction, true);
    if (e.geometry.type !== "line") assert.fail("diagonal");
    const a = point(e.geometry.from), b = point(e.geometry.to);
    near((a[0] + b[0]) / 2, 0); near((a[1] + b[1]) / 2, 0);
  }
  assert.equal((await sketch.getProxy()).regions.length, 1);
  await sketch.complete();
  const feature = await core.solid.extrude(await sketch.regions.only(), { length1: 2 });
  const body = await scene.bodies.get(feature.newSolids[0]!.id);
  near((await body.properties()).volume.value, 256);
  await sketch.edit();
  assert.deepEqual((await sketch.state()).entities, state.entities);
  await sketch.drag(rectangle.points[4]!, [10, 5]);
  await sketch.complete(); await scene.timeline.seek((await scene.timeline.status()).head);
  near((await body.properties()).volume.value, 400);
});

test("slot midpoint translates and anchors its centerline without entering the profile", async t => {
  const { core, scene } = await startCore(t, "slot-center-helper");
  const sketch = await scene.sketches.create(scene.construction.builtin.planes.xy);
  const slot = await sketch.primitives.add("slot", { from: [-10, 0], to: [10, 0], radius: 3 });
  const center = slot.points.at(-1)!, axis = slot.curves.at(-1)!;
  const before = await sketch.state();
  assert.ok(before.constraints.some(c => c.kind === "midpoint" && c.parameters.points?.[0]?.id === center.id && c.parameters.curves?.[0]?.id === axis.id));
  await sketch.drag(center, [5, 5]);
  let state = await sketch.state();
  const position = (id: string) => { const g = state.entities.find(e => e.reference.id === id)!.geometry; if (g.type !== "point") throw new Error("point"); return g.position; };
  near(position(center.id)[0], 5); near(position(center.id)[1], 5);
  await sketch.constraints.add("fix", { points: [center] });
  await sketch.dimensions.add("radius", { curve: slot.curves[0]!, mode: "driving", value: 3 });
  await sketch.dimensions.add("length", { line: axis, mode: "driving", value: 20 });
  state = await sketch.state();
  const line = state.entities.find(e => e.reference.id === axis.id)!;
  assert.equal(line.construction, true);
  assert.equal(state.entities.find(e => e.reference.id === center.id)!.construction, true);
  if (line.geometry.type !== "line") assert.fail("axis");
  const a = position(line.geometry.from), b = position(line.geometry.to);
  near((a[0] + b[0]) / 2, 5); near((a[1] + b[1]) / 2, 5);
  await sketch.complete();
  const feature = await core.solid.extrude(await sketch.regions.only(), { length1: 2 });
  near((await (await scene.bodies.get(feature.newSolids[0]!.id)).properties()).volume.value, (120 + Math.PI * 9) * 2);
  await sketch.edit();
  assert.deepEqual((await sketch.state()).entities, state.entities);
});

test("ellipse axis lengths drive rotated geometry and retain one exact region", async t => {
  const { core, scene } = await startCore(t, "ellipse-axis-dimensions");
  const sketch = await scene.sketches.create(scene.construction.builtin.planes.xy);
  const ellipse = await sketch.primitives.add("ellipse", { center: [3, 4], major: 10, minor: 5, angle: 35 });
  assert.equal(ellipse.curves.length, 3); assert.equal(ellipse.points.length, 5);
  await sketch.constraints.add("fix", { points: [ellipse.points[0]!] });
  await sketch.dimensions.add("angle", { curve: ellipse.curves[0], value: "35 deg", mode: "driving" });
  const width = await sketch.dimensions.add("length", { line: ellipse.curves[1], value: "24 mm", mode: "driving" });
  await sketch.dimensions.add("length", { line: ellipse.curves[2], value: "8 mm", mode: "driving" });
  let state = await sketch.state();
  const shape = state.entities.find(e => e.reference.id === ellipse.id)!.geometry;
  if (shape.type !== "ellipse") assert.fail("ellipse");
  near(shape.major, 12); near(shape.minor, 4); near(shape.angle, 35 * Math.PI / 180);
  for (const [i, length] of [24, 8].entries()) {
    const axis = state.entities.find(e => e.reference.id === ellipse.curves[i + 1]!.id)!;
    assert.ok(axis.construction); if (axis.geometry.type !== "line") assert.fail("axis");
    const p = (id: string) => { const g = state.entities.find(e => e.reference.id === id)!.geometry; if (g.type !== "point") throw new Error("point"); return g.position; };
    const a = p(axis.geometry.from), b = p(axis.geometry.to), angle = shape.angle + i * Math.PI / 2;
    near((a[0] + b[0]) / 2, 3); near((a[1] + b[1]) / 2, 4);
    near(b[0] - a[0], length * Math.cos(angle)); near(b[1] - a[1], length * Math.sin(angle));
  }
  for (let i = 0; i < 3; i++) { await sketch.recompute(); assert.deepEqual((await sketch.state()).entities, state.entities); }
  await sketch.complete(); await scene.timeline.seek((await scene.timeline.status()).head);
  const feature = await core.solid.extrude(await sketch.regions.only(), { length1: 2 });
  const body = await scene.bodies.get(feature.newSolids[0]!.id);
  near((await body.properties()).volume.value, Math.PI * 96);
  await sketch.edit(); await sketch.dimensions.update(width.id, { value: 30 }); await sketch.complete(); await scene.timeline.seek((await scene.timeline.status()).head);
  near((await body.properties()).volume.value, Math.PI * 120);
});

test("ellipse axes follow transforms and copies and remove deleted axis endpoints", async t => {
  const { scene } = await startCore(t, "ellipse-axis-transform");
  const sketch = await scene.sketches.create(scene.construction.builtin.planes.xy);
  const ellipse = await sketch.primitives.add("ellipse", { center: [0, 0], major: 10, minor: 5 });
  await sketch.transform({ entities: [ellipse.curves[0]!], translation: [4, 6], angle: 30, scale: 2 });
  const before = await sketch.state();
  await sketch.transform({ entities: [ellipse.curves[0]!], translation: [50, 0], copy: true });
  const copied = (await sketch.state()).entities.filter(e => !before.entities.some(old => old.reference.id === e.reference.id));
  assert.equal(copied.filter(e => e.geometry.type === "ellipse").length, 1);
  assert.equal(copied.filter(e => e.geometry.type === "line" && e.construction).length, 2);
  const axis = copied.find(e => e.geometry.type === "line")!;
  await sketch.dimensions.add("length", { line: axis.reference, value: 50, mode: "driving" });
  const repeated = await sketch.state(); await sketch.recompute(); assert.deepEqual((await sketch.state()).entities, repeated.entities);
  await sketch.remove([ellipse.curves[1]!.id]);
  const state = await sketch.state();
  assert.ok(ellipse.points.slice(1, 3).every(r => !state.entities.some(e => e.reference.id === r.id)));
  await sketch.remove([ellipse.curves[0]!.id]); await sketch.recompute();
  assert.ok((await sketch.state()).entities.some(e => e.reference.id === ellipse.curves[2]!.id));
  const splitEllipse = await sketch.primitives.add("ellipse", { center: [100, 0], major: 10, minor: 5 });
  const split = await sketch.modifyCurves(splitEllipse.curves.slice(1), { type: "split" });
  assert.equal(split.created.length, 4);
  await sketch.recompute();
  assert.ok((await sketch.state()).entities.some(e => e.reference.id === splitEllipse.id));
});

test("removing a line removes unused endpoints and preserves neighboring geometry", async t => {
  const { scene } = await startCore(t, "line-endpoint-removal");
  const sketch = await scene.sketches.create(scene.construction.builtin.planes.xy);
  const first = await sketch.primitives.add("line", { from: [0, 0], to: [10, 0] });
  const second = await sketch.primitives.add("line", { from: [10, 0], to: [10, 10] });
  const joined = await sketch.constraints.add("coincident", { points: [first.points[1]!, second.points[0]!] });
  const length = await sketch.dimensions.add("length", { line: first.curves[0], value: 10, mode: "driving" });
  const standalone = await sketch.primitives.add("point", { position: [30, 30] });
  await sketch.remove([first.curves[0]!.id]);
  const state = await sketch.state(), proxy = await sketch.getProxy();
  assert.ok(first.points.every(r => !state.entities.some(e => e.reference.id === r.id) && !proxy.points.some(p => p.entity.id === r.id)));
  assert.ok(!state.constraints.some(c => c.id === joined.id));
  assert.ok(!state.dimensions.some(d => d.id === length.id));
  assert.ok([...second.points, ...second.curves, ...standalone.points].every(r => state.entities.some(e => e.reference.id === r.id)));
  await sketch.complete(); await sketch.edit();
  assert.deepEqual((await sketch.state()).entities, state.entities);
  await sketch.remove([second.curves[0]!.id, ...second.points.map(p => p.id)]);
  const after = await sketch.state();
  assert.ok(second.points.every(r => !after.entities.some(e => e.reference.id === r.id)));
  const slot = await sketch.primitives.add("slot", { from: [0, 0], to: [20, 0], radius: 2 });
  const axis = (await sketch.state()).entities.find(e => e.reference.id === slot.curves[4]!.id)!.geometry;
  if (axis.type !== "line") assert.fail("slot axis");
  await sketch.remove([slot.curves[4]!.id]);
  const remaining = await sketch.state();
  assert.ok([axis.from, axis.to].every(id => remaining.entities.some(e => e.reference.id === id)));
  await sketch.complete(); await scene.timeline.seek((await scene.timeline.status()).head); assert.equal((await sketch.regions.all()).length, 1);
});

for (const mode of ["delete", "delete-points", "remove"] as const) for (const joined of [false, true]) {
  test(`${mode} cleans up an ${joined ? "endpoint-connected" : "isolated"} arc without removing unrelated geometry`, async t => {
    const { core, scene } = await startCore(t, "arc-point-removal");
    const sketch = await scene.sketches.create(scene.construction.builtin.planes.xy);
    const arc = await sketch.primitives.add("arc", { center: [0, 0], radius: 10, start: 0, end: 180 });
    const fixed = await sketch.constraints.add("fix", { points: [arc.points[0]!] });
    const radius = await sketch.dimensions.add("radius", { curve: arc.curves[0], value: 10, mode: "driving" });
    const pointDimension = await sketch.dimensions.add("distance", { points: [arc.points[1]!, arc.points[2]!], mode: "driven" });
    const neighbor = joined ? await sketch.primitives.add("line", { from: [10, 0], to: [20, 0] }) : undefined;
    const coincident = neighbor && await sketch.constraints.add("coincident", { points: [arc.points[1]!, neighbor.points[0]!] });
    const standalone = await sketch.primitives.add("point", { position: [5, 30] });
    const circle = await sketch.primitives.add("circle", { center: [50, 0], diameter: 8 });
    const before = await sketch.state();
    if (mode === "remove") await sketch.modifyCurves(arc.curves, { type: "remove", position: [0, 10] });
    else await sketch.remove([...arc.curves, ...(mode === "delete-points" ? arc.points : [])].map(r => r.id));
    const after = await sketch.state(), proxy = await sketch.getProxy();
    const removed = [...arc.points, ...arc.curves].map(r => r.id);
    assert.ok(after.entities.every(e => !removed.includes(e.reference.id)));
    assert.ok(proxy.points.every(p => !removed.includes(p.entity.id)));
    assert.ok(proxy.curves.every(c => !removed.includes(c.entity.id)));
    assert.deepEqual(after.entities, before.entities.filter(e => !removed.includes(e.reference.id)));
    assert.ok(after.entities.some(e => e.reference.id === "origin"));
    assert.ok([...standalone.points, ...circle.points, ...circle.curves, ...(neighbor?.points ?? []), ...(neighbor?.curves ?? [])].every(r => after.entities.some(e => e.reference.id === r.id)));
    assert.ok(after.constraints.every(c => c.id !== fixed.id && c.id !== coincident?.id));
    assert.ok(after.dimensions.every(d => d.id !== radius.id && d.id !== pointDimension.id));
    for (let repeat = 0; repeat < 2; repeat++) {
      await sketch.recompute(); assert.deepEqual((await sketch.state()).entities, after.entities); assert.deepEqual(await sketch.getProxy(), proxy);
    }
    await sketch.complete(); await sketch.edit();
    assert.deepEqual((await sketch.state()).entities, after.entities); assert.deepEqual(await sketch.getProxy(), proxy);
    await sketch.complete(); await scene.timeline.seek((await scene.timeline.status()).head);
    const solid = await core.solid.extrude(await sketch.regions.only(), { length1: 3 });
    near((await (await scene.bodies.get(solid.newSolids[0]!.id)).properties()).volume.value, 48 * Math.PI);
  });
}

for (const mode of ["delete", "remove"] as const) {
  test(`${mode} keeps arc centers used by slot construction lines and surviving split arcs`, async t => {
    const { scene } = await startCore(t, "shared-arc-points");
    const sketch = await scene.sketches.create(scene.construction.builtin.planes.xy);
    const slot = await sketch.primitives.add("slot", { from: [0, 0], to: [20, 0], radius: 2 });
    const before = await sketch.state(), caps = before.entities.filter(e => e.geometry.type === "arc");
    for (const cap of caps) {
      const g = cap.geometry; if (g.type !== "arc") assert.fail("Expected slot cap");
      if (mode === "remove") {
        const center = before.entities.find(e => e.reference.id === g.center)!.geometry;
        if (center.type !== "point") assert.fail("Expected arc center");
        const angle = (g.start + g.end) / 2;
        await sketch.modifyCurves([cap.reference], { type: "remove", position: [center.position[0] + g.radius * Math.cos(angle), center.position[1] + g.radius * Math.sin(angle)] });
      }
      else await sketch.remove([cap.reference.id]);
      const state = await sketch.state(), proxy = await sketch.getProxy();
      assert.ok(state.entities.some(e => e.reference.id === g.center), "Construction centerline still uses the cap center");
      assert.ok(state.entities.every(e => ![g.from, g.to].includes(e.reference.id)));
      assert.ok(proxy.points.every(p => ![g.from, g.to].includes(p.entity.id)));
      for (const line of before.entities.filter(e => e.geometry.type === "line")) assert.deepEqual(state.entities.find(e => e.reference.id === line.reference.id), line);
    }
    await sketch.remove([slot.curves[4]!.id]);
    for (const cap of caps) { const g = cap.geometry; if (g.type === "arc") assert.ok(!(await sketch.state()).entities.some(e => e.reference.id === g.center)); }
    await sketch.cancel();

    const splitSketch = await scene.sketches.create(scene.construction.builtin.planes.xy);
    const arc = await splitSketch.primitives.add("arc", { center: [0, 0], radius: 10, start: 0, end: 180 });
    const cutter = await splitSketch.primitives.add("line", { from: [0, -5], to: [0, 15], construction: true });
    await splitSketch.modifyCurves([...arc.curves, ...cutter.curves], { type: "split" });
    const split = await splitSketch.state(), arcs = split.entities.filter(e => e.geometry.type === "arc");
    assert.equal(arcs.length, 2);
    for (const a of arcs) { assert.equal(a.geometry.type, "arc"); if (a.geometry.type === "arc") assert.equal(a.geometry.center, arc.points[0]!.id); }
    const first = arcs[0]!, g = first.geometry; if (g.type !== "arc") assert.fail("Expected split arc");
    if (mode === "remove") { const angle = (g.start + g.end) / 2; await splitSketch.modifyCurves([first.reference], { type: "remove", position: [10 * Math.cos(angle), 10 * Math.sin(angle)] }); }
    else await splitSketch.remove([first.reference.id]);
    assert.deepEqual((await splitSketch.state()).entities.find(e => e.reference.id === arcs[1]!.reference.id), arcs[1]);
    assert.ok((await splitSketch.state()).entities.some(e => e.reference.id === arc.points[0]!.id));
    await splitSketch.remove([arcs[1]!.reference.id]);
    assert.ok(!(await splitSketch.state()).entities.some(e => e.reference.id === arc.points[0]!.id), "Last arc deletion releases the shared center");
    const remaining = await splitSketch.state(), proxy = await splitSketch.getProxy();
    await splitSketch.recompute(); assert.deepEqual(await splitSketch.getProxy(), proxy);
    await splitSketch.complete(); await splitSketch.edit(); assert.deepEqual((await splitSketch.state()).entities, remaining.entities);
  });
}
