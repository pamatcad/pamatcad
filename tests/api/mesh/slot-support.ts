import assert from "node:assert/strict";
import { test } from "node:test";
import { unzipSync, zipSync } from "fflate";
import type { BodyProxy, MembraneSlot } from "@pamatcad/sdk";
import { startCore } from "../../support/core.js";
import { circle, near, rectangle, volume } from "../../support/extrude.js";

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
// Probe interpolated skin heights within the support tessellation tolerance.
function checkBlend(actual:number[], expected:number[]) {
  assert.equal(actual.length,expected.length);
  expected.forEach((v,i)=>near(actual[i]!,v,0.005));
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
  assert.ok(preview.operation.type==="membraneSlot" && !preview.operation.warning);
  assert.deepEqual(await scene.timeline.list(),before);
  const mesh = await scene.getProxyFor(preview.newMeshes![0]!,{preview:true,revision:preview.revision});
  assert.deepEqual(extents(mesh,2),[4,6]);
  assert.ok(mesh.positions.some((p,i)=> i%3===2 && Math.abs(p-5.2)<1e-5));
  if(shape!=="round") {
    assert.deepEqual(extents(mesh,0),[-10,10]);
    assert.deepEqual(extents(mesh,1),shape==="open"?[-12,12]:[-15,15]);
    assert.deepEqual(heights(mesh,10,0),[4.8,5.2]);
    checkBlend(heights(mesh,9.5,0),[4.675,5.325]);
    checkBlend(heights(mesh,9,0),[4.4,5.6]);
    checkBlend(heights(mesh,8.5,0),[4.125,5.875]);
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
        checkBlend(split,[2.9,4.1,4.4,5.6,5.9,7.1]);
        if(separation.type==="thinPlane") {
          checkBlend(heights(ribs,sign*9,0),[1.6,2.4,4.6,5.4,7.6,8.4]);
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
  if (shape==="round") {
    const round=await core.support.branchedSlot({...input,surfaces:{faces},output:"solid"});
    const step=await scene.export({format:"step",bodies:round.newSolids});
    assert.ok(Buffer.from(step.bytes).includes("CYLINDRICAL_SURFACE"));
    assert.ok(Buffer.from(step.bytes).includes("SURFACE_OF_REVOLUTION"));
  }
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
  assert.ok((await scene.export({format:"3mf"})).bytes.length);

  // The clipped outline must still meet the original BRep planes closely
  // enough for a Boolean, including at the uneven ends of a branch.
  assert.ok("id" in support && support.operation.type==="branchedSlot");
  const source=part.newSolids[0]!;
  const solid=await core.support.branchedSlot({...support.operation.inputs,output:"solid"},{editFeature:support.id});
  const tool=solid.newSolids[0]!;
  assert.ok((await scene.export({format:"3mf"})).bytes.length);
  const stock=await volume(await scene.bodies.get(source.id));
  const size=await volume(await scene.bodies.get(tool.id));
  await core.solid.boolean({main:source,tools:[tool]});
  near(await volume(await scene.bodies.get(source.id)),stock+size,0.01);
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
  assert.ok(membrane.operation.type==="membraneSlot" && !membrane.operation.warning);
  const proxy=await scene.getProxyFor(membrane.newMeshes![0]!);
  assert.ok(proxy.positions.some((x,i)=>i%3===0 && Math.abs(x-9)<0.01 && Math.abs(proxy.positions[i+1]!)<0.01));
  const surfaces={triangles:Array.from({length:48},(_,i)=>i)};
  await core.support.branchedSlot({body,points:picks,surfaces});
  await scene.export({format:"3mf"});
});

test("Membrane tabs reach nonparallel slot walls with off-plane picks",async t=>{
  const {core,scene}=await startCore(t,"Off-plane membrane picks");
  const sketch=await scene.sketches.create(scene.construction.builtin.planes.xy);
  const corners: [number,number][] = [
    [-12.374392923219244, -1.8472479185938977],
    [-3.3083516419981507, -1.4027809898242374],
    [-3.0815651017576298, 3.1947415587419075],
    [5.135652752081403, 5.7641940333024975],
    [8.790038159111937, -1.4166570305272888],
    [11.171513644773354, -18.56484158186864],
    [12.611803307123033, -23.57387546253469],
    [22.858175300647552, -22.419562326549496],
    [22.144426456984274, -14.722045559666975],
    [18.52928422756707, 7.210771276595747],
    [-4.320868987049029, 13.28956117021277],
    [-10.26241616558742, 9.525251503237744],
  ];
  const picks: MembraneSlot["points"] = [
    [-3.217201752893743, 0.445053743706012, 7.183708593291158],
    [0.24158171285580465, 4.233860615435333, 6.746888424730059],
    [6.4690926529701755, 3.1439902713955235, 6.580967654075721],
    [9.27204880666386, -4.887450148948119, 7.543811856316097],
    [10.290026539269547, -12.217557521034903, 9.22013633156348],
    [10.88942274738929, -16.533603366846364, 6.0014775173422095],
    [-3.280129428130749, -0.8306450208260685, 6.784190969518022],
    [3.228973100081703, 5.167991928006813, 7.457454946496],
    [-1.499503720723169, 3.6894383384224056, 7.159115339803975],
    [-3.1429358518957997, 1.9506062337413823, 6.557458581239189],
    [-3.116139233260128, 2.4938396069119335, 7.144719519925275],
  ];
  const edges=[];
  for(const [i,from] of corners.entries()){
    const line=await sketch.primitives.add("line",{from,to:corners[(i+1)%corners.length]!});
    edges.push(line.curves[0]!);
  }
  await sketch.complete();
  const profile=await sketch.regions.only();
  const part=await core.solid.extrude(profile,{length1:15});
  const body=part.newSolids[0]!;
  const cutoffFace=await part.faces.sideFaces1({profile,edge:edges[0]!}).only();
  const cutoffPlane={type:"face" as const,face:cutoffFace};

  // Measure tessellated contact on each actual wall, including its finite length.
  const contactArea=(mesh:BodyProxy,side:number)=>{
    const [x,y]=corners[side]!, [u,v]=corners[(side+1)%corners.length]!;
    const dx=u-x,dy=v-y,len=Math.hypot(dx,dy);
    const {positions:p,triangles}=mesh;
    let area=0;
    for(let i=0;i<triangles.length;i+=3){
      const ids=Array.from(triangles.slice(i,i+3),j=>j*3);
      if(!ids.every(j=>{
        const along=((p[j]!-x)*dx+(p[j+1]!-y)*dy)/len;
        const across=Math.abs((p[j]!-x)*dy-(p[j+1]!-y)*dx)/len;
        return across<1e-4 && along>=-1e-4 && along<=len+1e-4;
      })) continue;
      const [a,b,c]=ids.map(j=>[((p[j]!-x)*dx+(p[j+1]!-y)*dy)/len,p[j+2]!] as const);
      area+=Math.abs((b![0]-a![0])*(c![1]-a![1])-(b![1]-a![1])*(c![0]-a![0]))/2;
    }
    return area;
  };
  const input={body,points:picks,thickness:2,separation:{type:"tabs" as const,width:1,spacing:2,connectionWidth:1}};
  for(const output of ["mesh","solid"] as const){
    for(const cutoff of [undefined,cutoffPlane]){
      const result=await core.support.membraneSlot({...input,output,cutoffPlane:cutoff},{preview:true});
      assert.ok("revision" in result);
      const proxy=await scene.getProxyFor(result.newSolids[0]??result.newMeshes![0]!,{preview:true,revision:result.revision});
      for(const side of [1,2,3]) {
        assert.ok(contactArea(proxy,side)>1,`wall ${side}: missing membrane tabs (${output}, cutoff=${!!cutoff})`);
      }
      if(cutoff) near(contactArea(proxy,4),0,1e-6);
      else assert.ok(contactArea(proxy,4)>1,"missing tabs along the lower wall");
    }
  }
  await scene.discardPreview();
  const applied=await core.support.membraneSlot({...input,output:"solid",cutoffPlane});
  const ref=applied.newSolids[0]!;
  const before=await scene.getProxyFor(ref);
  assert.ok(contactArea(before,3)>1);
  const {branch}=await scene.timeline.status();
  assert.ok((await scene.timeline.replay({branch,after:null})).success);
  const replayed=await scene.getProxyFor(ref);
  assert.deepEqual(replayed.positions,before.positions);
  assert.deepEqual(replayed.triangles,before.triangles);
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

for (const branched of [false,true]) test((branched?"Branched":"Membrane")+" slot solid survives STEP and downstream operations",async t=>{
  const {core,scene}=await startCore(t,"Parametric slot");
  const block=await rectangle(scene,[-18,-20],[18,20]);
  const body=(await core.solid.extrude(block.profile,{length1:10})).newSolids[0]!;
  const cut=await rectangle(scene,[-10,-15],[10,15]);
  await core.solid.extrude(cut.profile,{mode:"cut",length1:10});
  const source=await scene.getProxyFor(body);
  const faces=source.faces.filter(f=>{
    const ids=source.triangles.slice(f.firstTriangle*3,(f.firstTriangle+f.triangleCount)*3);
    return ids.every(i=>Math.abs(source.positions[i*3]!)<10.01);
  }).map(f=>f.face);
  assert.equal(faces.length,4);
  const input={body,points,output:"solid" as const,thickness:branched?"1.2 mm":"2 mm"};
  const before=await scene.timeline.list();
  const preview=branched
    ? await core.support.branchedSlot({...input,surfaces:{faces},separation:tabs},{preview:true})
    : await core.support.membraneSlot({...input,separation:tabs},{preview:true});
  assert.deepEqual(await scene.timeline.list(),before);
  assert.equal(preview.newSolids.length,1);
  assert.equal(preview.newMeshes?.length??0,0);
  const support=branched
    ? await core.support.branchedSlot({...input,surfaces:{faces}})
    : await core.support.membraneSlot(input);
  assert.ok("id" in support);
  const ref=support.newSolids[0]!;
  assert.equal(support.newSolids.length,1);
  assert.deepEqual(await scene.bodies.all(),[body,ref]);
  near(await volume(await scene.bodies.get(body.id)),8400);
  const solid=await scene.bodies.get(ref.id);
  const size=await volume(solid);
  assert.ok(size>0);
  assert.ok((await solid.faces.all()).length<80);
  const saved=await scene.save();
  const reopened=await core.scene.open(saved.file.base64);
  near(await volume(await reopened.scene.bodies.get(ref.id)),size,1e-4);
  await reopened.scene.close();

  const step=(await scene.export({format:"step",bodies:[ref]})).bytes;
  assert.ok(Buffer.from(step).includes("B_SPLINE_SURFACE_WITH_KNOTS"));
  const imported=await core.solid.import({sceneId:scene.id,format:"step",filename:"support.step",base64:Buffer.from(step).toString("base64")});
  assert.equal(imported.newSolids.length,1);
  near(await volume(await scene.bodies.get(imported.newSolids[0]!.id)),size,1e-3);
  const join=await core.solid.boolean({main:body,tools:[ref]});
  near(await volume(await scene.bodies.get(body.id)),8400+size,0.01);
  assert.ok((await scene.dependencies()).edges.some(e=>e.source===support.id && e.target===join.id));
  await scene.history.undo();
  await scene.history.undo();
  const edit={editFeature:support.id};
  const meshInput={...input,output:"mesh" as const};
  const mesh=branched
    ? await core.support.branchedSlot({...meshInput,surfaces:{faces}},edit)
    : await core.support.membraneSlot(meshInput,edit);
  assert.equal(mesh.newSolids.length,0);
  const {positions:p,triangles:ids}=await scene.getProxyFor(mesh.newMeshes![0]!);
  let signed=0;
  for(let i=0;i<ids.length;i+=3) {
    const a=3*ids[i]!, b=3*ids[i+1]!, c=3*ids[i+2]!;
    signed+=p[a]!*(p[b+1]!*p[c+2]!-p[b+2]!*p[c+1]!)
      +p[a+1]!*(p[b+2]!*p[c]!-p[b]!*p[c+2]!)
      +p[a+2]!*(p[b]!*p[c+1]!-p[b+1]!*p[c]!);
  }
  near(signed/6,size,size*0.001);
  const restored=branched
    ? await core.support.branchedSlot({...input,surfaces:{faces}},edit)
    : await core.support.membraneSlot(input,edit);
  near(await volume(await scene.bodies.get(restored.newSolids[0]!.id)),size);
  const {branch}=await scene.timeline.status();
  assert.ok((await scene.timeline.replay({branch,after:null})).success);
  near(await volume(await scene.bodies.get(restored.newSolids[0]!.id)),size);
});

test("Broken scan sections use ordered or angular projected picks and retain paint",async t=>{
  const {core,scene}=await startCore(t,"Incomplete scan");
  // Two disconnected walls and no end caps. Both section chains are open.
  const obj=["o Scan"];
  for(const x of [-10,10]) for(const [y,z] of [[-15,0],[15,0],[15,10],[-15,10]])
    obj.push(`v ${x} ${y} ${z}`);
  obj.push("f 1 2 3 4","f 5 8 7 6");
  const source=await core.mesh.import({sceneId:scene.id,filename:"scan.obj",format:"obj",base64:Buffer.from(obj.join("\n")).toString("base64")});
  const body=source.newMeshes![0]!;
  const before=await scene.timeline.list();
  const crossed=[points[0]!,points[2]!,points[1]!,points[3]!];
  for(const picks of [points,crossed]){
    const preview=await core.support.membraneSlot({body,points:picks},{preview:true});
    assert.ok("revision" in preview && preview.operation.type==="membraneSlot");
    assert.match(preview.operation.warning??"",/incomplete.*5%/);
    const mesh=await scene.getProxyFor(preview.newMeshes![0]!,{preview:true,revision:preview.revision});
    for(const axis of [0,1]) {
      const [lo,hi]=extents(mesh,axis);
      near(lo!,axis?-12.6:-10.5,0.01);
      near(hi!,axis?12.6:10.5,0.01);
    }
  }
  // Angular sorting would fill the notch in this valid concave pick order.
  const notch:MembraneSlot["points"]=[[-16,-16,5],[16,-16,5],[16,16,5],[5,16,5],[5,4,5],[-5,4,5],[-5,16,5],[-16,16,5]];
  const concave=await core.support.membraneSlot({body,points:notch},{preview:true});
  assert.ok("revision" in concave);
  const bridge=await scene.getProxyFor(concave.newMeshes![0]!,{preview:true,revision:concave.revision});
  assert.deepEqual(heights(bridge,0,10),[]);
  assert.deepEqual(heights(bridge,10,10),[4,6]);
  const tilted=await core.support.membraneSlot({body,points:[[-10,-12,4],[10,-5,6],[10,12,6],[-10,9,4]],output:"solid"},{preview:true});
  assert.equal(tilted.newSolids.length,1);
  assert.deepEqual(await scene.timeline.list(),before);
  const membrane=await core.support.membraneSlot({body,points:crossed,separation:tabs,output:"solid"});
  assert.ok(membrane.operation.type==="membraneSlot" && membrane.operation.warning);
  assert.ok(await volume(await scene.bodies.get(membrane.newSolids[0]!.id))>0);
  const scan=await scene.getProxyFor(body);
  const triangles=[0,1,2,3].filter(i=>scan.positions[3*scan.triangles[3*i]!]===10);
  assert.equal(triangles.length,2);
  const support=await core.support.branchedSlot({body,points:crossed,surfaces:{triangles},output:"mesh"});
  assert.ok("id" in support && support.operation.type==="branchedSlot");
  assert.match(support.operation.warning??"",/incomplete.*5%/);
  const ref=support.newMeshes![0]!;
  const result=await scene.getProxyFor(ref);
  assert.deepEqual(heights(result,10.5,0),[1.8,2.2,4.8,5.2,7.8,8.2]);
  assert.deepEqual(heights(result,-10.5,0),[]);
  await assert.rejects(core.support.branchedSlot({body,points,surfaces:{triangles:[]}}),/Choose walls/);
  const {branch}=await scene.timeline.status();
  assert.ok((await scene.timeline.replay({branch,after:null})).success);
  assert.deepEqual((await scene.getProxyFor(ref)).positions,result.positions);
  const opened=(await core.scene.open((await scene.save()).file.base64)).scene;
  const op=(await opened.features.get(support.id)).operation;
  assert.ok(op.type==="branchedSlot" && op.warning===support.operation.warning);
  await opened.close();
});

for (const branched of [false,true]) test((branched?"Branched":"Membrane")+" cutoff plane references and edge cases", async t => {
  const {core,scene}=await startCore(t,"Support cutoff");
  const outer=await rectangle(scene,[-18,-20],[18,20]);
  const body=(await core.solid.extrude(outer.profile,{length1:10})).newSolids[0]!;
  const hole=await rectangle(scene,[-10,-15],[10,15]);
  await core.solid.extrude(hole.profile,{mode:"cut",length1:10});
  const source=await scene.getProxyFor(body);
  const onPlane=(proxy:BodyProxy, triangle:number, axis:number, value:number) =>
    Array.from(proxy.triangles.slice(3*triangle,3*triangle+3)).every(i=>Math.abs(proxy.positions[3*i+axis]!-value)<1e-5);
  const faces=source.faces.filter(f=>[0,1].some(axis=>[-1,1].some(sign=>
    Array.from({length:f.triangleCount},(_,i)=>f.firstTriangle+i).every(i=>onPlane(source,i,axis,sign*(axis?15:10)))))).map(f=>f.face);
  const datum=async (axis:"xy"|"yz"|"xz",offset:number)=>{
    const feature=await scene.construction.create({type:"offsetPlane",support:scene.construction.builtin.planes[axis],offset});
    assert.ok("id" in feature);
    return {type:"plane" as const,plane:{sceneId:scene.id,id:feature.id}};
  };
  const middle=await datum("yz",0);
  const off=await datum("yz",30);
  const empty=await datum("yz",12);
  const allOn=await datum("xy",5);
  const cutter=await rectangle(scene,[0,24],[2,28]);
  const cutterFeature=await core.solid.extrude(cutter.profile,{length1:10});
  const cutterBody=cutterFeature.newSolids[0]!;
  const cutterProxy=await scene.getProxyFor(cutterBody);
  const planar=cutterProxy.faces.find(f=>Array.from({length:f.triangleCount},(_,i)=>f.firstTriangle+i).every(i=>onPlane(cutterProxy,i,0,0)))!;
  assert.ok(planar);
  const curved=await circle(scene,3,[40,0]);
  const cylinder=(await core.solid.extrude(curved.profile,{length1:10})).newSolids[0]!;
  const cylinderProxy=await scene.getProxyFor(cylinder);
  const cylinderBody=await scene.bodies.get(cylinder.id);
  const cylinderProperties=await Promise.all(cylinderProxy.faces.map(f=>cylinderBody.faces.properties(f.face)));
  const curvedFace=cylinderProxy.faces[cylinderProperties.findIndex(p=>p.surface==="cylinder")]!;
  assert.ok(curvedFace);
  // Opposite winding, same world-space plane. Translation must be applied to the mesh reference.
  const mesh=(await core.mesh.import({sceneId:scene.id,filename:"cutoff.obj",format:"obj",
    base64:Buffer.from("v -2 24 0\nv -2 28 0\nv -2 24 10\nv -2 28 10\nf 1 2 3\nf 2 3 4").toString("base64")})).newMeshes![0]!;
  const positioned=await core.mesh.move({sceneId:scene.id,bodies:[mesh],translation:[2,0,0],rotation:[0,0,0]});
  assert.ok("id" in positioned);
  const run=(input:MembraneSlot,execution:{preview?:boolean;editFeature?:string}={preview:true})=>branched
    ? core.support.branchedSlot({...input,surfaces:{faces}},execution)
    : core.support.membraneSlot(input,execution);
  const preview=async(input:MembraneSlot)=>{
    const result=await run(input);
    assert.ok("revision" in result);
    return scene.getProxyFor(result.newSolids[0]??result.newMeshes![0]!,{preview:true,revision:result.revision});
  };
  const left:MembraneSlot["points"]=[...points,[-10,0,5],[0,15,5]];
  const right:MembraneSlot["points"]=[...points,[10,0,5],[0,15,5]];
  const input:MembraneSlot={body,points:left};
  const before=await scene.timeline.list();
  for(const output of ["mesh","solid"] as const) {
    const base=await preview({...input,output});
    const unchanged=await preview({...input,output,cutoffPlane:off});
    assert.deepEqual(unchanged.positions,base.positions);
    assert.deepEqual(unchanged.triangles,base.triangles);
    for(const cutoffPlane of [middle,{type:"face" as const,face:planar.face},
      {type:"triangle" as const,body:mesh,triangle:0},{type:"triangle" as const,body:mesh,triangle:1}]) {
      const clipped=await preview({...input,output,cutoffPlane});
      near(extents(clipped,0)[0]!,-10,1e-5);
      near(extents(clipped,0)[1]!,0,1e-5);
      const flipped=await preview({...input,points:right,output,cutoffPlane});
      near(extents(flipped,0)[0]!,0,1e-5);
      near(extents(flipped,0)[1]!,10,1e-5);
    }
  }
  await assert.rejects(run({...input,points,cutoffPlane:middle}),/more opening points/);
  await assert.rejects(run({...input,cutoffPlane:allOn}),/more opening points/);
  // All points lie on the source's exterior walls. Their centroid is in the
  // opening, but the majority half-space is beyond the opening's extent.
  await assert.rejects(run({...input,points:[[-18,-12,5],[-18,12,5],[18,-12,5],[18,0,5],[18,12,5]],cutoffPlane:empty}),/entire support/);
  await assert.rejects(run({...input,cutoffPlane:{type:"face",face:curvedFace.face}}),/planar cutoff/);
  await assert.rejects(run({...input,cutoffPlane:{type:"triangle",body:mesh,triangle:999}}),/Reselect/);
  await assert.rejects(run({...input,cutoffPlane:{type:"triangle",body:{...mesh,sceneId:"foreign"},triangle:0}}),/this scene/);
  await assert.rejects(run({...input,cutoffPlane:{type:"plane",plane:{sceneId:scene.id,id:"missing"}}}));
  assert.deepEqual(await scene.timeline.list(),before);
  await scene.discardPreview();
  const result=await run({...input,cutoffPlane:middle,output:"solid"},{});
  assert.ok("id" in result);
  const ref=result.newSolids[0]!;
  const clipped=await scene.getProxyFor(ref);
  const size=await volume(await scene.bodies.get(ref.id));
  for (const [cutoffPlane, dependency] of [
    [{type:"face" as const,face:planar.face},cutterFeature.id],
    [{type:"triangle" as const,body:mesh,triangle:1},positioned.id],
  ] as const) {
    const changed=await run({...input,cutoffPlane,output:"solid"},{editFeature:result.id});
    near(await volume(await scene.bodies.get(changed.newSolids[0]!.id)),size);
    assert.ok((await scene.dependencies()).edges.some(edge=>edge.source===dependency && edge.target===result.id));
  }
  const restored=await run({...input,output:"solid"},{editFeature:result.id});
  assert.ok(await volume(await scene.bodies.get(restored.newSolids[0]!.id))>size);
  const reapplied=await run({...input,cutoffPlane:middle,output:"solid"},{editFeature:result.id});
  near(await volume(await scene.bodies.get(reapplied.newSolids[0]!.id)),size);
  const {branch}=await scene.timeline.status();
  assert.ok((await scene.timeline.replay({branch,after:null})).success);
  assert.deepEqual((await scene.getProxyFor(ref)).positions,clipped.positions);
  assert.deepEqual((await scene.getProxyFor(body)).positions,source.positions);
  const opened=(await core.scene.open((await scene.save()).file.base64)).scene;
  const op=(await opened.features.get(result.id)).operation;
  assert.ok(op.type==="membraneSlot" || op.type==="branchedSlot");
  assert.deepEqual(op.inputs.cutoffPlane,{...middle,plane:{...middle.plane,sceneId:opened.id}});
  await opened.close();
  assert.ok((await scene.dependencies()).edges.some(edge=>edge.source===middle.plane.id && edge.target===result.id));
  const archive=unzipSync(Buffer.from((await scene.save()).file.base64,"base64"));
  delete archive["scene.json"];
  const rebuilt=await core.scene.open(Buffer.from(zipSync(archive)).toString("base64"));
  assert.ok(rebuilt.rebuilt);
  assert.deepEqual((await rebuilt.scene.getProxyFor({...ref,sceneId:rebuilt.scene.id})).positions,clipped.positions);
  await rebuilt.scene.close();
  const meshSource=(await core.mesh.tessellate({bodies:[body],keepOriginalBody:true})).newMeshes![0]!;
  const meshProxy=await scene.getProxyFor(meshSource);
  const triangles=Array.from({length:meshProxy.triangles.length/3},(_,i)=>i);
  const meshInput:MembraneSlot={...input,body:meshSource,cutoffPlane:middle};
  const meshResult=branched?await core.support.branchedSlot({...meshInput,surfaces:{triangles}},{preview:true})
    :await core.support.membraneSlot(meshInput,{preview:true});
  assert.ok("revision" in meshResult);
  const meshClip=await scene.getProxyFor(meshResult.newMeshes![0]!,{preview:true,revision:meshResult.revision});
  near(extents(meshClip,0)[0]!,-10,1e-5);
  near(extents(meshClip,0)[1]!,0,1e-5);
});

for (const branched of [false,true]) test((branched?"Branched":"Membrane")+" cutoff rejects disconnected support",async t=>{
  const {core,scene}=await startCore(t,"Disconnected cutoff");
  const outer=await rectangle(scene,[-26,-26],[26,26]);
  const body=(await core.solid.extrude(outer.profile,{length1:10})).newSolids[0]!;
  const sketch=await scene.sketches.create(scene.construction.builtin.planes.xy);
  const corners:[number,number][]=[[-20,-20],[20,-20],[20,20],[8,20],[8,-8],[-8,-8],[-8,20],[-20,20]];
  for(let i=0;i<corners.length;i++) await sketch.primitives.add("line",{from:corners[i]!,to:corners[(i+1)%corners.length]!});
  await sketch.complete();
  const hole=await core.solid.extrude(await sketch.regions.only(),{mode:"cut",length1:10});
  assert.ok(hole.affectedSolids.length);
  const proxy=await scene.getProxyFor(body);
  const faces=proxy.faces.filter(f=>{
    const ids=proxy.triangles.slice(f.firstTriangle*3,(f.firstTriangle+f.triangleCount)*3);
    return ids.every(i=>Math.abs(proxy.positions[3*i]!)<=20 && Math.abs(proxy.positions[3*i+1]!)<=20)
      && ids.some(i=>proxy.positions[3*i+2]===0) && ids.some(i=>proxy.positions[3*i+2]===10);
  }).map(f=>f.face);
  const picks:MembraneSlot["points"]=[[-20,-20,5],[20,-20,5],[20,20,5],[-8,20,5],[-20,20,5],[-20,15,5],[-20,10,5],[-20,5,5],[-20,0,5],[-20,-5,5]];
  const datum=await scene.construction.create({type:"offsetPlane",support:scene.construction.builtin.planes.xz,offset:0});
  assert.ok("id" in datum);
  const input:MembraneSlot={body,points:picks};
  const run=(input:MembraneSlot)=>branched?core.support.branchedSlot({...input,surfaces:{faces}},{preview:true}):core.support.membraneSlot(input,{preview:true});
  await run(input);
  await assert.rejects(run({...input,cutoffPlane:{type:"plane",plane:{sceneId:scene.id,id:datum.id}}}),/disconnected support pieces/);
});
