import assert from "node:assert/strict";
import { test } from "node:test";
import { startCore } from "../support/core.js";
import { rectangle, near, circle } from "../support/extrude.js";

test("Steel, aluminum and stainless stock in metric and inch", async t => {
  const {core,scene} = await startCore(t,"Sheet libraries");
  const api = core.sheetMetal;
  const rules = await api.rules.list({sceneId:scene.id});
  assert.equal(new Set(rules.map(rule => rule.id)).size, rules.length);
  const sizes = [
    ["steel-mm-v1-1",1,1,0.43], ["steel-in-v1-598",0.0598*25.4,1,0.43],
    ["al5052-mm-v1-1.5",1.5,1.5,0.4], ["al5052-in-v1-630",0.063*25.4,1.5,0.4],
    ["ss304-mm-v1-2",2,2,0.45], ["ss304-in-v1-625",0.0625*25.4,2,0.45],
  ] as const;
  for (const [index,[id,thickness,factor,k]] of sizes.entries()) {
    const rule = rules.find(r => r.id === id);
    assert.ok(rule,id);
    near(rule.thickness,thickness);
    const x = index * 100;
    const {profile} = await rectangle(scene,[x,0],[x+60,50]);
    const result = await api.baseFlange({profile,rule});
    assert.ok("id" in result);
    const body = result.newSolids[0]!;
    const properties = await (await scene.bodies.get(body.id)).physicalProperties();
    assert.equal(properties.material.id,rule.materialId);
    const density = id.startsWith("steel") ? 7850 : id.startsWith("al5052") ? 2680 : 8000;
    near(properties.massKg,60 * 50 * thickness * density / 1e9);
    const blank = await api.flatPattern(body);
    near(blank.thickness,thickness);
    await api.edgeFlange({body,edges:[blank.edges[0]!],length:25,angle:90});
    const flat = await api.flatPattern(body);
    near(flat.bends[0]!.allowance,Math.PI/2 * thickness * (factor+k));
    const file = await api.exportDxf({body,inches:id.includes("-in-"),bendLines:true});
    assert.ok(Buffer.from(file.base64,"base64").toString().includes("BEND_UP"));
  }
});

test("Base Flange material follows rule edits and preserves manual assignments", async t => {
  const {core,scene} = await startCore(t,"Sheet material");
  const api = core.sheetMetal;
  const rules = await api.rules.list({sceneId:scene.id});
  const steel = rules.find(r => r.id === "steel-mm-v1-1")!;
  const aluminum = rules.find(r => r.id === "al5052-mm-v1-1")!;
  const {profile} = await rectangle(scene,[0,0],[40,30]);
  const base = await api.baseFlange({profile,rule:steel});
  assert.ok("id" in base);
  const ref = base.newSolids[0]!;
  const body = await scene.bodies.get(ref.id);
  await api.baseFlange({profile,rule:aluminum},{editFeature:base.id});
  const material = (await body.physicalProperties()).material;
  assert.equal(material.name,"Aluminum 5052-H32");
  await body.setMaterial({...material,name:"Shop stock",id:"shop"});
  await api.baseFlange({profile,rule:steel},{editFeature:base.id});
  assert.equal((await body.physicalProperties()).material.id,"shop");
  const {scene:restored} = await core.scene.open((await scene.save()).file.base64);
  try {
    assert.equal((await (await restored.bodies.get(ref.id)).physicalProperties()).material.id,"shop");
  } finally { await restored.close(); }
});

test("Sheet metal bracket and DXF", async t => {
  const {core,scene}=await startCore(t,"Sheet metal bracket");
  const api=core.sheetMetal;
  const rule=(await api.rules.list({sceneId:scene.id})).find(r=>r.thickness===2)!;
  assert.equal(rule.radius,2);
  const {profile}=await rectangle(scene,[0,0],[80,50]);
  const stock={profile,rule,overrides:{thickness:"2 mm"}};
  await assert.rejects(api.baseFlange({...stock,overrides:{thickness:"-1 mm"}}));
  await api.baseFlange(stock,{preview:true});
  const result=await api.baseFlange(stock);
  assert.ok("id" in result);
  const body=result.newSolids[0]!;
  near((await (await scene.bodies.get(body.id)).properties()).volume.value,8000);
  const blank=await api.flatPattern(body);
  near(blank.width,80);
  near(blank.height,50);
  assert.equal(blank.edges.length,4);
  const {profile:hole}=await circle(scene,3,[22,20]);
  await api.cutout({body,profiles:[hole]});
  near((await (await scene.bodies.get(body.id)).properties()).volume.value,8000-18*Math.PI);
  const edge=blank.edges.find(e=>e.start[0]===80 && e.end[0]===80)!;
  const flange={body,edges:[edge],length:30,angle:90};
  await assert.rejects(api.edgeFlange({...flange,length:2}));
  await api.edgeFlange(flange);
  assert.ok((await scene.timeline.replay({branch:"main",after:null})).success);
  const developed=await api.flatPattern(body);
  near(developed.width,106.398229715);
  near(developed.bends[0]!.allowance,Math.PI*1.4);
  near(developed.circles[0]![2],3);
  const dxf=await api.exportDxf({body,bendLines:true});
  const text=Buffer.from(dxf.base64,"base64").toString();
  assert.ok(text.includes("CIRCLE\n8\nCUT_INNER"));
  assert.ok(text.includes("LINE\n8\nBEND_UP"));
  assert.deepEqual(await api.exportDxf({body,bendLines:true}),dxf);
  const {scene:reopened}=await core.scene.open((await scene.save()).file.base64);
  try {
    const restored={...body,sceneId:reopened.id};
    assert.deepEqual(await api.flatPattern(restored),developed);
  } finally {await reopened.close();}
  await api.baseFlange({...stock,overrides:{thickness:"1 mm"}},{editFeature:result.id});
  const edited=await api.flatPattern(body);
  near(edited.thickness,1);
  near(edited.bends[0]!.allowance,Math.PI*1.2);
  const before=await (await scene.bodies.get(body.id)).properties();
  const solid=await api.convertToSolid({body});
  assert.ok("id" in solid);
  near((await (await scene.bodies.get(body.id)).properties()).volume.value,before.volume.value);
  await assert.rejects(api.flatPattern(body));
  await scene.timeline.seek((await scene.timeline.list()).length-1);
  assert.deepEqual(await api.flatPattern(body),edited);
});

test("Sheet metal tray",async t=>{
  const {core,scene}=await startCore(t,"Sheet tray");
  const api=core.sheetMetal;
  const rule=(await api.rules.list({sceneId:scene.id}))[1]!;
  const {profile}=await rectangle(scene,[0,0],[100,60]);
  const result=await api.baseFlange({profile,rule});
  assert.ok("id" in result);
  const body=result.newSolids[0]!;
  const {edges}=await api.flatPattern(body);
  await api.edgeFlange({body,edges,length:18,angle:90,autoMiter:true});
  const flat=await api.flatPattern(body);
  assert.equal(flat.bends.length,4);
  assert.equal(flat.contours.length,1);
});

test("Round corner extension, tangent edit, replay and DXF", async t => {
  const {core,scene} = await startCore(t,"Corner relief");
  const api = core.sheetMetal;
  const rule = (await api.rules.list({sceneId:scene.id})).find(r => r.id === "steel-mm-v1-1")!;
  assert.equal(rule.cornerExtensionFactor,0.5);
  const {profile} = await rectangle(scene,[0,0],[80,50]);
  const result = await api.baseFlange({profile,rule});
  assert.ok("id" in result);
  const body = result.newSolids[0]!;
  const edges = (await api.flatPattern(body)).edges.filter(e =>
    [e.start,e.end].some(([x,y]) => Math.hypot(x,y) < 1e-6));
  assert.equal(edges.length,2);
  const flange = {body,edges,length:18,angle:90};
  await assert.rejects(api.edgeFlange({...flange,cornerExtension:-1}));
  await assert.rejects(api.edgeFlange({...flange,cornerExtension:100}));
  await api.edgeFlange(flange,{preview:true});
  const feature = await api.edgeFlange(flange);
  assert.ok("id" in feature);
  const edit = {editFeature:feature.id};
  const round = await api.flatPattern(body);
  // Both inside skins meet the wall at the same setback from the bisector.
  const clearance = rule.gap / Math.SQRT2;
  const seam = 1 + clearance;
  const allowance = round.bends[0]!.allowance;
  const proxy = await scene.getProxyFor(body);
  for (const swap of [false,true]) {
    const xy = (x:number,y:number): [number,number] => swap ? [y,x] : [x,y];
    const [rootX,rootY] = xy(seam,1);
    const ends = proxy.edges.map(edge => [edge.firstPoint,edge.firstPoint+edge.pointCount-1]
      .map(i=>proxy.edgePoints.slice(3*i,3*i+3)));
    const atRoot = ([x,y,z]:Float32Array) => Math.hypot(x!-rootX!,y!-rootY!,z!-2)<1e-5;
    const [baseX,baseY] = xy(2.5,2);
    const atBase = ([x,y,z]:Float32Array) => Math.hypot(x!-baseX!,y!-baseY!,z!-1)<1e-5;
    assert.ok(ends.some(pair => pair.some(atBase) && pair.some(atRoot)),
      "A continuous inside bend edge must run from relief to wall");
    const [x,y] = xy(seam,2-allowance);
    const contour = round.contours[0]!;
    const root = contour.findIndex(([a,b])=>Math.hypot(a-x!,b-y!)<1e-5);
    assert.ok(root >= 0);
    for (const offset of [-1,1]) {
      const neighbor = contour[(root+offset+contour.length)%contour.length]!;
      assert.ok(Math.abs(neighbor[swap ? 0 : 1]-(2-allowance))>1e-6,
        "No lateral step at the developed wall root");
    }
    const [mx,my] = xy(2+clearance-Math.SQRT1_2,2-allowance/2);
    assert.ok(round.bends.some(bend => [bend.start,bend.end].some(([a,b]) =>
      Math.hypot(a-mx!,b-my!)<1e-6)));
  }
  const distance = ([x,y]:number[]) => Math.hypot(x!-2,y!-2);
  const arc = round.contours[0]!.filter(point => Math.abs(distance(point)-0.5)<1e-6);
  assert.ok(arc.length >= 4);
  const file = await api.exportDxf({body,bendLines:true});
  const dxf = Buffer.from(file.base64,"base64").toString();
  for (const [x,y] of arc) assert.ok(dxf.includes("10\n"+x.toFixed(10)+"\n20\n"+y.toFixed(10)));
  const solid = await scene.bodies.get(body.id);
  const volume = (await solid.properties()).volume.value;
  await api.edgeFlange({...flange,cornerExtension:"0 mm"},edit);
  const tangent = await api.flatPattern(body);
  assert.ok(tangent.contours[0]!.some(point => distance(point)<1e-6));
  assert.ok((await solid.properties()).volume.value > volume);
  await api.edgeFlange({...flange,cornerExtension:"0.8 mm"},edit);
  const custom = await api.flatPattern(body);
  near(Math.min(...custom.contours[0]!.map(distance)),0.8);
  await api.edgeFlange(flange,edit);
  assert.ok((await scene.timeline.replay({branch:"main",after:null})).success);
  assert.deepEqual(await api.exportDxf({body,bendLines:true}),file);
  // Saved rules predating cornerExtensionFactor must produce the same miter on replay.
  const savedRule = {...rule};
  delete savedRule.cornerExtensionFactor;
  await api.baseFlange({profile,rule:savedRule},{editFeature:result.id});
  assert.ok((await scene.timeline.replay({branch:"main",after:null})).success);
  assert.deepEqual(await api.flatPattern(body),round);
  await api.baseFlange({profile,rule:savedRule,overrides:{thickness:"2 mm"}},{editFeature:result.id});
  const thicker = await api.flatPattern(body);
  near(Math.min(...thicker.contours[0]!.map(([x,y])=>Math.hypot(x-3,y-3))),1);
  await api.baseFlange({profile,rule:{...rule,cornerExtensionFactor:0.75}},{editFeature:result.id});
  const changed = await api.flatPattern(body);
  near(Math.min(...changed.contours[0]!.map(distance)),0.75);
});

test("Mitered trapezoid with acute and obtuse corners", async t => {
  const {core,scene} = await startCore(t,"Angled corners");
  const api = core.sheetMetal;
  const rule = (await api.rules.list({sceneId:scene.id})).find(r=>r.id==="steel-mm-v1-1")!;
  const sketch = await scene.sketches.create(scene.construction.builtin.planes.xy);
  const points = [[0,0],[100,0],[80,60],[20,60]] as const;
  for (const [i,point] of points.entries())
    await sketch.primitives.add("line",{from:[...point],to:[...points[(i+1)%points.length]!]});
  await sketch.complete();
  const base = await api.baseFlange({profile:await sketch.regions.only(),rule});
  assert.ok("id" in base);
  const body = base.newSolids[0]!;
  const {edges} = await api.flatPattern(body);
  await api.edgeFlange({body,edges:edges.reverse(),angle:75,length:15,reverse:true});
  const flat = await api.flatPattern(body);
  assert.equal(flat.contours.length,1);
  assert.equal(flat.bends.length,4);
  assert.ok(flat.bends.every(b => b.angle < 0));
});

test("Sketch bend keeps the developed blank",async t=>{
  const {core,scene}=await startCore(t,"Bend");
  const api=core.sheetMetal;
  const rule=(await api.rules.list({sceneId:scene.id}))[1]!;
  const {profile}=await rectangle(scene,[0,0],[100,50]);
  const result=await api.baseFlange({profile,rule});
  assert.ok("id" in result);
  const body=result.newSolids[0]!;
  const sketch=await scene.sketches.create(scene.construction.builtin.planes.xy);
  const {id}=await sketch.primitives.add("line",{from:[50,-2],to:[50,52]});
  await sketch.complete();
  const line={id,sceneId:scene.id,sketchId:sketch.id};
  await api.bend({body,line,angle:"90 deg"});
  const flat=await api.flatPattern(body);
  near(flat.width,100);
  near(flat.height,50);
  assert.equal(flat.bends.length,1);
  const next=await scene.sketches.create(scene.construction.builtin.planes.xy);
  const second=await next.primitives.add("line",{from:[75,-2],to:[75,52]});
  await next.complete();
  const secondLine={id:second.id,sceneId:scene.id,sketchId:next.id};
  await assert.rejects(api.bend({body,line:secondLine,angle:90}));
  await api.bend({body,line:secondLine,angle:90,stationaryRight:true});
  const channels=await api.flatPattern(body);
  near(channels.width,100);
  near(channels.height,50);
  assert.equal(channels.bends.length,2);
});

test("Circular blank and a material-specific override",async t=>{
  const {core,scene}=await startCore(t,"Round stock");
  const api=core.sheetMetal;
  const rules=await api.rules.list({sceneId:scene.id});
  const rule=rules.find(r=>r.name.includes("5052"))!;
  assert.ok(rule.source.includes("https://"));
  const {profile}=await circle(scene,18,[35,35]);
  const stock={profile,rule,overrides:{thickness:"2 mm",kFactor:0.31}};
  const result=await api.baseFlange(stock);
  assert.ok("id" in result);
  const body=result.newSolids[0]!;
  const {profile:hole}=await rectangle(scene,[31,31],[39,39]);
  await api.cutout({body,profiles:[hole]});
  const flat=await api.flatPattern(body);
  near(flat.width,36);
  near(flat.height,36);
  assert.equal(flat.edges.length,0);
  const file=await api.exportDxf({body,inches:true});
  const text=Buffer.from(file.base64,"base64").toString();
  assert.ok(text.includes("CIRCLE\n8\nCUT_OUTER"));
  assert.ok(text.includes("LINE\n8\nCUT_INNER"));
  assert.ok(text.includes("$INSUNITS\n70\n1"));
  assert.ok(text.includes((18/25.4).toFixed(10)));
  assert.equal(rule.thickness,(await api.rules.list({sceneId:scene.id})).find(r=>r.id===rule.id)!.thickness);
});

test("Partial flange relief, angle reversal and tangent length",async t=>{
  const {core,scene}=await startCore(t,"Short wall");
  const api=core.sheetMetal;
  const rule=(await api.rules.list({sceneId:scene.id}))[1]!;
  const {profile}=await rectangle(scene,[0,0],[90,50]);
  const result=await api.baseFlange({profile,rule,direction:"symmetric"});
  assert.ok("id" in result);
  const body=result.newSolids[0]!;
  const stock=await api.flatPattern(body);
  const edge=stock.edges.find(e=>e.start[0]===90 && e.end[0]===90)!;
  await api.edgeFlange({body,edges:[edge],startOffset:5,endOffset:10,length:16,angle:60,
    relief:"round",reverse:true,reference:"tangent",placement:"tangent"});
  const flat=await api.flatPattern(body);
  const bend=flat.bends[0]!;
  near(bend.angle,-60);
  near(flat.width,90+16+Math.PI*1.4/3);
  near(Math.abs(bend.end[1]-bend.start[1]),35);
  const file=await api.exportDxf({body,bendLines:true});
  assert.ok(Buffer.from(file.base64,"base64").toString().includes("LINE\n8\nBEND_DOWN"));
});

test("Blank cutouts through either skin and a blocked bend",async t=>{
  const {core,scene}=await startCore(t,"Sheet holes");
  const api=core.sheetMetal;
  const rule=(await api.rules.list({sceneId:scene.id}))[1]!;
  const {profile}=await rectangle(scene,[0,0],[100,50]);
  const result=await api.baseFlange({profile,rule,direction:"negative"});
  assert.ok("id" in result);
  const body=result.newSolids[0]!;
  const {profile:hole}=await circle(scene,3,[50,25]);
  await api.cutout({body,profiles:[hole]});
  near((await (await scene.bodies.get(body.id)).properties()).volume.value,5000-9*Math.PI);
  const sketch=await scene.sketches.create(scene.construction.builtin.planes.xy);
  const {id}=await sketch.primitives.add("line",{from:[50,-2],to:[50,52]});
  await sketch.complete();
  const line={id,sceneId:scene.id,sketchId:sketch.id};
  await assert.rejects(api.bend({body,line,angle:"90 deg"}));
  assert.equal((await api.flatPattern(body)).bends.length,0);
});
