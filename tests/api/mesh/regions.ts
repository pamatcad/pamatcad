import assert from "node:assert/strict";
import { test } from "node:test";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import { startCore } from "../../support/core.js";
import { block, circle, near } from "../../support/extrude.js";
import { holePlate, slotPlate } from "../../support/fillet.js";

test("Mesh regions survive inheritance, preview, edits and replay without changing the triangles", async t => {
  const {core,scene} = await startCore(t,"Regions");
  const box = await block(core,scene,0,10);
  const body = (await core.mesh.tessellate({bodies:[box.ref]})).newMeshes![0]!;
  const original = await scene.getProxyFor(body);
  const source = original.regions!;
  assert.equal(source.items.length,6);
  for (const g of source.items) {
    assert.equal(g.surface,"plane");
    assert.equal(g.origin,"inherited");
    assert.equal(g.count,2);
    assert.equal(g.adjacent.length,4);
    near(g.areaMm2,100);
  }
  const input = {body};
  const preview = await core.mesh.generateRegions(input,{preview:true});
  assert.ok("revision" in preview);
  assert.deepEqual(preview.affectedMeshes,[body]);
  const draft = await scene.getProxyFor(body,{preview:true,revision:preview.revision});
  assert.equal(draft.regions!.items.length,6);
  assert.ok(draft.regions!.items.every(g=>g.origin==="generated" && g.surface==="plane"));
  const regions = async () => (await scene.getProxyFor(body)).regions!;
  assert.deepEqual(await regions(),source);
  await scene.discardPreview();
  const created = await core.mesh.generateRegions({...input,method:"angular",angleDegrees:95});
  assert.ok("id" in created);
  assert.equal((await regions()).items[0]!.surface,"unknown");
  assert.equal((await regions()).items.length,1);
  await core.mesh.generateRegions(input,{editFeature:created.id});
  assert.deepEqual(await regions(),draft.regions);
  await scene.history.undo();
  assert.equal((await regions()).items.length,1);
  await scene.history.redo();
  const first=(await regions()).items[0]!;
  const opposite=source.items.find(g=>g.id!==first.id && !first.adjacent.includes(g.id))!;
  await assert.rejects(core.mesh.combineRegions({body,regions:[first.id,opposite.id]}));
  await assert.rejects(core.mesh.assignSurface({body,regions:[first.id],surface:"cone"}));
  await assert.rejects(core.mesh.generateRegions({...input,toleranceMm:0}));
  await assert.rejects(core.mesh.generateRegions({...input,body:box.ref}));
  await assert.rejects(core.mesh.createRegion({body,triangles:[9999]}));
  const triangle = source.triangleRegions.indexOf(first.id);
  await core.mesh.splitRegion({body,regions:[first.id],triangles:[triangle]});
  const split = await regions();
  assert.equal(split.items.length,7);
  const second=split.triangleRegions[triangle]!;
  const neighbors = {body,regions:[first.id,second]};
  const merging = await core.mesh.combineRegions(neighbors,{preview:true});
  assert.equal(merging.operation.type,"meshCombineRegions");
  const refit = await core.mesh.refitRegions(neighbors);
  assert.ok("id" in refit && refit.operation.type==="meshRefitRegions");
  assert.deepEqual((await regions()).triangleRegions,split.triangleRegions);
  await assert.rejects(core.mesh.combineRegions(neighbors,{editFeature:refit.id}));
  await core.mesh.combineRegions(neighbors);
  assert.equal((await regions()).items.length,6);
  await core.mesh.createRegion({body,triangles:[triangle]});
  await core.mesh.reassignTriangles({body,regions:[first.id],triangles:[triangle]});
  await core.mesh.assignSurface({body,regions:[first.id],surface:"unknown"});
  assert.equal((await regions()).items[0]!.surface,"unknown");
  await core.mesh.refitRegions({body,regions:[first.id]});
  assert.equal((await regions()).items[0]!.surface,"plane");
  await core.mesh.regenerateRegions({...input,regions:[opposite.id]});
  await assert.rejects(core.mesh.regenerateRegions({body,regions:[]}));
  const expected = [
    "meshGenerateRegions", "meshSplitRegion", "meshRefitRegions", "meshCombineRegions",
    "meshCreateRegion", "meshReassignTriangles", "meshAssignSurface", "meshRefitRegions", "meshRegenerateRegions",
  ];
  const entries = (await scene.timeline.list()).slice(-expected.length);
  assert.deepEqual(entries.map(e=>e.type),expected);
  for (const entry of entries) {
    const {operation} = await scene.features.get(entry.id);
    assert.equal(operation.type,entry.type);
    assert.ok("inputs" in operation && !("action" in operation.inputs));
  }
  const final=await regions();
  assert.equal(final.items[0]!.origin,"manual");
  assert.equal(final.items.length,6);
  assert.deepEqual((await scene.getProxyFor(body)).triangles,original.triangles);
  assert.deepEqual((await scene.getProxyFor(body)).positions,original.positions);
  assert.ok((await scene.timeline.replay({branch:(await scene.timeline.status()).branch,after:null})).success);
  assert.deepEqual(await regions(),final);
  const file=Buffer.from((await scene.save()).file.base64,"base64");
  if (process.env.PAMATCAD_TEST_RUNTIME!=="wasm") {
    const {mkdtemp, writeFile, rm}=await import("node:fs/promises");
    const {join}=await import("node:path");
    const {tmpdir}=await import("node:os");
    const {execFileSync}=await import("node:child_process");
    const dir=await mkdtemp(join(tmpdir(),"pamatcad-regions-"));
    t.after(()=>rm(dir,{recursive:true,force:true}));
    const path=join(dir,"regions.pamatcad");
    await writeFile(path,file);
    // Exercise the standalone CLI document reader on the same saved history.
    const state=execFileSync("target/debug/pamatcad",["cam",path],{
      input:JSON.stringify({method:"cam.state",params:{}}),encoding:"utf8",
    });
    assert.equal(JSON.parse(state).method,"cam.state");
  }
  const archive=unzipSync(file);
  for (const cache of [true,false]) {
    if (!cache) delete archive["scene.json"];
    const {scene:opened,rebuilt}=await core.scene.open(Buffer.from(zipSync(archive)).toString("base64"));
    assert.equal(rebuilt,!cache);
    assert.deepEqual((await opened.timeline.list()).slice(-expected.length).map(e=>e.type),expected);
    assert.deepEqual((await opened.getProxyFor({...body,sceneId:opened.id})).regions,final);
    await opened.close();
  }

  // Reproduce the earlier spelling of both the operation tags and the selected IDs.
  const legacy = JSON.parse(strFromU8(archive["document.json"]!), (key, value) => {
    if (key === "type" && expected.includes(value)) return value.replace(/Region(s?)$/, "FaceGroup$1");
    if (key === "inputs" && value?.body && value.regions) {
      value.groups = value.regions;
      delete value.regions;
    }
    return value;
  });
  archive["document.json"] = strToU8(JSON.stringify(legacy));
  const {scene:migrated} = await core.scene.open(Buffer.from(zipSync(archive)).toString("base64"));
  assert.deepEqual((await migrated.timeline.list()).slice(-expected.length).map(e=>e.type),expected);
  assert.deepEqual((await migrated.getProxyFor({...body,sceneId:migrated.id})).regions,final);
  const saved = (await migrated.save()).file.base64;
  const document = strFromU8(unzipSync(Buffer.from(saved,"base64"))["document.json"]!);
  assert.doesNotMatch(document,/mesh\w*FaceGroup/);
  const {scene:reopened} = await core.scene.open(saved);
  assert.deepEqual((await reopened.getProxyFor({...body,sceneId:reopened.id})).regions,final);
  await reopened.close();
  await migrated.close();
});

test("Remove Regions clears only the chosen mesh and retains its placement through editing and replay", async t => {
  const {core,scene} = await startCore(t,"Remove Regions");
  const solid = await block(core,scene,0,10);
  const source = (await core.mesh.tessellate({bodies:[solid.ref]})).newMeshes![0]!;
  const moved = await core.mesh.move({sceneId:scene.id,bodies:[source],copy:true,translation:[30,5,7],rotation:[0,0,90]});
  const body = moved.newMeshes![0]!;
  const inherited = (await scene.getProxyFor(source)).regions!;
  await core.mesh.generateRegions({body});
  await core.mesh.assignSurface({body,regions:[1],surface:"unknown"});
  const original = await scene.getProxyFor(body);
  assert.ok(original.regions!.items.some(g=>g.origin==="manual"));
  assert.ok(original.regions!.items.some(g=>g.origin==="generated"));
  const checkWithoutRegions = (proxy: typeof original) => {
    assert.equal(proxy.body.id,body.id);
    assert.equal(proxy.regions,undefined);
    assert.deepEqual(proxy.positions,original.positions);
    assert.deepEqual(proxy.triangles,original.triangles);
  };
  await assert.rejects(core.mesh.removeRegions({body:solid.ref}));
  await assert.rejects(core.mesh.removeRegions({body:{...body,id:"missing"}}));
  const preview = await core.mesh.removeRegions({body},{preview:true});
  assert.ok("revision" in preview && preview.operation.type==="meshRemoveRegions");
  assert.deepEqual(preview.affectedMeshes,[body]);
  checkWithoutRegions(await scene.getProxyFor(body,{preview:true,revision:preview.revision}));
  assert.deepEqual((await scene.getProxyFor(body)).regions,original.regions);
  await scene.discardPreview();
  assert.deepEqual((await scene.getProxyFor(body)).regions,original.regions);
  const removal = await core.mesh.removeRegions({body});
  assert.ok("id" in removal && removal.operation.type==="meshRemoveRegions");
  assert.deepEqual(removal.affectedMeshes,[body]);
  assert.equal((await scene.timeline.list()).at(-1)?.type,"meshRemoveRegions");
  checkWithoutRegions(await scene.getProxyFor(body));
  assert.deepEqual((await scene.getProxyFor(source)).regions,inherited);
  await assert.rejects(core.mesh.removeRegions({body}));
  await scene.history.undo();
  assert.deepEqual((await scene.getProxyFor(body)).regions,original.regions);
  await scene.history.redo();
  checkWithoutRegions(await scene.getProxyFor(body));
  await core.mesh.removeRegions({body:source},{editFeature:removal.id});
  assert.equal((await scene.getProxyFor(source)).regions,undefined);
  assert.deepEqual((await scene.getProxyFor(body)).regions,original.regions);
  await core.mesh.removeRegions({body},{editFeature:removal.id});
  assert.ok((await scene.timeline.replay({branch:(await scene.timeline.status()).branch,after:null})).success);
  checkWithoutRegions(await scene.getProxyFor(body));
  const archive = unzipSync(Buffer.from((await scene.save()).file.base64,"base64"));
  for (const cache of [true,false]) {
    if (!cache) delete archive["scene.json"];
    const {scene:opened,rebuilt} = await core.scene.open(Buffer.from(zipSync(archive)).toString("base64"));
    assert.equal(rebuilt,!cache);
    const restored = {...body,sceneId:opened.id};
    checkWithoutRegions(await opened.getProxyFor(restored));
    assert.deepEqual((await opened.getProxyFor({...source,sceneId:opened.id})).regions,inherited);
    await core.mesh.generateRegions({body:restored});
    assert.equal((await opened.getProxyFor(restored)).regions?.items.length,6);
    await opened.close();
  }
});

test("Mesh regions open legacy selections with the matching dedicated command",async t=>{
  const {core,scene}=await startCore(t,"Legacy regions");
  const box=await block(core,scene,0,10);
  const body=(await core.mesh.tessellate({bodies:[box.ref]})).newMeshes![0]!;
  const old=await core.mesh.regions({body,action:"generate",regions:[1]});
  assert.ok("id" in old && old.operation.type==="meshRegions");
  const {scene:opened}=await core.scene.open((await scene.save()).file.base64);
  const restored={...body,sceneId:opened.id};
  const before=(await opened.getProxyFor(restored)).regions;
  await assert.rejects(core.mesh.generateRegions({body:restored},{editFeature:old.id}));
  const edited=await core.mesh.regenerateRegions({body:restored,regions:[1]},{editFeature:old.id});
  assert.ok("id" in edited && edited.id===old.id);
  assert.equal(edited.operation.type,"meshRegenerateRegions");
  assert.equal((await opened.timeline.list()).at(-1)?.type,edited.operation.type);
  assert.deepEqual((await opened.getProxyFor(restored)).regions,before);
});

test("Region detection recovers through holes, slot arcs and countersinks from triangles alone",async t=>{
  const {core}=await startCore(t,"Round regions");
  for (const build of [holePlate,slotPlate]) {
    const {scene,ref}=await build(core);
    if(build===holePlate) {
      const proxy=await scene.getProxyFor(ref);
      const edge=proxy.edges.find(e=>e.closed && proxy.edgePoints[e.firstPoint*3+2]!>4.9)!.edge;
      await core.solid.chamfer([{edge}],{type:"equalDistance",distance:0.5},{edgeScope:"selectedEdges"});
    }
    const tess=(await core.mesh.tessellate({bodies:[ref]})).newMeshes![0]!;
    const inherited=(await scene.getProxyFor(tess)).regions!;
    assert.equal(inherited.items.filter(g=>g.surface==="cylinder").length,build===holePlate?4:2);
    for(const format of ["stl","obj","3mf"] as const) {
      const file=await scene.export({format,bodies:[ref]});
      const fresh=await core.scene.create(format);
      const body=(await core.mesh.import({sceneId:fresh.id,filename:"plate."+format,format,
        base64:Buffer.from(file.bytes).toString("base64")})).newMeshes![0]!;
      assert.equal((await fresh.getProxyFor(body)).regions,undefined);
      await core.mesh.regions({body,action:"generate"});
      const result=(await fresh.getProxyFor(body)).regions!;
      const cylinders=result.items.filter(g=>g.surface==="cylinder");
      assert.equal(cylinders.length,build===holePlate?4:2,format+" "+result.items.map(g=>g.surface+":"+g.count));
      for(const wall of cylinders){
        near(wall.radius!,3,1e-4);
        near(Math.abs(wall.axis![2]),1,1e-5);
        assert.ok(wall.maxErrorMm!<1e-4);
        assert.equal(wall.circles.length,2);
        near(wall.circles[0]!.sweepDegrees,build===holePlate?360:180,1e-3);
      }
      if(build===holePlate) {
        const cone=result.items.filter(g=>g.surface==="cone");
        assert.equal(cone.length,1,format+" "+result.items.map(g=>g.surface+":"+g.count));
        near(Math.abs(cone[0]!.halfAngleDegrees!),45,1e-3);
      }
      await core.mesh.regions({body,action:"generate",recognition:"aggressive"});
      const aggressive=(await fresh.getProxyFor(body)).regions!;
      assert.equal(aggressive.items.filter(g=>g.surface==="cylinder").length,cylinders.length,format+" aggressive cylinders");
      assert.equal(aggressive.items.filter(g=>g.surface==="cone").length,build===holePlate?1:0,format+" aggressive cones");
      const moved=await core.mesh.move({sceneId:fresh.id,bodies:[body],copy:true,translation:[0,0,10],rotation:[90,0,0]});
      const movedRegions=(await fresh.getProxyFor(moved.newMeshes![0]!)).regions!;
      assert.deepEqual(movedRegions.triangleRegions,aggressive.triangleRegions);
      near(Math.abs(movedRegions.items.find(g=>g.surface==="cylinder")!.axis![1]),1);
      await core.mesh.simplify({body,targetPolygons:100,mode:"adaptive",preserveBoundaries:true,preserveSharpEdges:false,featureAngle:45});
      assert.equal((await fresh.getProxyFor(body)).regions,undefined);
      await fresh.close();
    }
    await scene.close();
  }
});

test("Region detection separates a tangent edge round from the flats and both counterbore walls", async t=>{
  const {core,scene}=await startCore(t,"Rounded block");
  const {ref}=await block(core,scene,0,10);
  const edge=(await scene.getProxyFor(ref)).edges[0]!.edge;
  await core.solid.fillet([edge],{radius:1});
  await core.solid.extrude((await circle(scene,1.5,[5,5])).profile,{length1:10,mode:"cut"});
  await core.solid.extrude((await circle(scene,3,[5,5])).profile,{length1:2,mode:"cut"});
  const file=await scene.export({format:"stl",bodies:[ref]});
  const body=(await core.mesh.import({sceneId:scene.id,filename:"round.stl",format:"stl",
    base64:Buffer.from(file.bytes).toString("base64")})).newMeshes![0]!;
  await core.mesh.regions({body,action:"generate"});
  const regions=(await scene.getProxyFor(body)).regions!.items;
  const walls=regions.filter(g=>g.surface==="cylinder").sort((a,b)=>a.radius!-b.radius!);
  assert.equal(walls.length,3,regions.map(g=>g.surface+":"+g.count).join(", "));
  assert.equal(regions.filter(g=>g.surface==="plane").length,7);
  for (const [i,r] of [1,1.5,3].entries()) {
    near(walls[i]!.radius!,r,1e-4);
    assert.equal(walls[i]!.circles.length,2);
    for (const arc of walls[i]!.circles) near(arc.sweepDegrees,i===0?90:360,1e-3);
  }
});

test("Region detection recovers rounded hole and slot rims and separates intersecting rounds on tilted STL", async t=>{
  const {core,scene:base}=await startCore(t,"Rounded corners");
  for (const shape of ["hole","slot","box"] as const) {
    const {scene,ref}=shape==="box" ? {scene:base,...await block(core,base,0,10)} :
      await (shape==="hole"?holePlate:slotPlate)(core);
    const p=await scene.getProxyFor(ref);
    const edges=p.edges.filter(e=>{
      if (shape==="box") return true;
      const start=e.firstPoint*3, end=(e.firstPoint+e.pointCount-1)*3;
      // Round both lips of one hole, or the four segments of the upper slot rim.
      if (shape==="hole") return e.closed && p.edgePoints[start]!<0 && p.edgePoints[start+1]!<0;
      return p.edgePoints[start+2]!>4.99 && p.edgePoints[end+2]!>4.99 &&
        Math.abs(p.edgePoints[start]!+8)<4 && Math.abs(p.edgePoints[start+1]!)<7;
    });
    assert.equal(edges.length,shape==="box"?12:shape==="slot"?4:2);
    await core.solid.fillet(edges.map(e=>e.edge),{radius:shape==="box"?1:0.5});
    const tess=(await core.mesh.tessellate({bodies:[ref]})).newMeshes![0]!;
    const source=(await scene.getProxyFor(tess)).regions!;
    const rims=source.items.filter(g=>g.surface==="torus");
    assert.equal(rims.length,shape==="box"?0:2);
    for (const rim of rims) near(rim.minorRadius!,0.5);

    // STL removes all surface metadata. Rotate before float32 quantization to
    // exercise skinny triangles whose normals have lost precision.
    const bytes=Buffer.from((await scene.export({bodies:[ref],format:"stl"})).bytes);
    for(let i=84;i<bytes.length;i+=50) {
      for(let j=i;j<i+48;j+=12) {
        const x=bytes.readFloatLE(j),y=bytes.readFloatLE(j+4),z=bytes.readFloatLE(j+8);
        const v=0.8*y-0.6*z;
        bytes.writeFloatLE(0.6*x-0.8*v,j);
        bytes.writeFloatLE(0.8*x+0.6*v,j+4);
        bytes.writeFloatLE(0.6*y+0.8*z,j+8);
      }
    }
    const body=(await core.mesh.import({sceneId:scene.id,filename:shape+".stl",format:"stl",
      base64:bytes.toString("base64")})).newMeshes![0]!;
    const regions=async()=>(await scene.getProxyFor(body)).regions!;
    for (const recognition of ["conservative","aggressive"] as const) {
      await core.mesh.regions({body,action:"generate",recognition});
      const result=await regions();
      assert.equal(result.items.length,source.items.length,shape+" "+recognition);
      assert.deepEqual(result.triangleRegions,source.triangleRegions);
      for (const original of source.items) {
        const g=result.items.find(r=>r.id===original.id)!;
        assert.equal(g.surface,original.surface==="sphere"?"smooth":original.surface);
        assert.deepEqual(g.adjacent,original.adjacent);
        if (g.surface==="smooth") {
          assert.equal(g.radius,null);
          assert.equal(g.maxErrorMm,null);
        } else if (g.surface==="torus") {
          near(g.radius!,3.5,1e-4);
          near(g.minorRadius!,0.5,1e-4);
          assert.ok(g.maxErrorMm!<1e-4);
          near(Math.abs(g.axis![2]),0.8,1e-4);
        }
      }
      await core.mesh.regions({body,action:"generate",recognition,detectCurvedSurfaces:true});
      const detected=await regions();
      assert.deepEqual(detected.triangleRegions,source.triangleRegions);
      assert.deepEqual(detected.items.map(g=>g.surface),source.items.map(g=>g.surface));
      for (const corner of detected.items.filter(g=>g.surface==="sphere")) {
        near(corner.radius!,1,1e-4);
        assert.ok(corner.maxErrorMm!<1e-4);
        assert.equal(corner.axis,null);
      }
    }
    if (shape==="box") {
      const sphere=source.items.find(g=>g.surface==="sphere")!;
      await core.mesh.regions({body,action:"refit",regions:[sphere.id]});
      const corner=(await regions()).items.find(g=>g.id===sphere.id)!;
      assert.equal(corner.surface,"sphere");
      near(corner.radius!,1,1e-4);
    }
    if (rims.length) {
      await core.mesh.regions({body,action:"refit",regions:rims.map(g=>g.id)});
      const moved=await core.mesh.move({sceneId:scene.id,bodies:[body],copy:true,translation:[2,4,6],rotation:[90,0,0]});
      const copy=(await scene.getProxyFor(moved.newMeshes![0]!)).regions!;
      for (const rim of rims) {
        const g=copy.items.find(r=>r.id===rim.id)!;
        assert.equal(g.surface,"torus");
        near(g.minorRadius!,0.5,1e-4);
        near(Math.abs(g.axis![1]),0.8,1e-4);
      }
    }
    if (scene!==base) await scene.close();
  }
});

test("Curved surface detection joins subdivided strips and the uneven corner between them", async t=>{
  const {core,scene}=await startCore(t,"Uneven rounds");
  // An octant with three tangent extruded rounds and three flats. The small
  // radial variation prevents exact sphere and cylinder fits. Split each
  // corner triangle into three coplanar pieces to vary the mesh density.
  const obj=["o Corner"], indices=new Map<string,number>(), expected:number[]=[];
  const vertex=(p:number[])=>{
    const key=p.join(" ");
    if (!indices.has(key)) {
      indices.set(key,indices.size+1);
      obj.push("v "+key);
    }
    return indices.get(key)!;
  };
  const triangle=(g:number,a:number[],b:number[],c:number[])=>{
    obj.push("f "+[a,b,c].map(vertex).join(" "));
    expected.push(g);
  };
  const arc=(p:number[])=>{
    const d=Math.hypot(...p);
    const r=1+0.02*(p[0]!*p[1]!+p[1]!*p[2]!+p[2]!*p[0]!)/(d*d);
    return p.map(v=>v*r/d);
  };
  const n=8, levels=[0,-1.7,-3.9,-8];
  for(let axis=0;axis<3;axis++) {
    const side=(axis+1)%3, up=(axis+2)%3;
    const strip=(u:number,v:number)=>{
      const p=[0,0,0];
      p[side]=n-v;
      p[up]=v;
      const point=arc(p);
      point[axis]=levels[u]!;
      return point;
    };
    const flat=(u:number,v:number)=>{
      const point=[1,1,1];
      point[side]=levels[u]!;
      point[up]=levels[v]!;
      return point;
    };
    for (const point of [strip,flat]) {
      const g=axis*2+(point===strip?1:2);
      for(let u=0;u<levels.length-1;u++) for(let v=0;v<(point===strip?n:levels.length-1);v++) {
        const a=point(u,v),b=point(u+1,v),c=point(u+1,v+1),d=point(u,v+1);
        triangle(g,a,b,c);
        triangle(g,a,c,d);
      }
    }
  }
  const corner=(u:number,v:number)=>arc([n-u-v,u,v]);
  const subdivide=(a:number[],b:number[],c:number[])=>{
    const m=a.map((x,i)=>(x+b[i]!+c[i]!)/3);
    triangle(7,a,b,m);
    triangle(7,b,c,m);
    triangle(7,c,a,m);
  };
  for(let u=0;u<n;u++) for(let v=0;v<n-u;v++) {
    subdivide(corner(u,v),corner(u+1,v),corner(u,v+1));
    if (u+v+1<n) subdivide(corner(u+1,v),corner(u+1,v+1),corner(u,v+1));
  }
  const body=(await core.mesh.import({sceneId:scene.id,filename:"corner.obj",format:"obj",
    base64:Buffer.from(obj.join("\n")).toString("base64")})).newMeshes![0]!;
  const generate={body,action:"generate" as const};
  const current=async()=>(await scene.getProxyFor(body)).regions!;
  await core.mesh.regions(generate);
  const original=await current();
  assert.ok(original.items.length>7);
  await core.mesh.regions({...generate,detectCurvedSurfaces:false});
  assert.deepEqual(await current(),original);
  const curved={...generate,detectCurvedSurfaces:true};
  const preview=await core.mesh.regions(curved,{preview:true});
  assert.ok("revision" in preview);
  const result=(await scene.getProxyFor(body,{preview:true,revision:preview.revision})).regions!;
  assert.deepEqual(await current(),original);
  assert.deepEqual(result.items.map(g=>g.surface),["smooth","plane","smooth","plane","smooth","plane","smooth"]);
  assert.deepEqual(result.triangleRegions,expected);
  await scene.discardPreview();
  for (const override of [{smoothnessAngleDegrees:10},{curvatureTolerancePercent:15},{mergeSensitivity:10}]) {
    const trial=await core.mesh.regions({...curved,...override},{preview:true});
    assert.ok("revision" in trial);
    const draft=(await scene.getProxyFor(body,{preview:true,revision:trial.revision})).regions!;
    assert.ok(draft.items.length>7,JSON.stringify(override));
    // Stricter settings may subdivide a round. A strip must not attach to
    // a different round or to the corner by way of a smaller neighbor.
    const regions=new Map<number,number>();
    draft.triangleRegions.forEach((g,i)=>{
      if (!regions.has(g)) regions.set(g,expected[i]!);
      assert.equal(regions.get(g),expected[i],JSON.stringify(override));
    });
    await scene.discardPreview();
  }
  for (const invalid of [{smoothnessAngleDegrees:-1},{smoothnessAngleDegrees:91},
    {curvatureTolerancePercent:101},{curvatureTolerancePercent:-1},{mergeSensitivity:-1},{mergeSensitivity:101}]) {
    await assert.rejects(core.mesh.regions({...curved,...invalid}));
  }
  await assert.rejects(core.mesh.regions({...generate,mergeSensitivity:70}));
  await assert.rejects(core.mesh.regions({...generate,detectCurvedSurfaces:false,curvatureTolerancePercent:20}));
  assert.deepEqual(await current(),original);
  const tuned={...curved,smoothnessAngleDegrees:25,curvatureTolerancePercent:65,mergeSensitivity:75};
  const applied=await core.mesh.regions(tuned);
  assert.ok("id" in applied && applied.operation.type==="meshRegions");
  assert.equal(applied.operation.inputs.smoothnessAngleDegrees,25);
  assert.equal(applied.operation.inputs.curvatureTolerancePercent,65);
  assert.equal(applied.operation.inputs.mergeSensitivity,75);
  assert.deepEqual(await current(),result);
  await core.mesh.regions({...curved,mergeSensitivity:0},{editFeature:applied.id});
  assert.ok((await current()).items.length>7);
  await core.mesh.regions(curved,{editFeature:applied.id});
  assert.deepEqual(await current(),result);
  const selected=await core.mesh.regions({...tuned,regions:[7]});
  assert.ok("id" in selected);
  const local=await current();
  assert.equal(local.items.length,7);
  assert.deepEqual(local.triangleRegions,expected.map(id=>id===7?8:id));
  const file=await scene.save();
  const {scene:opened}=await core.scene.open(file.file.base64);
  const saved=await opened.features.get(selected.id);
  assert.ok(saved.operation.type==="meshRegions");
  assert.equal(saved.operation.inputs.smoothnessAngleDegrees,25);
  assert.equal(saved.operation.inputs.curvatureTolerancePercent,65);
  assert.equal(saved.operation.inputs.mergeSensitivity,75);
  assert.deepEqual((await opened.getProxyFor({...body,sceneId:opened.id})).regions,local);
  assert.ok((await opened.timeline.replay({branch:(await opened.timeline.status()).branch,after:null})).success);
  assert.deepEqual((await opened.getProxyFor({...body,sceneId:opened.id})).regions,local);
  await opened.close();
  await assert.rejects(core.mesh.regions({...curved,method:"angular"}));
});

test("Region detection distinguishes an ambiguous prism, refits a selected wall and rejects stale picks", async t=>{
  const {core,scene}=await startCore(t,"Coarse prism");
  const sketch=await scene.sketches.create(scene.construction.builtin.planes.xy);
  const corners=Array.from({length:12},(_,i):[number,number]=>[10*Math.cos(i*Math.PI/6),10*Math.sin(i*Math.PI/6)]);
  for(let i=0;i<corners.length;i++) await sketch.primitives.add("line",{from:corners[i]!,to:corners[(i+1)%12]!});
  await sketch.complete();
  const solid=await core.solid.extrude(await sketch.regions.only(),{length1:8});
  const body=(await core.mesh.tessellate({bodies:solid.newSolids})).newMeshes![0]!;
  const regions=async()=>(await scene.getProxyFor(body)).regions!.items;
  await core.mesh.regions({body,action:"generate"});
  assert.equal((await regions()).length,14);
  assert.ok((await regions()).every(g=>g.surface==="plane"));
  const old=await core.mesh.regions({body,action:"assign",regions:[1],surface:"plane"},{preview:true});
  assert.ok(old.operation.type==="meshRegions" && old.operation.inputs.inputKey);
  const stale=old.operation.inputs;
  await scene.discardPreview();
  await core.mesh.regions({body,action:"generate",recognition:"aggressive"});
  assert.equal((await regions()).length,3);
  const wall=(await regions()).find(g=>g.surface==="cylinder")!;
  near(wall.radius!,10);
  await assert.rejects(core.mesh.regions(stale),/changed/);
  await core.mesh.regions({body,action:"generate",regions:[wall.id],recognition:"conservative"});
  assert.equal((await regions()).length,14);
  const sides=(await regions()).filter(g=>Math.abs(g.axis![2])<0.1).map(g=>g.id);
  assert.equal(sides.length,12);
  await core.mesh.regions({body,action:"combine",regions:sides});
  await core.mesh.regions({body,action:"assign",regions:[Math.min(...sides)],surface:"cylinder"});
  near((await regions()).find(g=>g.surface==="cylinder")!.radius!,10);
});
