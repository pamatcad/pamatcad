import assert from "node:assert/strict";
import { test } from "node:test";
import { startCore } from "../../support/core.js";
import { near } from "../../support/extrude.js";
import type { SketchState, SketchPattern, SketchEntityRef, SketchPatternParameters } from "@pamatcad/sdk";
const point=(s:SketchState,r:SketchEntityRef)=>{const e=s.entities.find(e=>e.reference.id===r.id)!;assert.equal(e.geometry.type,"point");return e.geometry.type==="point"?e.geometry.position:[NaN,NaN];};
const copy=(p:SketchPattern,key:string,source:SketchEntityRef)=>p.instances.find(i=>i.key===key)!.entities[source.id]!;
const xy=(actual:number[],expected:number[])=>actual.forEach((n,i)=>near(n,expected[i]!,1e-6));

test("grid patterns preserve oblique two-sided copies, formulas, identity and transactional ownership",async t=>{
  const {scene}=await startCore(t,"pattern-grid"),s=await scene.sketches.create(scene.construction.builtin.planes.xy);
  const seed=await s.primitives.add("line",{from:[1,2],to:[3,2]});
  const x=await s.primitives.add("line",{from:[0,0],to:[10,0],construction:true});
  const y=await s.primitives.add("line",{from:[0,0],to:[3,4],construction:true});
  const params:SketchPatternParameters={type:"grid",sources:[seed.curves[0]!],mode:"spacing",directions:[
    {line:x.curves[0]!,mode:"twoSided",positive:{count:2,length:10},negative:{count:1,length:4}},
    {line:y.curves[0]!,mode:"oneSided",positive:{count:1,length:5}}]};
  const p=await s.patterns.add(params);assert.equal(p.generatedCount,7);
  let state=await s.state();xy(point(state,copy(p,"2,1",seed.points[0]!)),[24,6]);xy(point(state,copy(p,"-1,0",seed.points[1]!)),[-1,2]);
  const generated=copy(p,"1,0",seed.curves[0]!),generatedPoint=copy(p,"1,0",seed.points[0]!);
  const before=await s.state();
  for(const action of [()=>s.drag(generatedPoint,[8,8]),()=>s.transform({entities:[generated],translation:[1,1],copy:true}),()=>s.remove([generated.id]),()=>s.constraints.add("fix",{curves:[generated]}),()=>s.dimensions.add("length",{line:generated,value:4,mode:"driving"}),()=>s.modifyCurves([generated],{type:"split"}),()=>s.remove([x.id])]){
    await assert.rejects(action);assert.deepEqual(await s.state(),before);
  }
  await s.patterns.update(p.id,{...params,mode:"total"},{preview:true});assert.deepEqual(await s.state(),before);await scene.discardPreview();
  const updated=await s.patterns.update(p.id,{...params,mode:"total"});assert.deepEqual(updated.instances,p.instances);
  xy(point(await s.state(),copy(updated,"1,0",seed.points[0]!)),[6,2]);
  await s.transform({entities:[seed.curves[0]!],translation:[2,3]});state=await s.state();xy(point(state,generatedPoint),[8,5]);
  for(let i=0;i<3;i++){await s.recompute();assert.deepEqual((await s.state()).entities,state.entities);}
  const measured=await s.dimensions.add("length",{line:generated,mode:"driven"});near(measured.computed.value,2);
  await assert.rejects(s.dimensions.update(measured.id,{mode:"driving",value:2}),/read-only/);
  await assert.rejects(s.remove([p.id]),/referenced/);await s.remove([measured.id]);await s.remove([p.id]);assert.equal((await s.state()).patterns.length,0);assert.ok((await s.state()).entities.some(e=>e.reference.id===seed.id));
});

test("grid slots support construction per curve and per copy, undo, save and count changes",async t=>{
  const {core,scene}=await startCore(t,"pattern-slot"),s=await scene.sketches.create(scene.construction.builtin.planes.xy);
  const slot=await s.primitives.add("slot",{from:[0,0],to:[0,18],radius:5});
  const sources=slot.curves.slice(0,4);
  const grid=(count:number,length=19.5):SketchPatternParameters=>({type:"grid",sources,mode:"spacing",directions:[
    {axis:scene.construction.builtin.axes.x,mode:"twoSided",positive:{count,length},negative:{count:1,length}}]});
  const p=await s.patterns.add(grid(2)), curves=sources.map(r=>copy(p,"2,0",r));
  const flags=async(refs:SketchEntityRef[])=>{
    const state=await s.state();
    return refs.map(r=>state.entities.find(e=>e.reference.id===r.id)!.construction);
  };
  assert.equal((await s.getProxy()).regions.length,4);
  await s.construction([curves[0]!],true);
  assert.deepEqual(await flags(curves),[true,false,false,false]);
  assert.equal((await s.getProxy()).regions.length,3);
  await scene.history.undo();assert.equal((await s.getProxy()).regions.length,4);
  await scene.history.redo();assert.equal((await s.getProxy()).regions.length,3);
  await s.construction(curves,true);
  await s.patterns.update(p.id,grid(2,22));
  await s.recompute();await s.recompute();
  assert.ok((await flags(curves)).every(Boolean));
  assert.ok(!(await flags([...sources,...sources.map(r=>copy(p,"-1,0",r))])).some(Boolean));
  await s.complete();
  const {scene:opened}=await core.scene.open((await scene.save()).file.base64);
  const restored=await opened.sketches.get(s.id);
  await restored.edit();await restored.recompute();
  const saved=(await s.patterns.get(p.id)).instances;
  for(const instance of saved) for(const ref of Object.values(instance.entities)) ref!.sceneId=opened.id;
  assert.deepEqual((await restored.patterns.get(p.id)).instances,saved);
  await restored.complete();
  const solid=await core.solid.extrude(await restored.regions.all(),{length1:2});
  const volumes=await Promise.all(solid.newSolids.map(async b=>(await (await opened.bodies.get(b.id)).properties()).volume.value));
  near(volumes.reduce((a,b)=>a+b,0),6*(180+25*Math.PI),1e-5);
  await opened.close();
  await s.edit();
  await s.construction([curves[0]!],false);
  await s.construction([sources[0]!],true);
  assert.deepEqual(await flags([curves[0]!,copy(p,"1,0",sources[0]!)]),[false,true]);
  await s.construction([sources[0]!],false);
  await s.patterns.update(p.id,grid(1));
  const regrown=await s.patterns.update(p.id,grid(2));
  assert.ok(!(await flags(sources.map(r=>copy(regrown,"2,0",r)))).some(Boolean));
  assert.equal((await s.getProxy()).regions.length,4);
});

test("constraints follow generated endpoints across edits and reject feedback and output removal",async t=>{
  const {scene}=await startCore(t,"pattern-references"),s=await scene.sketches.create(scene.construction.builtin.planes.xy);
  const seed=await s.primitives.add("line",{from:[1,2],to:[5,2]});
  const grid=(count:number,length:number):SketchPatternParameters=>({type:"grid",sources:seed.curves,mode:"spacing",directions:[
    {axis:scene.construction.builtin.axes.x,mode:"oneSided",positive:{count,length}}]});
  // Create the dependent pattern first so creation order cannot mask a stale copy.
  const follower=(await s.primitives.add("point",{position:[20,3]})).points[0]!;
  const child=await s.patterns.add({type:"circular",sources:[follower],center:s.origin,mode:"full",count:1});
  const p=await s.patterns.add(grid(2,10)),end=copy(p,"2,0",seed.points[0]!),line=copy(p,"2,0",seed.curves[0]!);
  const c=await s.constraints.add("coincident",{points:[end,follower]});
  xy(point(await s.state(),follower),[21,2]);
  await s.construction([line],true);
  await s.patterns.update(p.id,grid(2,15));
  await s.transform({entities:seed.curves,translation:[1,3]});
  const state=await s.state();
  xy(point(state,follower),[32,5]);xy(point(state,copy(child,"1",follower)),[-32,-5]);
  await assert.rejects(s.constraints.add("coincident",{points:[end,copy(p,"1,0",seed.points[0]!)]}),/read-only/);
  await assert.rejects(s.constraints.add("horizontal",{curves:[line,seed.curves[0]!]}),/read-only/);
  await assert.rejects(s.constraints.add("parallel",{curves:[line,seed.curves[0]!]}),/cycle/);
  await assert.rejects(s.patterns.update(p.id,grid(1,10)),/referenced/);
  await assert.rejects(s.remove([p.id]),/referenced/);
  assert.deepEqual(await s.state(),state);
  await s.remove([c.id]);await s.patterns.update(p.id,grid(1,10));
});

test("along-line and circular copies act as fixed references for geometric relations",async t=>{
  const {scene}=await startCore(t,"pattern-relations"),s=await scene.sketches.create(scene.construction.builtin.planes.xy);
  const seed=await s.primitives.add("line",{from:[1,2],to:[5,2]});
  const path=await s.primitives.add("line",{from:[0,0],to:[30,0],construction:true});
  const along=await s.patterns.add({type:"alongLine",sources:seed.curves,path:path.curves,mode:"spacing",count:1,distance:10,orientation:"keep"});
  const axis=copy(along,"1",seed.curves[0]!),end=copy(along,"1",seed.points[0]!);
  const arc=await s.primitives.add("arc",{center:[-12,-6],radius:2,start:0,end:180});
  const circular=await s.patterns.add({type:"circular",sources:arc.curves,center:s.origin,mode:"full",count:1});
  const rim=copy(circular,"1",arc.curves[0]!);
  await s.construction([axis,rim],true);
  for(const kind of ["parallel","perpendicular","collinear","equal","tangent"] as const){
    const line=await s.primitives.add("line",{from:[10,4.2],to:kind==="perpendicular"?[10.1,8]:[15,4.3]});
    await s.constraints.add(kind,{curves:[line.curves[0]!,kind==="tangent"?rim:axis]});
    const state=await s.state(),[x,y]=point(state,line.points[0]!),[u,v]=point(state,line.points[1]!);
    if(kind==="parallel") near(v!,y!);
    if(kind==="perpendicular") near(u!,x!);
    if(kind==="collinear") {near(y!,2);near(v!,2);}
    if(kind==="equal") near(Math.hypot(u!-x!,v!-y!),4);
    if(kind==="tangent") near(Math.abs((12-x!)*(v!-y!)-(6-y!)*(u!-x!))/Math.hypot(u!-x!,v!-y!),2);
  }
  const circle=await s.primitives.add("circle",{center:[12.3,6.1],diameter:2});
  await s.constraints.add("concentric",{curves:[rim,circle.curves[0]!]});
  xy(point(await s.state(),circle.points[0]!),[12,6]);
  for(const kind of ["horizontal","vertical","midpoint","pointOnCurve","symmetric"] as const){
    const target=(await s.primitives.add("point",{position:[12,3]})).points[0]!;
    if(kind==="symmetric") await s.constraints.add(kind,{points:[target,copy(circular,"1",arc.points[0]!)],curves:[axis]});
    else if(kind==="horizontal"||kind==="vertical") await s.constraints.add(kind,{points:[target,end]});
    else await s.constraints.add(kind,{points:[target],curves:[axis]});
    const expected={horizontal:[12,2],vertical:[11,3],midpoint:[13,2],pointOnCurve:[12,2],symmetric:[12,-2]};
    xy(point(await s.state(),target),expected[kind]!);
  }
  await s.recompute();
  const state=await s.state();
  xy(point(state,end),[11,2]);
  for(const r of [axis,rim]) assert.ok(state.entities.find(e=>e.reference.id===r.id)!.construction);
});

test("circular patterns rotate exact geometry and reuse original/closing placements",async t=>{
  const {scene}=await startCore(t,"pattern-circular"),s=await scene.sketches.create(scene.construction.builtin.planes.yz);
  const seed=await s.primitives.add("line",{from:[10,0],to:[12,0]});
  const p=await s.patterns.add({type:"circular",sources:[seed.curves[0]!],center:s.origin,mode:"full",count:3});
  assert.equal(p.generatedCount,3);xy(point(await s.state(),copy(p,"1",seed.points[1]!)),[0,12]);
  const partial=await s.patterns.update(p.id,{type:"circular",sources:[seed.curves[0]!],center:s.origin,mode:"partial",count:3,startAngle:0,endAngle:90});
  assert.equal(partial.generatedCount,2);xy(point(await s.state(),copy(partial,"3",seed.points[0]!)),[0,10]);
  const closed=await s.patterns.update(p.id,{type:"circular",sources:[seed.curves[0]!],center:s.origin,mode:"partial",count:3,startAngle:90,endAngle:450});assert.equal(closed.generatedCount,2);
  const one=await s.patterns.update(p.id,{type:"circular",sources:[seed.curves[0]!],center:s.origin,mode:"partial",count:1,startAngle:-90});xy(point(await s.state(),copy(one,"1",seed.points[1]!)),[0,-12]);
  await s.complete();await s.edit();assert.deepEqual(await s.patterns.get(p.id),one);await s.cancel();
});

test("path patterns use arc length, preserve offset, reverse chains and distinguish tangent orientation",async t=>{
  const {scene}=await startCore(t,"pattern-path"),s=await scene.sketches.create(scene.construction.builtin.planes.xy);
  const seed=await s.primitives.add("point",{position:[0,2]});
  const line=await s.primitives.add("line",{from:[0,0],to:[10,0],construction:true});
  const arc=await s.primitives.add("arc",{center:[10,10],radius:10,start:-90,end:0,construction:true});
  const params:SketchPatternParameters={type:"alongLine",sources:seed.points,path:[line.curves[0]!,arc.curves[0]!],mode:"total",count:1,distance:10+Math.PI*5,orientation:"keep"};
  const p=await s.patterns.add(params);xy(point(await s.state(),copy(p,"1",seed.points[0]!)),[20,12]);
  const tangent=await s.patterns.update(p.id,{...params,orientation:"tangent"});xy(point(await s.state(),copy(tangent,"1",seed.points[0]!)),[18,10]);
  const interior=await s.patterns.update(p.id,{...params,distance:10+Math.PI*2.5});xy(point(await s.state(),copy(interior,"1",seed.points[0]!)),[10+Math.sqrt(50),12-Math.sqrt(50)]);
  const interiorTangent=await s.patterns.update(p.id,{...params,distance:10+Math.PI*2.5,orientation:"tangent"});xy(point(await s.state(),copy(interiorTangent,"1",seed.points[0]!)),[10+Math.sqrt(50)-Math.SQRT2,10-Math.sqrt(50)+Math.SQRT2]);
  const corner=await s.patterns.update(p.id,{...params,distance:10,orientation:"tangent"});xy(point(await s.state(),copy(corner,"1",seed.points[0]!)),[10,2]);
  const reversed=await s.patterns.update(p.id,{...params,reverse:true});xy(point(await s.state(),copy(reversed,"1",seed.points[0]!)),[-20,-8]);
  const before=await s.state();await assert.rejects(s.patterns.update(p.id,{...params,distance:30}),/exceeds/);assert.deepEqual(await s.state(),before);
  await assert.rejects(s.patterns.update(p.id,{...params,path:[line.curves[0]!,line.curves[0]!]}),/distinct/);
});

test("mixed spline line arc paths and closed seams are independent of display sampling",async t=>{
  const {scene}=await startCore(t,"pattern-mixed"),s=await scene.sketches.create(scene.construction.builtin.planes.xy);
  const seed=await s.primitives.add("point",{position:[0,1]});
  const spline=await s.primitives.add("spline",{points:[[0,0],[5,0],[10,0]],fit:true,construction:true});
  const line=await s.primitives.add("line",{from:[10,0],to:[20,0],construction:true});
  const arc=await s.primitives.add("arc",{center:[20,10],radius:10,start:-90,end:0,construction:true});
  const p=await s.patterns.add({type:"alongLine",sources:seed.points,path:[line.curves[0]!,arc.curves[0]!,spline.curves[0]!],mode:"total",count:1,distance:20+Math.PI*5,orientation:"tangent"});
  xy(point(await s.state(),copy(p,"1",seed.points[0]!)),[29,10]);
  const circle=await s.primitives.add("circle",{center:[50,0],diameter:20,construction:true});
  const closed=await s.patterns.add({type:"alongLine",sources:seed.points,path:[circle.curves[0]!],mode:"total",count:4,distance:20*Math.PI,orientation:"keep"});assert.equal(closed.generatedCount,3);
  const branch=await s.primitives.add("line",{from:[10,0],to:[10,10],construction:true});
  await assert.rejects(s.patterns.add({type:"alongLine",sources:seed.points,path:[spline.curves[0]!,line.curves[0]!,branch.curves[0]!],mode:"spacing",count:2,distance:2,orientation:"keep"}),/branches/);
});

test("pattern dependency chains, renamed formulas, count reduction and cycles are atomic",async t=>{
  const {scene}=await startCore(t,"pattern-dependencies"),s=await scene.sketches.create(scene.construction.builtin.planes.xy);
  const line=await s.primitives.add("line",{from:[0,0],to:[10,0]});
  const dim=await s.dimensions.add("length",{line:line.curves[0]!,value:10,mode:"driving",name:"span"});
  const params:SketchPatternParameters={type:"grid",sources:[line.curves[0]!],mode:"spacing",directions:[{line:line.curves[0]!,mode:"oneSided",positive:{count:2,length:"span * 2"}}]};
  const p=await s.patterns.add(params);const out=copy(p,"2,0",line.curves[0]!);
  const offset=await s.modifyCurves([out],{type:"offset",distance1:2});
  await s.dimensions.update(dim.id,{name:"width",value:20});await s.patterns.update(p.id,params);
  const state=await s.state();const measured=await s.dimensions.add("length",{line:out,mode:"driven",name:"output"});near(measured.computed.value,20);
  await assert.rejects(s.patterns.update(p.id,{...params,directions:[{...params.directions[0]!,positive:{count:1,length:5}}]}),/referenced/);
  await assert.rejects(s.patterns.update(p.id,{...params,directions:[{...params.directions[0]!,positive:{count:2,length:"output"}}]}),/cycle/);
  await assert.rejects(s.dimensions.update(dim.id,{value:"output * 2"}),/cycle|inputs/);
  await s.remove([measured.id]);await s.remove([offset.created[0]!.id]);await s.remove([p.id]);assert.ok(state.patterns.length);
});

test("patterned closed profiles extrude repeatably and source edits recompute downstream solids",async t=>{
  const {core,scene}=await startCore(t,"pattern-shape"),s=await scene.sketches.create(scene.construction.builtin.planes.xy);
  const rectangle=await s.primitives.add("rectangle",{from:[0,0],to:[2,3]});
  const width=await s.dimensions.add("length",{line:rectangle.lines[0]!,mode:"driving",value:2});
  await s.dimensions.add("length",{line:rectangle.lines[1]!,mode:"driving",value:3});
  const line=await s.primitives.add("line",{from:[0,-2],to:[10,-2],construction:true});
  const p=await s.patterns.add({type:"grid",sources:rectangle.lines,mode:"spacing",directions:[{line:line.curves[0]!,mode:"oneSided",positive:{count:2,length:5}}]});
  assert.equal((await s.getProxy()).regions.length,3);await s.complete();
  const solid=await core.solid.extrude(await s.regions.all(),{length1:4});
  const volumes=await Promise.all(solid.newSolids.map(async b=>(await (await scene.bodies.get(b.id)).properties()).volume.value));near(volumes.reduce((a,b)=>a+b,0),72);
  await s.edit();await s.settings({autoRecompute:false});await s.transform({entities:rectangle.lines,translation:[0,1]});assert.equal((await s.state()).status.state,"stale");await s.recompute();
  const before=await s.state();for(let i=0;i<3;i++){await s.recompute();assert.deepEqual((await s.state()).entities,before.entities);}assert.deepEqual((await s.patterns.get(p.id)).instances,p.instances);await s.complete(); await scene.timeline.seek((await scene.timeline.status()).head);
  await s.edit();await s.dimensions.update(width.id,{value:3});await s.complete(); await scene.timeline.seek((await scene.timeline.status()).head);
  const changedVolumes=await Promise.all(solid.newSolids.map(async b=>(await (await scene.bodies.get(b.id)).properties()).volume.value));near(changedVolumes.reduce((a,b)=>a+b,0),108);
});

for (const fit of [true,false]) test(`pattern copies retain exact ${fit?"fit":"control"} spline helpers and reject helper edits`,async t=>{
  const {scene}=await startCore(t,"pattern-spline"),s=await scene.sketches.create(scene.construction.builtin.planes.xy);
  const seed=await s.primitives.add("spline",{points:[[5,0],[8,4],[12,0]],fit});
  const p=await s.patterns.add({type:"circular",sources:[seed.curves[0]!],center:s.origin,mode:"full",count:3});
  const generated=copy(p,"1",seed.curves[0]!);let state=await s.state();
  const original=state.entities.find(e=>e.reference.id===seed.id)!.geometry,rotated=state.entities.find(e=>e.reference.id===generated.id)!.geometry;
  assert.equal(rotated.type,"spline");assert.equal(original.type,"spline");if(rotated.type!=="spline"||original.type!=="spline")return;
  assert.equal(rotated.degree,original.degree);assert.deepEqual(rotated.knots,original.knots);assert.deepEqual(rotated.weights,original.weights);
  const helper=state.splines.find(c=>c.curve.id===generated.id)!;assert.ok(helper.envelope.length);
  const source=state.splines.find(c=>c.curve.id===seed.id)!;
  for(const id of [...original.points,...source.fitPoints.flatMap(p=>[p.incoming?.id,p.outgoing?.id].filter((id):id is string=>!!id))]){
    const r={...seed.curves[0]!,id};const xy0=point(state,r);xy(point(state,copy(p,"1",r)),[-xy0[1]!,xy0[0]!]);
  }
  await assert.rejects(s.construction(helper.envelope,false),/read-only/);
  if(fit){await assert.rejects(s.splines.setHandleMode(helper.fitPoints[0]!.point,"independent"),/read-only/);await assert.rejects(s.splines.join({from:helper.fitPoints[0]!.point,to:source.fitPoints.at(-1)!.point}),/read-only/);}
  const before=state.entities;await s.recompute();assert.deepEqual((await s.state()).entities,before);
  await s.remove([p.id]);assert.ok((await s.state()).splines.every(c=>c.curve.id===seed.id));
});

test("sketch patterns retain formulas and sources at zero copies", async t => {
  const {core,scene} = await startCore(t,"pattern-zero");
  const total = await scene.parameters.add({name:"total",unit:"scalar",formula:"1"});
  const s = await scene.sketches.create(scene.construction.builtin.planes.xy);
  const seed = await s.primitives.add("point",{position:[10,0]});
  const line = await s.primitives.add("line",{from:[0,0],to:[0,20],construction:true});
  const sources = seed.points, count = "total - 1";
  const inputs: SketchPatternParameters[] = [
    {type:"grid",sources,mode:"total",directions:[{axis:scene.construction.builtin.axes.x,mode:"oneSided",positive:{count,length:8}}]},
    {type:"circular",sources,center:s.origin,mode:"partial",count,startAngle:45,endAngle:90},
    {type:"alongLine",sources,path:line.curves,mode:"total",count,distance:12,orientation:"keep"},
  ];
  const original = (await s.state()).entities;
  for (const input of inputs) {
    assert.equal((await s.patterns.add(input,{preview:true})).generatedCount,0);
    assert.equal((await s.patterns.add(input)).generatedCount,0);
  }
  await s.complete();
  for (const n of [3,2,1]) {
    await scene.parameters.update(total.id,{formula:String(n)});
    assert.deepEqual((await s.state()).patterns.map(p=>p.generatedCount),Array(3).fill(n-1));
  }
  assert.deepEqual((await s.state()).entities,original);
  const {scene:opened} = await core.scene.open((await scene.save()).file.base64);
  const restored = await opened.sketches.get(s.id);
  await opened.parameters.update(total.id,{formula:"3"});
  const state = await restored.state();
  for (const p of state.patterns) {
    assert.equal(p.generatedCount,2);
    const grid = p.parameters.type === "grid";
    xy(point(state,copy(p,grid ? "2,0" : "2",sources[0]!)),grid ? [18,0] : p.parameters.type === "circular" ? [0,10] : [10,12]);
  }
  assert.equal(state.patterns.length,3);
  await opened.close();
});

test("pattern validation and dependency chains protect geometry and formula bindings",async t=>{
  const {scene}=await startCore(t,"pattern-validation"),s=await scene.sketches.create(scene.construction.builtin.planes.xy);
  const line=await s.primitives.add("line",{from:[0,0],to:[10,0]});const seed=await s.primitives.add("point",{position:[0,2]});
  const base:SketchPatternParameters={type:"grid",sources:seed.points,mode:"spacing",directions:[{line:line.curves[0]!,mode:"oneSided",positive:{count:2,length:5}}]};
  const before=await s.state();
  for(const n of [-1,1.5,10001]){await assert.rejects(s.patterns.add({...base,directions:[{...base.directions[0]!,positive:{count:n,length:5}}]}));assert.deepEqual(await s.state(),before);}
  await assert.rejects(s.patterns.add({...base,directions:[base.directions[0]!,base.directions[0]!]}),/parallel/);
  await assert.rejects(s.patterns.add({...base,directions:[{...base.directions[0]!,positive:{count:"2 mm",length:5}}]}),/dimension/);
  await assert.rejects(s.patterns.add({...base,directions:[{...base.directions[0]!,positive:{count:2,length:0}}]}),/positive/);
  const copies=await scene.parameters.add({name:"copies",unit:"scalar",formula:"2"}),space=await scene.parameters.add({name:"spacing",unit:"mm",formula:"5"});
  const p=await s.patterns.add({...base,directions:[{...base.directions[0]!,positive:{count:"copies",length:"spacing"}}]});
  const next=await s.patterns.add({...base,sources:[copy(p,"1,0",seed.points[0]!)],directions:[{...base.directions[0]!,positive:{count:1,length:3}}]});
  await scene.parameters.update(space.id,{name:"pitch",formula:"7"});await scene.parameters.update(copies.id,{formula:"3"});
  const current=await s.patterns.get(p.id);assert.equal(current.generatedCount,3);xy(point(await s.state(),copy(next,"1,0",copy(p,"1,0",seed.points[0]!))),[10,2]);
  await assert.rejects(s.patterns.update(p.id,{...base,sources:[copy(next,"1,0",copy(p,"1,0",seed.points[0]!))]}),/cycle/);
  await assert.rejects(s.remove([p.id]),/referenced/);
  const stable=await s.state();await s.complete();await s.edit();await s.transform({entities:seed.points,translation:[1,1]});await s.cancel();assert.deepEqual((await s.state()).entities,stable.entities);
});

test("cross-sketch pattern formulas bind renamed dimensions and protect their dependencies",async t=>{
  const {scene}=await startCore(t,"pattern-cross-sketch"),a=await scene.sketches.create(scene.construction.builtin.planes.xy,{name:"source"});
  const line=await a.primitives.add("line",{from:[0,0],to:[10,0]});const d=await a.dimensions.add("length",{line:line.curves[0]!,mode:"driving",value:10,name:"span"});await a.complete();
  const b=await scene.sketches.create(scene.construction.builtin.planes.xy),seed=await b.primitives.add("point",{position:[0,0]}),axis=await b.primitives.add("line",{from:[0,-5],to:[5,-5],construction:true});
  const p=await b.patterns.add({type:"grid",sources:seed.points,mode:"spacing",directions:[{line:axis.curves[0]!,mode:"oneSided",positive:{count:1,length:"sketches[source]dimension[span]"}}]});await b.complete();
  await a.edit();await a.dimensions.update(d.id,{value:15,name:"width"});await a.complete(); await scene.timeline.seek((await scene.timeline.status()).head);xy(point(await b.state(),copy(p,"1,0",seed.points[0]!)),[15,0]);
  await a.edit();await assert.rejects(a.remove([d.id]),/referenced|unknown/);await a.cancel();
});

test("native CLI host replays saved pattern commands with identical references and solids",{skip:process.env.PAMATCAD_TEST_RUNTIME==="wasm"},async t=>{
  const {Core,WebSocketTransport}=await import("@pamatcad/sdk");
  const {mkdtemp,writeFile,readFile,rm}=await import("node:fs/promises"),{tmpdir}=await import("node:os"),{join}=await import("node:path");
  const {url}=await startCore(t,"pattern-replay"),transport=await WebSocketTransport.connect(url);t.after(()=>transport.close());
  const commands:{jsonrpc:"2.0";id:number;method:import("@pamatcad/sdk").Method;params:unknown}[]=[],responses:unknown[]=[];
  const recording:import("@pamatcad/sdk").Transport={async request(method,params){commands.push(JSON.parse(JSON.stringify({jsonrpc:"2.0",id:commands.length+1,method,params})));const result=await transport.request(method,params);responses.push(result);return result;},close(){transport.close();}};
  const core=new Core(recording),scene=await core.scene.create("Patterns replay"),s=await scene.sketches.create(scene.construction.builtin.planes.xy);
  const circle=await s.primitives.add("circle",{center:[10,0],diameter:2});
  const pattern=await s.patterns.add({type:"circular",sources:circle.curves,center:s.origin,mode:"full",count:0});
  await s.patterns.update(pattern.id,{type:"circular",sources:circle.curves,center:s.origin,mode:"full",count:3});
  const line=await s.primitives.add("line",{from:[0,20],to:[30,20],construction:true});
  const rectangle=await s.primitives.add("rectangle",{from:[0,20],to:[2,22]});
  const grid=await s.patterns.add({type:"grid",sources:rectangle.lines,mode:"total",directions:[{axis:scene.construction.builtin.axes.x,mode:"oneSided",positive:{count:2,length:10}}]});
  const reference=copy(grid,"1,0",rectangle.lines[0]!);
  await s.construction([reference],true);
  const follower=await s.primitives.add("point",{position:[6,19]});
  await s.constraints.add("midpoint",{points:follower.points,curves:[reference]});
  await s.patterns.add({type:"alongLine",sources:[copy(grid,"2,0",rectangle.lines[0]!)],path:line.curves,mode:"spacing",count:2,distance:5,orientation:"keep"});
  await s.recompute();await s.state();await s.complete();
  const solids=await core.solid.extrude(await s.regions.all(),{length1:3});for(const b of solids.newSolids)await (await scene.bodies.get(b.id)).properties();
  const overlap=await scene.sketches.create(scene.construction.builtin.planes.xz);
  const seed=await overlap.primitives.add("circle",{center:[0,0],diameter:20}),directions=[];
  for(const [x,y] of [[10,-10],[11,-9]]){const line=await overlap.primitives.add("line",{from:[50,50],to:[50+x!,50+y!],construction:true});directions.push({line:line.curves[0]!,mode:"oneSided" as const,positive:{count:1,length:9}});}
  await overlap.patterns.add({type:"grid",sources:seed.curves,mode:"spacing",directions});await overlap.getProxy();await overlap.complete();
  const directory=await mkdtemp(join(tmpdir(),"pamatcad-patterns-"));t.after(()=>rm(directory,{recursive:true,force:true}));
  const file=join(directory,"patterns.jsonl");await writeFile(file,commands.map(c=>JSON.stringify(c)).join("\n"));
  const replay=await startCore(t,"pattern-replay"),replayTransport=await WebSocketTransport.connect(replay.url);t.after(()=>replayTransport.close());const actual=[];
  for(const line of (await readFile(file,"utf8")).split("\n")){const c=JSON.parse(line);actual.push(await replayTransport.request(c.method,c.params));}assert.deepEqual(actual,responses);
});

test("grid construction axes project onto sketch supports and retain references", async t => {
  const {core,scene}=await startCore(t,"pattern-axes"),axes=scene.construction.builtin.axes;
  for(const plane of ["xy","xz","yz"] as const){
    const s=await scene.sketches.create(scene.construction.builtin.planes[plane]),seed=await s.primitives.add("point",{position:[2,3]});
    const first=axes[plane[0] as "x"|"y"|"z"],second=axes[plane[1] as "x"|"y"|"z"];
    const parameters:SketchPatternParameters={type:"grid",sources:seed.points,mode:"spacing",directions:[first,second].map(axis=>({axis,mode:"twoSided",positive:{count:1,length:5},negative:{count:1,length:2}}))};
    const p=await s.patterns.add(parameters),state=await s.state();assert.equal(p.generatedCount,8);
    const direction=scene.construction.axes.find(a=>a.reference.id===first.id)!.geometry.direction;
    const dot=(v:number[])=>v.reduce((sum,n,i)=>sum+n*direction[i]!,0);
    xy(point(state,copy(p,"1,0",seed.points[0]!)),[2+5*dot(state.frame.u),3+5*dot(state.frame.v)]);
    const normal=Object.values(axes).find(a=>a.id!==first.id&&a.id!==second.id)!;
    for(const ref of [normal,{...first,sceneId:"wrong"},{...first,id:"missing"}]){
      await assert.rejects(s.patterns.add({...parameters,directions:[{axis:ref,mode:"oneSided",positive:{count:1,length:2}}]}));assert.deepEqual(await s.state(),state);
    }
    const line=await s.primitives.add("line",{from:[0,0],to:[0,10],construction:true});
    await assert.rejects(s.patterns.add({...parameters,directions:[{line:line.curves[0],axis:first,mode:"oneSided",positive:{count:1,length:2}}]}),/exactly one/);
    await assert.rejects(s.patterns.add({...parameters,directions:[{mode:"oneSided",positive:{count:1,length:2}}]}),/exactly one/);
    const mixed=await s.patterns.update(p.id,{...parameters,directions:[{axis:first,reverse:true,mode:"oneSided",positive:{count:1,length:5}},{line:line.curves[0],mode:"oneSided",positive:{count:1,length:4}}]});assert.equal(mixed.generatedCount,3);
    await s.complete();assert.ok((await scene.dependencies()).edges.some(e=>e.source===first.id&&e.target===s.id));
    await s.edit();assert.deepEqual((await s.patterns.get(p.id)).parameters,mixed.parameters);await s.cancel();
  }
  const support=await scene.sketches.create(scene.construction.builtin.planes.yz);
  const corners:[number,number][]=[[-20,-20],[20,0],[20,20],[-20,0]];
  for(let i=0;i<4;i++)await support.primitives.add("line",{from:corners[i]!,to:corners[(i+1)%4]!});await support.complete();
  const block=await core.solid.extrude(await support.regions.only(),{length1:5,mode:"newBody"});
  const body=await scene.bodies.get(block.newSolids[0]!.id),face=await body.faces.query({normal:[0,-1/Math.sqrt(5),2/Math.sqrt(5)]}).only();
  const s=await scene.sketches.create(face),seed=await s.primitives.add("point",{position:[0,0]});
  const p=await s.patterns.add({type:"grid",sources:seed.points,mode:"spacing",directions:[{axis:axes.z,mode:"oneSided",positive:{count:1,length:7}}]});
  const state=await s.state(),u=state.frame.u[2],v=state.frame.v[2],length=Math.hypot(u,v);xy(point(state,copy(p,"1,0",seed.points[0]!)),[7*u/length,7*v/length]);
});

test("overlapping oblique circle grids retain distinct bounded regions and exact downstream solids", async t => {
  const {core,scene}=await startCore(t,"pattern-overlap"),s=await scene.sketches.create(scene.construction.builtin.planes.xy);
  const seed=await s.primitives.add("circle",{center:[0,0],diameter:20});
  const vectors:[[number,number],[number,number]]=[[10,-10],[11,-9]],directions=[];
  for(const [x,y] of vectors){const d=await s.primitives.add("line",{from:[50,50],to:[50+x,50+y],construction:true});directions.push({line:d.curves[0]!,mode:"oneSided" as const,positive:{count:3,length:9}});}
  await s.patterns.add({type:"grid",sources:seed.curves,mode:"spacing",directions});
  const centers: [number,number][]=[];
  for(let i=0;i<=3;i++)for(let j=0;j<=3;j++)centers.push([0,1].map(k=>9*i*vectors[0][k]!/Math.hypot(...vectors[0])+9*j*vectors[1][k]!/Math.hypot(...vectors[1])) as [number,number]);
  // All circles belong to one connected arrangement; each proper crossing adds a cell.
  let crossings=0;centers.forEach((a,i)=>centers.slice(i+1).forEach(b=>{if(Math.hypot(a[0]-b[0],a[1]-b[1])<20-1e-7)crossings+=2;}));
  const proxy=await s.getProxy(),entities=(await s.state()).entities;
  assert.equal(proxy.regions.length,crossings+1);assert.equal(new Set(proxy.regions.map(r=>r.region.id)).size,proxy.regions.length);
  for(let i=0;i<3;i++){await s.recompute();assert.deepEqual(await s.getProxy(),proxy);assert.deepEqual((await s.state()).entities,entities);}
  const area=(r:typeof proxy.regions[number])=>Math.abs(r.boundary.reduce((sum,p,i)=>{const next=r.boundary[(i+1)%r.boundary.length]!;return sum+p[0]*next[1]-next[0]*p[1];},0));
  const largest=[...proxy.regions].sort((a,b)=>area(b)-area(a))[0]!;await s.complete();
  const feature=await core.solid.extrude(largest.region,{length1:2}),body=await scene.bodies.get(feature.newSolids[0]!.id),before=await body.properties();assert.ok(before.volume.value>0);
  await s.edit();await s.transform({entities:seed.curves,translation:[7,3]});assert.deepEqual((await s.getProxy()).regions.map(r=>r.region),proxy.regions.map(r=>r.region));await s.complete(); await scene.timeline.seek((await scene.timeline.status()).head);near((await body.properties()).volume.value,before.volume.value);
});
