import assert from "node:assert/strict";
import { test } from "node:test";
import { unzipSync,zipSync } from "fflate";
import type { BodyProxy, MembraneBottom } from "@pamatcad/sdk";
import { startCore } from "../../support/core.js";
import { circle, near, rectangle, volume } from "../../support/extrude.js";

function range(proxy:BodyProxy,axis:number,at?:(v:number[])=>boolean){
  const values=[];
  for(let i=0;i<proxy.positions.length;i+=3){
    if(!at || at(Array.from(proxy.positions.slice(i,i+3))))values.push(proxy.positions[i+axis]!);
  }
  assert.ok(values.length);
  return [Math.min(...values),Math.max(...values)];
}

for(const side of [false,true])for(const mesh of [false,true]){
  test((side?"Side":"Bottom")+" path supports on "+(mesh?"mesh":"solid"),async t=>{
    const {core,scene}=await startCore(t,"Path supports");
    const {profile}=await rectangle(scene,[-20,-15],[20,15]);
    const solid=(await core.solid.extrude(profile,{start:{type:"offset",offset:12},length1:28})).newSolids[0]!;
    const body=mesh?(await core.mesh.tessellate({bodies:[solid]})).newMeshes![0]!:solid;
    const source=await scene.getProxyFor(body);
    const onFace=(i:number)=>source.triangles.slice(i*3,i*3+3).every(j=>source.positions[3*j+(side?0:2)]===(side?20:12));
    const triangles=Array.from({length:source.triangles.length/3},(_,i)=>i).filter(onFace);
    const faces=source.faces.filter(f=>onFace(f.firstTriangle)).map(f=>f.face);
    const points:MembraneBottom["points"]=side?[[20,0,13],[20,0,38]]:[[-12,0,12],[12,0,12]];
    const input={body,points,surfaces:mesh?{triangles}:{faces}};
    const membrane=side?core.support.membraneSide:core.support.membraneBottom;
    const branched=side?core.support.branchedSide:core.support.branchedBottom;
    const before=await scene.timeline.list();
    const preview=await membrane({...input,thickness:"1 mm + 1 mm"},{preview:true});
    assert.ok("revision" in preview);
    assert.ok("guide" in preview.operation && Array.isArray(preview.operation.guide));
    assert.deepEqual(preview.operation.guide.map(s=>s.origin),points);
    const proxy=await scene.getProxyFor(preview.newSolids[0]!,{preview:true,revision:preview.revision});
    assert.deepEqual(range(proxy,2),[0,side?38:12]);
    assert.deepEqual(range(proxy,1,v=>v[2]===0),side?[-2.5,2.5]:[-4,4]);
    if(side)assert.deepEqual(range(proxy,0),[20,30]);
    else assert.deepEqual(range(proxy,1,v=>v[2]===3),[-1,1]);
    assert.deepEqual(before,await scene.timeline.list());
    await scene.discardPreview();
    await assert.rejects(membrane({...input,surfaces:mesh?{triangles:[]}:{faces:[]}}));
    await assert.rejects(branched({...input,branchSpacing:0.1}));
    await assert.rejects(branched({...input,branchCount:1}));
    if(!mesh && side)await assert.rejects(core.support.membraneSide({...input,flip:true}),/intersects/);
    const result=await membrane(input);
    assert.ok("id" in result);
    const ref=result.newSolids[0]!;
    const size=await volume(await scene.bodies.get(ref.id));
    assert.ok(size>0);
    if(!side) {
      await core.support.membraneBottom({...input,bottomExtension:0},{editFeature:result.id});
      near(await volume(await scene.bodies.get(ref.id)),size-24*9);
      await core.support.membraneBottom(input,{editFeature:result.id});
    }
    for(const branchDirection of ["perpendicular","parallel"] as const){
      for(const separation of [{type:"thinPlane"},{type:"tabs"}] as const){
        const feature=await branched({...input,branchDirection,separation,output:"mesh"});
        assert.ok("id" in feature);
        const support=await scene.getProxyFor(feature.newMeshes![0]!);
        assert.equal(range(support,2)[0],0);
        const contact=(p:number[])=>p[side?0:2]===(side?20:12);
        const [low,high]=range(support,1,contact);
        const half=(branchDirection==="parallel"?0:3)+(separation.type==="tabs"?0.6:0.2);
        near(low!,-half);
        near(high!,half);
        if(branchDirection==="parallel"){
          const centers=new Set<number>();
          for(let i=0;i<support.positions.length;i+=3){
            if(support.positions[i+(side?0:2)]!==(side?20:12))continue;
            centers.add(Number(support.positions[i+(side?2:0)]!.toFixed(3)));
          }
          // At least two full groups of three tips, with two edges per tip.
          assert.ok(centers.size>=12);
        }
      }
    }
    assert.ok((await scene.export({format:"step",bodies:[ref]})).bytes.length);
    assert.ok((await scene.export({format:"3mf"})).bytes.length);
    const {branch}=await scene.timeline.status();
    assert.ok((await scene.timeline.replay({branch,after:null})).success);
    assert.deepEqual((await scene.getProxyFor(ref)).positions,proxy.positions);
    assert.deepEqual((await scene.getProxyFor(body)).positions,source.positions);
    const saved=(await scene.save()).file.base64;
    const opened=(await core.scene.open(saved)).scene;
    assert.equal((await opened.features.get(result.id)).operation.type,side?"membraneSide":"membraneBottom");
    await opened.close();
    if(!mesh && !side){
      const files=unzipSync(Buffer.from(saved,"base64"));
      delete files["scene.json"];
      const rebuilt=(await core.scene.open(Buffer.from(zipSync(files)).toString("base64"))).scene;
      near(await volume(await rebuilt.bodies.get(ref.id)),size);
      await rebuilt.close();
    }
  });
}

test("Curved bottom path and inclined side path on a rotated base",async t=>{
  const {core,scene}=await startCore(t,"Rotated supports");
  const {profile}=await rectangle(scene,[12,-25],[40,25]);
  const body=(await core.solid.extrude(profile,{length1:40})).newSolids[0]!;
  const source=await scene.getProxyFor(body);
  const basePlane={type:"plane" as const,plane:scene.construction.builtin.planes.yz};
  const facesAt=(axis:number,value:number)=>source.faces.filter(f=>source.triangles
    .slice(f.firstTriangle*3,(f.firstTriangle+f.triangleCount)*3)
    .every(j=>source.positions[3*j+axis]===value)).map(f=>f.face);
  const bottom=await core.support.branchedBottom({body,basePlane,surfaces:{faces:facesAt(0,12)},
    points:[[12,-10,15],[12,0,17],[12,10,15]],branchCount:4,branchSpacing:2});
  const proxy=await scene.getProxyFor(bottom.newSolids[0]!);
  assert.deepEqual(range(proxy,0),[0,12]);
  const parallel=await core.support.branchedBottom({body,basePlane,surfaces:{faces:facesAt(0,12)},
    points:[[12,-10,15],[12,0,17],[12,10,15]],branchDirection:"parallel"});
  assert.deepEqual(range(await scene.getProxyFor(parallel.newSolids[0]!),0),[0,12]);
  const side=await core.support.membraneSide({body,basePlane,surfaces:{faces:facesAt(1,25)},
    points:[[14,25,15],[22,25,17],[38,25,15]],baseExtension:14,endWidth:8});
  const buttress=await scene.getProxyFor(side.newSolids[0]!);
  assert.deepEqual(range(buttress,0),[0,38]);
  assert.deepEqual(range(buttress,2,p=>p[1]===39),[11,19]);
});

test("Side contacts follow a cylindrical face",async t=>{
  const {core,scene}=await startCore(t,"Curved wall");
  const {profile}=await circle(scene,20);
  const body=(await core.solid.extrude(profile,{length1:40})).newSolids[0]!;
  const source=await scene.getProxyFor(body);
  const faces=source.faces.filter(f=>f.triangleCount===Math.max(...source.faces.map(face=>face.triangleCount))).map(f=>f.face);
  const result=await core.support.branchedSide({body,surfaces:{faces},points:[[20,0,4],[20,0,32]]});
  const proxy=await scene.getProxyFor(result.newSolids[0]!);
  assert.ok(range(proxy,0)[0]!<19.8);
  assert.equal(range(proxy,0)[1],30);
});

test("Painted side contacts respect gaps and can flip on an open scan", async t=>{
  const {core,scene}=await startCore(t,"Open wall");
  const vertices=[2,10,20,30].flatMap(z=>[-10,10].map(y=>"v 0 "+y+" "+z));
  const obj=["o Wall",...vertices,"f 1 2 4 3","f 3 4 6 5","f 5 6 8 7"];
  const body=(await core.mesh.import({sceneId:scene.id,filename:"wall.obj",format:"obj",
    base64:Buffer.from(obj.join("\n")).toString("base64")})).newMeshes![0]!;
  const points:MembraneBottom["points"]=[[0,0,4],[0,0,26]];
  await assert.rejects(core.support.membraneSide({body,points,surfaces:{triangles:[0,1,4,5]}}),/contact/i);
  const surfaces={triangles:[0,1,2,3,4,5]};
  for(const flip of [false,true]){
    const result=await core.support.membraneSide({body,points,surfaces,flip});
    const proxy=await scene.getProxyFor(result.newSolids[0]!);
    assert.deepEqual(range(proxy,0),flip?[-10,0]:[0,10]);
  }
});

test("Base trims a partial foot, the connection and disconnected bottom branches", async t=>{
  const {core,scene}=await startCore(t,"Clipped supports");
  const {profile}=await rectangle(scene,[-15,-10],[15,10]);
  const body=(await core.solid.extrude(profile,{start:{type:"offset",offset:10},length1:5})).newSolids[0]!;
  const source=await scene.getProxyFor(body);
  const surfaces={faces:source.faces.filter(f=>source.triangles
    .slice(f.firstTriangle*3,(f.firstTriangle+f.triangleCount)*3)
    .every(j=>source.positions[3*j+2]===10)).map(f=>f.face)};
  const points:MembraneBottom["points"]=[[-10,0,10],[10,0,10]];
  const base=async(offset:number)=>{
    const datum=await scene.construction.create({type:"offsetPlane",support:scene.construction.builtin.planes.xy,offset});
    assert.ok("id" in datum);
    return {type:"plane" as const,plane:{sceneId:scene.id,id:datum.id}};
  };
  const partial=await core.support.membraneBottom({body,points,surfaces,basePlane:await base(7)});
  const foot=await scene.getProxyFor(partial.newSolids[0]!);
  assert.deepEqual(range(foot,2),[7,10]);
  assert.deepEqual(range(foot,1,p=>p[2]===7),[-2,2]);
  const basePlane=await base(9);
  const input={body,points,surfaces,basePlane};
  const through=await core.support.membraneBottom(input);
  const tip=await scene.getProxyFor(through.newSolids[0]!);
  assert.deepEqual(range(tip,2),[9,10]);
  near(range(tip,1)[1]!,0.6,0.005);
  for(const branchDirection of ["parallel","perpendicular"] as const){
    const settings={...input,branchDirection};
    const expected=branchDirection==="parallel"?6:3;
    const preview=await core.support.branchedBottom(settings,{preview:true});
    assert.ok("revision" in preview);
    assert.equal(preview.newSolids.length,expected);
    for(const ref of preview.newSolids){
      const proxy=await scene.getProxyFor(ref,{preview:true,revision:preview.revision});
      assert.deepEqual(range(proxy,2),[9,10]);
    }
    const result=await core.support.branchedBottom(settings);
    assert.equal(result.newSolids.length,expected);
    const keys=new Set<string>();
    for(const ref of result.newSolids){
      const proxy=await scene.getProxyFor(ref);
      assert.ok(await volume(await scene.bodies.get(ref.id))>0);
      assert.ok(proxy.faces[0]!.faceKeys.length);
      keys.add(proxy.faces[0]!.faceKeys[0]!);
    }
    assert.equal(keys.size,expected);
    const meshes=await core.support.branchedBottom({...settings,output:"mesh"});
    assert.equal(meshes.newMeshes?.length,expected);
    for(const ref of meshes.newMeshes!)assert.deepEqual(range(await scene.getProxyFor(ref),2),[9,10]);
  }
  const sideFaces=source.faces.filter(f=>source.triangles
    .slice(f.firstTriangle*3,(f.firstTriangle+f.triangleCount)*3)
    .every(j=>source.positions[3*j]===15)).map(f=>f.face);
  const clipped=await core.support.membraneSide({body,surfaces:{faces:sideFaces},basePlane:await base(12),
    points:[[15,0,10.5],[15,0,14.5]]});
  assert.deepEqual(range(await scene.getProxyFor(clipped.newSolids[0]!),2),[12,14.5]);
  const pads=await core.support.membraneBottom({...input,separation:{type:"tabs"}});
  assert.equal(pads.newSolids.length,4);
  const {branch}=await scene.timeline.status();
  assert.ok((await scene.timeline.replay({branch,after:null})).success);
  const reopened=(await core.scene.open((await scene.save()).file.base64)).scene;
  for(const ref of pads.newSolids)assert.ok(await volume(await reopened.bodies.get(ref.id))>0);
  await reopened.close();
});

test("Parallel branches on three picks on the sloped solid underside",async t=>{
  const {core,scene}=await startCore(t,"Sloped underside");
  const sketch=await scene.sketches.create(scene.construction.builtin.planes.yz);
  const corners:[number,number][]=[[-17.18875052653872,12.7433261373222],[13.226885004211075,0.13091038332051852],[13,26],[-17,26]];
  for(let i=0;i<corners.length;i++)await sketch.primitives.add("line",{from:corners[i]!,to:corners[(i+1)%corners.length]!});
  await sketch.complete();
  const body=(await core.solid.extrude(await sketch.regions.only(),{length1:5})).newSolids[0]!;
  const source=await scene.getProxyFor(body);
  const surfaces={faces:source.faces.filter(f=>source.triangles
    .slice(f.firstTriangle*3,(f.firstTriangle+f.triangleCount)*3)
    .every(j=>source.positions[3*j+2]!<13)).map(f=>f.face)};
  const points:MembraneBottom["points"]=[[3.406183,-13.060697,11.031551],[3.130985,-7.108399,8.563318],[3.318006,-2.369591,6.598282]];
  const input={body,points,surfaces,branchDirection:"parallel" as const};
  for(const opts of [{},{thickness:0.8,branchSpacing:1,separation:{type:"tabs" as const,width:1,spacing:5}}]){
    const result=await core.support.branchedBottom({...input,...opts});
    const proxy=await scene.getProxyFor(result.newSolids[0]!);
    near(range(proxy,2)[0]!,0);
    assert.ok(range(proxy,2)[1]!>10);
  }
  const slope=(y:number)=>0.13091038332051852+(13.226885004211075-y)*(12.7433261373222-.13091038332051852)/(13.226885004211075+17.18875052653872);
  // The cut through the foot falls very close to a curve sample on
  // these bends. Its position must not change the local width direction.
  for(const [end,offset] of [[12,0],[0,.35],[-4,1]] as const){
    const mid=(end-15)/2;
    const descending:MembraneBottom["points"]=[[2.5,-15,slope(-15)],[2.5+offset,mid,slope(mid)],[2.5,end,slope(end)]];
    const feature=await core.support.branchedBottom({...input,points:descending});
    assert.ok(feature.newSolids.length);
    for(const ref of feature.newSolids)near(range(await scene.getProxyFor(ref),2)[0]!,0,1e-5);
  }
});
