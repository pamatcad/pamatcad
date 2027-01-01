import assert from "node:assert/strict";
import { test } from "node:test";
import { unzipSync, zipSync } from "fflate";
import { startCore } from "../../support/core.js";
import { block, near, volume } from "../../support/extrude.js";

test("Cross Sections persist as construction planes and Fit Geometry adds independent sketch curves",async t=>{
  const {core,scene}=await startCore(t,"Cross Sections");
  const box=await block(core,scene,0,10);
  const body=(await core.mesh.tessellate({bodies:[box.ref]})).newMeshes![0]!;
  const {planes:{xy:plane,xz},axes}=scene.construction.builtin;
  const input={body,plane,mode:"parallel" as const,count:3,spacing:5};
  const sections=async()=> (await scene.construction.list()).planes.filter(p=>p.contours);
  const preview=await core.mesh.crossSections(input,{preview:true});
  assert.equal(preview.operation.type,"meshCrossSections");
  assert.equal((await sections()).length,0);
  await scene.discardPreview();
  await assert.rejects(core.mesh.crossSections({...input,spacing:0}));
  await assert.rejects(core.mesh.crossSections({...input,offset:2}));
  const face=await box.feature.faces.endCap1({profile:box.profile}).only();
  const faceCut=await core.mesh.crossSections({body,plane:face,mode:"single"},{preview:true});
  assert.ok(faceCut.operation.type==="meshCrossSections");
  assert.equal(faceCut.operation.resolved[0]!.contours!.length,1);
  await scene.discardPreview();
  const feature=await core.mesh.crossSections(input);
  assert.ok("id" in feature);
  const cut=await sections();
  assert.deepEqual(cut.map(p=>p.frame.origin[2]),[0,5,10]);
  for (const p of cut){
    assert.equal(p.contours!.length,1);
    assert.deepEqual(p.contours![0]![0],p.contours![0]!.at(-1));
  }
  assert.equal(cut[0]!.contours![0]!.length,5);
  await scene.history.undo();
  assert.equal((await sections()).length,0);
  await scene.history.redo();
  await scene.features.metadata(body.id,{name:"Scan",color:null});
  await scene.features.metadata(cut[1]!.reference.id,{name:"Midsection",color:null});
  await core.mesh.crossSections({...input,spacing:4},{editFeature:feature.id});
  assert.deepEqual((await sections()).map(s=>s.reference),cut.map(s=>s.reference));
  const sketch=await scene.sketches.create(cut[1]!.reference);
  const fit={section:cut[1]!.reference,selection:"all" as const,mode:"auto" as const,toleranceMm:0.01,dimensions:true};
  const before=await sketch.state();
  await assert.rejects(sketch.fitGeometry({...fit,section:plane}));
  await assert.rejects(sketch.fitGeometry({...fit,section:cut[2]!.reference}));
  const locked=await sketch.fitGeometry({...fit,preview:true,fixed:true});
  assert.equal(locked.curves.length,4);
  const draft=await sketch.fitGeometry({...fit,preview:true});
  assert.equal(draft.curves.length,4);
  assert.deepEqual(before,await sketch.state());
  assert.deepEqual(await sketch.fitGeometry(fit),draft);
  const state=await sketch.state();
  assert.equal(state.dimensions.length,4);
  assert.equal(state.constraints.filter(c=>c.kind==="coincident").length,4);
  assert.ok(state.entities.every(e=>!e.projected));
  await scene.history.undo();
  assert.deepEqual((await sketch.state()).entities,before.entities);
  await scene.history.redo();
  assert.deepEqual((await sketch.state()).entities,state.entities);
  await sketch.complete();
  const feature2=await core.solid.extrude(await sketch.regions.only(),{length1:3,mode:"newBody"});
  const id=feature2.newSolids[0]!.id;
  const relations=await scene.features.related(fit.section.id);
  assert.ok(relations.producers.includes(feature.id) && relations.consumers.includes(sketch.id));
  await core.mesh.crossSections({...input,spacing:3},{editFeature:feature.id});
  near((await sketch.getProxy()).frame.origin[2],3);
  near(await volume(await scene.bodies.get(id)),300);
  for(let i=0;i<2;i++) {
    assert.ok((await scene.timeline.replay({branch:"main",after:null})).success);
    near(await volume(await scene.bodies.get(id)),300);
  }
  const file=(await scene.save()).file.base64;
  if(process.env.PAMATCAD_TEST_RUNTIME!=="wasm"){
    const {mkdtemp,writeFile,rm}=await import("node:fs/promises");
    const {join}=await import("node:path");
    const {tmpdir}=await import("node:os");
    const {execFileSync}=await import("node:child_process");
    const dir=await mkdtemp(join(tmpdir(),"pamatcad-sections-"));
    t.after(()=>rm(dir,{recursive:true,force:true}));
    const path=join(dir,"sections.pamatcad");
    await writeFile(path,Buffer.from(file,"base64"));
    const state=execFileSync("target/debug/pamatcad",["cam",path],{
      input:JSON.stringify({method:"cam.state",params:{}}),encoding:"utf8",
    });
    assert.equal(JSON.parse(state).method,"cam.state");
  }
  const opened=(await core.scene.open(file)).scene;
  assert.deepEqual((await opened.construction.list()).planes.map(p=>p.contours),(await scene.construction.list()).planes.map(p=>p.contours));
  const archive=unzipSync(Buffer.from(file,"base64"));
  delete archive["scene.json"];
  const rebuilt=(await core.scene.open(Buffer.from(zipSync(archive)).toString("base64"))).scene;
  const names=(await rebuilt.timeline.status()).metadata;
  assert.equal(names[body.id]?.name,"Scan");
  assert.equal(names[cut[1]!.reference.id]?.name,"Midsection");
  assert.equal(names[cut[0]!.reference.id],undefined);
  assert.deepEqual((await rebuilt.construction.list()).planes.map(p=>p.contours),(await scene.construction.list()).planes.map(p=>p.contours));
  near(await volume(await rebuilt.bodies.get(id)),300);
  const radial={body,mode:"radial" as const,plane:xz,axis:axes.z,count:3,angle:30};
  await assert.rejects(core.mesh.crossSections({...radial,axis:axes.y}));
  await core.mesh.crossSections(radial);
  near((await sections()).at(-1)!.frame.u[1],Math.sin(Math.PI/3));
});

test("Picked radial axis lies in the offset plane and survives replay and edit", async t => {
  const {core,scene}=await startCore(t,"Two-point sections");
  const box=await block(core,scene,0,10);
  const body=(await core.mesh.tessellate({bodies:[box.ref]})).newMeshes![0]!;
  const {planes:{yz},axes}=scene.construction.builtin;
  const inputs={body,plane:yz,mode:"radial" as const,count:2,angle:15,offset:6,
    axisPoints:[[3,-1],[7,3]] as [[number,number],[number,number]]};
  await assert.rejects(core.mesh.crossSections({...inputs,axis:axes.z}));
  await assert.rejects(core.mesh.crossSections({...inputs,axisPoints:[[1,2],[1,2]]}));
  await assert.rejects(core.mesh.crossSections({...inputs,mode:"single",angle:undefined,count:1}));
  const cut=await core.mesh.crossSections(inputs);
  assert.ok("id" in cut);
  const check=async (current:typeof scene,x:number)=>{
    const sections=(await current.construction.list()).planes.filter(p=>p.contours);
    assert.equal(sections.length,2);
    for(const {frame:{origin,normal}} of sections) {
      for(const [u,v] of inputs.axisPoints) {
        near(normal[0]*(x-origin[0])+normal[1]*(u-origin[1])+normal[2]*(v-origin[2]),0);
      }
    }
    const op=(await current.features.get(cut.id)).operation;
    assert.ok(op.type==="meshCrossSections");
    assert.deepEqual(op.inputs.axisPoints,inputs.axisPoints);
  };
  await check(scene,6);
  await core.mesh.crossSections({...inputs,offset:8},{editFeature:cut.id});
  await check(scene,8);
  const archive=unzipSync(Buffer.from((await scene.save()).file.base64,"base64"));
  delete archive["scene.json"];
  const opened=(await core.scene.open(Buffer.from(zipSync(archive)).toString("base64"))).scene;
  await check(opened,8);
});

type P=[number,number];
// Side walls only. The first row of vertices lies exactly on the XY plane.
function walls(paths:P[][]) {
  const obj:string[]=[];
  let n=0;
  for (const path of paths) {
    for (const [i,[x,y]] of path.entries()){
      obj.push(`v ${x} ${y} 0`,`v ${x} ${y} 4`);
      if (i) obj.push(`f ${n-1} ${n+1} ${n+2}`,`f ${n-1} ${n+2} ${n}`);
      n+=2;
    }
  }
  return {filename:"wall.obj",format:"obj" as const,base64:Buffer.from(obj.join("\n")).toString("base64")};
}

test("Fit Geometry recovers bracket radii, straight flanges and a watertight extrusion from a section",async t=>{
  const {core,scene}=await startCore(t,"Bracket");
  const arc=(r:number):P[]=>Array.from({length:33},(_,i)=>{
    const a=(i-16)*Math.PI/64;
    return [r*Math.cos(a),r*Math.sin(a)];
  });
  const a=arc(20), b=arc(18).reverse();
  const x=20/Math.SQRT2,y=18/Math.SQRT2;
  const outline:P[]=[...a,[x,16],[22,16],[22,18],[y,18],...b,[y,-18],[22,-18],[22,-16],[x,-16],a[0]!];
  const body=(await core.mesh.import({sceneId:scene.id,...walls([outline])})).newMeshes![0]!;
  await core.mesh.crossSections({body,mode:"single",plane:scene.construction.builtin.planes.xy});
  const section=(await scene.construction.list()).planes.at(-1)!.reference;
  const sketch=await scene.sketches.create(section);
  const fit={section,mode:"auto" as const,selection:"all" as const,toleranceMm:0.01};
  const result=await sketch.fitGeometry(fit);
  assert.equal(result.curves.length,12);
  const arcs=(await sketch.state()).entities.flatMap(e=>e.geometry.type==="arc"?[e.geometry.radius]:[]).sort((a,b)=>a-b);
  assert.equal(arcs.length,2);
  near(arcs[0]!,18);
  near(arcs[1]!,20);
  await sketch.complete();
  const solid=await core.solid.extrude(await sketch.regions.only(),{length1:8,mode:"newBody"});
  const expected=2*((20**2-18**2)*(Math.PI/8+0.25)+x*(16-x)+22*2-y*(18-y));
  near(await volume(await scene.bodies.get(solid.newSolids[0]!.id)),8*expected,1e-4);
  assert.ok((await scene.timeline.replay({branch:"main",after:null})).success);
});

test("Fit Geometry interval, analytic, spline and fixed fits keep reference samples separate",async t=>{
  const {core,scene}=await startCore(t,"Saved outlines");
  const loop=(rx:number,ry:number,x:number):P[]=>Array.from({length:65},(_,i)=>{
    const a=2*Math.PI*(i%64)/64;
    return [x+rx*Math.cos(a),ry*Math.sin(a)];
  });
  const body=(await core.mesh.import({sceneId:scene.id,...walls([[[0,-1],[1,-1],[2,-1]],loop(5,5,0),loop(8,4,20)])})).newMeshes![0]!;
  await core.mesh.crossSections({body,mode:"single",plane:scene.construction.builtin.planes.xy});
  const plane=(await scene.construction.list()).planes.at(-1)!;
  assert.deepEqual(plane.contours!.map(p=>p.length),[3,65,65]);
  const s=await scene.sketches.create(plane.reference);
  const fit={section:plane.reference,toleranceMm:0.01,preview:true};
  const interval={contour:1,from:58,to:9};
  const before=await s.state();
  const auto=await s.fitGeometry({...fit,mode:"auto",toleranceMm:0.02,selection:{contour:1}});
  assert.equal(auto.curves.length,1);
  const spline=await s.fitGeometry({...fit,mode:"spline",selection:{contour:2}});
  assert.equal(spline.curves.length,1);
  near(spline.maxDeviationMm,0);
  await assert.rejects(s.fitGeometry({...fit,mode:"line",selection:{interval}}),/deviation/);
  await assert.rejects(s.fitGeometry({...fit,mode:"arc",selection:{interval:{...interval,to:700}}}));
  await assert.rejects(s.fitGeometry({...fit,mode:"circle",selection:{contour:2}}),/deviation/);
  for(const mode of ["arc","spline"] as const) {
    const result=await s.fitGeometry({...fit,mode,selection:{interval}});
    assert.equal(result.curves.length,1);
    near(result.maxDeviationMm,0);
  }
  assert.deepEqual(await s.state(),before);
  for(const [contour,mode] of (["line","circle","ellipse"] as const).entries()){
    const result=await s.fitGeometry({...fit,mode,selection:{contour},preview:false,fixed:true});
    assert.equal(result.curves.length,1);
    near(result.maxDeviationMm,0);
  }
  assert.equal((await s.state()).constraints.filter(c=>c.kind==="fix").length,3);
  await s.cancel();
});

test("Section spacing follows a renamed parameter and shrinking the set removes only surplus planes",async t=>{
  const {core,scene}=await startCore(t,"Section stack");
  const gap=await scene.parameters.add({name:"gap",unit:"mm",formula:2});
  const box=await block(core,scene,0,10);
  const body=(await core.mesh.tessellate({bodies:[box.ref]})).newMeshes![0]!;
  await core.mesh.move({sceneId:scene.id,bodies:[body],translation:[20,-5,1],rotation:[0,0,30]});
  const input={body,plane:scene.construction.builtin.planes.xy,mode:"parallel" as const,count:4,spacing:"gap",offset:1};
  const feature=await core.mesh.crossSections(input);
  assert.ok("id" in feature);
  const cuts=async()=> (await scene.construction.list()).planes.filter(p=>p.contours);
  const original=await cuts();
  assert.ok(original.every(p=>p.contours![0]!.every(([x])=>x>=14)));
  await scene.parameters.update(gap.id,{name:"pitch",formula:3});
  assert.deepEqual((await cuts()).map(p=>p.frame.origin[2]),[1,4,7,10]);
  await core.mesh.crossSections({...input,count:2,spacing:"pitch"},{editFeature:feature.id});
  assert.deepEqual((await cuts()).map(p=>p.reference),original.slice(0,2).map(p=>p.reference));
  const part=await scene.parts.apply({type:"create",name:"Plate",parent:null,objects:[box.ref.id]});
  assert.ok("id" in part);
  const plane=original[1]!.reference.id;
  await scene.parts.apply({type:"transfer",objects:[plane],destination:part.id,destinationPath:[part.id]});
  assert.equal((await scene.parts.list()).owners[plane],part.id);
});

test("Line fitting averages noise across the selected samples",async t=>{
  const {core,scene}=await startCore(t,"Noisy line");
  const body=(await core.mesh.import({sceneId:scene.id,...walls([[[0,0],[1,0.09],[2,0]]])})).newMeshes![0]!;
  await core.mesh.crossSections({body,mode:"single",plane:scene.construction.builtin.planes.xy});
  const section=(await scene.construction.list()).planes.at(-1)!.reference;
  const s=await scene.sketches.create(section);
  const fit={section,mode:"line" as const,selection:"all" as const};
  await assert.rejects(s.fitGeometry({...fit,toleranceMm:0.05}),/deviation/);
  near((await s.fitGeometry({...fit,toleranceMm:0.07})).maxDeviationMm,0.06);
  await s.cancel();
});

test("Partial previews, symmetric stacks and radial start angles", async t=>{
  const {core,scene}=await startCore(t,"Section previews");
  const box=await block(core,scene,0,10);
  const body=(await core.mesh.tessellate({bodies:[box.ref]})).newMeshes![0]!;
  const {planes:{xy,xz},axes}=scene.construction.builtin;
  const stack={body,plane:xy,mode:"parallel" as const,count:4,offset:5,spacing:4,symmetric:true};
  const preview=await core.mesh.crossSections(stack,{preview:true});
  assert.ok(preview.operation.type==="meshCrossSections");
  assert.deepEqual(preview.operation.resolved.map(p=>p.frame.origin[2]),[-1,3,7,11]);
  assert.deepEqual(preview.operation.resolved.map(p=>!!p.contours?.length),[false,true,true,false]);
  await scene.discardPreview();
  await assert.rejects(core.mesh.crossSections(stack),/misses/);
  await assert.rejects(core.mesh.crossSections({...stack,startAngle:1}));
  await core.mesh.crossSections({...stack,count:3});
  const cuts=async()=> (await scene.construction.list()).planes.filter(p=>p.contours);
  assert.deepEqual((await cuts()).map(p=>p.frame.origin[2]),[1,5,9]);
  const start=await scene.parameters.add({name:"tilt",unit:"deg",formula:15});
  await core.mesh.crossSections({body,plane:xz,axis:axes.z,mode:"radial",count:2,startAngle:"tilt",angle:30});
  await scene.parameters.update(start.id,{name:"slope",formula:20});
  assert.ok((await scene.timeline.replay({branch:"main",after:null})).success);
  near((await cuts()).at(-2)!.frame.u[1],Math.sin(20*Math.PI/180));
  near((await cuts()).at(-1)!.frame.u[1],Math.sin(50*Math.PI/180));
});
