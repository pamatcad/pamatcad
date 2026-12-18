import assert from "node:assert/strict";
import { test } from "node:test";
import { unzipSync, zipSync } from "fflate";
import type { BodyProxy, MembraneSlot } from "@pamatcad/sdk";
import { startCore } from "../../support/core.js";
import { circle, rectangle } from "../../support/extrude.js";

const points: MembraneSlot["points"] = [[-10,-12,5],[10,-12,5],[10,12,5],[-10,12,5]];
const tabs = {type:"tabs"} as const;
// Intersect the actual triangles with a vertical line through the support.
function heights(mesh:BodyProxy, x:number, y:number) {
  const hits=new Set<number>();
  const {positions:p, triangles:t}=mesh;
  for (let i=0;i<t.length;i+=3) {
    const a=3*t[i]!, b=3*t[i+1]!, c=3*t[i+2]!;
    const ux=p[b]!-p[a]!, uy=p[b+1]!-p[a+1]!, vx=p[c]!-p[a]!, vy=p[c+1]!-p[a+1]!;
    const det=ux*vy-uy*vx;
    if(Math.abs(det)<1e-10) continue;
    const u=((x-p[a]!)*vy-(y-p[a+1]!)*vx)/det;
    const v=((y-p[a+1]!)*ux-(x-p[a]!)*uy)/det;
    if(u>=-1e-6 && v>=-1e-6 && u+v<=1.000001)
      hits.add(Number(((1-u-v)*p[a+2]!+u*p[b+2]!+v*p[c+2]!).toFixed(4)));
  }
  return [...hits].sort((a,b)=>a-b);
}
function extents(proxy: BodyProxy, axis: number) {
  const values = proxy.positions.filter((_,i) => i%3 === axis);
  return [Math.min(...values),Math.max(...values)];
}
// Measure only triangles lying on each wall. A nearby tip or a single
// corner shared with the next wall doesn't count as an attachment.
function wallContacts(mesh:BodyProxy, dx=0, dy=0, draft=0) {
  const {positions:p, triangles:t}=mesh;
  const contacts=Array.from({length:4},()=>new Set<number>());
  for(let i=0;i<t.length;i+=3) {
    const ids=Array.from(t.slice(i,i+3),j=>j*3);
    for (const [wall,levels] of contacts.entries()) {
      const axis=wall%2, sign=wall<2?1:-1;
      if(!ids.every(j=>Math.abs(sign*p[j+axis]!-(axis?15:10)-draft*(p[j+2]!-5))<1e-4)) continue;
      for (const j of ids) {
        const height=(p[j+2]!-5-dx*p[j]!-dy*p[j+1]!)/Math.hypot(1,dx,dy);
        levels.add(Number(height.toFixed(3)));
      }
    }
  }
  return contacts.map(c=>[...c].sort((a,b)=>a-b));
}
for (const shape of ["slot","open","round"]) test("Slot supports on the " + shape + " section", async t => {
  const {core,scene} = await startCore(t, "Slot supports");
  const block = await rectangle(scene,[-18,-20],[18,20]);
  const body = (await core.solid.extrude(block.profile,{length1:10})).newSolids[0]!;
  const cut = shape==="round" ? await circle(scene,10) : await rectangle(scene,[-10,-15],[10,shape==="open"?25:15]);
  await core.solid.extrude(cut.profile,{mode:"cut",length1:10});
  const input:MembraneSlot = {body,points:shape==="round"?[[-10,0,5],[0,10,5],[10,0,5],[0,-10,5]]:points};
  const before = await scene.timeline.list();
  const preview = await core.support.membraneSlot({...input,thickness:"1 mm + 1 mm"},{preview:true});
  assert.ok("revision" in preview);
  assert.deepEqual(await scene.timeline.list(),before);
  const mesh = await scene.getProxyFor(preview.newMeshes![0]!,{preview:true,revision:preview.revision});
  assert.deepEqual(extents(mesh,2),[4,6]);
  assert.ok(mesh.positions.some((p,i)=> i%3===2 && Math.abs(p-5.2)<1e-5));
  if(shape!=="round") {
    assert.deepEqual(extents(mesh,0),[-10,10]);
    assert.deepEqual(extents(mesh,1),shape==="open"?[-12,12]:[-15,15]);
    assert.deepEqual(heights(mesh,10,0),[4.8,5.2]);
    assert.deepEqual(heights(mesh,9.5,0),[4.675,5.325]);
    assert.deepEqual(heights(mesh,9,0),[4.4,5.6]);
    assert.deepEqual(heights(mesh,8.5,0),[4.125,5.875]);
    assert.deepEqual(heights(mesh,8,0),[4,6]);
  }
  await assert.rejects(core.support.membraneSlot({body,points:points.map(([x,y,z])=>[x+80,y,z])}));
  const membrane = await core.support.membraneSlot({...input,separation:tabs});
  assert.deepEqual(membrane.removedSolids,[]);
  const proxy = await scene.getProxyFor(body);
  const faces = proxy.faces.filter(f=>{
    const ids=proxy.triangles.slice(f.firstTriangle*3,(f.firstTriangle+f.triangleCount)*3);
    return ids.every(i=>Math.abs(proxy.positions[i*3]!)<10.01) &&
      ids.some(i=>proxy.positions[i*3+2]!>9) && ids.some(i=>proxy.positions[i*3+2]!<1);
  }).map(f=>f.face);
  if (shape !== "round") {
    const sides = faces.filter(face => {
      const f=proxy.faces.find(f=>f.face===face)!;
      const ids=proxy.triangles.slice(f.firstTriangle*3,(f.firstTriangle+f.triangleCount)*3);
      return ids.every(i=>proxy.positions[i*3]===proxy.positions[ids[0]!*3]);
    });
    assert.equal(sides.length,2);
    const shifted=await core.support.branchedSlot({...input,surfaces:{faces:sides},branchSpacing:2,
      points:points.map(([x,y])=>[x,y,3])},{preview:true});
    assert.ok("revision" in shifted);
    const stack=await scene.getProxyFor(shifted.newMeshes![0]!,{preview:true,revision:shifted.revision});
    assert.deepEqual(heights(stack,10,0),[0.8,1.2,2.8,3.2,4.8,5.2,6.8,7.2,8.8,9.2]);
    for(const separation of [tabs,{type:"thinPlane"} as const]) {
      const pair=await core.support.branchedSlot({...input,surfaces:{faces:sides},separation},{preview:true});
      assert.ok("revision" in pair);
      const ribs=await scene.getProxyFor(pair.newMeshes![0]!,{preview:true,revision:pair.revision});
      if(shape==="open" && separation.type==="thinPlane") assert.deepEqual(extents(ribs,1),[-12,12]);
      for (const y of [-5,0,5]) assert.deepEqual(heights(ribs,0,y),[4.4,5.6]);
      for(const sign of [-1,1]) {
        assert.deepEqual(heights(ribs,sign*8,0),[1.4,2.6,4.4,5.6,7.4,8.6]);
        const split=heights(ribs,sign*5.75,0);
        assert.deepEqual(split,[2.9,4.1,4.4,5.6,5.9,7.1]);
        if(separation.type==="thinPlane") {
          assert.deepEqual(heights(ribs,sign*9,0),[1.6,2.4,4.6,5.4,7.6,8.4]);
          assert.deepEqual(heights(ribs,sign*10,8),[1.8,2.2,4.8,5.2,7.8,8.2]);
        } else {
          const cy=shape==="open"?0:2.5;
          assert.deepEqual(heights(ribs,sign*10,cy),[1.4,2.6,4.4,5.6,7.4,8.6]);
          assert.deepEqual(heights(ribs,sign*10,cy+1),[]);
        }
      }
    }
  }
  const branched = await core.support.branchedSlot({...input,surfaces:{faces}});
  assert.ok("id" in branched);
  const ref = branched.newMeshes![0]!;
  const branches = await scene.getProxyFor(ref);
  assert.equal(branches.meshName,"Branched Slot Support");
  assert.ok(Math.abs(extents(branches,2)[0]!-1.4)<1e-5);
  assert.deepEqual(heights(branches,0,0),[4.4,5.6]);
  await core.support.branchedSlot({...input,surfaces:{faces},separation:tabs},{editFeature:branched.id});
  const result = await scene.getProxyFor(ref);
  assert.notDeepEqual(result.positions,branches.positions);
  const {branch} = await scene.timeline.status();
  assert.ok((await scene.timeline.replay({branch,after:null})).success);
  assert.deepEqual((await scene.getProxyFor(ref)).triangles,result.triangles);
  const saved = (await scene.save()).file.base64;
  const opened = await core.scene.open(saved);
  assert.deepEqual((await opened.scene.getProxyFor({...ref,sceneId:opened.scene.id})).positions,result.positions);
  assert.ok((await opened.scene.export({format:"3mf"})).bytes.length);
  await opened.scene.close();
  const archive=unzipSync(Buffer.from(saved,"base64"));
  delete archive["scene.json"];
  const fresh=process.env.PAMATCAD_TEST_RUNTIME==="wasm"?core:(await startCore(t,"Replay saved supports")).core;
  const rebuilt=await fresh.scene.open(Buffer.from(zipSync(archive)).toString("base64"));
  assert.ok(rebuilt.rebuilt);
  assert.deepEqual((await rebuilt.scene.getProxyFor({...ref,sceneId:rebuilt.scene.id})).positions,result.positions);
  await rebuilt.scene.close();
  if (shape!=="slot") return;
  assert.equal(faces.length,4);
  const uneven:MembraneSlot["points"]=points.map(([x,y])=>[x,y,5+0.04*x+0.03*y]);
  for(const separation of [tabs,{type:"thinPlane"} as const]) {
    const expected=separation.type==="tabs"?[-3.6,-2.4,-0.6,0.6,2.4,3.6]:[-3.2,-2.8,-0.2,0.2,2.8,3.2];
    let first:BodyProxy|undefined;
    for(const order of [faces,[...faces].reverse()]) {
      const all=await core.support.branchedSlot({body,points:uneven,surfaces:{faces:order},separation},{preview:true});
      assert.ok("revision" in all);
      const mesh=await scene.getProxyFor(all.newMeshes![0]!,{preview:true,revision:all.revision});
      assert.deepEqual(wallContacts(mesh,0.04,0.03),[expected,expected,expected,expected]);
      if(first) {
        assert.deepEqual(mesh.positions,first.positions);
        assert.deepEqual(mesh.triangles,first.triangles);
      }
      first=mesh;
    }
  }
  await core.support.membraneSlot({...input,points:points.map(([x,y])=>[x,y,10])},{preview:true});
  await assert.rejects(core.support.membraneSlot({...input,body:{...body,sceneId:"foreign"}}));
  await assert.rejects(core.support.membraneSlot({...input,points:[[0,0,0],[1,1,1],[2,2,2]]}));
  await assert.rejects(core.support.membraneSlot({...input,separation:{type:"thinPlane",connectionWidth:12}}));
  await assert.rejects(core.support.branchedSlot({...input,surfaces:{faces:[]}}));
  await assert.rejects(core.support.branchedSlot({...input,surfaces:{faces},branchSpacing:1}));
  const source = (await core.mesh.tessellate({bodies:[body]})).newMeshes![0]!;
  const triangles = Array.from({length: (await scene.getProxyFor(source)).triangles.length/3}, (_,i)=>i);
  await assert.rejects(core.support.branchedSlot({...input,body:source,surfaces:{triangles:[9999]}}));
  await core.support.branchedSlot({...input,body:source,surfaces:{triangles}});
  await core.mesh.move({sceneId:scene.id,bodies:[source],translation:[0,0,0],rotation:[90,0,0]});
  const tilted=await core.support.membraneSlot({body:source,points:points.map(([x,y,z])=>[x,-z,y])});
  assert.deepEqual(extents(await scene.getProxyFor(tilted.newMeshes![0]!),1),[-6,-4]);
  const rotated=await core.support.branchedSlot({body:source,points:points.map(([x,y,z])=>[x,-z,y]),surfaces:{triangles}});
  const bounds=extents(await scene.getProxyFor(rotated.newMeshes![0]!),1);
  assert.deepEqual(bounds.map(n=>Number(n.toFixed(4))),[-8.6,-1.4]);
});

test("Branched open slot keeps the selected corners beyond the sample bounds", async t => {
  const {core,scene} = await startCore(t,"Five connected slot walls");
  const sketch = await scene.sketches.create(scene.construction.builtin.planes.xy);
  const corners: [number,number][] = [
    [-6.621473172987977,-13.53867946345976],
    [-11.358623381128584,5.633238899167438],
    [-2.1069900555041596,14.503931544865866],
    [22.41956232654949,19.120100023126735],
    [35.827069842738204,7.743264338575392],
    [37.97330307585569,-10.482047872340424],
    [29.49742715078631,-16.304131012950972],
    [21.064697039777982,-10.16875289084181],
    [21.253324468085108,4.570854532839962],
    [9.395163621646628,10.290601873265496],
    [-1.4205596669750251,6.765653908418132],
    [-2.7066951896392206,-0.2896623496762274],
    [1.513355689176685,-14.127327127659578],
  ];
  const edges = [];
  for (const [i,from] of corners.entries()) {
    const line = await sketch.primitives.add("line",{from,to:corners[(i+1)%corners.length]!});
    edges.push(line.curves[0]!);
  }
  await sketch.complete();
  const profile = await sketch.regions.only();
  const part = await core.solid.extrude(profile,{length1:15});
  const faces = await Promise.all(edges.slice(7,12).map(edge => part.faces.sideFaces1({profile,edge}).only()));
  const support = await core.support.branchedSlot({
    body:part.newSolids[0]!, surfaces:{faces},
    points:[
      [0.5427816705814621,-10.944787480854757,10.016479423980854],
      [-2.178593243994328,2.607330806783466,5.946879951176015],
      [3.993750977409946,8.530229709835112,7.651155891398957],
      [12.76105286475422,8.667075480503627,6.306659121830307],
      [19.87464779917173,5.235855087019445,5.750154037226821],
      [21.17547638618089,-1.5123109417145315,7.527980059381662],
      [21.119074937323603,-5.919602252540244,7.876886144715172],
    ],
    thickness:1.2, branchSpacing:3,
    separation:{type:"thinPlane",thickness:0.4,connectionWidth:2},
  });
  const ref = support.newMeshes![0]!;
  const {positions:p, triangles} = await scene.getProxyFor(ref);
  // A contact edge is shared only if both wall triangles use the same
  // vertex IDs. The lower sheet runs out of wall at the second corner.
  for (const [i,count] of [[8,5],[9,4],[10,5],[11,5]] as const) {
    const [x,y] = corners[i]!;
    const shared = new Map<string,Set<number>>();
    for (let j=0;j<triangles.length;j+=3) {
      const tri = Array.from(triangles.slice(j,j+3));
      const edge = tri.filter(v=>Math.hypot(p[3*v]!-x,p[3*v+1]!-y)<1e-4);
      if (edge.length!==2) continue;
      const key = edge.sort((a,b)=>a-b).join(",");
      for (const side of [i-1,i+1]) {
        const [u,v] = corners[side]!;
        if (!tri.every(k=>Math.abs((p[3*k]!-x)*(v-y)-(p[3*k+1]!-y)*(u-x))<1e-3)) continue;
        if (!shared.has(key)) shared.set(key,new Set());
        shared.get(key)!.add(side);
      }
    }
    assert.equal([...shared.values()].filter(s=>s.size===2).length,count,`corner ${i}`);
  }
  const {branch} = await scene.timeline.status();
  assert.ok((await scene.timeline.replay({branch,after:null})).success);
  const rebuilt = await scene.getProxyFor(ref);
  assert.deepEqual(rebuilt.positions,p);
  assert.deepEqual(rebuilt.triangles,triangles);
});

test("Mesh slot supports follow an irregular wall and handle noisy picks",async t=>{
  const {core,scene}=await startCore(t,"Irregular slot");
  const outer=[[-20,-21],[20,-21],[20,0],[20,21],[-20,21],[-20,0]];
  const inner=[[-10,-15],[10,-15],[9,0],[10,15],[-10,15],[-10,0]];
  const obj=["o Aperture"];
  for(const z of [0,10]) for(const [x,y] of [...outer,...inner]) obj.push(`v ${x} ${y} ${z}`);
  for(let i=1;i<=6;++i) {
    const j=i%6+1;
    obj.push(`f ${i} ${j} ${j+12} ${i+12}`,`f ${i+6} ${i+18} ${j+18} ${j+6}`,
      `f ${i} ${i+6} ${j+6} ${j}`,`f ${i+12} ${j+12} ${j+18} ${i+18}`);
  }
  const source=await core.mesh.import({sceneId:scene.id,filename:"opening.obj",format:"obj",base64:Buffer.from(obj.join("\n")).toString("base64")});
  const body=source.newMeshes![0]!;
  const picks:MembraneSlot["points"]=[[-10,-12,4.9],[9.8,-12,5],[9.8,12,5.1],[-10,12,5.2]];
  const membrane=await core.support.membraneSlot({body,points:picks});
  const proxy=await scene.getProxyFor(membrane.newMeshes![0]!);
  assert.ok(proxy.positions.some((x,i)=>i%3===0 && Math.abs(x-9)<0.01 && Math.abs(proxy.positions[i+1]!)<0.01));
  const surfaces={triangles:Array.from({length:48},(_,i)=>i)};
  await core.support.branchedSlot({body,points:picks,surfaces});
  await scene.export({format:"3mf"});
});

test("Painted contacts follow three inclined walls and leave the fourth clear",async t=>{
  const {core,scene}=await startCore(t,"Inclined walls");
  const obj=["o Tapered opening"];
  for(const z of [0,10]) {
    const d=(z-5)*0.1;
    for(const [x,y] of [[-1,-1],[1,-1],[1,1],[-1,1]] as const) obj.push(`v ${18*x} ${20*y} ${z}`);
    for(const [x,y] of [[-1,-1],[1,-1],[1,1],[-1,1]] as const) obj.push(`v ${(10+d)*x} ${(15+d)*y} ${z}`);
  }
  for(let i=1;i<=4;i++) {
    const j=i%4+1;
    obj.push(`f ${i} ${j} ${j+8} ${i+8}`,`f ${i+4} ${i+12} ${j+12} ${j+4}`,
      `f ${i} ${i+4} ${j+4} ${j}`,`f ${i+8} ${j+8} ${j+12} ${i+12}`);
  }
  const source=await core.mesh.import({sceneId:scene.id,filename:"draft.obj",format:"obj",base64:Buffer.from(obj.join("\n")).toString("base64")});
  const body=source.newMeshes![0]!;
  const proxy=await scene.getProxyFor(body);
  const triangles=Array.from({length:proxy.triangles.length/3},(_,i)=>i).filter(i=>{
    const ids=proxy.triangles.slice(i*3,i*3+3);
    return ids.every(j=>Math.abs(proxy.positions[j*3]!)<11) && ids.some(j=>proxy.positions[j*3+1]!>0);
  });
  assert.equal(triangles.length,6);
  const support=await core.support.branchedSlot({body,points,surfaces:{triangles}});
  const mesh=await scene.getProxyFor(support.newMeshes![0]!);
  const expected=[-3.2,-2.8,-0.2,0.2,2.8,3.2];
  assert.deepEqual(wallContacts(mesh,0,0,0.1),[expected,expected,expected,[]]);
});

test("Branched support connects across a narrow slot", async t => {
  const {core,scene}=await startCore(t,"Narrow slot");
  const block=await rectangle(scene,[-10,-20],[10,20]);
  const body=(await core.solid.extrude(block.profile,{length1:10})).newSolids[0]!;
  const cut=await rectangle(scene,[-3,-14],[3,14]);
  await core.solid.extrude(cut.profile,{mode:"cut",length1:10});
  const proxy=await scene.getProxyFor(body);
  const faces=proxy.faces.filter(f=>{
    const ids=proxy.triangles.slice(f.firstTriangle*3,(f.firstTriangle+f.triangleCount)*3);
    return ids.every(i=>Math.abs(proxy.positions[i*3]!)===3 && proxy.positions[i*3]===proxy.positions[ids[0]!*3]);
  }).map(f=>f.face);
  const result=await core.support.branchedSlot({body,points:points.map(([x,y,z])=>[x*0.3,y,z]),surfaces:{faces}});
  assert.deepEqual(extents(await scene.getProxyFor(result.newMeshes![0]!),0),[-3,3]);
  await scene.export({format:"3mf"});
});
