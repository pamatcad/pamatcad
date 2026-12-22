import assert from "node:assert/strict";
import { test } from "node:test";
import { unzipSync, zipSync } from "fflate";
import type { CutWithPins } from "@pamatcad/sdk";
import { startCore } from "../../support/core.js";
import { block, circle, near, rectangle, volume } from "../../support/extrude.js";

const points: CutWithPins["points"] = [[0,0,3],[10,10,3],[0,10,3],[10,0,3]];
const diameter = Math.sqrt(200)/2, autoDepth = Math.sqrt(200)/3;

test("Cut with Pins retains the large solid, sizes the peg and reverses on edit", async t => {
  const {core,scene} = await startCore(t,"Cut with Pins");
  const {ref:body,body:original,feature,profile} = await block(core,scene,0,10);
  const top = feature.faces.endCap1({profile});
  const input = {body,points};
  const preview = await core.body.cutWithPins(input,{preview:true});
  assert.ok("revision" in preview && preview.operation.type==="cutWithPins");
  near(preview.operation.depth!,autoDepth);
  assert.ok(preview.pinGuide);
  near(preview.pinGuide.origin[2],3-2*autoDepth);
  near(preview.pinGuide.direction[2],1);
  near(await volume(original),1000);
  assert.deepEqual(preview.affectedSolids,[body]);
  const cone = (r:number,h:number) => {
    const tip = r-h*Math.tan(Math.PI/18);
    return Math.PI*h*(r*r+r*tip+tip*tip)/3;
  };
  near(preview.newSolidProperties[0]!.volume.value,300+cone(diameter/2,autoDepth));
  const split = await core.body.cutWithPins(input);
  assert.ok("id" in split);
  assert.equal(split.newSolids.length,1);
  near(await volume(original),700-cone(diameter*0.6,autoDepth+diameter/10));
  assert.equal((await top.all()).length,1);
  const small=await scene.getProxyFor(split.newSolids[0]!);
  near(Math.min(...small.positions.filter((_,i)=>i%3===2)),-2*autoDepth,1e-5);
  const edited=await core.body.cutWithPins({...input,reverse:true,baseSize:"1 mm + 1 mm",depth:2,taper:0,offset:0.1},{editFeature:split.id});
  assert.ok("id" in edited);
  assert.deepEqual(edited.newSolids,split.newSolids);
  near(await volume(original),700+2*Math.PI);
  near(await volume(await scene.bodies.get(edited.newSolids[0]!.id)),300-2.1*1.1**2*Math.PI);
  assert.ok((await scene.features.faces(split.id)).length>=6);
  await scene.history.undo();
  near(await volume(original),700-cone(diameter*0.6,autoDepth+diameter/10));
  await scene.history.redo();
  near(await volume(original),700+2*Math.PI);
  const files=unzipSync(Buffer.from((await scene.save()).file.base64,"base64"));
  delete files["scene.json"];
  const {scene:restored}=await core.scene.open(Buffer.from(zipSync(files)).toString("base64"));
  near(await volume(await restored.bodies.get(body.id)),700+2*Math.PI);
  await restored.close();
});

test("Cut with Pins bounds the cut and limits automatic depth",async t=>{
  const {core,scene}=await startCore(t,"Pin limits");
  const {ref:body}=await block(core,scene,0,10);
  const input={body,points,reverse:true};
  const before=await scene.timeline.list();
  for(const options of [{depth:3},{baseSize:10},{points:points.slice(0,2)},
      {body:{...body,id:"missing"}},{points:points.map(([x,y,z])=>[x*1.1-0.5,y*1.1-0.5,z]) as CutWithPins["points"]},{points:[[0,5,3],[0,6,3],[0,7,3],[0,8,3]] as CutWithPins["points"]}]) {
    await assert.rejects(core.body.cutWithPins({...input,...options}));
  }
  assert.deepEqual(await scene.timeline.list(),before);
  const result=await core.body.cutWithPins(input);
  assert.ok(result.operation.type==="cutWithPins");
  near(result.operation.depth!,3-diameter/10,0.001);
  assert.equal(result.operation.inputs.depth,undefined);
});

for (const surface of ["exact","smoothed"] as const) test("Cut with Pins nonplanar "+surface,async t=>{
  const {core,scene}=await startCore(t,"Pin surface");
  const {ref:body}=await block(core,scene,0,10);
  const result=await core.body.cutWithPins({body,surface,baseSize:2,depth:2,points:[[0,0,4],[10,0,3],[10,10,4],[0,10,3]]});
  assert.equal(result.newSolids.length,1);
  const larger = await scene.bodies.get(body.id);
  assert.ok((await volume(larger))>600);
  const faces = await Promise.all((await larger.faces.all()).map(face=>larger.faces.properties(face)));
  assert.equal(faces.filter(f=>f.surface==="other").length,surface==="smoothed" ? 1 : 0);
  assert.equal(faces.filter(f=>f.surface==="plane").length,surface==="smoothed" ? 6 : 10);
});

test("Cut with Pins fills both halves of a placed mesh and replays",async t=>{
  const {core,scene}=await startCore(t,"Pinned mesh");
  const {ref}=await block(core,scene,0,10);
  const mesh=await core.mesh.tessellate({bodies:[ref],keepOriginalBody:false});
  const body=mesh.newMeshes![0]!;
  await core.mesh.move({sceneId:scene.id,bodies:[body],translation:[20,0,0],rotation:[0,0,0],copy:false});
  const input:CutWithPins={body,points:points.map(([x,y,z])=>[x+20,y,z]),baseSize:2,depth:2};
  const cut=await core.body.cutWithPins(input);
  assert.ok("id" in cut);
  assert.deepEqual(cut.affectedMeshes,[body]);
  assert.equal(cut.newMeshes!.length,1);
  const other=cut.newMeshes![0]!;
  const proxy=await scene.getProxyFor(other);
  near(Math.min(...proxy.positions.filter((_,i)=>i%3===2)),-4);
  near(Math.max(...proxy.positions.filter((_,i)=>i%3===2)),1);
  near(Math.min(...proxy.positions.filter((_,i)=>i%3===0)),20);
  await scene.export({format:"3mf"});
  const {branch}=await scene.timeline.status();
  const report=await scene.timeline.replay({branch,after:null});
  assert.ok(report.success,JSON.stringify(report.diagnostics));
  assert.deepEqual((await scene.getProxyFor(other)).triangles,proxy.triangles);
  const files=unzipSync(Buffer.from((await scene.save()).file.base64,"base64"));
  for (const cached of [true,false]) {
    if (!cached) delete files["scene.json"];
    const {scene:restored}=await core.scene.open(Buffer.from(zipSync(files)).toString("base64"));
    assert.deepEqual((await restored.getProxyFor({...other,sceneId:restored.id})).positions,proxy.positions);
    await restored.close();
  }
});

for(const mesh of [false,true]) test("Cut with Pins leaves the opposite arm of a U intact on a "+(mesh?"mesh":"solid"),async t=>{
  const {core,scene}=await startCore(t,"Local pin cut");
  const base=await rectangle(scene,[0,0],[30,10]);
  const body=(await core.solid.extrude(base.profile,{length1:10})).newSolids[0]!;
  const gap=await rectangle(scene,[10,-1],[20,11]);
  await core.solid.extrude(gap.profile,{mode:"cut",start:{type:"offset",offset:2},length1:9});
  const selected=mesh?(await core.mesh.tessellate({bodies:[body],keepOriginalBody:false})).newMeshes![0]!:body;
  const result=await core.body.cutWithPins({body:selected,points:points.map(([x,y])=>[x,y,6]),baseSize:2,depth:2,taper:0,offset:0});
  if(mesh){
    const fixed=await scene.getProxyFor(selected);
    const moved=await scene.getProxyFor(result.newMeshes![0]!);
    near(Math.max(...moved.positions.filter((_,i)=>i%3===0)),10);
    near(Math.max(...fixed.positions.filter((_,i)=>i%3===0)),30);
    assert.ok(fixed.positions.some((x,i)=>i%3===0 && x===30 && fixed.positions[i+2]===10));
    await scene.export({format:"3mf"});
    return;
  }
  assert.equal(result.newSolids.length,1);
  near(await volume(await scene.bodies.get(body.id)),1800-2*Math.PI);
  near(await volume(await scene.bodies.get(result.newSolids[0]!.id)),400+2*Math.PI);
});

test("Cut with Pins separates tilted pieces along the fitted normal",async t=>{
  const {core,scene}=await startCore(t,"Tilted pin cut");
  const {ref:body}=await block(core,scene,0,10);
  const cut=await core.body.cutWithPins({body,points:points.map(([x,y,z])=>[x,y,z+x/10]),baseSize:2,depth:2});
  const small=await scene.getProxyFor(cut.newSolids[0]!);
  near(Math.min(...small.positions.filter((_,i)=>i%3===0)),4/Math.sqrt(101),1e-5);
  near(Math.min(...small.positions.filter((_,i)=>i%3===2)),-40/Math.sqrt(101),1e-5);
});

test("Cut with Pins closes a nonplanar mesh seam in both modes",async t=>{
  const {core,scene}=await startCore(t,"Nonplanar pin mesh");
  const {ref}=await block(core,scene,0,10);
  const mesh=await core.mesh.tessellate({bodies:[ref],keepOriginalBody:false});
  const body=mesh.newMeshes![0]!;
  const input:CutWithPins={body,points:[[0,0,4],[10,0,3],[10,10,4],[0,10,3]],baseSize:2,depth:2,reverse:true};
  const cut=await core.body.cutWithPins(input);
  assert.ok("id" in cut);
  await scene.export({format:"3mf"});
  const smooth=await core.body.cutWithPins({...input,surface:"smoothed"},{editFeature:cut.id});
  assert.deepEqual(smooth.newMeshes,cut.newMeshes);
  assert.deepEqual(smooth.affectedMeshes,[body]);
  await scene.export({format:"3mf"});
  for (const pinStyle of ["triangle","square"] as const) {
    for (const surface of ["exact","smoothed"] as const) {
      const joint=await core.body.cutWithPins({...input,pinStyle,surface},{editFeature:cut.id});
      assert.deepEqual(joint.newMeshes,cut.newMeshes);
      await scene.export({format:"3mf"});
    }
  }
});

test("Cut with Pins rejects an open mesh without adding a feature",async t=>{
  const {core,scene}=await startCore(t,"Open mesh");
  const tube=["o tube"];
  for(const z of [0,10]) for(const [x,y] of [[0,0],[10,0],[10,10],[0,10]]) tube.push(`v ${x} ${y} ${z}`);
  tube.push("f 1 2 6 5","f 2 3 7 6","f 3 4 8 7","f 4 1 5 8");
  const mesh=await core.mesh.import({sceneId:scene.id,filename:"tube.obj",format:"obj",base64:Buffer.from(tube.join("\n")).toString("base64")});
  const before=await scene.timeline.list();
  await assert.rejects(core.body.cutWithPins({body:mesh.newMeshes![0]!,points}),/closed/);
  assert.deepEqual(await scene.timeline.list(),before);
});

for (const mesh of [false,true]) test("Cut with Pins follows the section between wall picks on a "+(mesh?"mesh":"solid"),async t=>{
  const {core,scene}=await startCore(t,"Wall picks");
  const {ref}=await block(core,scene,0,10);
  const body=mesh?(await core.mesh.tessellate({bodies:[ref],keepOriginalBody:false})).newMeshes![0]!:ref;
  const cut=await core.body.cutWithPins({body,points:[[0,5,3],[5,10,3],[10,5,3],[5,0,3]]});
  assert.ok(cut.operation.type==="cutWithPins");
  near(cut.operation.depth!,10/3);
  assert.equal(mesh?cut.newMeshes!.length:cut.newSolids.length,1);
});

for (const mesh of [false,true]) test("Cut with Pins interpolates uneven post corners on a "+(mesh?"mesh":"solid"),async t=>{
  const {core,scene}=await startCore(t,"Uneven post");
  const x0=-5.721698658649399, x1=17.460178654024052, y0=-18.974401595744684, y1=4.853362049028675;
  const sketch=await rectangle(scene,[x0,y0],[x1,y1]);
  const solid=(await core.solid.extrude(sketch.profile,{length1:95})).newSolids[0]!;
  const body=mesh?(await core.mesh.tessellate({bodies:[solid],keepOriginalBody:false})).newMeshes![0]!:solid;
  const picks:CutWithPins["points"]=[[x0,0.42,47.77],[x0,-11.68,45.10],[3.20,y1,43.44],[9.92,y1,44.55],
    [x1,0.71,44.09],[x1,-12.07,45.27],[13.12,y0,43.11],[3.33,y0,40.06]];
  let editFeature:string|undefined;
  for(const surface of ["exact","smoothed"] as const) {
    const cut=await core.body.cutWithPins({body,points:picks,surface},{editFeature});
    assert.ok("id" in cut && cut.operation.type==="cutWithPins");
    near(cut.operation.depth!,9.146,0.002);
    editFeature=cut.id;
    assert.equal(mesh?cut.newMeshes!.length:cut.newSolids.length,1);
    if(mesh) await scene.export({format:"3mf"});
  }
});

test("Cut with Pins follows a circular wall from four picks",async t=>{
  const {core,scene}=await startCore(t,"Round post");
  const sketch=await circle(scene,10);
  const body=(await core.solid.extrude(sketch.profile,{length1:40})).newSolids[0]!;
  const cut=await core.body.cutWithPins({body,points:[[10,0,15],[0,10,15],[-10,0,15],[0,-10,15]]});
  assert.equal(cut.newSolids.length,1);
});

test("Mesh pin preview reuses original facets, clips an existing edge loop and respects the socket wall",async t=>{
  const {core,scene}=await startCore(t,"Mesh edge loop");
  const rows=["o post"];
  for(const z of [0,3,10]) for(const [x,y] of [[0,0],[10,0],[10,10],[0,10]]) rows.push(`v ${x} ${y} ${z}`);
  for(let i=1;i<=8;i++){
    const j=i%4?i+1:i-3;
    rows.push(`f ${i} ${j} ${j+4} ${i+4}`);
  }
  rows.push("f 4 3 2 1","f 9 10 11 12");
  const mesh=await core.mesh.import({sceneId:scene.id,filename:"post.obj",format:"obj",base64:Buffer.from(rows.join("\n")).toString("base64")});
  const body=mesh.newMeshes![0]!, input={body,points,reverse:true};
  const source=await scene.getProxyFor(body);
  await assert.rejects(core.body.cutWithPins({...input,depth:3}),/fit/);
  const a=await core.body.cutWithPins(input,{preview:true});
  assert.ok("revision" in a && a.pinMesh?.length===2 && a.operation.type==="cutWithPins");
  near(a.operation.depth!,3-diameter/10,0.001);
  const b=await core.body.cutWithPins({...input,depth:1,baseSize:2},{preview:true});
  assert.ok("revision" in b && b.pinMesh?.length===2);
  assert.deepEqual(b.pinMesh.map(p=>p.runs),a.pinMesh.map(p=>p.runs));
  assert.notDeepEqual(b.pinMesh[0]!.corners,a.pinMesh[0]!.corners);
  const refs=[body,b.newMeshes![0]!];
  for(const [i,piece] of b.pinMesh.entries()){
    const proxy=await scene.getProxyFor(refs[i]!,{revision:b.revision,preview:true});
    const rendered=[];
    for(let k=0;k<piece.runs.length;k+=2){
      for(const index of source.triangles.subarray(3*piece.runs[k]!,3*piece.runs[k+1]!))
        for(let d=0;d<3;d++) rendered.push(source.positions[index*3+d]!+piece.shift[d]!);
    }
    const bytes=Buffer.from(piece.corners,"base64");
    for(let i=0;i<bytes.length;i+=4) rendered.push(bytes.readFloatLE(i));
    const expected=Array.from(proxy.triangles).flatMap(index=>Array.from(proxy.positions.slice(index*3,index*3+3)));
    assert.deepEqual(Float32Array.from(rendered),Float32Array.from(expected));
  }
  await core.body.cutWithPins({...input,depth:1,baseSize:2});
  await scene.export({format:"3mf"});
});

test("Mesh pin cut follows a corrugated wall through nonplanar facet picks",async t=>{
  const {core,scene}=await startCore(t,"Corrugated post");
  const vertices=["o corrugated"];
  const count=128;
  for(let row=0;row<=10;++row) for(let i=0;i<count;++i) {
    const a=2*Math.PI*i/count, r=10+0.4*Math.sin(8*a);
    vertices.push(`v ${r*Math.cos(a)} ${r*Math.sin(a)} ${row*2}`);
  }
  vertices.push("v 0 0 0","v 0 0 20");
  const centre=count*11+1;
  for(let row=0;row<10;++row) for(let i=0;i<count;++i) {
    const a=row*count+i+1,b=row*count+(i+1)%count+1;
    if(!row) vertices.push(`f ${centre} ${b} ${a}`);
    vertices.push(`f ${a} ${b} ${b+count}`,`f ${a} ${b+count} ${a+count}`);
    if(row===9) vertices.push(`f ${centre+1} ${a+count} ${b+count}`);
  }
  const mesh=await core.mesh.import({sceneId:scene.id,filename:"post.obj",format:"obj",base64:Buffer.from(vertices.join("\n")).toString("base64")});
  const body=mesh.newMeshes![0]!;
  let editFeature:string|undefined;
  for(const surface of ["exact","smoothed"] as const) {
    const result=await core.body.cutWithPins({body,surface,baseSize:3,depth:3,
      points:[[10,0,9.3],[0,10,7.3],[-10,0,9.3],[0,-10,7.3]]},{editFeature});
    assert.ok("id" in result);
    editFeature=result.id;
    await scene.export({format:"3mf"});
    const proxy=await scene.getProxyFor(body);
    for(const [x,y,z] of [[10,0,9.3],[0,10,7.3],[-10,0,9.3],[0,-10,7.3]] as const) {
      assert.ok(proxy.positions.some((p,i)=>i%3===0 && Math.hypot(p-x,proxy.positions[i+1]!-y,proxy.positions[i+2]!-z)<1e-5));
    }
  }
});

for (const mesh of [false,true]) test("Cut with Pins bounds the seam by the surface path on tapered "+(mesh?"meshes":"solids"), async t=>{
  const {core,scene}=await startCore(t,"Surface distance");
  for(const slope of [0.09,0.18]) {
    const inset=5*slope;
    const sketch=await rectangle(scene,[inset,inset],[10-inset,10-inset]);
    const solid=(await core.solid.extrude(sketch.profile,{length1:10,taperAngle1:Math.atan(slope)*180/Math.PI,mode:"newBody"})).newSolids[0]!;
    const body=mesh?(await core.mesh.tessellate({bodies:[solid],keepOriginalBody:false})).newMeshes![0]!:solid;
    const picks:CutWithPins["points"]=[[5,0,5],[10,5,5],[5,10,5],[0,5,5]];
    const result=await core.body.cutWithPins({body,points:picks,baseSize:2,depth:2},{preview:true});
    assert.ok("revision" in result && result.pinSeam?.length);
    // Reflection across the corner bisector puts the geodesic crossing
    // at the perpendicular projection of a pick onto the sloping corner.
    const drop=5*slope/(1+2*slope*slope);
    const corner=drop*slope;
    const guide=picks.flatMap((p,i)=>[p,
      [i===0||i===1?10-corner:corner,i===1||i===2?10-corner:corner,5-drop] as [number,number,number]]);
    function distance(p:number[]) {
      return Math.min(...guide.map((a,i)=>{
        const b=guide[(i+1)%guide.length]!;
        const e=a.map((v,k)=>b[k]!-v);
        const t=Math.max(0,Math.min(1,e.reduce((n,x,k)=>n+x*(p[k]!-a[k]!),0)/e.reduce((n,x)=>n+x*x,0)));
        return Math.hypot(...a.map((v,k)=>p[k]!-v-t*e[k]!));
      }));
    }
    const limit=0.05*10;
    assert.equal(distance([0,0,5])>limit,slope>0.1);
    for(const [i,p] of result.pinSeam.entries()) {
      const q=result.pinSeam[(i+1)%result.pinSeam.length]!;
      for(let j=0;j<=10;j++) {
        const d=distance(p.map((x,k)=>x+(q[k]!-x)*j/10));
        assert.ok(d<=limit+1e-6,`seam at ${p} deviated by ${d}`);
      }
    }
    for(const p of picks) assert.ok(result.pinSeam.some(q=>Math.hypot(...p.map((x,k)=>x-q[k]!))<1e-5));
    await scene.discardPreview();
  }
});

test("Cut with Pins separates the arm inside an overhanging cuff",async t=>{
  const {core,scene}=await startCore(t,"Nested cuff");
  // A single closed surface of revolution. The plane through the arm also
  // hits the cuff twice. All folds belong to the same connected shell.
  const rings=[[4,0],[4,12],[4.12,12],[4.12,7],[6,7],[6,18]];
  const rows=["o cuff"],n=80;
  for(const [r,z] of rings) for(let j=0;j<n;j++){
    const a=2*Math.PI*j/n;
    rows.push(`v ${r!*Math.cos(a)} ${r!*Math.sin(a)} ${z}`);
  }
  rows.push("v 0 0 0","v 0 0 18");
  const bottom=rings.length*n+1;
  for(let i=0;i<rings.length-1;i++) for(let j=0;j<n;j++){
    const a=i*n+j+1,b=i*n+(j+1)%n+1;
    if(i===0) rows.push(`f ${bottom} ${b} ${a}`);
    rows.push(`f ${a} ${b} ${b+n}`,`f ${a} ${b+n} ${a+n}`);
    if(i===rings.length-2) rows.push(`f ${bottom+1} ${a+n} ${b+n}`);
  }
  const mesh=await core.mesh.import({sceneId:scene.id,filename:"cuff.obj",format:"obj",base64:Buffer.from(rows.join("\n")).toString("base64")});
  const body=mesh.newMeshes![0]!;
  const picks:CutWithPins["points"]=[[4,0,9.3],[0,4,8.9],[-4,0,9.3],[0,-4,8.9]];
  const before=await scene.timeline.list();
  await assert.rejects(core.body.cutWithPins({body,points:picks,depth:22}),error=>{
    assert.ok((error as {details?:{highlight?:unknown[]}}).details?.highlight?.length);
    return true;
  });
  assert.deepEqual(await scene.timeline.list(),before);
  for(const surface of ["exact","smoothed"] as const) {
    const input={body,points:picks,surface};
    const preview=await core.body.cutWithPins(input,{preview:true});
    assert.ok("revision" in preview && preview.pinSeam?.length);
    for (const [x,y] of preview.pinSeam) assert.ok(Math.hypot(x,y)<=4.000001);
    const cut=await core.body.cutWithPins(input);
    const arm=await scene.getProxyFor(cut.newMeshes![0]!);
    assert.ok(arm.positions.every((p,i)=>i%3===2 || Math.abs(p)<=4.000001));
    await scene.export({format:"3mf"});
    await scene.history.undo();
  }
});

test("Mesh pin cut detours around a local bridge and rejects a distant bridge",async t=>{
  const {core,scene}=await startCore(t,"Cuff bridge");
  const n=128,joint=10;
  for(const height of [0.18,1.6]) {
    const rows=["o post"];
    const vertex=(i:number,r:number,z:number)=>{
      const a=i*2*Math.PI/n;
      rows.push(`v ${r*Math.cos(a)} ${r*Math.sin(a)} ${z}`);
    };
    const levels=[0,5-height,5-height/2,5,5+height/2,5+height,13];
    for(const z of levels) for(let j=0;j<n;j++) vertex(j,4,z);
    const bottom=levels.length*n+1;
    vertex(0,0,0);
    vertex(0,0,13);
    for(let i=0;i<levels.length-1;i++) for(let j=0;j<n;j++){
      if(j===joint && (i===1 || i===4)) continue;
      const a=i*n+j+1,b=i*n+(j+1)%n+1;
      if(j<=joint) rows.push(`f ${a} ${b} ${b+n}`,`f ${a} ${b+n} ${a+n}`);
      else rows.push(`f ${a} ${b} ${a+n}`,`f ${b} ${b+n} ${a+n}`);
      if(i===0) rows.push(`f ${bottom} ${b} ${a}`);
      if(i===levels.length-2) rows.push(`f ${bottom+1} ${a+n} ${b+n}`);
    }
    // A hollow handle bypasses the selected edge ring. Two open quads
    // connect to the elbows of the handle, one on each side of the ring.
    const a=n+joint+1,b=4*n+joint+1;
    let prev=[a,a+1,a+n+1,a+n];
    const join=(next:number[])=>{
      for(let j=0;j<4;j++) {
        const k=(j+1)%4;
        rows.push(`f ${prev[j]} ${prev[k]} ${next[k]} ${next[j]}`);
      }
      prev=next;
    };
    for(const sign of [-1,1]){
      const id=bottom+(sign<0?2:6);
      for(const j of [joint,joint+1]) vertex(j,4.5,5+sign*height);
      for(const j of [joint+1,joint]) vertex(j,4.3,5+sign*height/2);
      join([id,id+1,id+2,id+3]);
    }
    join([b+n,b+n+1,b+1,b]);
    const mesh=await core.mesh.import({sceneId:scene.id,filename:"handle.obj",format:"obj",base64:Buffer.from(rows.join("\n")).toString("base64")});
    const body=mesh.newMeshes![0]!;
    const input:CutWithPins={body,points:[[4,0,5],[0,4,5],[-4,0,5],[0,-4,5]]};
    if(height>0.4) {
      await assert.rejects(core.body.cutWithPins(input),/another connection/);
      continue;
    }
    const preview=await core.body.cutWithPins(input,{preview:true});
    assert.ok("revision" in preview && preview.pinSeam?.length);
    assert.ok(preview.pinSeam.some(p=>Math.abs(p[2]-5)>0.1));
    for(const [x,y,z] of preview.pinSeam) {
      near(Math.hypot(x,y),4,0.002);
      assert.ok(Math.abs(z-5)<=0.4);
    }
    for(const p of input.points) assert.ok(preview.pinSeam.some(q=>Math.hypot(...q.map((x,j)=>x-p[j]!))<1e-6));
    const cut=await core.body.cutWithPins(input);
    const arm=cut.newMeshes![0]!,before=await scene.getProxyFor(arm);
    await scene.export({format:"3mf"});
    const {branch}=await scene.timeline.status();
    assert.ok((await scene.timeline.replay({branch,after:null})).success);
    assert.deepEqual((await scene.getProxyFor(arm)).positions,before.positions);
  }
});

test("Mesh pin cut deepens into the larger piece while retaining the rim",async t=>{
  const {core,scene}=await startCore(t,"Recessed end");
  for(const [sign,recess] of [[1,5],[-1,5],[1,19]] as const){
    const rows=["o cup"];
    for(const [r,z] of [[2,recess],[2,0],[5,0],[5,3],[5,40]] as const) {
      for(const [x,y] of [[-r,-r],[r,-r],[r,r],[-r,r]] as const) rows.push(`v ${x} ${y} ${sign*z}`);
    }
    for(let i=1;i<=16;i++) {
      const j=i%4?i+1:i-3;
      rows.push(`f ${i} ${j} ${j+4} ${i+4}`);
    }
    rows.push("f 4 3 2 1","f 17 18 19 20");
    const mesh=await core.mesh.import({sceneId:scene.id,filename:"cup.obj",format:"obj",base64:Buffer.from(rows.join("\n")).toString("base64")});
    const body=mesh.newMeshes![0]!;
    const input:CutWithPins={body,baseSize:4,points:[[-5,-5,3*sign],[5,-5,3*sign],[5,5,3*sign],[-5,5,3*sign]]};
    if(recess-3>Math.sqrt(200)) {
      await assert.rejects(core.body.cutWithPins(input),/centroid/);
      continue;
    }
    const preview=await core.body.cutWithPins(input,{preview:true});
    assert.ok("revision" in preview && preview.pinSeam?.length);
    assert.ok(preview.pinSeam.every(p=>Math.abs(p[2]-3*sign)<1e-7));
    const edited=await core.body.cutWithPins({...input,baseSize:4.2},{preview:true});
    assert.ok("revision" in edited);
    assert.deepEqual(edited.pinSeam,preview.pinSeam);
    const cut=await core.body.cutWithPins(input);
    assert.ok(cut.operation.type==="cutWithPins");
    near(cut.operation.depth!,autoDepth);
    const arm=cut.newMeshes![0]!,before=await scene.getProxyFor(arm);
    const tip=Math.max(...before.positions.filter((_,i)=>i%3===2).map(z=>sign*z))+2*autoDepth;
    assert.ok(tip>5+autoDepth && tip<3+Math.sqrt(200)+autoDepth);
    assert.ok(preview.pinGuide && edited.pinGuide);
    near(preview.pinGuide.direction[2],sign);
    near(sign*preview.pinGuide.origin[2]+3*autoDepth,tip,1e-4);
    await scene.export({format:"3mf"});
    const {branch}=await scene.timeline.status();
    assert.ok((await scene.timeline.replay({branch,after:null})).success);
    assert.deepEqual((await scene.getProxyFor(arm)).positions,before.positions);
  }
});

test("Mesh seat moves inward for a reversed socket without flipping the pin",async t=>{
  const {core,scene}=await startCore(t,"Shallow socket");
  const {ref}=await block(core,scene,0,10);
  const mesh=await core.mesh.tessellate({bodies:[ref],keepOriginalBody:false});
  const body=mesh.newMeshes![0]!;
  const input:CutWithPins={body,points:[[0,0,0.1],[10,0,0.1],[10,10,0.1],[0,10,0.1]],
    baseSize:4,offset:0.4,depth:2,reverse:true};
  const cut=await core.body.cutWithPins(input);
  assert.ok(cut.operation.type==="cutWithPins");
  near(cut.operation.depth!,2);
  assert.equal(cut.operation.inputs.reverse,true);
  const retained=await scene.getProxyFor(body);
  const axis=retained.positions.filter((_,i,p)=>i%3===2 && Math.hypot(p[i-2]!-5,p[i-1]!-5)<1e-5);
  // The socket just clears the end wall. The pin tip stays 0.4 above it.
  near(Math.min(...axis),0.4,0.001);
  await scene.export({format:"3mf"});
});

for (const mesh of [false,true]) test("Cut with Pins matches tapered polygon profiles on a "+(mesh?"mesh":"solid"),async t=>{
  const {core,scene}=await startCore(t,"Pin styles");
  const {ref}=await block(core,scene,0,10);
  const body=mesh?(await core.mesh.tessellate({bodies:[ref],keepOriginalBody:false})).newMeshes![0]!:ref;
  const input={body,points,baseSize:4,depth:2,offset:0.2};
  for (const bad of [{pinStyle:"square",baseSize:9.8},{pinStyle:"triangle",baseSize:10}] as const) {
    await assert.rejects(core.body.cutWithPins({...input,...bad}));
  }
  let editFeature:string|undefined;
  for (const [pinStyle,reverse] of [["triangle",false],["square",true],["square",false]] as const) {
    const square=pinStyle==="square";
    const command:CutWithPins={...input,pinStyle,reverse};
    const options={editFeature};
    const preview=await core.body.cutWithPins(command,{...options,preview:true});
    assert.ok("revision" in preview && preview.operation.type==="cutWithPins");
    assert.equal(preview.operation.inputs.pinStyle,pinStyle);
    assert.ok(preview.pinGuide);
    const {origin,direction,radial}=preview.pinGuide;
    near(origin[0],5);
    near(origin[1],5);
    near(origin[2],reverse?3:-1);
    near(direction[2],reverse?-1:1);
    near(Math.hypot(...radial),1);
    near(radial[2],0);
    near(square?radial[0]:Math.abs(radial[1]),1);
    const cut=await core.body.cutWithPins(command,options);
    assert.ok(!("pinGuide" in cut));
    assert.ok("id" in cut && cut.operation.type==="cutWithPins");
    editFeature=cut.id;
    const small=mesh?cut.newMeshes![0]!:cut.newSolids[0]!;
    for(const [part,isPin] of [[body,reverse],[small,!reverse]] as const) {
      const gap=isPin?0:input.offset;
      const length=input.depth+gap;
      const inset=(z:number)=>gap-z*Math.tan(Math.PI/18);
      const width=(z:number)=>square?4+2*inset(z):Math.sqrt(3)*(2+2*inset(z));
      const height=(z:number)=>square?width(z):width(z)*Math.sqrt(3)/2;
      if(mesh) {
        const {positions:p}=await scene.getProxyFor(part);
        const tipZ=3-(part===body?0:4)+(reverse?-length:length);
        const xs:number[]=[],ys:number[]=[];
        for(let i=0;i<p.length;i+=3) if(Math.abs(p[i+2]!-tipZ)<1e-5){
          xs.push(p[i]!);ys.push(p[i+1]!);
        }
        near(Math.max(...xs)-Math.min(...xs),width(length),1e-5);
        near(Math.max(...ys)-Math.min(...ys),height(length),1e-5);
      }else{
        const area=(z:number)=>width(z)*height(z)*(square?1:0.5);
        const change=length*(area(0)+4*area(length/2)+area(length))/6;
        near(await volume(await scene.bodies.get(part.id)),(part===body?700:300)+(isPin?change:-change),1e-5);
      }
    }
    if(mesh) await scene.export({format:"3mf"});
  }
  const {branch}=await scene.timeline.status();
  const report=await scene.timeline.replay({branch,after:null});
  assert.ok(report.success,JSON.stringify(report.diagnostics));
  const {scene:opened}=await core.scene.open((await scene.save()).file.base64);
  try {
    const op=(await opened.features.get(editFeature!)).operation;
    assert.ok(op.type==="cutWithPins");
    assert.equal(op.inputs.pinStyle,"square");
    const original=(await scene.features.get(editFeature!)).operation;
    assert.ok(original.type==="cutWithPins");
    assert.deepEqual(op.inputs.baseSize,original.inputs.baseSize);
  } finally { await opened.close(); }
});

for(const mesh of [false,true]) test("Pin axis follows the enclosed area despite uneven picks on a "+(mesh?"mesh":"solid"),async t=>{
  const {core,scene}=await startCore(t,"Off-centre picks");
  const {ref}=await block(core,scene,0,10);
  const body=mesh?(await core.mesh.tessellate({bodies:[ref],keepOriginalBody:false})).newMeshes![0]!:ref;
  // The left side has four extra picks. The projected seam still spans the whole box.
  const picks:CutWithPins["points"]=[...points,[0,1,3],[0,2,3],[0,4,3],[0,8,3]];
  for(const surface of ["exact","smoothed"] as const) {
    for(const baseSize of [undefined,3]) {
      const preview=await core.body.cutWithPins({body,points:picks,pinStyle:"square",baseSize,surface,taper:0},{preview:true});
      assert.ok("revision" in preview && preview.operation.type==="cutWithPins");
      near(preview.operation.depth!,autoDepth);
      const small=mesh?preview.newMeshes![0]!:preview.newSolids[0]!;
      const {positions:p}=await scene.getProxyFor(small,{preview:true,revision:preview.revision});
      for(const axis of [0,1]) {
        const tip=p.filter((_,i)=>i%3===axis && Math.abs(p[i-axis+2]!-(3-autoDepth))<1e-5);
        near(Math.min(...tip),5-(baseSize??diameter)/2,1e-5);
        near(Math.max(...tip),5+(baseSize??diameter)/2,1e-5);
      }
    }
  }
});

for(const mesh of [false,true]) test("Concave "+(mesh?"mesh":"solid")+" outline seats the pin inside the nearest arm",async t=>{
  const {core,scene}=await startCore(t,"L-shaped cut");
  const {ref}=await block(core,scene,0,10);
  const notch=await rectangle(scene,[2,2],[11,11]);
  await core.solid.extrude(notch.profile,{mode:"cut",length1:11});
  const body=mesh?(await core.mesh.tessellate({bodies:[ref],keepOriginalBody:false})).newMeshes![0]!:ref;
  const picks:CutWithPins["points"]=[[0,0,3],[10,0,3],[10,2,3],[2,2,3],[2,10,3],[0,10,3]];
  for(let i=1;i<=5;i++) picks.push([i/5,0,3],[0,i/5,3]);
  const command:CutWithPins={body,points:picks,pinStyle:"square",baseSize:1,depth:1,taper:0};
  const preview=await core.body.cutWithPins(command,{preview:true});
  assert.ok("revision" in preview && preview.pinGuide);
  const cut=await core.body.cutWithPins(command);
  const part=mesh?cut.newMeshes![0]!:cut.newSolids[0]!;
  const {positions:p}=await scene.getProxyFor(part);
  const xy=[0,1].map(axis=>{
    const tip=p.filter((_,i)=>i%3===axis && Math.abs(p[i-axis+2]!-2)<1e-5);
    return (Math.min(...tip)+Math.max(...tip))/2;
  }).sort((a,b)=>a-b);
  near(xy[0]!,2-0.6,0.005);
  near(xy[1]!,116/36,0.06);
  const seat=preview.pinGuide.origin.slice(0,2).sort((a,b)=>a-b);
  near(seat[0]!,xy[0]!,1e-4);
  near(seat[1]!,xy[1]!,1e-4);
});

test("Rectangular pins in old timelines retain their dimensions and pick centre on replay",async t=>{
  const {core,scene}=await startCore(t,"Legacy connector");
  const {ref:body}=await block(core,scene,0,10);
  // Use the previous public command encoding. The current SDK only offers square pins.
  const legacy={body,points:[...points,[0,5,3]],pinStyle:"rectangle",baseSize:2,baseHeight:1,taper:0};
  const cut=await core.body.cutWithPins(legacy as unknown as CutWithPins);
  const files=unzipSync(Buffer.from((await scene.save()).file.base64,"base64"));
  delete files["scene.json"];
  const {scene:opened}=await core.scene.open(Buffer.from(zipSync(files)).toString("base64"));
  try {
    const {positions:p}=await opened.getProxyFor({...cut.newSolids[0]!,sceneId:opened.id});
    for(const [axis,lo,hi] of [[0,3,5],[1,4.5,5.5]] as const) {
      const tip=p.filter((_,i)=>i%3===axis && Math.abs(p[i-axis+2]!-1)<1e-5);
      near(Math.min(...tip),lo);
      near(Math.max(...tip),hi);
    }
  } finally { await opened.close(); }
});
