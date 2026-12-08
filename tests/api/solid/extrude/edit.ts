import assert from "node:assert/strict";
import { test } from "node:test";
import { startCore } from "../../../support/core.js";
import { rectangle, near } from "../../../support/extrude.js";

test("editing early, middle and final extrusions preserves identities and rebuilds supported sketches", async t => {
  const {core, scene} = await startCore(t, "extrude-edit-chain");
  const {profile} = await rectangle(scene);
  const base = await core.solid.extrude(profile, {length1: "5 + 5"});
  const support = await base.faces.endCap1({profile}).only();
  const sketch = await scene.sketches.create(support);
  await sketch.primitives.add("rectangle", {from: [1,1], to: [3,3]}); await sketch.complete();
  const upper = await sketch.regions.only();
  const middle = await core.solid.extrude(upper, {length1: 3});
  const last = await core.solid.extrude(upper, {length1: 1, mode: "cut"});
  const entries = await scene.timeline.list();
  const oldGraph = await scene.dependencies();
  const firstBody = await scene.bodies.get(base.newSolids[0]!.id);
  const topBody = await scene.bodies.get(middle.newSolids[0]!.id);
  await scene.cache.configure(0);
  await scene.timeline.seek(1);
  assert.equal((await scene.features.get(base.id)).id, base.id, "Definitions are accessible beyond the displayed cursor");
  const changed = await core.solid.extrude(profile, {length1: "10 + 10"}, {editFeature: base.id});
  assert.equal(changed.id, base.id);
  assert.deepEqual(changed.newSolids, base.newSolids);
  near((await firstBody.properties()).volume.value, 2000);
  assert.equal((await scene.timeline.status()).cursor,2);
  await assert.rejects(topBody.properties(),/does not exist/);
  await scene.timeline.seek(entries.length);
  near((await topBody.properties()).volume.value, 8);
  near((await firstBody.faces.properties(support)).centroid[2], 20);
  near((await sketch.state()).frame.origin[2], 20);
  assert.equal((await scene.timeline.status()).cursor, entries.length);
  assert.notEqual((await scene.dependencies()).nodes.find(n => n.id === base.id)!.definitionVersion,
    oldGraph.nodes.find(n => n.id === base.id)!.definitionVersion);
  await core.solid.extrude(upper, {length1: 5}, {editFeature: middle.id});
  near((await topBody.properties()).volume.value, 16);
  await core.solid.extrude(upper, {length1: 2, mode: "cut"}, {editFeature: last.id});
  near((await topBody.properties()).volume.value, 12);
  assert.deepEqual(await scene.timeline.list(), entries);
  assert.deepEqual(await scene.bodies.all(), [...base.newSolids, ...middle.newSolids]);
  await scene.timeline.seek(2); near((await firstBody.properties()).volume.value, 2000);
  await scene.timeline.seek(4); near((await topBody.properties()).volume.value, 20);
  await scene.timeline.seek(5); near((await topBody.properties()).volume.value, 12);
  const again = await core.solid.extrude(upper, {length1: 2, mode: "cut"}, {editFeature: last.id});
  assert.equal(again.id, last.id); near((await topBody.properties()).volume.value, 12);
});

test("extrusion edit previews and invalid inputs preserve state while valid edits replay past downstream failures", async t => {
  const {core, scene} = await startCore(t, "extrude-edit-atomic");
  const {profile} = await rectangle(scene);
  const base = await core.solid.extrude(profile, {length1: 10});
  const body = await scene.bodies.get(base.newSolids[0]!.id);
  const cut = await core.solid.extrude(profile, {length1: 2, mode: "cut", targets: [body]});
  const {profile: late} = await rectangle(scene, [30,0], [40,10]);
  const independent = await core.solid.extrude(late, {length1: 3});
  const independentBody = await scene.bodies.get(independent.newSolids[0]!.id);
  const entries = await scene.timeline.list(), graph = await scene.dependencies();
  const original = await scene.features.get(base.id);
  await scene.timeline.seek(1);
  const before = await scene.timeline.status();
  const preview = await core.solid.extrude(profile, {length1: 20}, {editFeature: base.id, preview: true});
  near(preview.newSolidProperties[0]!.volume.value, 2000);
  assert.ok((await scene.getProxyFor(preview.newSolids[0]!, {preview: true, revision: preview.revision})).triangles.length);
  assert.deepEqual(await scene.timeline.status(), before);
  assert.deepEqual(await scene.features.get(base.id), original);
  await scene.discardPreview();
  await assert.rejects(core.solid.extrude(profile, {length1: 0}, {editFeature: base.id}));
  await assert.rejects(core.solid.extrude(late, {length1: 1}, {editFeature: base.id}));
  await assert.rejects(core.solid.extrude(profile, {length1: 1}, {editFeature: "missing"}), /does not exist/);
  await assert.rejects(scene.features.get(profile.sketchId), /does not exist/);
  assert.deepEqual(await scene.timeline.status(),before);
  assert.deepEqual(await scene.timeline.list(), entries);
  assert.deepEqual(await scene.dependencies(), graph);
  assert.deepEqual(await scene.features.get(base.id), original);
  await scene.timeline.seek(entries.length);
  near((await body.properties()).volume.value, 800);

  const moved = await core.solid.extrude(profile, {length1: 10, start: {type: "offset", offset: 50}}, {editFeature: base.id});
  assert.equal(moved.id, base.id);
  assert.deepEqual(moved.newSolids, base.newSolids);
  const status = await scene.timeline.status();
  assert.equal(status.cursor, status.head);
  const branch = status.branches.find(branch => branch.id === status.branch);
  assert.equal(branch?.state, "needsRepair");
  assert.deepEqual(branch?.diagnostics.map(({feature, kind}) => ({feature, kind})), [{feature: cut.id, kind: "failed"}]);
  assert.deepEqual(await scene.timeline.list(), entries);
  near((await body.faces.properties(await moved.faces.endCap1({profile}).only())).centroid[2], 60);
  near((await body.properties()).volume.value, 1000);
  near((await independentBody.properties()).volume.value, 300);
  assert.deepEqual(await scene.features.faces(cut.id), []);

  await core.solid.extrude(profile, {length1: 10}, {editFeature: base.id});
  const repaired = await scene.timeline.status();
  assert.equal(repaired.cursor, repaired.head);
  assert.deepEqual(repaired.branches.find(branch => branch.id === repaired.branch)?.diagnostics, []);
  near((await body.properties()).volume.value, 800);
  near((await independentBody.properties()).volume.value, 300);
  await core.solid.extrude(profile, {length1: 3, mode: "cut", targets: [body]}, {editFeature: cut.id});
  near((await body.properties()).volume.value, 700);
  const sketch = await scene.sketches.get(profile.sketchId); await sketch.edit();
  await assert.rejects(core.solid.extrude(profile, {length1: 20}, {editFeature: base.id}), /Finish or cancel/);
  await sketch.cancel();
});

test("extrusion edits preserve formula identities after dimension renames", async t => {
  const {core, scene} = await startCore(t, "extrude-edit-formulas");
  const sketch = await scene.sketches.create(scene.construction.builtin.planes.xy, {name: "base"});
  const r = await sketch.primitives.add("rectangle", {from: [0,0], to: [10,10]});
  const dim = await sketch.dimensions.add("length", {line: r.lines[0]!, name: "width", value: 10, mode: "driving"});
  await sketch.dimensions.add("length", {line: r.lines[1]!, value: 10, mode: "driving"});
  await sketch.complete();
  const profile = await sketch.regions.only();
  const feature = await core.solid.extrude(profile, {length1: "sketches[base]dimension[width]"});
  await sketch.edit(); await sketch.dimensions.update(dim.id, {name: "span", value: 20}); await sketch.complete();
  const saved = await scene.features.get(feature.id);
  assert.ok(saved.operation.type === "extrude");
  const updated = await core.solid.extrude(profile, {...saved.operation.parameters, start: {type: "offset", offset: "2 + 3"}}, {editFeature: feature.id});
  assert.equal(typeof updated.operation.parameters.length1,"object");
  assert.equal(typeof saved.operation.parameters.length1,"object");
  if(typeof updated.operation.parameters.length1 === "object" && typeof saved.operation.parameters.length1 === "object") {
    assert.deepEqual(updated.operation.parameters.length1.references,saved.operation.parameters.length1.references);
    assert.equal(updated.operation.parameters.length1.expression,saved.operation.parameters.length1.expression);
    near(updated.operation.parameters.length1.computed.value,20);
  }
  const body = await scene.bodies.get(feature.newSolids[0]!.id);
  near((await body.properties()).volume.value, 4000);
  near((await body.faces.properties(await updated.faces.endCap1({profile}).only())).centroid[2], 25);
});

test("extrusion replacement supports saved sides, starts, face profiles, targets and extents", async t => {
  const {core, scene} = await startCore(t, "extrude-edit-settings");
  const {profile} = await rectangle(scene);
  const base = await core.solid.extrude(profile, {length1: 10});
  const body = await scene.bodies.get(base.newSolids[0]!.id);
  const face = await base.faces.endCap1({profile}).only();
  const feature = await core.solid.extrude(face, {length1: 2, mode: "join", targets: [body]});
  const stored = await scene.features.get(feature.id);
  assert.ok(stored.operation.type === "extrude");
  await core.solid.extrude(stored.operation.inputs.profile, {...stored.operation.parameters, length1: 4, targets: [body]}, {editFeature: feature.id});
  near((await body.properties()).volume.value, 1400);
  await core.solid.extrude(profile, {type: "twoSides", length1: 3, length2: 1, start: {type: "offset", offset: 4}, mode: "cut", targets: [body]}, {editFeature: feature.id});
  assert.equal((await scene.bodies.all()).length, 2);
  const symmetric = await core.solid.extrude(profile, {type: "symmetric", symmetricLength: "half", length1: 2, start: {type: "offset", offset: 4}, mode: "intersect", targets: [body]}, {editFeature: feature.id});
  near((await body.properties()).volume.value, 400);
  assert.equal(symmetric.operation.parameters.symmetricLength, "half");
  await core.solid.extrude(profile, {start: {type: "object", face}, length1: 3, mode: "join", targets: [body]}, {editFeature: feature.id});
  near((await body.properties()).volume.value, 1300);
  const extent = {type: "toObject" as const, body: base.newSolids[0]!, extent: "farthest" as const};
  await core.solid.extrude(profile, {start: {type: "offset", offset: 2}, extent1: extent, mode: "intersect", targets: [body]}, {editFeature: feature.id});
  near((await body.properties()).volume.value, 800);
  const final = await scene.features.get(feature.id);
  assert.ok(final.operation.type === "extrude");
  assert.deepEqual(final.operation.parameters.extent1, extent);
  assert.equal((await scene.timeline.list()).length, 3);
});


test("extrude Apply reuses an exact preview and evaluates changed inputs", async t => {
  const {core, scene} = await startCore(t, "Extrude preview reuse");
  const {profile} = await rectangle(scene);
  const height = await scene.parameters.add({name: "height", unit: "mm", formula: 10});
  const parameters = {length1: "height"};
  const evaluations = async () => (await scene.cache.breakdown()).modelingEvaluations;

  const preview = await core.solid.extrude(profile, parameters, {preview: true});
  const afterPreview = await evaluations();
  const created = await core.solid.extrude(profile, parameters);
  assert.equal(await evaluations(), afterPreview);
  const body = await scene.bodies.get(created.newSolids[0]!.id);
  near((await body.properties()).volume.value, preview.newSolidProperties[0]!.volume.value);

  const edit = {editFeature: created.id};
  await core.solid.extrude(profile, {length1: 12}, {...edit, preview: true});
  const afterEditPreview = await evaluations();
  await core.solid.extrude(profile, {length1: 12}, edit);
  assert.equal(await evaluations(), afterEditPreview);
  near((await body.properties()).volume.value, 1200);

  await core.solid.extrude(profile, {length1: 8}, {...edit, preview: true});
  const beforeDifferent = await evaluations();
  await core.solid.extrude(profile, {length1: 9}, edit);
  assert.equal(await evaluations(), beforeDifferent + 1);
  near((await body.properties()).volume.value, 900);

  await core.solid.extrude(profile, parameters, {...edit, preview: true});
  await assert.rejects(scene.parameters.update(height.id, {formula: 15}), /solid tool/);
  await scene.discardPreview();
  await scene.parameters.update(height.id, {formula: 15});
  const beforeParameterChange = await evaluations();
  await core.solid.extrude(profile, parameters, edit);
  assert.equal(await evaluations(), beforeParameterChange + 1);
  near((await body.properties()).volume.value, 1500);
});
