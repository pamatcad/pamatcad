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
  // Changing tools on the same body must start from the original sheet.
  await api.edgeFlange({body,edges:[blank.edges[0]!],angle:90,length:12},{preview:true});
  await api.cutout({body,profiles:[hole]},{preview:true});
  await api.cutout({body,profiles:[hole]});
  near((await (await scene.bodies.get(body.id)).properties()).volume.value,8000-18*Math.PI);
  const edge=blank.edges.find(e=>e.start[0]===80 && e.end[0]===80)!;
  const flange={body,edges:[edge],length:30,angle:90};
  await assert.rejects(api.edgeFlange({...flange,length:2}));
  await api.edgeFlange({...flange,length:20},{preview:true});
  await api.edgeFlange(flange,{preview:true});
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
  const first=await api.bend({body,line,angle:"90 deg"});
  assert.ok("id" in first);
  const flat=await api.flatPattern(body);
  near(flat.width,100);
  near(flat.height,50);
  assert.equal(flat.bends.length,1);
  const band=flat.bends[0]!.allowance/2;
  for (const [position,x] of [["start",50-band],["end",50+band],["center",50]] as const) {
    const args={body,line,angle:90,position};
    const preview=await api.bend(args,{editFeature:first.id,preview:true});
    assert.ok("bendHandle" in preview && preview.bendHandle);
    near(preview.bendHandle.origin[0],50);
    near(preview.bendHandle.u[0],-1);
    await api.bend(args,{editFeature:first.id});
    const changed=await api.flatPattern(body);
    near(changed.bends[0]!.start[0],x);
    near(changed.bends[0]!.end[0],x);
    assert.deepEqual(changed.contours,flat.contours);
    assert.ok((await scene.getProxyFor(body)).vertices.some(v=>Math.abs(v.position[0]-x-band)<1e-6));
  }
  const next=await scene.sketches.create(scene.construction.builtin.planes.xy);
  const second=await next.primitives.add("line",{from:[75,-2],to:[75,52]});
  await next.complete();
  const secondLine={id:second.id,sceneId:scene.id,sketchId:next.id};
  await assert.rejects(api.bend({body,line:secondLine,angle:90,stationaryRight:false}));
  await api.bend({body,line:secondLine,angle:90,stationaryRight:false,movePanels:true},{preview:true});
  await scene.discardPreview();
  await api.bend({body,line:secondLine,angle:90});
  const channels=await api.flatPattern(body);
  near(channels.width,100);
  near(channels.height,50);
  assert.equal(channels.bends.length,2);
});

test("Bend relief follows tab shoulders in folded stock, flat pattern and DXF",async t=>{
  const {core,scene}=await startCore(t,"Tab relief");
  const api=core.sheetMetal;
  const rule=(await api.rules.list({sceneId:scene.id})).find(r=>r.id==="steel-mm-v1-1")!;
  const xy=scene.construction.builtin.planes.xy;
  const outline=await scene.sketches.create(xy);
  const points=[[0,0],[50,0],[50,10],[80,10],[80,40],[50,40],[50,50],[0,50]] as const;
  for(const [i,p] of points.entries())
    await outline.primitives.add("line",{from:[...p],to:[...points[(i+1)%points.length]!]});
  await outline.complete();
  const base=await api.baseFlange({profile:await outline.regions.only(),rule});
  assert.ok("id" in base);
  const body=base.newSolids[0]!;
  const blank=await api.flatPattern(body);
  const sketch=await scene.sketches.create(xy);
  const {id}=await sketch.primitives.add("line",{from:[50,10],to:[50,40]});
  await sketch.complete();
  const args={body,line:{id,sceneId:scene.id,sketchId:sketch.id},angle:90};
  await assert.rejects(api.bend({...args,relief:"none"}),/shoulder/);
  await assert.rejects(api.bend({...args,reliefWidth:12}),/width/);
  await assert.rejects(api.bend({...args,reliefDepth:51}),/boundary/);
  const feature=await api.bend(args);
  assert.ok("id" in feature);
  const rect=await api.flatPattern(body);
  const tangent=50-rect.bends[0]!.allowance/2;
  for(const y of [10-rule.reliefWidth,40+rule.reliefWidth]){
    const x=tangent-rule.reliefDepth;
    assert.ok(rect.contours[0]!.some(([a,b])=>Math.hypot(a-x,b-y)<1e-6));
    assert.ok((await scene.getProxyFor(body)).vertices.some(v=>Math.hypot(v.position[0]-x,v.position[1]-y)<1e-6));
  }
  const edit={editFeature:feature.id};
  await api.bend({...args,relief:"round",reliefWidth:"2 mm",reliefDepth:"3 mm"},edit);
  const round=await api.flatPattern(body);
  for(const y of [9,41])
    assert.ok(round.contours[0]!.filter(([a,b])=>Math.abs(Math.hypot(a-tangent+2,b-y)-1)<1e-6).length>=4);
  const file=await api.exportDxf({body,bendLines:true});
  assert.ok((await scene.timeline.replay({branch:"main",after:null})).success);
  assert.deepEqual(await api.exportDxf({body,bendLines:true}),file);
  await api.bend({...args,relief:"tear"},edit);
  assert.deepEqual((await api.flatPattern(body)).contours,blank.contours);
});

test("Diagonal corner bend keeps both stainless flanges fixed",async t=>{
  const {core,scene}=await startCore(t,"Diagonal bend");
  const api=core.sheetMetal;
  const rule=(await api.rules.list({sceneId:scene.id})).find(r=>r.id==="ss304-mm-v1-2")!;
  const {profile}=await rectangle(scene,[0,0],[32,30]);
  const base=await api.baseFlange({profile,rule});
  assert.ok("id" in base);
  const body=base.newSolids[0]!;
  const edges=(await api.flatPattern(body)).edges.filter(e=>
    [e.start,e.end].some(([x,y])=>Math.hypot(x-32,y-30)<1e-6));
  assert.equal(edges.length,2);
  await api.edgeFlange({body,edges,length:20,angle:90});
  const blank=await api.flatPattern(body);
  const tips=(await scene.getProxyFor(body)).vertices.filter(v=>v.position[2]>19.99);
  assert.equal(tips.length,8);
  const sketch=await scene.sketches.create(scene.construction.builtin.planes.xy);
  const diagonal=await sketch.primitives.add("line",{from:[0,13],to:[15,0]});
  const opposite=await sketch.primitives.add("line",{from:[14,13/15],to:[1,13-13/15]});
  const short=await sketch.primitives.add("line",{from:[0,3],to:[3,0]});
  const blocked=await sketch.primitives.add("line",{from:[0,25],to:[31,0]});
  await sketch.complete();
  const line={id:diagonal.id,sceneId:scene.id,sketchId:sketch.id};
  const args={body,line,angle:90};
  await assert.rejects(api.bend({...args,stationaryRight:false}),/stationary side/);
  for(const {id} of [short,blocked]) await assert.rejects(api.bend({...args,line:{...line,id}}));
  await api.bend({...args,stationaryRight:true,angle:65},{preview:true});
  const warm=await api.bend(args,{preview:true});
  assert.ok("revision" in warm);
  const mesh=await scene.getProxyFor(body,{preview:true,revision:warm.revision});
  await scene.discardPreview();
  const fresh=await api.bend(args,{preview:true});
  assert.ok("revision" in fresh);
  const rebuilt=await scene.getProxyFor(body,{preview:true,revision:fresh.revision});
  assert.deepEqual(mesh.positions,rebuilt.positions);
  assert.deepEqual(mesh.triangles,rebuilt.triangles);
  assert.deepEqual(mesh.edgePoints,rebuilt.edgePoints);
  const feature=await api.bend(args);
  assert.ok("id" in feature);
  const folded=await api.flatPattern(body);
  assert.deepEqual(folded.contours,blank.contours);
  assert.equal(folded.bends.length,3);
  const bend=folded.bends[2]!;
  near(Math.hypot(bend.start[0],bend.start[1]-13),0);
  near(Math.hypot(bend.end[0]-15,bend.end[1]),0);
  const height=6+15*13/Math.hypot(15,13)-bend.allowance/2;
  const vertices=(await scene.getProxyFor(body)).vertices;
  for(const {position:[x,y,z]} of tips)
    assert.ok(vertices.some(({position:[a,b,c]})=>Math.hypot(a-x,b-y,c-z)<1e-6));
  assert.ok(vertices.some(v=>Math.abs(v.position[2]-height)<1e-6));
  const file=await api.exportDxf({body,bendLines:true});
  assert.ok((await scene.timeline.replay({branch:"main",after:null})).success);
  assert.deepEqual(await api.exportDxf({body,bendLines:true}),file);
  await api.bend({...args,line:{...line,id:opposite.id},reverse:true},{editFeature:feature.id});
  const flipped=await api.flatPattern(body);
  assert.deepEqual(flipped.contours,blank.contours);
  near(flipped.bends[2]!.angle,-90);
  near(Math.min(...(await scene.getProxyFor(body)).vertices.map(v=>v.position[2])),2-height);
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

test("Multiple bends, selective unfolding and refolded openings", async t=>{
  const {core,scene}=await startCore(t,"Developed cuts");
  const api=core.sheetMetal;
  const rule=(await api.rules.list({sceneId:scene.id})).find(r=>r.id==="steel-mm-v1-1")!;
  const {profile}=await rectangle(scene,[0,0],[100,50]);
  const result=await api.baseFlange({profile,rule});
  assert.ok("id" in result);
  const body=result.newSolids[0]!;
  const sketch=await scene.sketches.create(scene.construction.builtin.planes.xy);
  const lines=[];
  for(const x of [25,75,26]){
    const {id}=await sketch.primitives.add("line",{from:[x,0],to:[x,50]});
    lines.push({id,sceneId:scene.id,sketchId:sketch.id});
  }
  await sketch.complete();
  const args={body,line:lines[0]!,angle:90,kFactor:"0.3",additionalLines:[lines[1]!],overrides:[{},{angle:60,kFactor:0.5,reverse:true}]};
  await assert.rejects(api.bend({...args,kFactor:1.1}));
  await assert.rejects(api.bend({...args,additionalLines:[lines[2]!]}));
  const feature=await api.bend(args);
  assert.ok("id" in feature);
  const flat=await api.flatPattern(body);
  near(flat.bends[0]!.allowance,Math.PI/2*1.3);
  near(flat.bends[1]!.allowance,Math.PI/3*1.5);
  near(flat.bends[1]!.angle,-60);
  const solid=await scene.bodies.get(body.id);
  const before=(await solid.properties()).volume.value;
  const info=await api.info(body);
  assert.deepEqual(info.panels,flat.panels);
  assert.deepEqual(info.bends,flat.bends);
  assert.equal(info.axes.length,2);
  assert.equal(info.unfoldId,undefined);
  const one=await api.unfold({body,bends:[0],stationaryPanel:1});
  assert.ok("id" in one);
  assert.ok((await scene.getProxyFor(body)).vertices.some(v=>Math.abs(v.position[2])>5));
  await assert.rejects(api.unfold({body}));
  await assert.rejects(api.refold({body,unfoldId:"missing"}));
  await api.refold({body,unfoldId:one.id});
  near((await solid.properties()).volume.value,before);
  const all=await api.unfold({body});
  assert.ok("id" in all);
  near((await solid.properties()).volume.value,5000);
  assert.equal((await api.info(body)).unfoldId,all.id);
  assert.equal((await api.flatPattern(body)).unfoldId,all.id);
  const slot=await rectangle(scene,[20,10],[30,15]);
  const hole=await circle(scene,4,[75,30]);
  await api.cutout({body,profiles:[slot.profile,hole.profile]});
  const dxf=await api.exportDxf({body,bendLines:true});
  await api.refold({body,unfoldId:all.id});
  assert.equal((await api.info(body)).unfoldId,undefined);
  const after=(await solid.properties()).volume.value;
  assert.ok(Math.abs(before-after-50-Math.PI*16)<2);
  assert.deepEqual(await api.exportDxf({body,bendLines:true}),dxf);
  assert.ok((await scene.timeline.replay({branch:"main",after:null})).success);
  near((await solid.properties()).volume.value,after);
  const {scene:restored}=await core.scene.open((await scene.save()).file.base64);
  try {
    near((await (await restored.bodies.get(body.id)).properties()).volume.value,after);
  } finally {await restored.close();}
});

test("Partial bend segment and offset separation cuts",async t=>{
  const {core,scene}=await startCore(t,"Partial tab");
  const api=core.sheetMetal;
  const rule=(await api.rules.list({sceneId:scene.id})).find(r=>r.id==="steel-mm-v1-1")!;
  const {profile}=await rectangle(scene,[0,0],[80,50]);
  const base=await api.baseFlange({profile,rule});
  assert.ok("id" in base);
  const body=base.newSolids[0]!;
  const sketch=await scene.sketches.create(scene.construction.builtin.planes.xy);
  const {id}=await sketch.primitives.add("line",{from:[20,10],to:[20,40]});
  await sketch.complete();
  const args={body,line:{id,sceneId:scene.id,sketchId:sketch.id},angle:90,extent:"segment" as const};
  await assert.rejects(api.bend({...args,relief:"none"}));
  const tab=await api.bend(args);
  assert.ok("id" in tab);
  const pattern=await api.flatPattern(body);
  near(pattern.bends[0]!.start[1],40);
  near(pattern.bends[0]!.end[1],10);
  assert.ok(pattern.contours[0]!.length>=12);
  for(const relief of ["round","tear","rectangular"] as const){
    const inputs={...args,extent:"offsets" as const,startOffset:10,endOffset:10,relief};
    await api.bend(inputs,{editFeature:tab.id,preview:true});
    await api.bend(inputs,{editFeature:tab.id});
  }
  assert.deepEqual(await api.flatPattern(body),pattern);
  const dxf=await api.exportDxf({body,bendLines:true});
  assert.ok((await scene.timeline.replay({branch:"main",after:null})).success);
  assert.deepEqual(await api.exportDxf({body,bendLines:true}),dxf);
});

test("Per-edge K-factors and selective flange development",async t=>{
  const {core,scene}=await startCore(t,"Develop a flange");
  const api=core.sheetMetal;
  const rule=(await api.rules.list({sceneId:scene.id})).find(r=>r.id==="steel-mm-v1-1")!;
  const {profile}=await rectangle(scene,[0,0],[80,50]);
  const base=await api.baseFlange({profile,rule});
  assert.ok("id" in base);
  const body=base.newSolids[0]!;
  const flat=await api.flatPattern(body);
  const edges=flat.edges.slice(0,2);
  await api.edgeFlange({body,edges,length:18,angle:90,kFactor:0.25,edgeKFactors:[null,0.5]});
  const f=await api.flatPattern(body);
  near(f.bends[0]!.allowance,Math.PI/2*1.25);
  near(f.bends[1]!.allowance,Math.PI/2*1.5);
  const mesh=await scene.getProxyFor(body);
  const open=await api.unfold({body,bends:[1]});
  assert.ok("id" in open);
  assert.notDeepEqual((await scene.getProxyFor(body)).positions,mesh.positions);
  await api.refold({body,unfoldId:open.id});
  assert.deepEqual((await scene.getProxyFor(body)).positions,mesh.positions);
  const all=await api.unfold({body});
  assert.ok("id" in all);
  const [a,b]=f.bends[0]!.start,[x,y]=f.bends[0]!.end;
  const hole=await circle(scene,3,[(x+a)/2,(y+b)/2]);
  await api.cutout({body,profiles:[hole.profile]});
  await api.refold({body,unfoldId:all.id});
  assert.equal((await api.flatPattern(body)).circles.length,1);
});

test("Automatic parallel bend order keeps per-line overrides",async t=>{
  const {core,scene}=await startCore(t,"Three folds");
  const api=core.sheetMetal;
  const rule=(await api.rules.list({sceneId:scene.id})).find(r=>r.id==="steel-mm-v1-1")!;
  const {profile}=await rectangle(scene,[0,0],[100,50]);
  const base=await api.baseFlange({profile,rule});
  assert.ok("id" in base);
  const body=base.newSolids[0]!;
  const sketch=await scene.sketches.create(scene.construction.builtin.planes.xy);
  const lines=[];
  for(const x of [50,80,20]){
    const {id}=await sketch.primitives.add("line",{from:[x,0],to:[x,50]});
    lines.push({id,sceneId:scene.id,sketchId:sketch.id});
  }
  await sketch.complete();
  const args={body,line:lines[0]!,additionalLines:lines.slice(1),angle:45,overrides:[{reverse:true},{angle:60},{angle:30}]};
  const result=await api.bend(args);
  assert.ok("id" in result);
  const f=await api.flatPattern(body);
  assert.deepEqual(f.bends.map(b=>Math.round(b.angle)),[60,30,-45]);
  await api.bend({...args,line:lines[2]!,additionalLines:[lines[1]!,lines[0]!],manualOrder:true},{editFeature:result.id});
  assert.deepEqual((await api.flatPattern(body)).bends.map(b=>Math.round(b.angle)),[-45,60,30]);
});

test("Developed punches, offset, patterns and mirror survive replay",async t=>{
  const {core,scene}=await startCore(t,"Sheet tooling");
  const api=core.sheetMetal;
  const rule=(await api.rules.list({sceneId:scene.id})).find(r=>r.id==="steel-mm-v1-1")!;
  const {profile}=await rectangle(scene,[0,0],[120,90]);
  const base=await api.baseFlange({profile,rule});
  assert.ok("id" in base);
  const body=base.newSolids[0]!;
  const solid=await scene.bodies.get(body.id);
  await api.sheetHole({body,center:[10,10],diameter:4});
  await api.sheetRectangularPattern({body,seed:0,columns:3,rows:2,pitch:[10,10]});
  await api.sheetCircularPattern({body,seed:0,center:[35,35],count:4,step:90});
  await api.sheetMirror({body,seed:0,point:[60,0],angle:90});
  near((await solid.properties()).volume.value,10800-40*Math.PI);
  const cut=await rectangle(scene,[75,10],[80,15]);
  await api.cutout({body,profiles:[cut.profile],offset:1,mode:"normal"});
  near((await solid.properties()).volume.value,10800-40*Math.PI-49);
  await api.sheetSlot({body,center:[40,30],width:4,length:12,angle:30});
  const shapes=["circle","rectangle","roundedRectangle","obround","hexagon","keyhole"] as const;
  for(const [i,shape] of shapes.entries()){
    await api.punch({body,center:[12+16*i,75],width:8,height:14,radius:2,angle:0,shape});
  }
  assert.equal((await api.info(body)).cutCount,18);
  const dxf=await api.exportDxf({body,bendLines:true});
  assert.ok((await scene.timeline.replay({branch:"main",after:null})).success);
  assert.deepEqual(await api.exportDxf({body,bendLines:true}),dxf);
});

test("Bend calculations, direct across bends cut and partial refold",async t=>{
  const {core,scene}=await startCore(t,"Selective refold");
  const api=core.sheetMetal;
  const rule=(await api.rules.list({sceneId:scene.id})).find(r=>r.id==="steel-mm-v1-1")!;
  const {profile}=await rectangle(scene,[0,0],[100,60]);
  const base=await api.baseFlange({profile,rule});
  assert.ok("id" in base);
  const body=base.newSolids[0]!;
  const sketch=await scene.sketches.create(scene.construction.builtin.planes.xy);
  const lines=[];
  for(const x of [25,75]){
    const {id}=await sketch.primitives.add("line",{from:[x,0],to:[x,60]});
    lines.push({id,sceneId:scene.id,sketchId:sketch.id});
  }
  await sketch.complete();
  const args={body,line:lines[0]!,additionalLines:[lines[1]!],angle:90};
  const table={material:rule.materialId!,thickness:1,radius:1,angle:90,tooling:"Test",allowance:2.2,minimumRadius:1};
  await assert.rejects(api.bend({...args,calculation:{table:{...table,thickness:2}}}));
  await api.bend({...args,calculation:{table},overrides:[{},{calculation:{deduction:1.6}}]});
  const info=await api.info(body);
  near(info.bends[0]!.allowance,2.2);
  near(info.bends[1]!.allowance,2.4);
  const cut=await rectangle(scene,[20,10],[30,15]);
  await api.cutout({body,profiles:[cut.profile],mode:"acrossBends"});
  const all=await api.unfold({body});
  assert.ok("id" in all);
  await api.sheetHole({body,center:[75,40],diameter:6});
  const dxf=await api.exportDxf({body,bendLines:true});
  await api.refold({body,unfoldId:all.id,bends:[0]});
  assert.deepEqual((await api.info(body)).openBends,[1]);
  await assert.rejects(api.refold({body,unfoldId:all.id,bends:[0]}));
  const {scene:restored}=await core.scene.open((await scene.save()).file.base64);
  try{
    const ref={...body,sceneId:restored.id};
    assert.deepEqual((await api.info(ref)).openBends,[1]);
    await api.refold({body:ref,unfoldId:all.id});
    assert.deepEqual(await api.exportDxf({body:ref,bendLines:true}),dxf);
  }finally{await restored.close()}
});

test("A planar flange accepts a sketch, normal cut and child bend",async t=>{
  const {core,scene}=await startCore(t,"Panel supports");
  const api=core.sheetMetal;
  const rule=(await api.rules.list({sceneId:scene.id})).find(r=>r.id==="steel-mm-v1-1")!;
  const {profile}=await rectangle(scene,[0,0],[100,60]);
  const base=await api.baseFlange({profile,rule});
  assert.ok("id" in base);
  const body=base.newSolids[0]!;
  const edge=(await api.flatPattern(body)).edges.find(e=>e.start[0]===100 && e.end[0]===100)!;
  await api.edgeFlange({body,edges:[edge],length:40,angle:90});
  const proxy=await scene.getProxyFor(body);
  const wall=proxy.faces.find(f=>{
    const ids=proxy.triangles.slice(f.firstTriangle*3,(f.firstTriangle+f.triangleCount)*3);
    const xs=ids.map(i=>proxy.positions[i*3]!),zs=ids.map(i=>proxy.positions[i*3+2]!);
    return Math.max(...xs)-Math.min(...xs)<1e-6 && Math.max(...zs)-Math.min(...zs)>30;
  })!;
  const sketch=await scene.sketches.create(wall.face);
  const {frame}=await sketch.getProxy();
  const local=(y:number,z:number):[number,number]=>{
    const project=(u:number[])=>u[1]!*(y-frame.origin[1])+u[2]!*(z-frame.origin[2]);
    return [project(frame.u),project(frame.v)];
  };
  await sketch.primitives.add("circle",{center:local(10,30),diameter:4});
  const {id}=await sketch.primitives.add("line",{from:local(0,20),to:local(60,20)});
  await sketch.complete();
  const solid=await scene.bodies.get(body.id);
  const before=(await solid.properties()).volume.value;
  await api.cutout({body,profiles:[await sketch.regions.only()],mode:"normal"});
  near((await solid.properties()).volume.value,before-4*Math.PI);
  await api.bend({body,line:{id,sceneId:scene.id,sketchId:sketch.id},angle:45,calculation:{allowance:1.1}});
  assert.deepEqual((await api.info(body)).parents,[0,1]);
  const dxf=await api.exportDxf({body,bendLines:true});
  const open=await api.unfold({body,bends:[0]});
  assert.ok("id" in open);
  await api.refold({body,unfoldId:open.id});
  assert.deepEqual(await api.exportDxf({body,bendLines:true}),dxf);
});
