import assert from "node:assert/strict";
import { test } from "node:test";
import { readFile } from "node:fs/promises";
import { CoreError, type FaceRef, type ExtrudeParameters, type ExtrudeFeature } from "@pamatcad/sdk";
import { startCore } from "../../../support/core.js";
import { circle, rectangle, near, volume } from "../../../support/extrude.js";

test("inward taper ends at the analytical cone apex and cannot reach a later body", async t => {
  const {core,scene} = await startCore(t,"trimmed-cone");
  const {profile,edge} = await circle(scene,5);
  for (const angle of [-20,-30,-45]) {
    const feature = await core.solid.extrude(profile,{length1:15,taperAngle1:angle,mode:"newBody"});
    const body = await scene.bodies.get(feature.newSolids[0]!.id);
    const height = 5 / Math.tan(-angle*Math.PI/180);
    near(await volume(body),Math.PI*25*height/3,1e-6);
    assert.deepEqual(await feature.faces.endCap1({profile}).all(),[]);
    const proxy = await scene.getProxyFor(feature.newSolids[0]!);
    const z = Array.from(proxy.positions).filter((_,i)=>i%3===2);
    near(Math.max(...z),height,1e-5);
    const sides = await feature.faces.sideFaces1({profile,edge}).all();assert.ok(sides.length);
    for (const face of sides) assert.equal((await body.faces.properties(face)).surface,"cone");
  }
  const target = await rectangle(scene,[-20,-20],[20,20]);
  const box = await core.solid.extrude(target.profile,{start:{type:"offset",offset:10},length1:5,mode:"newBody"});
  const before = await scene.timeline.list(), revisions = await scene.bodies.revisions();
  for (const extent of ["closest","touch","intersect","farthest"] as const) for (const preview of [true,false]) {
    await assert.rejects(core.solid.extrude(profile,{taperAngle1:-45,extent1:{type:"toObject",body:box.newSolids[0]!,extent},mode:"newBody"},{preview}),
      e=>e instanceof CoreError && e.details?.code==="INVALID_PARAMETER");
    assert.deepEqual(await scene.timeline.list(),before);assert.deepEqual(await scene.bodies.revisions(),revisions);
  }
});

for (const plane of ["xy","xz","yz"] as const) test(`trimmed fit spline on ${plane} preserves patches through replay and save`, async t => {
  const {core,scene} = await startCore(t,"trimmed-spline");
  const saved:{id:string;mass:number;faces:{ref:FaceRef;area:number}[]}[]=[];
  for (const hole of [false,true]) {
    const sketch = await scene.sketches.create(scene.construction.builtin.planes[plane]);
    const spline = await sketch.primitives.add("spline",{points:[[10,0],[0,8],[-10,0],[0,-8]],fit:true,closed:true});
    const inner = hole ? await sketch.primitives.add("circle",{center:[0,0],diameter:4}) : null;
    await sketch.complete();
    const profile = hole ? (await sketch.getProxy()).regions.find(r=>r.holes.length===1)!.region : await sketch.regions.only();
    for (const angle of [-20,-30,-45,25]) {
      const parameters:ExtrudeParameters = {length1:angle===-30?-15:15,taperAngle1:angle,mode:"newBody",
        ...(angle===-45?{type:"twoSides",length2:15,taperAngle2:25}:{})};
      const before = await scene.timeline.list();
      const preview = await core.solid.extrude(profile,parameters,{preview:true});
      assert.deepEqual(await scene.timeline.list(),before);
      const feature = await core.solid.extrude(profile,parameters), body = await scene.bodies.get(feature.newSolids[0]!.id);
      const mass = await volume(body);near(mass,preview.newSolidProperties[0]!.volume.value);
      const cap = await feature.faces.endCap1({profile}).all();
      assert.equal(cap.length,angle===25 || angle===-20&&!hole ? 1 : 0);
      for (const edge of [spline.curves[0]!,...(inner?[inner.curves[0]!]:[])]) {
        assert.ok((await feature.faces.sideFaces1({profile,edge}).all()).length);
        if (angle===-45) assert.ok((await feature.faces.sideFaces2({profile,edge}).all()).length);
      }
      const faces=[];
      for (const ref of await body.faces.all()) faces.push({ref,area:(await body.faces.properties(ref)).areaMm2});
      assert.equal(new Set(faces.map(f=>JSON.stringify(f.ref))).size,faces.length);
      const proxy=await scene.getProxyFor(feature.newSolids[0]!);assert.ok(proxy.triangles.length);
      saved.push({id:body.id,mass,faces});
    }
  }
  await scene.cache.configure(0);const status=await scene.timeline.status();
  await scene.timeline.replay({branch:status.branch,after:null});
  for (const item of saved) {
    const body=await scene.bodies.get(item.id);near(await volume(body),item.mass);
    for(const face of item.faces)near((await body.faces.properties(face.ref)).areaMm2,face.area);
  }
  const opened=await core.scene.open((await scene.save()).file.base64);
  for (const item of saved) {
    const body=await opened.scene.bodies.get(item.id);near(await volume(body),item.mass);
    for(const face of item.faces)near((await body.faces.properties({...face.ref,sceneId:opened.scene.id})).areaMm2,face.area);
  }
  await opened.scene.close();
});

test("saved spline taper ignores intersections outside trimmed faces",async t=>{
  const {core}=await startCore(t,"trimmed-surface-validation");
  const archive=await readFile("tests/api/solid/extrude/fixtures/complex-shapes.pamatcad");
  const {scene}=await core.scene.open(archive.toString("base64"));
  const sketch=await scene.sketches.get("sketch-9");
  const profile=(await sketch.regions.all()).find(r=>r.id==="region/spline21@15:-1/spline21@16:-1/spline21@17:-1");
  assert.ok(profile);
  const edge={sceneId:scene.id,sketchId:sketch.id,id:"spline21"};
  const base=await core.solid.extrude(profile,{length1:1,mode:"newBody"});
  const baseBody=await scene.bodies.get(base.newSolids[0]!.id);
  const original=await baseBody.faces.properties(await base.faces.startCap({profile})!.only());
  const saved:{id:string;mass:number;faces:{ref:FaceRef;area:number}[]}[]=[];
  let previousArea=original.areaMm2,previousVolume=Infinity;
  for(const [angle,expectedVolume] of [
    [-14,1154.798559506061],[-15,1138.520212487407],[-16,1122.194298860919],
    [-17,1105.419493433850],[-18,1088.734311792042],[-20,1055.837313980235],
  ] as const){
    const parameters={length1:5,taperAngle1:angle,mode:"newBody" as const};
    const timeline=await scene.timeline.list(),revisions=await scene.bodies.revisions();
    for(let repeat=0;repeat<2;repeat++){
      const preview=await core.solid.extrude(profile,parameters,{preview:true});
      near(preview.newSolidProperties[0]!.volume.value,expectedVolume);
      const proxy=await scene.getProxyFor(preview.newSolids[0]!,{preview:true,revision:preview.revision});
      assert.ok(proxy.triangles.length);
      assert.ok(proxy.positions.every(Number.isFinite));
      await scene.discardPreview();
      assert.deepEqual(await scene.timeline.list(),timeline);
      assert.deepEqual(await scene.bodies.revisions(),revisions);
    }
    const feature:ExtrudeFeature=await core.solid.extrude(profile,parameters);
    const body=await scene.bodies.get(feature.newSolids[0]!.id);
    const mass=await volume(body);near(mass,expectedVolume);assert.ok(mass<previousVolume);previousVolume=mass;
    const start=await feature.faces.startCap({profile})!.only(),end=await feature.faces.endCap1({profile}).only();
    const a=await body.faces.properties(start),b=await body.faces.properties(end);
    near(a.areaMm2,original.areaMm2);
    for(let i=0;i<3;i++)near(a.centroid[i]!,original.centroid[i]!);
    near(b.centroid[1],-20);assert.ok(b.areaMm2>0 && b.areaMm2<previousArea);previousArea=b.areaMm2;
    const sides=await feature.faces.sideFaces1({profile,edge}).all();assert.ok(sides.length);
    const faces=[];
    for(const ref of await body.faces.all()){
      const area=(await body.faces.properties(ref)).areaMm2;assert.ok(area>0);faces.push({ref,area});
    }
    assert.deepEqual(new Set(faces.map(f=>JSON.stringify(f.ref))),new Set([start,end,...sides].map(f=>JSON.stringify(f))));
    saved.push({id:body.id,mass,faces});
  }
  await scene.cache.configure(0);const status=await scene.timeline.status();
  await scene.timeline.replay({branch:status.branch,after:null});
  for(const item of saved){
    const body=await scene.bodies.get(item.id);near(await volume(body),item.mass);
    for(const face of item.faces)near((await body.faces.properties(face.ref)).areaMm2,face.area);
  }
  const opened=await core.scene.open((await scene.save()).file.base64);
  for(const item of saved){
    const body=await opened.scene.bodies.get(item.id);near(await volume(body),item.mass);
    for(const face of item.faces)near((await body.faces.properties({...face.ref,sceneId:opened.scene.id})).areaMm2,face.area);
  }
  await opened.scene.close();await scene.close();
});

test("a closing hole retains sharp square corners and its surviving source faces",async t=>{
  const {core,scene}=await startCore(t,"trimmed-square-hole");
  const sketch=await scene.sketches.create(scene.construction.builtin.planes.xy);
  const square=await sketch.primitives.add("rectangle",{from:[-10,-10],to:[10,10]});
  const hole=await sketch.primitives.add("circle",{center:[0,0],diameter:4});await sketch.complete();
  const profile=(await sketch.getProxy()).regions.find(r=>r.holes.length===1)!.region;
  for (const angle of [25]) {
    const slope=Math.tan(angle*Math.PI/180),height=15;
    const feature=await core.solid.extrude(profile,{length1:height,taperAngle1:angle,mode:"newBody"});
    const body=await scene.bodies.get(feature.newSolids[0]!.id);
    const expected=400*height+40*slope*height**2+4/3*slope**2*height**3-Math.PI*4*(2/slope)/3;
    near(await volume(body),expected,1e-5);
    near((await body.faces.properties(await feature.faces.endCap1({profile}).only())).areaMm2,(20+2*height*slope)**2,1e-5);
    for(const edge of square.curves)assert.equal((await feature.faces.sideFaces1({profile,edge}).all()).length,1);
    assert.ok((await feature.faces.sideFaces1({profile,edge:hole.curves[0]!}).all()).length);
    assert.ok((await scene.getProxyFor(feature.newSolids[0]!)).triangles.length);
  }
});

test("positive concave taper trims intersecting patches and supports Boolean joins",async t=>{
  const {core,scene}=await startCore(t,"trimmed-concave");
  const sketch=await scene.sketches.create(scene.construction.builtin.planes.xy);
  const spline=await sketch.primitives.add("spline",{points:[[10,0],[6,5],[0,2],[-6,5],[-10,0],[-6,-8],[0,-10],[6,-8]],fit:true,closed:true});
  await sketch.complete();const profile=await sketch.regions.only();
  const base=await core.solid.extrude(profile,{length1:-2,mode:"newBody"}),body=await scene.bodies.get(base.newSolids[0]!.id);
  const before=await volume(body);
  const preview=await core.solid.extrude(profile,{length1:15,taperAngle1:25,mode:"newBody"},{preview:true});
  const joined=await core.solid.extrude(profile,{length1:15,taperAngle1:25,mode:"join",targets:[body]});
  assert.equal(joined.affectedSolids[0]!.id,body.id);
  near((await volume(body))/(before+preview.newSolidProperties[0]!.volume.value),1,0.002);
  const sides=await joined.faces.sideFaces1({profile,edge:spline.curves[0]!}).all();assert.ok(sides.length>1);
  const selected=[];for(const ref of sides)selected.push({ref,area:(await body.faces.properties(ref)).areaMm2});
  assert.ok((await scene.getProxyFor(base.newSolids[0]!)).triangles.length);
  await scene.cache.configure(0);const status=await scene.timeline.status();await scene.timeline.replay({branch:status.branch,after:null});
  for(const face of selected)near((await body.faces.properties(face.ref)).areaMm2,face.area);
});

test("ellipse taper past the curvature limit matches an independent eroded section",async t=>{
  const {core,scene}=await startCore(t,"trimmed-ellipse-accuracy");
  const sketch=await scene.sketches.create(scene.construction.builtin.planes.xy);
  await sketch.primitives.add("ellipse",{center:[0,0],major:10,minor:6});await sketch.complete();
  const profile=await sketch.regions.only();
  const feature=await core.solid.extrude(profile,{length1:15,taperAngle1:-15,mode:"newBody"});
  const body=await scene.bodies.get(feature.newSolids[0]!.id);
  const offset=15*Math.tan(15*Math.PI/180);assert.ok(offset>6*6/10);
  // Erosion of a convex ellipse is the intersection of its translated support
  // half-planes, including the region where the raw parallel curve folds.
  let polygon:[number,number][]=[[-10,-6],[10,-6],[10,6],[-10,6]];
  for(let i=0;i<2048;i++){
    const angle=i*2*Math.PI/2048,nx=Math.cos(angle),ny=Math.sin(angle),limit=Math.hypot(10*nx,6*ny)-offset;
    const clipped:[number,number][]=[];
    for(let j=0;j<polygon.length;j++){
      const a=polygon[j]!,b=polygon[(j+1)%polygon.length]!,da=a[0]*nx+a[1]*ny-limit,db=b[0]*nx+b[1]*ny-limit;
      if(da<=0)clipped.push(a);
      if((da<0)!==(db<0)){const f=da/(da-db);clipped.push([a[0]+f*(b[0]-a[0]),a[1]+f*(b[1]-a[1])]);}
    }
    polygon=clipped;
  }
  const area=Math.abs(polygon.reduce((sum,a,i)=>{const b=polygon[(i+1)%polygon.length]!;return sum+a[0]*b[1]-a[1]*b[0];},0))/2;
  const cap=await body.faces.properties(await feature.faces.endCap1({profile}).only());
  near(cap.areaMm2/area,1,1e-4);
});

test("a shrinking spline ring can split its end section into separate caps",async t=>{
  const {core,scene}=await startCore(t,"trimmed-split-section");
  const sketch=await scene.sketches.create(scene.construction.builtin.planes.xy);
  await sketch.primitives.add("spline",{points:[[10,0],[0,8],[-10,0],[0,-8]],fit:true,closed:true});
  await sketch.primitives.add("circle",{center:[0,0],diameter:4});await sketch.complete();
  const profile=(await sketch.getProxy()).regions.find(r=>r.holes.length===1)!.region;
  const feature=await core.solid.extrude(profile,{length1:10,taperAngle1:-20,mode:"newBody"});
  const body=await scene.bodies.get(feature.newSolids[0]!.id),caps=await feature.faces.endCap1({profile}).all();
  assert.equal(caps.length,2);
  assert.notDeepEqual(caps[0],caps[1]);
  for(const cap of caps){const p=await body.faces.properties(cap);assert.ok(p.areaMm2>0);near(p.centroid[2],10);}
  assert.ok((await scene.getProxyFor(feature.newSolids[0]!)).triangles.length);
  await scene.cache.configure(0);const status=await scene.timeline.status();await scene.timeline.replay({branch:status.branch,after:null});
  for(const cap of caps)near((await body.faces.properties(cap)).centroid[2],10);
});


test("saved crossing fit spline trims curved corners from five degrees",async t=>{
  const {core}=await startCore(t,"saved-crossing-taper");
  const archive=await readFile("tests/api/solid/extrude/fixtures/crossing-fit-spline.pamatcad");
  const {scene}=await core.scene.open(archive.toString("base64"));
  const sketch=await scene.sketches.get("sketch-2"),profiles=await sketch.regions.all();
  assert.equal(profiles.length,2);
  const edge={sceneId:scene.id,sketchId:sketch.id,id:"spline9"};
  const saved:{id:string;mass:number;faces:{ref:FaceRef;area:number}[]}[]=[];
  for(const profile of profiles){
    const base=await core.solid.extrude(profile,{length1:1,mode:"newBody"});
    const baseBody=await scene.bodies.get(base.newSolids[0]!.id);
    const baseFace=await baseBody.faces.properties(await base.faces.startCap({profile})!.only());
    const cases:ExtrudeParameters[]=[5,15,25,45].map(taperAngle1=>({length1:15,taperAngle1,mode:"newBody"}));
    cases.push({length1:-15,taperAngle1:5,mode:"newBody"},
      {type:"twoSides",length1:15,length2:8,taperAngle1:5,taperAngle2:15,mode:"newBody"});
    for(const parameters of cases){
      const timeline=await scene.timeline.list(),revisions=await scene.bodies.revisions();
      const preview=await core.solid.extrude(profile,parameters,{preview:true});
      assert.deepEqual(await scene.timeline.list(),timeline);assert.deepEqual(await scene.bodies.revisions(),revisions);
      const feature=await core.solid.extrude(profile,parameters),body=await scene.bodies.get(feature.newSolids[0]!.id);
      const mass=await volume(body);near(mass,preview.newSolidProperties[0]!.volume.value);
      const cap=await body.faces.properties(await feature.faces.endCap1({profile}).only());
      near(cap.centroid[1],parameters.length1===-15?15:-15);
      assert.ok(cap.areaMm2>baseFace.areaMm2);
      if(parameters.type==="twoSides")near((await body.faces.properties(await feature.faces.endCap2({profile}).only())).centroid[1],8);
      else{
        const start=await body.faces.properties(await feature.faces.startCap({profile})!.only());
        near(start.areaMm2,baseFace.areaMm2,1e-6);
        for(let i=0;i<3;i++)near(start.centroid[i]!,baseFace.centroid[i]!,1e-6);
      }
      const sides=await feature.faces.sideFaces1({profile,edge}).all();assert.ok(sides.length>=5);
      if(parameters.type==="twoSides")assert.ok((await feature.faces.sideFaces2({profile,edge}).all()).length>=5);
      const faces=[];
      for(const ref of await body.faces.all())faces.push({ref,area:(await body.faces.properties(ref)).areaMm2});
      const proxy=await scene.getProxyFor(feature.newSolids[0]!);assert.ok(proxy.triangles.length);
      if(parameters.taperAngle1===5 && parameters.length1===15 && !parameters.type){
        const sideKeys=new Set(sides.map(ref=>JSON.stringify(ref)));
        for(const range of proxy.faces)if(sideKeys.has(JSON.stringify(range.face)))
          for(let i=3*range.firstTriangle;i<3*(range.firstTriangle+range.triangleCount);i++){
            const vertex=proxy.triangles[i]!;
            near(Math.asin(Math.min(1,Math.abs(proxy.normals[3*vertex+1]!)))*180/Math.PI,5,0.001);
          }
      }
      saved.push({id:body.id,mass,faces});
    }
  }
  await scene.cache.configure(0);const status=await scene.timeline.status();await scene.timeline.replay({branch:status.branch,after:null});
  for(const item of saved){
    const body=await scene.bodies.get(item.id);near(await volume(body),item.mass);
    for(const face of item.faces)near((await body.faces.properties(face.ref)).areaMm2,face.area);
  }
  const opened=await core.scene.open((await scene.save()).file.base64);
  for(const item of saved){
    const body=await opened.scene.bodies.get(item.id);near(await volume(body),item.mass);
    for(const face of item.faces)near((await body.faces.properties({...face.ref,sceneId:opened.scene.id})).areaMm2,face.area);
  }
  await opened.scene.close();await scene.close();
});

for (const plane of ["xy","xz","yz"] as const) test(`line-arc taper on ${plane} trims disappearing intersections`,async t=>{
  const {core,scene}=await startCore(t,"line-arc-taper");
  const sketch=await scene.sketches.create(scene.construction.builtin.planes[plane]);
  const rectangle=await sketch.primitives.add("rectangle",{from:[0,0],to:[20,15]});
  const circle=await sketch.primitives.add("circle",{center:[17,3.5],diameter:21});
  await sketch.complete();
  const geometry=await sketch.getProxy(),frame=geometry.frame;
  const profile=geometry.regions!.find(r=>r.boundary.some(p=>Math.hypot(...p)<1e-8))!.region;
  const base=await core.solid.extrude(profile,{length1:1,mode:"newBody"}),baseBody=await scene.bodies.get(base.newSolids[0]!.id);
  const original=await baseBody.faces.properties(await base.faces.startCap({profile})!.only());
  const saved:{id:string;mass:number;faces:{ref:FaceRef;area:number}[]}[]=[];
  const cases:ExtrudeParameters[]=[5,13,14,15,30,45,60,80].map(taperAngle1=>({length1:15,taperAngle1,mode:"newBody"}));
  cases.push({length1:-15,taperAngle1:30,mode:"newBody"},
    {type:"twoSides",length1:15,length2:15,taperAngle1:30,taperAngle2:45,mode:"newBody"});
  for(const parameters of cases){
    const before=await scene.timeline.list(),revisions=await scene.bodies.revisions();
    const preview=await core.solid.extrude(profile,parameters,{preview:true});
    assert.deepEqual(await scene.timeline.list(),before);assert.deepEqual(await scene.bodies.revisions(),revisions);
    const feature=await core.solid.extrude(profile,parameters),body=await scene.bodies.get(feature.newSolids[0]!.id);
    const mass=await volume(body);near(mass,preview.newSolidProperties[0]!.volume.value);
    const angle=parameters.taperAngle1 as number,slope=Math.tan(angle*Math.PI/180),offset=15*slope;
    const cap=await body.faces.properties(await feature.faces.endCap1({profile}).only());
    near(cap.centroid.reduce((sum,c,i)=>sum+c*frame.normal[i]!,0),parameters.length1===-15?-15:15);
    if(angle>=15)near(cap.areaMm2,(20+2*offset)*(15+2*offset)-Math.PI*Math.max(0,10.5-offset)**2,1e-6);
    if(parameters.type!=="twoSides"){
      const start=await body.faces.properties(await feature.faces.startCap({profile})!.only());
      near(start.areaMm2,original.areaMm2,1e-6);
      for(let i=0;i<3;i++)near(start.centroid[i]!,original.centroid[i]!,1e-6);
    }
    const coneFaces=await feature.faces.sideFaces1({profile,edge:circle.curves[0]!}).all();
    assert.ok(coneFaces.length);
    for(const ref of coneFaces)assert.equal((await body.faces.properties(ref)).surface,"cone");
    for(const edge of rectangle.curves){
      const sides=await feature.faces.sideFaces1({profile,edge}).all();assert.ok(sides.length);
      for(const ref of sides)assert.equal((await body.faces.properties(ref)).surface,"plane");
    }
    const proxy=await scene.getProxyFor(feature.newSolids[0]!);assert.ok(proxy.triangles.length);
    if(parameters.type!=="twoSides"){
      const keys=new Set(coneFaces.map(ref=>JSON.stringify(ref)));let samples=0;
      for(const range of proxy.faces)if(keys.has(JSON.stringify(range.face)))
        for(let i=3*range.firstTriangle;i<3*(range.firstTriangle+range.triangleCount);i++){
          const index=3*proxy.triangles[i]!;
          const local=[frame.u,frame.v,frame.normal].map(axis=>axis.reduce((sum,a,j)=>sum+a*proxy.positions[index+j]!,0));
          near(Math.hypot(local[0]!-17,local[1]!-3.5),10.5-Math.abs(local[2]!)*slope,1e-5);
          // A cone apex has no unique surface normal.
          if(10.5-Math.abs(local[2]!)*slope<1e-5)continue;
          const nz=frame.normal.reduce((sum,a,j)=>sum+a*proxy.normals[index+j]!,0);
          near(Math.asin(Math.min(1,Math.abs(nz)))*180/Math.PI,angle,0.001);samples++;
        }
      assert.ok(samples>0);
    }
    const faces=[];
    for(const ref of await body.faces.all())faces.push({ref,area:(await body.faces.properties(ref)).areaMm2});
    assert.equal(new Set(faces.map(f=>JSON.stringify(f.ref))).size,faces.length);
    saved.push({id:body.id,mass,faces});
  }
  const profiles=await sketch.regions.all();
  const multiple=await core.solid.extrude(profiles,{length1:15,taperAngle1:30,mode:"newBody"});
  assert.equal(multiple.newSolids.length,1);
  const foundation=await core.solid.extrude(profile,{length1:-2,mode:"newBody"});
  const body=await scene.bodies.get(foundation.newSolids[0]!.id),before=await volume(body);
  const preview=await core.solid.extrude(profile,{length1:15,taperAngle1:30,mode:"newBody"},{preview:true});
  const joined=await core.solid.extrude(profile,{length1:15,taperAngle1:30,mode:"join",targets:[body]});
  near(await volume(body),before+preview.newSolidProperties[0]!.volume.value,1e-5);
  const faces=[];
  for(const ref of await joined.faces.sideFaces1({profile,edge:circle.curves[0]!}).all())
    faces.push({ref,area:(await body.faces.properties(ref)).areaMm2});
  assert.ok(faces.length);saved.push({id:body.id,mass:await volume(body),faces});
  await scene.cache.configure(0);const status=await scene.timeline.status();await scene.timeline.replay({branch:status.branch,after:null});
  for(const item of saved){
    const body=await scene.bodies.get(item.id);near(await volume(body),item.mass);
    for(const face of item.faces)near((await body.faces.properties(face.ref)).areaMm2,face.area);
  }
  const opened=await core.scene.open((await scene.save()).file.base64);
  for(const item of saved){
    const body=await opened.scene.bodies.get(item.id);near(await volume(body),item.mass);
    for(const face of item.faces)near((await body.faces.properties({...face.ref,sceneId:opened.scene.id})).areaMm2,face.area);
  }
  await opened.scene.close();
});
