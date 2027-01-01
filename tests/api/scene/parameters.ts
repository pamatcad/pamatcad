import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Core, WebSocketTransport, type Method, type Parameters } from "@pamatcad/sdk";
import { startCore } from "../../support/core.js";
import { rectangle, near } from "../../support/extrude.js";

test("formula evaluation can specify the control unit without changing the scene", async t => {
  const {scene} = await startCore(t, "Formula control units");
  const unit = scene.units.length;
  const inch = await scene.evaluateFormula("1 / 4", {expectedDimension:"length", unit:"in"});
  assert.equal(inch.implicitUnit, "in");
  near((await scene.evaluateFormula(inch, {expectedDimension:"length", unit:"mm"})).computed.value, 6.35);
  await assert.rejects(scene.evaluateFormula("1", {expectedDimension:"length", unit:"deg"}), /dimension/);
  assert.equal(scene.units.length, unit);
});

test("parameter names use lowercase identifiers with all digits after the first character", async t => {
  const {scene} = await startCore(t,"parameter-identifiers");
  for (const name of ["_", "_wall0123456789", "a9", "wall_thickness"]) {
    const p = await scene.parameters.add({name,unit:"mm",formula:"2"});
    near((await scene.evaluateFormula(`${name} * 3`,{expectedDimension:"length"})).computed.value,6);
    assert.equal(p.name,name);
  }
  const before = await scene.parameters.list(), id = before.parameters[0]!.id;
  for (const name of ["", "0", "1wall", "9wall", "Wall", "wall thickness", " wall", "wall ", "wall-thickness", "wall.thickness", "wall[0]", "wäll", "wall\n"]) {
    await assert.rejects(scene.parameters.add({name,unit:"mm",formula:"2"}),/names must match/);
    await assert.rejects(scene.parameters.update(id,{name}),/names must match/);
    assert.deepEqual(await scene.parameters.list(),before);
  }
});

test("bare reference rename and removal preserve unit suffixes, exponents and longer names", async t => {
  const {scene} = await startCore(t,"parameter-tokens");
  const mm = await scene.parameters.add({name:"mm",unit:"scalar",formula:"2"});
  const e = await scene.parameters.add({name:"e",unit:"scalar",formula:"3"});
  await scene.parameters.add({name:"mm2",unit:"scalar",formula:"10"});
  const p = await scene.parameters.add({name:"length",unit:"mm",formula:"mm * 1e-3 mm + e * 1 mm + mm2 * 1 mm"});
  const bound = await scene.evaluateFormula("mm * 1 mm",{expectedDimension:"length"});
  near(p.computed.value,13.002);
  await scene.parameters.update(mm.id,{name:"factor2"});
  await scene.parameters.update(e.id,{name:"coefficient"});
  await scene.parameters.add({name:"mm",unit:"scalar",formula:"100"});
  near((await scene.evaluateFormula(bound,{expectedDimension:"length"})).computed.value,2);
  await scene.parameters.remove(e.id,{replaceUsed:true});
  await scene.parameters.remove(mm.id,{replaceUsed:true});
  const frozen = (await scene.parameters.list()).parameters.find(value=>value.id===p.id)!;
  assert.equal(typeof frozen.formula,"object");
  if (typeof frozen.formula === "object") assert.equal(frozen.formula.expression,"(2) * 1e-3 mm + (3) * 1 mm + mm2 * 1 mm");
  near(frozen.computed.value,13.002);
  const angle = await scene.parameters.add({name:"rad",unit:"rad",formula:"1"});
  const sum = await scene.parameters.add({name:"angle",unit:"rad",formula:"rad + 1 rad"});
  await scene.parameters.update(angle.id,{name:"rotation"});
  near((await scene.parameters.list()).parameters.find(value=>value.id===sum.id)!.computed.value,2);
});

test("ambiguous new sketch references fail while previously bound parameters and dimensions retain identity", async t => {
  const {scene} = await startCore(t,"parameter-ambiguity");
  const height = await scene.parameters.add({name:"height",unit:"mm",formula:"3"});
  const s = await scene.sketches.create(scene.construction.builtin.planes.xy);
  const a = await s.primitives.add("line",{from:[0,0],to:[8,0]});
  const source = await s.dimensions.add("length",{line:a.curves[0],mode:"driven",name:"width"});
  const b = await s.primitives.add("line",{from:[0,10],to:[16,10]});
  const boundDimension = await s.dimensions.add("length",{line:b.curves[0],mode:"driving",value:"width * 2"});
  const c = await s.primitives.add("line",{from:[0,20],to:[6,20]});
  const boundParameter = await s.dimensions.add("length",{line:c.curves[0],mode:"driving",value:"height * 2"});
  const width = await scene.parameters.add({name:"width",unit:"mm",formula:"5"});
  await scene.parameters.update(width.id,{formula:"7"});
  near((await s.dimensions.get(boundDimension.id)).computed.value,16);
  await s.dimensions.update(source.id,{name:"height"});
  await scene.parameters.update(height.id,{formula:"4"});
  near((await s.dimensions.get(boundParameter.id)).computed.value,8);
  const d = await s.primitives.add("line",{from:[0,30],to:[24,30]});
  const before = await s.state();
  await assert.rejects(s.dimensions.add("length",{line:d.curves[0],mode:"driving",value:"height * 3"}),/Ambiguous/);
  await assert.rejects(s.modifyCurves(d.curves,{type:"offset",distance1:"height"}),/Ambiguous/);
  await assert.rejects(scene.evaluateFormula("height",{expectedDimension:"length"}),/Ambiguous/);
  assert.deepEqual(await s.state(),before);
  const explicit = await s.dimensions.add("length",{line:d.curves[0],mode:"driving",value:`sketches[${s.id}]dimension[${source.id}] * 3`});
  near(explicit.computed.value,24);
  await s.complete();
  near((await scene.evaluateFormula("height",{expectedDimension:"length"})).computed.value,4);
});

test("document parameters evaluate units, chains and stable rename bindings; invalid changes are atomic", async t => {
  const {scene,core} = await startCore(t,"parameter-values");
  const wall = await scene.parameters.add({name:"wall",unit:"cm",formula:"2.5"});
  near(wall.computed.value,2.5);
  const height = await scene.parameters.add({name:"height",unit:"mm",formula:"parameters[wall] * 8"});
  near(height.computed.value,200);
  const angle = await scene.parameters.add({name:"angle",unit:"rad",formula:"90 deg"});near(angle.computed.value,Math.PI/2);
  const ratio = await scene.parameters.add({name:"ratio",unit:"scalar",formula:"parameters[height] / parameters[wall]"});near(ratio.computed.value,8);
  const formula = await scene.evaluateFormula("parameters[wall] * 2",{expectedDimension:"length"});near(formula.computed.value,50);
  await scene.parameters.update(wall.id,{name:"thickness"});
  near((await scene.evaluateFormula(formula,{expectedDimension:"length"})).computed.value,50);
  assert.match(JSON.stringify((await scene.parameters.list()).parameters.find(p=>p.id===height.id)!.formula),/parameters\[thickness\]/);
  await scene.parameters.add({name:"wall",unit:"mm",formula:"1"});
  near((await scene.evaluateFormula(formula,{expectedDimension:"length"})).computed.value,50);
  const before = await scene.parameters.list();
  for (const changes of [{name:"height"},{name:"bad[name]"},{formula:"1 / 0"},{formula:"2 deg"},{formula:"parameters[height]"},{formula:"sketches[foo]dimension[bar]"}]) {
    await assert.rejects(scene.parameters.update(wall.id,changes));assert.deepEqual(await scene.parameters.list(),before);
  }
  await scene.parameters.update(wall.id,{unit:"mm"});near((await scene.parameters.list()).parameters.find(p=>p.id===height.id)!.computed.value,20);
  const other = await core.scene.create("Other document");assert.deepEqual((await other.parameters.list()).parameters,[]);
  await assert.rejects(other.evaluateFormula(formula,{expectedDimension:"length"}));
  assert.deepEqual(await scene.timeline.list(),[]);
});

test("parameters drive sketch and extrusion geometry selectively and connect graph consumers", async t => {
  const {scene,core} = await startCore(t,"parameter-features");
  const p = await scene.parameters.add({name:"width",unit:"mm",formula:"10"});
  const q = await scene.parameters.add({name:"depth",unit:"mm",formula:"width / 2"});
  const s = await scene.sketches.create(scene.construction.builtin.planes.xy);
  const r = await s.primitives.add("rectangle",{from:[0,0],to:[10,10]});
  await s.dimensions.add("length",{line:r.lines[0]!,mode:"driving",value:"width"});
  await s.dimensions.add("length",{line:r.lines[1]!,mode:"driving",value:10});await s.complete();
  const profile = await s.regions.only();const a = await core.solid.extrude(profile,{length1:"depth"});
  const unrelated = await rectangle(scene,[30,0],[40,10]);const b=await core.solid.extrude(unrelated.profile,{length1:2});
  const before=await scene.bodies.revisions(), counter=(await scene.cache.breakdown()).modelingEvaluations;
  await scene.parameters.update(p.id,{formula:"20"});
  near((await(await scene.bodies.get(a.newSolids[0]!.id)).properties()).volume.value,2000);
  assert.equal((await scene.cache.breakdown()).modelingEvaluations-counter,1);
  assert.deepEqual((await scene.bodies.revisions()).find(r=>r.body.id===b.newSolids[0]!.id),before.find(r=>r.body.id===b.newSolids[0]!.id));
  const graph=await scene.dependencies();assert.ok(graph.edges.some(e=>e.source===p.id&&e.target===q.id));
  assert.ok(graph.edges.some(e=>e.source===p.id&&e.target===s.id));
  const related=await scene.features.related(p.id);assert.ok(related.features.includes(a.id));assert.ok(!related.features.includes(b.id));
  assert.deepEqual((await scene.timeline.recompute({scope:"active"}))[0]!.evaluated,[]);
  await scene.timeline.replay({branch:"main",after:null});near((await(await scene.bodies.get(a.newSolids[0]!.id)).properties()).volume.value,2000);
  const committed = await scene.parameters.list(), revisions=await scene.bodies.revisions();
  await assert.rejects(scene.parameters.update(q.id,{formula:"0"}));assert.deepEqual(await scene.parameters.list(),committed);assert.deepEqual(await scene.bodies.revisions(),revisions);
  await core.solid.extrude(profile,{length1:3},{preview:true});await assert.rejects(scene.parameters.update(p.id,{formula:"30"}),/solid tool/);await scene.discardPreview();
});

test("parameter updates preserve new and existing sketch drafts including Cancel return geometry", async t => {
  const {scene,core} = await startCore(t,"parameter-sketch-edit");
  const p=await scene.parameters.add({name:"width",unit:"mm",formula:"10"});
  const s=await scene.sketches.create(scene.construction.builtin.planes.xy);
  const r=await s.primitives.add("rectangle",{from:[0,0],to:[10,10]});
  const d=await s.dimensions.add("length",{line:r.lines[0]!,mode:"driving",value:"width"});
  await s.dimensions.add("length",{line:r.lines[1]!,mode:"driving",value:10});
  await scene.parameters.update(p.id,{formula:"20"});near((await s.dimensions.get(d.id)).computed.value,20);assert.equal((await s.state()).sketch.completed,false);
  await s.complete();const a=await core.solid.extrude(await s.regions.only(),{length1:5});
  await s.edit();const point=await s.primitives.add("point",{position:[50,50]});
  await scene.parameters.update(p.id,{formula:"30"});
  assert.ok((await s.state()).entities.some(e=>e.reference.id===point.points[0]!.id));near((await s.dimensions.get(d.id)).computed.value,30);
  assert.deepEqual(await scene.bodies.all(),[]);assert.equal((await scene.timeline.status()).cursor,1);
  const before=await s.state(),parameters=await scene.parameters.list();await assert.rejects(scene.parameters.update(p.id,{formula:"0"}));
  assert.deepEqual(await s.state(),before);assert.deepEqual(await scene.parameters.list(),parameters);
  await s.cancel();assert.ok(!(await s.state()).entities.some(e=>e.reference.id===point.points[0]!.id));
  assert.equal((await scene.timeline.status()).cursor,1);await scene.timeline.seek(2);
  near((await(await scene.bodies.get(a.newSolids[0]!.id)).properties()).volume.value,1500);
  await scene.timeline.seek(1);await s.edit();await scene.parameters.update(p.id,{formula:"40"});await s.cancel();
  assert.equal((await scene.timeline.status()).cursor,1);await scene.timeline.seek(2);
  near((await(await scene.bodies.get(a.newSolids[0]!.id)).properties()).volume.value,2000);
});

test("parameter removal freezes only its references and warns across branches and other parameters", async t => {
  const {scene,core} = await startCore(t,"parameter-remove");
  const p=await scene.parameters.add({name:"wall",unit:"cm",formula:"0.25"});
  const width=await scene.parameters.add({name:"wall_width",unit:"mm",formula:"2"});
  const q=await scene.parameters.add({name:"depth",unit:"mm",formula:"parameters[wall] * 2 + parameters[wall_width]"});
  const {profile}=await rectangle(scene);const a=await core.solid.extrude(profile,{length1:"parameters[wall] * 2 + parameters[wall_width]"});
  const branch=await scene.timeline.branches.create({after:a.id,name:"Alternative"});await scene.timeline.branches.activate("main");
  const table=await scene.parameters.list();
  const inspect=await scene.parameters.preview({expectedRevision:table.revision,parameters:[],remove:[p.id]});
  assert.ok(inspect.removals[0]!.parameters.includes("depth"));assert.equal(inspect.removals[0]!.branches.length,2);
  assert.deepEqual(await scene.parameters.list(),table);await assert.rejects(scene.parameters.remove(p.id),/confirm/);
  await scene.parameters.update(width.id,{formula:"3"});
  await assert.rejects(scene.parameters.remove(p.id,{replaceUsed:true,expectedRevision:table.revision}),/changed/);
  await scene.parameters.remove(p.id,{replaceUsed:true});
  const params=await scene.parameters.list();assert.ok(!params.parameters.some(x=>x.id===p.id));
  assert.match(JSON.stringify(params.parameters.find(x=>x.id===q.id)!.formula),/\(0.25 cm\) \* 2 \+ parameters\[wall_width\]/);
  near((await(await scene.bodies.get(a.newSolids[0]!.id)).properties()).volume.value,800);
  await scene.timeline.recompute({scope:"all"});await scene.timeline.branches.activate(branch.id);
  near((await(await scene.bodies.get(a.newSolids[0]!.id)).properties()).volume.value,800);
  await scene.parameters.add({name:"wall",unit:"mm",formula:"100"});near((await(await scene.bodies.get(a.newSolids[0]!.id)).properties()).volume.value,800);
});

test("parameter bindings in working dimensions, offsets and text survive rename and removal", async t => {
  const {scene}=await startCore(t,"parameter-sketch-users");
  const p=await scene.parameters.add({name:"size",unit:"mm",formula:"2"});
  const s=await scene.sketches.create(scene.construction.builtin.planes.xy);
  const line=await s.primitives.add("line",{from:[0,0],to:[20,0]});
  await s.constraints.add("fix",{points:[line.points[0]!]});await s.constraints.add("horizontal",{curves:line.curves});
  const d=await s.dimensions.add("length",{line:line.curves[0],mode:"driving",value:"size * 10"});
  await s.modifyCurves(line.curves,{type:"offset",distance1:"size"});
  const text=await s.primitives.add("text",{text:"B",origin:[40,0],size:"size"});
  await scene.parameters.update(p.id,{name:"thickness",formula:"3"});
  let state=await s.state();near(state.dimensions.find(x=>x.id===d.id)!.computed.value,30);
  assert.match(JSON.stringify(state.dimensions.find(x=>x.id===d.id)!.parameters.value),/\bthickness\b/);
  const offset=state.offsets[0]!.distance1;assert.equal(typeof offset,"object");if(typeof offset==="object")near(offset.computed.value,3);
  const size=state.texts.find(x=>x.id===text.id)!.parameters.size;assert.equal(typeof size,"object");if(typeof size==="object")near(size.computed.value,3);
  const table=await scene.parameters.list();const inspection=await scene.parameters.preview({expectedRevision:table.revision,parameters:[],remove:[p.id]});
  assert.equal(inspection.removals[0]!.workingSketch,s.id);
  await assert.rejects(scene.parameters.remove(p.id),/confirm/);
  const geometry=state.entities.map(e=>[e.reference.id,e.geometry]);
  await scene.parameters.remove(p.id,{replaceUsed:true});state=await s.state();
  assert.deepEqual(state.entities.map(e=>[e.reference.id,e.geometry]),geometry);
  assert.ok(!JSON.stringify([state.dimensions,state.offsets,state.texts]).includes("thickness"));
  await s.complete();assert.deepEqual((await scene.timeline.recompute({scope:"active"}))[0]!.evaluated,[]);
});

test("shared parameter changes update dependent branches once and rollback restores evaluated values", async t=>{
  const {scene,core}=await startCore(t,"parameter-branches");
  const p=await scene.parameters.add({name:"height",unit:"mm",formula:10});
  const {profile}=await rectangle(scene);const a=await core.solid.extrude(profile,{length1:"parameters[height]"});
  const consumer=await scene.timeline.branches.create({after:a.id,name:"Consumer"});await scene.timeline.branches.activate("main");
  const independent=await scene.timeline.branches.create({after:profile.sketchId,name:"Independent"});await core.solid.extrude(profile,{length1:3});
  const independentBefore = await scene.bodies.revisions();
  await scene.timeline.branches.activate("main");
  const count = (await scene.cache.breakdown()).modelingEvaluations;
  await scene.parameters.update(p.id,{formula:"20"});
  assert.equal((await scene.cache.breakdown()).modelingEvaluations - count, 1);
  const updated = await scene.bodies.revisions();
  const status=await scene.timeline.status();assert.equal(status.branches.find(b=>b.id===consumer.id)!.state,"upToDate");assert.equal(status.branches.find(b=>b.id===independent.id)!.state,"upToDate");
  assert.ok(status.branches.every(b => !b.changed.length));
  await scene.timeline.branches.activate(consumer.id);
  assert.deepEqual(await scene.bodies.revisions(), updated);
  await scene.timeline.branches.activate("main");
  const unused=await scene.parameters.add({name:"clearance",unit:"mm",formula:"2"});
  await scene.timeline.branches.activate(independent.id);
  assert.deepEqual(await scene.bodies.revisions(), independentBefore);
  near((await scene.evaluateFormula("parameters[height] + parameters[clearance]",{expectedDimension:"length"})).computed.value,22);
  await scene.timeline.seek(0);near((await scene.evaluateFormula("parameters[height]",{expectedDimension:"length"})).computed.value,20);
  await scene.timeline.seek((await scene.timeline.list()).length);await scene.timeline.branches.activate("main");
  await scene.parameters.remove(unused.id);await scene.timeline.branches.activate(independent.id);
  await assert.rejects(scene.evaluateFormula("parameters[clearance]",{expectedDimension:"length"}),/Unknown/);
  await scene.timeline.branches.activate(consumer.id);near((await(await scene.bodies.get(a.newSolids[0]!.id)).properties()).volume.value,2000);
  await scene.timeline.branches.activate("main");const before=await scene.bodies.revisions();
  await scene.timeline.recompute({scope:"selected",branches:[consumer.id]});assert.deepEqual(await scene.bodies.revisions(),before);assert.equal((await scene.timeline.status()).branch,"main");
  await scene.cache.configure(0);await scene.timeline.branches.activate(consumer.id);await scene.timeline.seek(2);
  near((await(await scene.bodies.get(a.newSolids[0]!.id)).properties()).volume.value,2000);
  near((await scene.evaluateFormula("parameters[height]",{expectedDimension:"length"})).computed.value,20);
  await scene.timeline.replay({branch:consumer.id,after:null});near((await(await scene.bodies.get(a.newSolids[0]!.id)).properties()).volume.value,2000);
});

test("parameter updates isolate inactive failures and recover shared descendants", async t => {
  const {scene, core} = await startCore(t, "Branch parameter failures");
  const depth = await scene.parameters.add({name:"depth", unit:"mm", formula:2});
  const {profile} = await rectangle(scene);
  const base = await core.solid.extrude(profile, {length1:10});
  const shared = await core.solid.extrude(profile, {mode:"cut", length1:"depth"});
  const small = await scene.timeline.branches.create({after:shared.id, name:"Small cut"});
  const cut = await core.solid.extrude(profile, {mode:"cut", length1:2.5});
  const nested = await scene.timeline.branches.create({after:cut.id, name:"Nested"});
  await scene.timeline.branches.activate("main");
  await core.solid.extrude(profile, {mode:"cut", length1:5});
  const body = await scene.bodies.get(base.newSolids[0]!.id);
  await scene.parameters.update(depth.id, {formula:3});
  const status = await scene.timeline.status();
  assert.equal(status.branch, "main");
  near((await body.properties()).volume.value, 500);
  for (const id of [small.id, nested.id]) {
    const branch = status.branches.find(b => b.id === id)!;
    assert.equal(branch.state, "needsRepair");
    assert.ok(branch.diagnostics.some(d => d.feature === cut.id && d.kind === "failed"));
  }
  await scene.parameters.update(depth.id, {formula:1});
  assert.ok((await scene.timeline.status()).branches.every(b => b.state === "upToDate" && !b.diagnostics.length));
  await scene.timeline.branches.activate(nested.id);
  near((await body.properties()).volume.value, 750);
  const table = await scene.parameters.list(), revisions = await scene.bodies.revisions();
  await assert.rejects(scene.parameters.update(depth.id, {formula:3}));
  assert.deepEqual(await scene.parameters.list(), table);
  assert.deepEqual(await scene.bodies.revisions(), revisions);
  assert.ok((await scene.timeline.status()).branches.every(b => b.state === "upToDate"));
});

test("parameter batches preview without publication and reject invalid dependency cycles",async t=>{
  const {scene}=await startCore(t,"parameter-batch");const before=await scene.parameters.list();
  const parameters=[{id:null,name:"pitch",unit:"mm" as const,formula:"2"},{id:null,name:"count",unit:"scalar" as const,formula:"5"},{id:null,name:"length",unit:"cm" as const,formula:"parameters[pitch] * parameters[count]"}];
  const preview=await scene.parameters.preview({expectedRevision:before.revision,parameters,remove:[]});near(preview.parameters.find(p=>p.name==="length")!.computed.value,1);assert.deepEqual(await scene.parameters.list(),before);
  const applied=await scene.parameters.apply({expectedRevision:before.revision,parameters,remove:[],replaceUsed:false});assert.deepEqual(applied.parameters,preview.parameters);
  await assert.rejects(scene.parameters.apply({expectedRevision:applied.revision,parameters:[{id:null,name:"cyclea",unit:"mm",formula:"parameters[cycleb]"},{id:null,name:"cycleb",unit:"mm",formula:"parameters[cyclea]"}],remove:[],replaceUsed:false}),/cycle/);
  assert.deepEqual(await scene.parameters.list(),applied);
});


test("inferred parameter units propagate through chains, sketch dimensions, offsets and text", async t => {
  const { scene } = await startCore(t, "parameter-additive-units");
  const source = await scene.parameters.add({ name: "size", unit: "cm", formula: "1" });
  await scene.parameters.add({ name: "extra", unit: "scalar", formula: "2" });
  const target = await scene.parameters.add({ name: "length", unit: "mm", formula: "size + extra" });
  near(target.computed.value, 30);
  const s = await scene.sketches.create(scene.construction.builtin.planes.xy);
  const line = await s.primitives.add("line", { from: [0, 0], to: [30, 0] });
  await s.constraints.add("fix", { points: [line.points[0]!] });
  await s.constraints.add("horizontal", { curves: line.curves });
  const dimension = await s.dimensions.add("length", { line: line.curves[0], mode: "driving", value: "size + extra" });
  await s.modifyCurves(line.curves, { type: "offset", distance1: "size + 0.5" });
  const text = await s.primitives.add("text", { text: "B", origin: [50, 0], size: "size + 0.5" });
  for (const [value, expected] of [["1", 30], ["2", 40]] as const) {
    await scene.parameters.update(source.id, { formula: value });
    near((await scene.parameters.list()).parameters.find(p => p.id === target.id)!.computed.value, expected);
    const state = await s.state();
    near(state.dimensions.find(d => d.id === dimension.id)!.computed.value, expected);
    const offset = state.offsets[0]!.distance1;
    assert.equal(typeof offset, "object");
    if (typeof offset === "object") near(offset.computed.value, expected - 15);
    const size = state.texts.find(entry => entry.id === text.id)!.parameters.size;
    assert.equal(typeof size, "object");
    if (typeof size === "object") near(size.computed.value, expected - 15);
  }
  await scene.parameters.update(source.id, { name: "thickness" });
  near((await s.dimensions.get(dimension.id)).computed.value, 40);
  const before = await s.state(), parameters = await scene.parameters.list();
  await assert.rejects(scene.parameters.update(source.id, { formula: "1 cm + 2 + 1 mm" }), /ambiguous units/);
  assert.deepEqual(await s.state(), before);
  assert.deepEqual(await scene.parameters.list(), parameters);
});

test("same-sketch symbolic dimensions infer the referenced measurement's display unit", async t => {
  const { core } = await startCore(t, "symbolic-additive-units");
  const scene = await core.scene.create("centimetres", { length: "cm", angle: "deg" });
  const s = await scene.sketches.create(scene.construction.builtin.planes.xy);
  const source = await s.primitives.add("line", { from: [0, 0], to: [10, 0] });
  const target = await s.primitives.add("line", { from: [0, 10], to: [30, 10] });
  for (const line of [source, target]) {
    await s.constraints.add("fix", { points: [line.points[0]!] });
    await s.constraints.add("horizontal", { curves: line.curves });
  }
  const span = await s.dimensions.add("length", { line: source.curves[0], name: "span", mode: "driving", value: "1 cm" });
  const dimension = await s.dimensions.add("length", { line: target.curves[0], mode: "driving", value: "span + 2" });
  near(dimension.computed.value, 3);
  assert.equal(dimension.computed.unit, "cm");
  await s.dimensions.update(span.id, { value: "2 cm" });
  near((await s.dimensions.get(dimension.id)).computed.value, 4);
  const end = (await s.state()).entities.find(e => e.reference.id === target.points[1]!.id)!.geometry;
  assert.equal(end.type, "point");
  if (end.type === "point") { near(end.position[0], 40); near(end.position[1], 10); }
});

test("parameter magnitude failures preserve dependent geometry while finite scalar ratios remain usable", async t => {
  const { core, scene } = await startCore(t, "parameter-magnitude-limits");
  await scene.parameters.add({ name: "huge", unit: "scalar", formula: "5e23" });
  const factor = await scene.parameters.add({ name: "factor", unit: "scalar", formula: "1" });
  const depth = await scene.parameters.add({ name: "depth", unit: "mm", formula: "factor * 10 mm" });
  near((await scene.evaluateFormula("huge / huge * depth", { expectedDimension: "length" })).computed.value, 10);
  const { profile } = await rectangle(scene);
  const feature = await core.solid.extrude(profile, { length1: "depth" });
  const body = await scene.bodies.get(feature.newSolids[0]!.id);
  const parameters = await scene.parameters.list(), properties = await body.properties(), timeline = await scene.timeline.list();
  for (const [id, formula] of [[factor.id, "5e23"], [depth.id, "-5e23 mm"]]) {
    await assert.rejects(scene.parameters.update(id!, { formula: formula! }), /too large.*Maximum magnitude: 100000000 mm/);
    assert.deepEqual(await scene.parameters.list(), parameters);
    assert.deepEqual(await body.properties(), properties);
    assert.deepEqual(await scene.timeline.list(), timeline);
  }
  await scene.parameters.update(factor.id, { formula: "2" });
  near((await body.properties()).volume.value, 2000);
  await scene.timeline.replay({ branch: "main", after: null });
  near((await body.properties()).volume.value, 2000);
});

test("saved public parameter commands replay with stable values, references and geometry", {skip:process.env.PAMATCAD_TEST_RUNTIME==="wasm"}, async t=>{
  const commands: {jsonrpc:"2.0";id:number;method:Method;params:Parameters<Method>}[]=[];
  const responses: unknown[]=[];
  const {url}=await startCore(t,"parameter-replay"), transport=await WebSocketTransport.connect(url);t.after(()=>transport.close());
  const core=new Core({async request(method,params){commands.push(JSON.parse(JSON.stringify({jsonrpc:"2.0",id:commands.length+1,method,params})));const result=await transport.request(method,params);responses.push(result);return result;},close(){transport.close();}});
  const scene=await core.scene.create("Recorded parameters");
  const p=await scene.parameters.add({name:"height",unit:"mm",formula:"10"});
  const {profile}=await rectangle(scene);const solid=await core.solid.extrude(profile,{length1:"height + 2"});
  const branch=await scene.timeline.branches.create({after:solid.id,name:"Alternate"});await scene.timeline.branches.activate("main");
  await scene.parameters.update(p.id,{name:"depth",formula:"20"});await scene.timeline.recompute({scope:"selected",branches:[branch.id]});
  await scene.parameters.remove(p.id,{replaceUsed:true});await scene.timeline.recompute({scope:"all"});
  await scene.features.get(solid.id);await scene.dependencies();await(await scene.bodies.get(solid.newSolids[0]!.id)).properties();
  const directory=await mkdtemp(join(tmpdir(),"pamatcad-parameter-replay-"));t.after(()=>rm(directory,{recursive:true,force:true}));
  const file=join(directory,"parameters.jsonl");await writeFile(file,commands.map(c=>JSON.stringify(c)).join("\n"));
  const replay=await startCore(t,"parameter-replay"), target=await WebSocketTransport.connect(replay.url);t.after(()=>target.close());
  const actual=[];for(const line of (await readFile(file,"utf8")).split("\n")){const c=JSON.parse(line) as typeof commands[number];actual.push(await target.request(c.method,c.params));}
  assert.deepEqual(actual,responses);
});
