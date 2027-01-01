import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Core, WebSocketTransport, type Method, type Parameters, type SolidPattern } from "@pamatcad/sdk";
import { startCore } from "../../support/core.js";
import { rectangle, near } from "../../support/extrude.js";
import { unzipSync, zipSync } from "fflate";

test("timeline restores checkpoints two operations apart without evaluating and keeps the head", async t => {
  const {core, scene} = await startCore(t, "timeline-checkpoints");
  const {profile} = await rectangle(scene);
  const base = await core.solid.extrude(profile, {length1: 10});
  const body = await scene.bodies.get(base.newSolids[0]!.id);
  const cap = await base.faces.endCap1({profile}).only();
  const originalFaces = await body.faces.all();
  const cuts = [];
  for (const length1 of [1, 3, 5, 7]) cuts.push(await core.solid.extrude(profile, {mode: "cut", length1}));
  const lastCut = cuts.at(-1)!;
  const cutFaces = await scene.features.faces(lastCut.id);
  assert.equal(cutFaces.length, 1);
  near((await body.faces.properties(cutFaces[0]!)).centroid[2], 7);
  assert.ok((await scene.getProxyFor(base.newSolids[0]!)).faces.some(face =>
    JSON.stringify(face.face) === JSON.stringify(cutFaces[0])));
  const entries = await scene.timeline.list();
  assert.equal(entries.length, 6);
  const before = await scene.cache.breakdown();
  for (const [after, volume] of [[2, 1000], [4, 700], [6, 300], [4, 700], [2, 1000]]) {
    assert.equal((await scene.timeline.seek(after!)).cursor, after);
    near((await body.properties()).volume.value, volume!);
    near((await body.faces.properties(cap)).centroid[2], 10);
    assert.deepEqual(await scene.timeline.list(), entries);
  }
  assert.deepEqual(await body.faces.all(), originalFaces);
  assert.equal((await scene.features.faces(base.id)).length, originalFaces.length);
  await assert.rejects(scene.features.faces(lastCut.id), /unavailable/);
  assert.equal((await scene.timeline.status()).canCreate,true);
  await scene.timeline.seek(0);
  assert.deepEqual(await scene.bodies.all(), []);
  await assert.rejects(scene.sketches.get(profile.sketchId), /not found/i);
  await scene.timeline.seek(1);
  assert.equal((await scene.sketches.get(profile.sketchId)).id, profile.sketchId);
  await scene.timeline.seek(6);
  assert.deepEqual(await scene.features.faces(lastCut.id), cutFaces);
  near((await body.properties()).volume.value, 300);
  assert.equal((await scene.cache.breakdown()).modelingEvaluations, before.modelingEvaluations);
  await assert.rejects(scene.timeline.seek(7), /out of range/);
  assert.equal((await scene.timeline.status()).cursor, 6);
});

test("cache eviction preserves pinned shapes and restores BRep face references without modeling", async t => {
  const {core, scene: observer} = await startCore(t, "timeline-cache-observer");
  const scene = await core.scene.create("timeline-eviction");
  const {profile} = await rectangle(scene);
  const original = await core.solid.extrude(profile, {length1: 10});
  const body = await scene.bodies.get(original.newSolids[0]!.id);
  const cap = await original.faces.endCap1({profile}).only();
  const faces = await body.faces.all();
  await core.solid.extrude(profile, {mode: "cut", length1: 2});
  await core.solid.extrude(profile, {mode: "cut", length1: 4});
  let breakdown = await scene.cache.configure(0);
  assert.equal(breakdown.residentShapes, 1);
  assert.equal(breakdown.pinnedShapes, 1);
  assert.equal(breakdown.storedShapes, 3);
  assert.ok(breakdown.evictions >= 2);
  const evaluations = breakdown.modelingEvaluations;
  await scene.timeline.seek(2);
  near((await body.properties()).volume.value, 1000);
  assert.deepEqual(await body.faces.all(), faces);
  near((await body.faces.properties(cap)).centroid[2], 10);
  breakdown = await scene.cache.breakdown();
  assert.equal(breakdown.restores, 1);
  assert.equal(breakdown.pinnedShapes, 2);
  assert.equal(breakdown.evictableBytes, 0);
  assert.equal(breakdown.residentBytes, breakdown.pinnedBytes);
  await scene.timeline.seek(4);
  assert.equal((await scene.cache.breakdown()).residentShapes, 1);
  await scene.timeline.seek(3);
  near((await body.properties()).volume.value, 800);
  assert.equal((await scene.cache.breakdown()).modelingEvaluations, evaluations);
  await scene.timeline.seek(4);
  await scene.close();
  const empty = await observer.cache.breakdown();
  assert.equal(empty.storedShapes, 0);
  assert.equal(empty.checkpoints, 0);
});

test("dependency graph tracks exact feature chains, formula bindings, queries, and body writes", async t => {
  const {core, scene} = await startCore(t, "timeline-dependencies");
  const sketch = await scene.sketches.create(scene.construction.builtin.planes.xy, {name: "base"});
  const geometry = await sketch.primitives.add("rectangle", {from: [0,0], to: [10,10]});
  const width = await sketch.dimensions.add("length", {line: geometry.lines[0]!, name: "width", value: 10, mode: "driving"});
  await sketch.complete();
  const profile = await sketch.regions.only();
  const first = await core.solid.extrude(profile, {length1: "sketches[base]dimension[width]"});
  const {profile: independent} = await rectangle(scene, [100,100], [110,110]);
  const unrelated = await core.solid.extrude(independent, {length1: 4});
  const support = await first.faces.endCap1({profile}).only();
  const mounted = await scene.sketches.create(support);
  await mounted.primitives.add("rectangle", {from: [1,1], to: [3,3]});
  await mounted.complete();
  const last = await core.solid.extrude(await mounted.regions.only(), {length1: 2});
  let graph = await scene.dependencies();
  assert.deepEqual(graph.diagnostics, []);
  assert.ok(graph.edges.some(e => e.source === sketch.id && e.target === first.id && e.role === "profile"));
  assert.ok(graph.edges.some(e => e.source === `${sketch.id}:${width.id}` && e.target === first.id && e.role === "formula"));
  assert.ok(graph.edges.some(e => e.source === first.id && e.target === mounted.id && e.role === "support"));
  assert.ok(graph.affected[sketch.id]!.includes(last.id));
  assert.ok(!graph.affected[sketch.id]!.includes(unrelated.id));
  for (const edge of graph.edges) {
    assert.ok(graph.inputs[edge.target]!.includes(edge.source));
    assert.ok(graph.consumers[edge.source]!.includes(edge.target));
  }
  const cut = await core.solid.extrude(profile, {length1: 1, mode: "cut"});
  graph = await scene.dependencies();
  assert.ok(graph.edges.some(e => e.target === cut.id && e.role === "bodySetQuery"));
  assert.ok(graph.edges.some(e => e.source === unrelated.id && e.target === `${cut.id}:body-set`));
  assert.ok(graph.edges.some(e => e.source === first.id && e.target === cut.id && e.role === "bodyVersion"));
  const entries = await scene.timeline.list(), status = await scene.timeline.status();
  await scene.dependencies(); await scene.cache.breakdown();
  assert.deepEqual(await scene.timeline.list(), entries);
  assert.deepEqual(await scene.timeline.status(), status);
});

test("sketch edits replace checkpoints atomically and keep stable feature/output identities", async t => {
  const {core, scene} = await startCore(t, "timeline-edit");
  const sketch = await scene.sketches.create(scene.construction.builtin.planes.xy, {name: "s"});
  const geometry = await sketch.primitives.add("rectangle", {from: [0,0], to: [10,10]});
  const width = await sketch.dimensions.add("length", {line: geometry.lines[0]!, name: "width", value: 10, mode: "driving"});
  await sketch.dimensions.add("length", {line: geometry.lines[1]!, value: 10, mode: "driving"});
  await sketch.complete();
  const first = await core.solid.extrude(await sketch.regions.only(), {length1: 5});
  const entries = await scene.timeline.list(), oldGraph = await scene.dependencies();
  await sketch.edit();
  await sketch.dimensions.update(width.id, {value: 20});
  assert.deepEqual(await scene.dependencies(), oldGraph);
  await assert.rejects(scene.timeline.seek(0), /Finish or cancel/);
  await sketch.cancel();
  assert.deepEqual(await scene.dependencies(), oldGraph);
  await sketch.edit();
  await sketch.dimensions.update(width.id, {value: 20, name: "span"});
  await sketch.complete();
  assert.equal((await scene.timeline.status()).cursor,1);
  await scene.timeline.seek(entries.length);
  assert.deepEqual(await scene.timeline.list(), entries);
  assert.deepEqual(await scene.bodies.all(), first.newSolids);
  const graph = await scene.dependencies();
  assert.notEqual(graph.nodes.find(n => n.id === sketch.id)!.definitionVersion, oldGraph.nodes.find(n => n.id === sketch.id)!.definitionVersion);
  assert.equal(graph.nodes.find(n => n.id === first.id)!.definitionVersion, oldGraph.nodes.find(n => n.id === first.id)!.definitionVersion);
  await scene.timeline.seek(1);
  assert.deepEqual(await scene.bodies.all(), []);
  await scene.timeline.seek(2);
  near((await (await scene.bodies.get(first.newSolids[0]!.id)).properties()).volume.value, 1000);
  const checkpointCount = (await scene.cache.breakdown()).checkpoints;
  await core.solid.extrude(await sketch.regions.only(), {length1: 1}, {preview: true});
  await assert.rejects(scene.timeline.seek(0), /preview/);
  assert.equal((await scene.cache.breakdown()).checkpoints, checkpointCount);
  assert.deepEqual(await scene.dependencies(), graph);
  await scene.discardPreview();
});


test("cold checkpoints retain split and rejoin lineage", async t => {
  const {core, scene} = await startCore(t, "timeline-split");
  const {profile} = await rectangle(scene);
  const original = await core.solid.extrude(profile, {length1: 10});
  const body = await scene.bodies.get(original.newSolids[0]!.id);
  const oldCap = await original.faces.endCap1({profile}).only();
  const {profile: strip} = await rectangle(scene, [3,-1], [5,11]);
  const cut = await core.solid.extrude(strip, {length1: 10, mode: "cut"});
  const splitFaces = await original.faces.endCap1({profile}).all();
  assert.equal(splitFaces.length, 2);
  await core.solid.extrude(strip, {length1: 10, mode: "join"});
  await scene.cache.configure(0);
  await scene.timeline.seek(4);
  assert.equal((await scene.bodies.all()).length, 2);
  near((await body.properties()).volume.value, 500);
  near((await (await scene.bodies.get(cut.newSolids[0]!.id)).properties()).volume.value, 300);
  assert.deepEqual(await original.faces.endCap1({profile}).all(), splitFaces);
  await assert.rejects(body.faces.properties(oldCap), /Multiple/);
  for (const face of splitFaces) near((await (await scene.bodies.get(face.bodyId)).faces.properties(face)).centroid[2], 10);
  await scene.timeline.seek(2);
  near((await body.faces.properties(oldCap)).centroid[2], 10);
  near((await body.properties()).volume.value, 1000);
  await scene.timeline.seek(5);
  near((await body.properties()).volume.value, 1040);
});

test("graph records projection, explicit targets and extent inputs without unrelated consumers", async t => {
  const {core, scene} = await startCore(t, "timeline-reference-roles");
  const {profile} = await rectangle(scene);
  const original = await core.solid.extrude(profile, {length1: 10});
  const face = await original.faces.endCap1({profile}).only();
  const projected = await scene.sketches.create(scene.construction.builtin.planes.xy);
  await projected.projections.add({type: "face", reference: face});
  await projected.complete();
  const output = await core.solid.extrude(await projected.regions.only(), {
    mode: "cut", targets: [await scene.bodies.get(original.newSolids[0]!.id)], extent1: {type: "toObject", body: original.newSolids[0]!, extent: "farthest"},
  });
  const graph = await scene.dependencies();
  assert.ok(graph.edges.some(e => e.source === original.id && e.target === projected.id && e.role === "projection"));
  assert.ok(graph.edges.some(e => e.source === original.id && e.target === output.id && e.role === "target"));
  assert.ok(graph.edges.some(e => e.source === original.id && e.target === output.id && e.role === "extent"));
  assert.ok(!graph.nodes.some(n => n.id === `${output.id}:body-set`));
});

test("saved public timeline commands replay with stable states and dependencies", {skip: process.env.PAMATCAD_TEST_RUNTIME === "wasm"}, async t => {
  const commands: {jsonrpc: "2.0"; id: number; method: Method; params: Parameters<Method>}[] = [], responses: unknown[] = [];
  const {url} = await startCore(t, "timeline-replay"), transport = await WebSocketTransport.connect(url);
  t.after(() => transport.close());
  const core = new Core({async request(method, params) {
    commands.push(JSON.parse(JSON.stringify({jsonrpc: "2.0", id: commands.length+1, method, params})));
    const result = await transport.request(method, params); responses.push(result); return result;
  }, close() { transport.close(); }});
  const scene = await core.scene.create("recorded timeline");
  const {profile} = await rectangle(scene);
  const solid = await core.solid.extrude(profile, {length1: 10});
  const body = await scene.bodies.get(solid.newSolids[0]!.id);
  await core.solid.extrude(profile, {length1: 2, mode: "cut"});
  await scene.features.get(solid.id);
  await core.solid.extrude(profile, {length1: "10 + 2"}, {editFeature: solid.id});
  await scene.cache.configure(0);
  await scene.timeline.seek(2); await body.properties(); await body.faces.all();
  const sketch = await scene.sketches.get(profile.sketchId);
  await sketch.edit(); await scene.bodies.all();
  await sketch.primitives.add("point", {position:[30,30]});
  await sketch.cancel(); await body.properties();
  await sketch.edit(); await sketch.complete(); await scene.timeline.seek(2); await body.properties();
  await scene.timeline.seek(0); await scene.bodies.all();
  await scene.timeline.seek(3); await body.properties(); await scene.dependencies();
  const branch = await scene.timeline.branches.create({after:solid.id,name:"Replay branch"});
  await core.solid.extrude(profile,{length1:1,mode:"cut"});
  await scene.timeline.branches.activate("main");
  await core.solid.extrude(profile,{length1:15},{editFeature:solid.id});
  await scene.timeline.recompute({scope:"selected",branches:[branch.id]});
  await scene.features.metadata(solid.id,{name:"Recorded extrusion",color:"#aabbcc"});
  await scene.log.read();
  const directory = await mkdtemp(join(tmpdir(), "pamatcad-timeline-")); t.after(() => rm(directory, {recursive:true, force:true}));
  const file = join(directory, "timeline.jsonl"); await writeFile(file, commands.map(c => JSON.stringify(c)).join("\n"));
  const replay = await startCore(t, "timeline-replay"), target = await WebSocketTransport.connect(replay.url); t.after(() => target.close());
  const actual = [];
  for (const line of (await readFile(file, "utf8")).split("\n")) { const c = JSON.parse(line) as typeof commands[number]; actual.push(await target.request(c.method, c.params)); }
  assert.deepEqual(actual, responses);
});

test("sketch editing rolls back geometry and keeps annotations and failed rebuilds local", async t => {
  const {core, scene} = await startCore(t, "sketch-edit-rollback");
  const sketch = await scene.sketches.create(scene.construction.builtin.planes.xy);
  const rect = await sketch.primitives.add("rectangle", {from:[0,0],to:[10,10]});
  const dimension = await sketch.dimensions.add("length", {line:rect.lines[0]!,mode:"driving",value:10});
  const line = await sketch.primitives.add("line", {from:[20,0],to:[30,0]});
  await sketch.modifyCurves(line.curves, {type:"offset",distance1:2});
  const offset = (await sketch.state()).offsets[0]!;
  await sketch.complete();
  const profile = await sketch.regions.only();
  const feature = await core.solid.extrude(profile, {length1:5});
  const body = await scene.bodies.get(feature.newSolids[0]!.id);
  const face = await feature.faces.endCap1({profile}).only();
  const committed = await sketch.state(), revisions = await scene.bodies.revisions();
  const entries = await scene.timeline.list(), graph = await scene.dependencies();
  const evaluations = (await scene.cache.breakdown()).modelingEvaluations;
  await sketch.edit();
  assert.equal((await scene.timeline.status()).cursor, 1);
  assert.deepEqual(await scene.bodies.all(), []);
  assert.deepEqual(await scene.bodies.revisions(), []);
  await assert.rejects(body.properties(), /does not exist/);
  await assert.rejects(scene.getProxyFor(feature.newSolids[0]!), /does not exist/);
  await assert.rejects(sketch.projections.add({type:"face",reference:face}), /No matching face/);
  await assert.rejects(scene.timeline.seek(0), /Finish or cancel/);
  await assert.rejects(sketch.edit(), /Finish or cancel/);
  await assert.rejects(scene.sketches.create(scene.construction.builtin.planes.xy), /active sketch/);
  await assert.rejects(core.solid.extrude(profile,{length1:2}), /active sketch/);
  await assert.rejects(core.solid.extrude(profile,{length1:2},{editFeature:feature.id}), /Finish or cancel/);
  await sketch.dimensions.update(dimension.id,{annotation:{position:[5,-8]}});
  await sketch.modifyCurves([], {type:"offsetAnnotation",id:offset.id,side:0,position:[25,8]});
  await sketch.primitives.add("point", {position:[40,40]}, {preview:true});
  assert.equal((await sketch.state({preview:true})).entities.length, committed.entities.length+1);
  assert.equal((await sketch.state()).entities.length, committed.entities.length);
  await scene.discardPreview();
  assert.deepEqual((await sketch.state()).offsets[0]!.annotations[0], {position:[25,8]});
  await sketch.remove(rect.lines.map(l => l.id));
  // Cancel still restores the original cursor and geometry without evaluating.
  await sketch.cancel();
  await sketch.edit();
  await assert.rejects(sketch.dimensions.update(dimension.id,{value:0}));
  assert.equal((await sketch.state()).sketch.completed, false);
  assert.equal((await scene.timeline.status()).cursor, 1);
  assert.deepEqual(await scene.timeline.list(), entries);
  assert.deepEqual(await scene.dependencies(), graph);
  assert.deepEqual(await scene.bodies.all(), []);
  await sketch.cancel();
  assert.deepEqual(await sketch.state(), committed);
  assert.deepEqual(await scene.bodies.revisions(), revisions);
  near((await body.properties()).volume.value,500);
  assert.equal((await scene.timeline.status()).cursor, 2);
  assert.equal((await scene.cache.breakdown()).modelingEvaluations,evaluations);
});

test("face-supported editing restores original body versions and cancels to a pinned historical cursor", async t => {
  const {core, scene: observer} = await startCore(t, "sketch-rollback-cache-observer");
  const scene = await core.scene.create("sketch-supported-rollback");
  const {profile} = await rectangle(scene);
  const base = await core.solid.extrude(profile,{length1:10});
  const body = await scene.bodies.get(base.newSolids[0]!.id);
  const baseRevisions = await scene.bodies.revisions();
  const support = await base.faces.endCap1({profile}).only();
  const sketch = await scene.sketches.create(support);
  await sketch.primitives.add("rectangle",{from:[1,1],to:[3,3]}); await sketch.complete();
  const upper = await core.solid.extrude(await sketch.regions.only(),{length1:3});
  const upperBody = await scene.bodies.get(upper.newSolids[0]!.id);
  const upperFace = await upper.faces.endCap1({profile:await sketch.regions.only()}).only();
  await core.solid.extrude(profile,{length1:1,mode:"cut"});
  await core.solid.extrude(profile,{length1:2,mode:"cut"});
  const {profile:late} = await rectangle(scene,[30,0],[40,10]);
  const earlier = await scene.sketches.get(profile.sketchId);
  const headRevisions = await scene.bodies.revisions();
  await scene.timeline.seek(5);
  const returnRevisions = await scene.bodies.revisions();
  await scene.cache.configure(0);
  const evaluations = (await scene.cache.breakdown()).modelingEvaluations;
  await sketch.edit();
  assert.equal((await scene.timeline.status()).cursor,3);
  assert.deepEqual(await scene.bodies.revisions(),baseRevisions);
  near((await body.properties()).volume.value,1000);
  near((await body.faces.properties(support)).centroid[2],10);
  near((await sketch.state()).frame.origin[2],10);
  await assert.rejects(upperBody.properties(),/does not exist/);
  await assert.rejects(scene.sketches.get(late.sketchId),/not found/i);
  await assert.rejects(sketch.projections.add({type:"face",reference:upperFace}), /No matching face/);
  await assert.rejects(earlier.settings({name:"unrelated"}),/Finish or cancel/);
  await assert.rejects(earlier.edit(),/Finish or cancel/);
  await sketch.projections.add({type:"face",reference:support});
  const cache = await scene.cache.configure(0);
  assert.ok(cache.pinnedShapes >= 4, "Head, edit and previous cursor body versions stay pinned");
  await sketch.cancel();
  assert.equal((await scene.timeline.status()).cursor,5);
  assert.deepEqual(await scene.bodies.revisions(),returnRevisions);
  near((await body.properties()).volume.value,900);
  assert.equal((await scene.cache.breakdown()).modelingEvaluations,evaluations);
  assert.equal((await scene.cache.breakdown()).restores,cache.restores);
  await scene.timeline.seek(7);
  assert.deepEqual(await scene.bodies.revisions(),headRevisions);
  await scene.timeline.seek(0);
  await assert.rejects(sketch.edit(), /cursor/);
  assert.equal((await scene.timeline.status()).cursor,0);
  assert.deepEqual(await scene.bodies.all(),[]);
  await scene.timeline.seek(3);await sketch.edit(); await scene.close();
  const empty = await observer.cache.breakdown();
  assert.equal(empty.storedShapes,0); assert.equal(empty.pinnedShapes,0);
});

test("selective recomputation reuses independent bodies and matches forced replay", async t => {
  const {core,scene} = await startCore(t,"selective-timeline");
  const first = await rectangle(scene);
  const a = await core.solid.extrude(first.profile,{length1:10});
  const second = await rectangle(scene,[30,0],[40,10]);
  const b = await core.solid.extrude(second.profile,{length1:4});
  const support = await a.faces.endCap1({profile:first.profile}).only();
  const mounted = await scene.sketches.create(support);
  await mounted.primitives.add("rectangle",{from:[1,1],to:[3,3]}); await mounted.complete();
  const c = await core.solid.extrude(await mounted.regions.only(),{length1:2});
  const old = await scene.bodies.revisions(), counters = await scene.cache.breakdown();
  await core.solid.extrude(first.profile,{length1:20},{editFeature:a.id});
  const changed = await scene.bodies.revisions();
  assert.equal(changed.find(r=>r.body.id===b.newSolids[0]!.id)!.revision,old.find(r=>r.body.id===b.newSolids[0]!.id)!.revision);
  assert.notEqual(changed.find(r=>r.body.id===c.newSolids[0]!.id)!.revision,old.find(r=>r.body.id===c.newSolids[0]!.id)!.revision);
  assert.equal((await scene.cache.breakdown()).modelingEvaluations-counters.modelingEvaluations,2);
  near((await mounted.state()).frame.origin[2],20);
  const noop = (await scene.timeline.recompute({scope:"active"}))[0]!;
  assert.equal(noop.success,true); assert.deepEqual(noop.evaluated,[]);
  const beforeReplay = await Promise.all((await scene.bodies.all()).map(async r=>(await(await scene.bodies.get(r.id)).properties()).volume.value));
  const replay = await scene.timeline.replay({branch:"main",after:null}); assert.equal(replay.success,true);
  const afterReplay = await Promise.all((await scene.bodies.all()).map(async r=>(await(await scene.bodies.get(r.id)).properties()).volume.value));
  afterReplay.forEach((volume,i)=>near(volume,beforeReplay[i]!));
  const log = await scene.log.read();
  assert.ok(log.entries.some(e=>e.message.includes("length1")&&e.message.includes("20")));
  assert.ok(log.entries.some(e=>e.message.includes(`Reused ${b.id}`)));
  assert.deepEqual((await scene.log.read(log.next)).entries,[]);
});

test("reusing an independent sketch after a pattern edit preserves the edited bodies", async t => {
  const {core, scene} = await startCore(t, "timeline-pattern-sketch");
  const base = await core.solid.extrude((await rectangle(scene)).profile, {length1: 2});
  const command = {
    sceneId: scene.id, source: {kind: "bodies", bodies: base.newSolids},
    layout: {type: "rectangular", mode: "spacing", directions: [
      {axis: {type: "global", axis: "x"}, positive: {count: 3, length: 20}},
      {axis: {type: "global", axis: "y"}, positive: {count: 4, length: 20}},
    ]},
  } satisfies SolidPattern;
  const pattern = await core.solid.pattern(command);
  const {profile} = await rectangle(scene, [100, 0], [110, 10]);
  assert.equal((await scene.bodies.all()).length, 20);
  await scene.timeline.seek(3);
  command.layout.directions[1]!.positive.count = 2;
  const updated = await core.solid.pattern(command, {editFeature: pattern.id});
  const edited = await scene.bodies.revisions();
  assert.equal(edited.length, 12);
  const faces = await scene.features.faces(pattern.id);
  assert.equal(faces.length, 11 * 6);
  const corner = updated.newSolids.at(-1)!;
  const positions = (await scene.getProxyFor(corner)).positions;
  const {next} = await scene.log.read();
  await scene.timeline.seek(4);
  assert.equal((await scene.bodies.all()).length, 12);
  assert.deepEqual(await scene.bodies.revisions(), edited);
  assert.ok((await scene.log.read(next)).entries.some(e => e.message.includes(`Reused ${profile.sketchId}`)));
  await scene.timeline.seek(3);
  await scene.timeline.seek(4);
  assert.deepEqual(await scene.bodies.revisions(), edited);
  assert.deepEqual(await scene.features.faces(pattern.id), faces);
  assert.deepEqual((await scene.getProxyFor(corner)).positions, positions);
  const replay = await scene.timeline.replay({branch: "main", after: base.id});
  assert.ok(replay.success);
  assert.deepEqual(await scene.bodies.all(), edited.map(r => r.body));
  assert.deepEqual(await scene.features.faces(pattern.id), faces);
  assert.deepEqual((await scene.getProxyFor(corner)).positions, positions);
});

test("shared edits mark inherited branches stale and recompute selected branches without switching",async t=>{
  const {core,scene} = await startCore(t,"branch-states");
  const {profile} = await rectangle(scene);
  const base = await core.solid.extrude(profile,{length1:10});
  const original = await core.solid.extrude(profile,{length1:2,mode:"cut"});
  const alternative = await scene.timeline.branches.create({after:base.id,name:"Alternative"});
  assert.equal((await scene.timeline.list()).at(-1)!.type,"branch");
  const cut = await core.solid.extrude(profile,{length1:3,mode:"cut"});
  await scene.timeline.branches.activate("main");
  assert.ok((await scene.timeline.list()).some(e=>e.id===original.id));
  assert.ok(!(await scene.timeline.list()).some(e=>e.id===cut.id));
  await core.solid.extrude(profile,{length1:20},{editFeature:base.id});
  let status = await scene.timeline.status();
  assert.equal(status.branches.find(b=>b.id===alternative.id)!.state,"stale");
  assert.equal(status.branches.find(b=>b.id==="main")!.state,"upToDate");
  await scene.timeline.branches.activate(alternative.id);
  near((await(await scene.bodies.get(base.newSolids[0]!.id)).properties()).volume.value,1700);
  assert.equal((await scene.timeline.status()).branches.find(b=>b.id===alternative.id)!.state,"upToDate");
  await scene.timeline.branches.activate("main");
  const activeRevisions = await scene.bodies.revisions();
  const report = (await scene.timeline.recompute({scope:"selected",branches:[alternative.id]}))[0]!;
  assert.equal(report.success,true); assert.equal((await scene.timeline.status()).branch,"main");
  assert.deepEqual(await scene.bodies.revisions(),activeRevisions);
  status = await scene.timeline.status(); assert.ok(status.branches.every(b=>b.state==="upToDate"));
  await scene.cache.configure(0);
  await scene.timeline.branches.activate(alternative.id);
  near((await(await scene.bodies.get(base.newSolids[0]!.id)).properties()).volume.value,1700);
  await scene.timeline.seek(2);
  near((await(await scene.bodies.get(base.newSolids[0]!.id)).properties()).volume.value,2000);
  await scene.timeline.branches.activate("main"); await scene.timeline.branches.activate(alternative.id);
  assert.equal((await scene.timeline.status()).cursor,2);
  await scene.timeline.seek((await scene.timeline.list()).length);
  const all = await scene.timeline.recompute({scope:"all"}); assert.ok(all.every(r=>r.success&&r.evaluated.length===0));
  assert.ok((await scene.log.read()).entries.some(e=>e.branch===alternative.id));
});

test("full branch recalculation rebuilds past zero and intermediate cursors without moving them", async t => {
  const {core, scene} = await startCore(t, "Branch from start");
  const depth = await scene.parameters.add({name:"depth", unit:"mm", formula:10});
  const {profile} = await rectangle(scene);
  const base = await core.solid.extrude(profile, {length1:"depth"});
  const body = await scene.bodies.get(base.newSolids[0]!.id);
  await core.solid.extrude(profile, {mode:"cut", length1:2});
  await scene.timeline.seek(2);
  const child = await scene.timeline.branches.create({after:base.id, name:"With lip"});
  const last = await core.solid.extrude(profile, {mode:"cut", length1:3});
  await scene.timeline.seek(0);
  const independent = await scene.timeline.branches.create({after:null, name:"Baseplate"});
  const countBefore = (await scene.cache.breakdown()).modelingEvaluations;
  await scene.parameters.update(depth.id, {formula:12});
  assert.equal((await scene.cache.breakdown()).modelingEvaluations - countBefore, 3, "One shared base and two distinct cuts");
  assert.ok((await scene.timeline.status()).branches.every(b => b.state === "upToDate"));
  const [selected] = await scene.timeline.recompute({scope:"selected", branches:[child.id], throughHead:true});
  assert.ok(selected!.success && selected!.reused.includes(last.id));
  assert.equal((await scene.timeline.status()).branch, independent.id);
  const childState = await scene.timeline.branches.activate(child.id);
  assert.equal(childState.cursor, 0);
  assert.equal(childState.branches.find(b => b.id === child.id)!.state, "upToDate");
  assert.deepEqual(await scene.bodies.all(), []);

  await scene.parameters.update(depth.id, {formula:14});
  const updated = await scene.timeline.status();
  assert.equal(updated.cursor, 0);
  assert.ok(updated.branches.every(b => b.state === "upToDate"));
  assert.equal((await scene.cache.breakdown()).modelingEvaluations - countBefore, 6);
  const reports = await scene.timeline.recompute({scope:"all", throughHead:true});
  assert.ok(reports.every(r => r.success));
  assert.ok(reports.find(r => r.branch === child.id)!.reused.includes(last.id));
  const status = await scene.timeline.status();
  assert.ok(status.branches.every(b => b.state === "upToDate"));
  assert.equal(status.cursor, 0);
  assert.equal(status.branch, child.id);
  assert.deepEqual(await scene.bodies.all(), []);
  assert.equal((await scene.timeline.branches.activate("main")).cursor, 2);
  near((await body.properties()).volume.value, 1400);
  await scene.timeline.recompute({scope:"active", throughHead:true});
  assert.equal((await scene.timeline.status()).cursor, 2);
  near((await body.properties()).volume.value, 1400);
  const {scene: copy, rebuilt} = await core.scene.open((await scene.save()).file.base64);
  assert.equal(rebuilt, false);
  assert.equal((await copy.timeline.status()).cursor, 2);
  const restored = await copy.timeline.branches.activate(child.id);
  assert.equal(restored.cursor, 0);
  assert.ok(restored.branches.every(b => b.state === "upToDate"));
  assert.deepEqual(await copy.bodies.all(), []);
  const count = (await copy.cache.breakdown()).modelingEvaluations;
  await copy.timeline.seek(restored.head);
  near((await (await copy.bodies.get(body.id)).properties()).volume.value, 1100);
  assert.equal((await copy.cache.breakdown()).modelingEvaluations, count);
  await copy.close();

  // Direct feature edits still defer the other branch until explicitly requested.
  for (const scope of ["selected", "all"] as const) {
    await core.solid.extrude(profile, {length1:scope === "selected" ? 16 : 18}, {editFeature:base.id});
    const request = scope === "selected" ? {scope, branches:[child.id]} : {scope};
    const result = await scene.timeline.recompute({...request, throughHead:true});
    assert.ok(result.find(r => r.branch === child.id)!.evaluated.includes(last.id));
    assert.equal((await scene.timeline.branches.activate(child.id)).cursor, 0);
    assert.equal((await scene.timeline.branches.activate("main")).cursor, 2);
  }
});

test("branch renaming preserves identities, geometry and names across save/open", async t => {
  const {core,scene} = await startCore(t, "branch-renaming");
  await scene.features.metadata("main", {name:"  Original  ", color:null});
  const {profile} = await rectangle(scene);
  const solid = await core.solid.extrude(profile, {length1:10});
  const child = await scene.timeline.branches.create({after:solid.id, name:"Alternate"});
  const other = await scene.timeline.branches.create({after:child.id, name:"Temporary"});
  await scene.timeline.branches.activate("main");
  const before = await scene.timeline.status();
  const revisions = await scene.bodies.revisions();
  const evaluations = (await scene.cache.breakdown()).modelingEvaluations;
  await assert.rejects(scene.features.metadata(child.id, {name:" Original ", color:null}), /unique/);
  await assert.rejects(scene.features.metadata("main", {name:"   ", color:null}), /nonempty/);
  assert.deepEqual(await scene.timeline.status(), before);
  await scene.features.metadata(child.id, {name:"Variant", color:"#abc123"});
  const renamed = await scene.timeline.status();
  assert.equal(renamed.branch, "main");
  assert.equal(renamed.cursor, before.cursor);
  assert.deepEqual(renamed.branches, before.branches.map(b => b.id === child.id ? {...b, name:"Variant"} : b));
  assert.deepEqual(await scene.bodies.revisions(), revisions);
  assert.equal((await scene.cache.breakdown()).modelingEvaluations, evaluations);
  const deletion = await scene.timeline.inspectChange(other.id, {type:"delete"});
  await scene.timeline.applyChange(other.id, {type:"delete"}, deletion.revision);
  const {scene:copy} = await core.scene.open((await scene.save()).file.base64);
  try {
    const saved = await copy.timeline.status();
    assert.equal(saved.branches.find(b => b.id === "main")?.name, "Original");
    assert.equal(saved.branches.find(b => b.id === child.id)?.name, "Variant");
    assert.equal(saved.metadata.main?.name, "Original");
    assert.deepEqual(saved.metadata[child.id], {name:"Variant",color:"#abc123"});
    await copy.timeline.branches.activate(child.id);
    const [body] = await copy.bodies.all();
    near((await (await copy.bodies.get(body!.id)).properties()).volume.value, 1000);
  } finally { await copy.close(); }
});

test("timeline move/delete validates dependencies and stale impact tokens; metadata and related lookup are read-only geometry",async t=>{
  const {core,scene} = await startCore(t,"timeline-mutations");
  const a = await rectangle(scene); const first = await core.solid.extrude(a.profile,{length1:10});
  const b = await rectangle(scene,[30,0],[40,10]); const second = await core.solid.extrude(b.profile,{length1:4});
  const invalid = await scene.timeline.inspectChange(first.id,{type:"move",before:a.profile.sketchId});
  assert.equal(invalid.allowed,false); assert.ok(invalid.conflicts.some(c=>c.includes(a.profile.sketchId)));
  const profileMove = await scene.timeline.inspectChange(b.profile.sketchId,{type:"move",before:first.id});
  assert.equal(profileMove.allowed,true);
  await scene.timeline.applyChange(b.profile.sketchId,{type:"move",before:first.id},profileMove.revision);
  const move = await scene.timeline.inspectChange(second.id,{type:"move",before:first.id}); assert.equal(move.allowed,true);
  const before = await scene.bodies.revisions();
  await scene.timeline.applyChange(second.id,{type:"move",before:first.id},move.revision);
  assert.deepEqual(await scene.bodies.revisions(),before);
  const related = await scene.features.related(first.newSolids[0]!.id);
  assert.ok(related.features.includes(a.profile.sketchId)); assert.ok(!related.features.includes(second.id));
  const deletion = await scene.timeline.inspectChange(a.profile.sketchId,{type:"delete"});
  assert.ok(deletion.branches[0]!.features.includes(first.id)); assert.ok(!deletion.branches[0]!.features.includes(second.id));
  const evaluations = (await scene.cache.breakdown()).modelingEvaluations;
  await scene.features.metadata(first.id,{name:"Base block",color:"#aabbcc"});
  await scene.features.metadata(first.newSolids[0]!.id,{name:"Stock",color:null});
  await scene.features.metadata(second.newSolids[0]!.id,{name:"Bracket",color:null});
  assert.equal((await scene.cache.breakdown()).modelingEvaluations,evaluations);
  await assert.rejects(scene.timeline.applyChange(a.profile.sketchId,{type:"delete"},deletion.revision),/changed/);
  const current = await scene.timeline.inspectChange(a.profile.sketchId,{type:"delete"});
  await scene.timeline.applyChange(a.profile.sketchId,{type:"delete"},current.revision);
  assert.deepEqual(await scene.bodies.all(),second.newSolids);
  const names=(await scene.timeline.status()).metadata;
  assert.equal(names[first.newSolids[0]!.id],undefined);
  assert.equal(names[second.newSolids[0]!.id]?.name,"Bracket");
  assert.equal((await scene.getProxyFor(second.newSolids[0]!)).bodyNumber,2);
});

test("implicit membership changes after reordering and forces all newly affected bodies to update",async t=>{
  const {core,scene} = await startCore(t,"implicit-membership");
  const {profile} = await rectangle(scene);
  const base = await core.solid.extrude(profile,{length1:10});
  const cut = await core.solid.extrude(profile,{length1:2,mode:"cut"});
  const second = await core.solid.extrude(profile,{length1:4});
  assert.ok(!(await scene.dependencies()).edges.some(e=>e.source===second.id&&e.target===`${cut.id}:body-set`));
  const move = await scene.timeline.inspectChange(second.id,{type:"move",before:cut.id}); assert.equal(move.allowed,true);
  assert.ok(move.branches[0]!.features.includes(cut.id), "Warn about consumers of changed implicit query membership");
  await scene.timeline.applyChange(second.id,{type:"move",before:cut.id},move.revision);
  const graph = await scene.dependencies(); assert.ok(graph.edges.some(e=>e.source===second.id&&e.target===`${cut.id}:body-set`));
  near((await(await scene.bodies.get(base.newSolids[0]!.id)).properties()).volume.value,800);
  near((await(await scene.bodies.get(second.newSolids[0]!.id)).properties()).volume.value,200);
  assert.deepEqual((await scene.timeline.recompute({scope:"active"}))[0]!.evaluated,[]);
  await scene.timeline.replay({branch:"main",after:null});
  near((await(await scene.bodies.get(second.newSolids[0]!.id)).properties()).volume.value,200);
});

test("a failed stale branch publishes rebuilt geometry and can be repaired against current shared inputs",async t=>{
  const {core,scene} = await startCore(t,"branch-repair");
  const {profile} = await rectangle(scene);
  const base = await core.solid.extrude(profile,{length1:10});
  const shared = await core.solid.extrude(profile,{length1:2,mode:"cut"});
  await core.solid.extrude(profile,{length1:5,mode:"cut"});
  const alternative = await scene.timeline.branches.create({after:shared.id,name:"Small cut"});
  const last = await core.solid.extrude(profile,{length1:2.5,mode:"cut"});
  const before = await scene.bodies.revisions();
  await scene.timeline.branches.activate("main");
  await core.solid.extrude(profile,{length1:3,mode:"cut"},{editFeature:shared.id});
  const reports = await scene.timeline.recompute({scope:"all"});
  assert.equal(reports.find(r=>r.branch==="main")!.success,true);
  assert.equal(reports.find(r=>r.branch===alternative.id)!.success,false);
  assert.ok(reports.find(r=>r.branch===alternative.id)!.diagnostics.some(d=>d.feature===last.id&&d.kind==="failed"));
  await scene.timeline.branches.activate(alternative.id);
  assert.equal((await scene.timeline.status()).branches.find(b=>b.id===alternative.id)!.state,"needsRepair");
  assert.notDeepEqual(await scene.bodies.revisions(),before);
  await scene.timeline.seek((await scene.timeline.list()).findIndex(e=>e.id===last.id));
  near((await(await scene.bodies.get(base.newSolids[0]!.id)).properties()).volume.value,700);
  const preview = await core.solid.extrude(profile,{length1:4,mode:"cut"},{editFeature:last.id,preview:true});
  assert.ok(preview.affectedSolids.length);await scene.discardPreview();
  await core.solid.extrude(profile,{length1:4,mode:"cut"},{editFeature:last.id});
  near((await(await scene.bodies.get(base.newSolids[0]!.id)).properties()).volume.value,600);
  assert.equal((await scene.timeline.status()).branches.find(b=>b.id===alternative.id)!.state,"upToDate");
  assert.ok((await scene.log.read()).entries.some(e=>e.branch===alternative.id&&e.level==="error"));
});

test("projected sketches reuse their canonical definitions after upstream shape changes",async t=>{
  const {core,scene} = await startCore(t,"projection-reuse");
  const s = await scene.sketches.create(scene.construction.builtin.planes.xy);
  const circle = await s.primitives.add("circle",{center:[0,0],diameter:10});
  const diameter = await s.dimensions.add("diameter",{curve:circle.curves[0],value:10,mode:"driving"});await s.complete();
  const profile = await s.regions.only(); const base = await core.solid.extrude(profile,{length1:5});
  const projected = await scene.sketches.create(scene.construction.builtin.planes.xy);
  await projected.projections.add({type:"face",reference:await base.faces.endCap1({profile}).only()});await projected.complete();
  await core.solid.extrude(await projected.regions.only(),{length1:2});
  await s.edit(); await s.dimensions.update(diameter.id,{value:20}); await s.complete();
  const first = (await scene.timeline.recompute({scope:"active"}))[0]!;
  assert.deepEqual(first.evaluated,[]);
  const second = (await scene.timeline.recompute({scope:"active"}))[0]!;assert.deepEqual(second.evaluated,[]);
  assert.ok((await scene.features.related(`${s.id}:${diameter.id}`)).consumers.includes(projected.id));
});

test("unchanged edits keep other branches current and deleting a branch subtree preserves its parent",async t=>{
  const {core,scene} = await startCore(t,"branch-delete");
  await scene.timeline.recompute({scope:"active"});
  const {profile} = await rectangle(scene); const base = await core.solid.extrude(profile,{length1:10});
  const child = await scene.timeline.branches.create({after:base.id,name:"Child"});
  const {profile:other} = await rectangle(scene,[30,0],[40,10]); const childBody = await core.solid.extrude(other,{length1:4});
  const grandchild = await scene.timeline.branches.create({after:childBody.id,name:"Grandchild"});
  await core.solid.extrude(other,{length1:2});
  await scene.timeline.branches.activate("main");
  await core.solid.extrude(profile,{length1:10},{editFeature:base.id});
  assert.ok((await scene.timeline.status()).branches.every(b=>b.state==="upToDate"));
  await scene.timeline.branches.activate(grandchild.id);
  const deletion = await scene.timeline.inspectChange(child.id,{type:"delete"});
  assert.deepEqual(deletion.branches.map(b=>b.branch).sort(),[child.id,grandchild.id].sort());
  await scene.timeline.applyChange(child.id,{type:"delete"},deletion.revision);
  const state = await scene.timeline.status();assert.equal(state.branch,"main");assert.equal(state.branches.length,1);
  assert.deepEqual(await scene.bodies.all(),base.newSolids);
  near((await(await scene.bodies.get(base.newSolids[0]!.id)).properties()).volume.value,1000);
  await assert.rejects(scene.timeline.branches.activate(child.id),/does not exist/);
  assert.equal((await scene.cache.breakdown()).storedShapes,1);
  const empty = await scene.timeline.branches.create({after:null,name:"Empty"});
  assert.deepEqual(await scene.bodies.all(),[]);
  assert.equal((await scene.timeline.replay({branch:empty.id,after:null})).success,true);
});

test("forward parameter inputs cannot silently reuse an old value",async t=>{
  const {scene} = await startCore(t,"forward-parameter");
  const a=await scene.sketches.create(scene.construction.builtin.planes.xy);
  const line=await a.primitives.add("line",{from:[0,0],to:[10,0]});
  const width=await a.dimensions.add("length",{line:line.curves[0],mode:"driving",value:10});await a.complete();
  const b=await scene.sketches.create(scene.construction.builtin.planes.xy,{name:"later"});
  const other=await b.primitives.add("line",{from:[0,0],to:[20,0]});
  await b.dimensions.add("length",{line:other.curves[0],name:"size",mode:"driving",value:20});await b.complete();
  await a.edit();await a.dimensions.update(width.id,{value:"sketches[later]dimension[size]"});
  await assert.rejects(a.complete(),/needs.*before/);
  assert.equal((await a.state()).sketch.completed,false);
  await a.cancel();near((await a.dimensions.get(width.id)).computed.value,10);
});

test("timeline inserts solid operations at the displayed boundary and retains the unevaluated suffix",async t=>{
  const {core,scene}=await startCore(t,"Timeline insertion");
  const {profile}=await rectangle(scene),base=await core.solid.extrude(profile,{length1:10}),ref=base.newSolids[0]!;
  const body=await scene.bodies.get(ref.id),tail=await core.solid.extrude(profile,{mode:"cut",length1:4});
  const original=await scene.timeline.list();await scene.timeline.seek(2);
  near((await body.properties()).volume.value,1000);
  const proxy=await scene.getProxyFor(ref),edge=proxy.edges[0]!.edge;
  await core.solid.fillet([edge],{radius:1},{preview:true});
  near((await body.properties()).volume.value,1000);assert.deepEqual(await scene.timeline.list(),original);
  await scene.discardPreview();
  await assert.rejects(core.solid.fillet([edge],{radius:100}));assert.deepEqual(await scene.timeline.list(),original);
  const evaluations=(await scene.cache.breakdown()).modelingEvaluations;
  const fillet=await core.solid.fillet([edge],{radius:1});
  let status=await scene.timeline.status();assert.equal(status.cursor,3);assert.equal(status.head,4);assert.equal(status.canCreate,true);
  assert.deepEqual((await scene.timeline.list()).map(e=>e.id),[...original.slice(0,2).map(e=>e.id),fillet.id,tail.id]);
  near((await body.properties()).volume.value,1000-10*(1-Math.PI/4));
  assert.equal((await scene.cache.breakdown()).modelingEvaluations,evaluations+1);
  const cut=await core.solid.extrude(profile,{mode:"cut",length1:1});
  status=await scene.timeline.status();assert.equal(status.cursor,4);assert.equal(status.head,5);assert.equal(status.canCreate,true);
  assert.equal((await scene.cache.breakdown()).modelingEvaluations,evaluations+2);
  assert.deepEqual((await scene.timeline.list()).slice(-2).map(e=>e.id),[cut.id,tail.id]);
  const saved=await scene.save();
  for(const cached of [true,false]){
    const files=unzipSync(Buffer.from(saved.file.base64,"base64"));if(!cached)delete files["scene.json"];
    const opened=await core.scene.open(Buffer.from(zipSync(files)).toString("base64"));
    const restored=await opened.scene.timeline.status();assert.equal(restored.cursor,4);assert.equal(restored.head,5);assert.equal(restored.canCreate,true);
    await opened.scene.timeline.seek(5);
    near((await(await opened.scene.bodies.get(ref.id)).properties()).volume.value,600-6*(1-Math.PI/4),1e-5);
    assert.deepEqual((await opened.scene.timeline.list()).map(e=>e.id),(await scene.timeline.list()).map(e=>e.id));
  }
});

test("timeline inserts and cancels new sketches without exposing later geometry",async t=>{
  const {core,scene}=await startCore(t,"Sketch insertion");
  const {profile}=await rectangle(scene),base=await core.solid.extrude(profile,{length1:10});
  const original=await scene.timeline.list();await scene.timeline.seek(0);
  const cancelled=await scene.sketches.create(scene.construction.builtin.planes.xy);
  assert.equal((await scene.timeline.status()).canCreate,false);
  await cancelled.primitives.add("circle",{center:[30,30],diameter:2});
  await assert.rejects(core.solid.extrude(profile,{length1:1}),/active sketch/);
  await cancelled.cancel();assert.equal((await scene.timeline.status()).canCreate,true);
  assert.equal((await scene.timeline.status()).cursor,0);assert.deepEqual(await scene.timeline.list(),original);
  await assert.rejects(core.solid.extrude(profile,{length1:1}));
  const inserted=await rectangle(scene,[20,0],[30,10]);
  assert.equal((await scene.timeline.status()).cursor,1);assert.equal((await scene.timeline.status()).canCreate,true);
  assert.deepEqual(await scene.bodies.all(),[]);
  const newBody=await core.solid.extrude(inserted.profile,{length1:5});
  assert.equal((await scene.timeline.status()).cursor,2);assert.equal((await scene.timeline.status()).head,4);
  assert.deepEqual(await scene.bodies.all(),newBody.newSolids);
  await scene.timeline.seek(4);
  near((await(await scene.bodies.get(base.newSolids[0]!.id)).properties()).volume.value,1000);
  near((await(await scene.bodies.get(newBody.newSolids[0]!.id)).properties()).volume.value,500);
});

test("timeline insertion preserves valid work when a later feature fails",async t=>{
  const {core,scene}=await startCore(t,"Insertion before failure");
  const {profile}=await rectangle(scene),base=await core.solid.extrude(profile,{length1:10}),ref=base.newSolids[0]!;
  const proxy=await scene.getProxyFor(ref),fillet=await core.solid.fillet([proxy.edges[0]!.edge],{radius:1});
  await scene.timeline.seek(2);
  const cut=await core.solid.extrude(profile,{mode:"cut",length1:20});
  assert.deepEqual(await scene.bodies.all(),[]);
  const failed=await scene.timeline.seek(4);
  assert.equal(failed.cursor,4);assert.equal(failed.canCreate,true);
  assert.ok(failed.branches.find(b=>b.id==="main")!.diagnostics.some(d=>d.feature===fillet.id&&d.kind==="failed"));
  await scene.timeline.seek(3);
  assert.deepEqual((await scene.timeline.list()).slice(-2).map(e=>e.id),[cut.id,fillet.id]);
  const plane=await scene.construction.create({type:"offsetPlane",support:scene.construction.builtin.planes.xy,offset:2});assert.ok("id" in plane);
  assert.equal((await scene.timeline.status()).cursor,4);assert.equal((await scene.timeline.list()).at(-2)!.id,plane.id);
});

test("timeline insertion updates shared prefixes and leaves branch-local continuations separate",async t=>{
  const {core,scene}=await startCore(t,"Shared insertion");
  const {profile}=await rectangle(scene),base=await core.solid.extrude(profile,{length1:10});
  await core.solid.extrude(profile,{mode:"cut",length1:2});
  const early=await scene.timeline.branches.create({after:null,name:"Early fork"});
  const earlyPath=await scene.timeline.list();await scene.timeline.branches.activate("main");
  const child=await scene.timeline.branches.create({after:base.id,name:"Child"});
  const datum={type:"offsetPlane" as const,support:scene.construction.builtin.planes.xy,offset:1};
  await scene.construction.create(datum);
  await scene.timeline.seek(1);
  const shared=await scene.construction.create(datum);assert.ok("id" in shared);
  let status=await scene.timeline.status();assert.equal(status.cursor,2);assert.equal(status.canCreate,true);
  for(const id of ["main",child.id])assert.equal(status.branches.find(b=>b.id===id)!.entries[1]!.id,shared.id);
  assert.deepEqual(status.branches.find(b=>b.id===early.id)!.entries,earlyPath);
  const marker=(await scene.timeline.list()).findIndex(e=>e.id===child.id);
  await scene.timeline.seek(marker);
  const atFork=await scene.construction.create({...datum,offset:2});assert.ok("id" in atFork);
  status=await scene.timeline.status();assert.equal(status.branches.find(b=>b.id===child.id)!.fork,atFork.id);
  const nextMarker=(await scene.timeline.list()).findIndex(e=>e.id===child.id);
  await scene.timeline.seek(nextMarker+1);
  const local=await scene.construction.create({...datum,offset:3});assert.ok("id" in local);
  status=await scene.timeline.status();assert.ok(!status.branches.find(b=>b.id==="main")!.entries.some(e=>e.id===local.id));
  await scene.timeline.branches.activate("main");
  near((await(await scene.bodies.get(base.newSolids[0]!.id)).properties()).volume.value,800);
  const opened=await core.scene.open((await scene.save()).file.base64);
  await opened.scene.timeline.branches.activate(child.id);
  assert.ok((await opened.scene.timeline.list()).some(e=>e.id===local.id));
});

test("timeline inserts a revolve and rejects forward sketch formulas atomically",async t=>{
  const {core,scene}=await startCore(t,"Revolve insertion");
  const sketch=await scene.sketches.create(scene.construction.builtin.planes.xy,{name:"later"});
  const rectangle=await sketch.primitives.add("rectangle",{from:[2,0],to:[5,10]});
  await sketch.dimensions.add("length",{line:rectangle.lines[0]!,name:"width",value:3,mode:"driving"});
  await sketch.complete();
  const tail=await scene.construction.create({type:"offsetPlane",support:scene.construction.builtin.planes.xy,offset:2});assert.ok("id" in tail);
  await scene.timeline.seek(1);
  const revolve=await core.solid.revolve(await sketch.regions.only(),{type:"global",axis:"y"});
  assert.equal((await scene.timeline.status()).cursor,2);assert.equal((await scene.timeline.list()).at(-1)!.id,tail.id);
  near((await(await scene.bodies.get(revolve.newSolids[0]!.id)).properties()).volume.value,210*Math.PI);
  await scene.timeline.seek(0);
  const original=await scene.timeline.list(),working=await scene.sketches.create(scene.construction.builtin.planes.xy);
  const line=await working.primitives.add("line",{from:[0,0],to:[3,0]});
  await working.dimensions.add("length",{line:line.curves[0]!,value:"sketches[later]dimension[width]",mode:"driving"});
  await assert.rejects(working.complete(),/needs.*before/);
  assert.deepEqual(await scene.timeline.list(),original);assert.equal((await scene.timeline.status()).cursor,0);
  await working.cancel();assert.equal((await scene.timeline.status()).canCreate,true);
  await scene.timeline.seek(3);
  near((await(await scene.bodies.get(revolve.newSolids[0]!.id)).properties()).volume.value,210*Math.PI);
});

test("Cache cleanup leaves both documents' pinned shapes, undo and timelines intact", async t=>{
  const {core,scene}=await startCore(t,"Cache A");
  const other=await core.scene.create("Cache B");
  const before=await core.performance();
  const shared=await scene.cache.breakdown();
  try{
    // WASM tests share an engine. Earlier eviction tests can leave its global limit at zero.
    await scene.cache.configure(64*1024*1024);
    for(const doc of [scene,other]){
      const {profile}=await rectangle(doc);
      await core.solid.extrude(profile,{length1:10});
      await core.solid.extrude(profile,{mode:"cut",length1:2});
    }
    const warm=await scene.cache.breakdown();
    assert.ok(warm.evictableBytes>0);
    await core.performance(undefined,{cacheMiB:0});
    const result=await core.performance(undefined,{collectCache:true});
    assert.deepEqual(result.settings,before.settings);
    const trimmed=await scene.cache.breakdown();
    assert.equal(trimmed.evictableBytes,0);
    assert.equal(trimmed.pinnedShapes,shared.pinnedShapes+2);
    assert.equal(trimmed.checkpoints,warm.checkpoints);
    assert.ok(trimmed.evictions>=warm.evictions+2);
    for(const doc of [scene,other]){
      const body=await doc.bodies.get((await doc.bodies.all())[0]!.id);
      near((await body.properties()).volume.value,800);
      await doc.history.undo();
      near((await body.properties()).volume.value,1000);
      await doc.history.redo();
      near((await body.properties()).volume.value,800);
    }
    assert.equal((await other.cache.breakdown()).modelingEvaluations,warm.modelingEvaluations);
  }finally{
    await core.performance(undefined,{cacheMiB:before.cacheMiB});
    await scene.cache.configure(shared.budgetBytes);
    await other.close();
  }
});
