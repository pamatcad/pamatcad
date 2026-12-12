import assert from "node:assert/strict";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";
import type {Scene} from "@pamatcad/sdk";
import {test} from "node:test";
import {startCore} from "../../support/core.js";
import {block,near,rectangle} from "../../support/extrude.js";

async function partOnDatum(scene: Scene, name: string, parent: string | null = null) {
  await scene.parts.activate(parent);
  const datum = await scene.construction.create({type: "offsetPlane", support: scene.construction.builtin.planes.xy, offset: 0});
  assert.ok("id" in datum);
  return scene.parts.apply({type: "create", name, parent, objects: [datum.id]});
}

test("Parts retain definitions, nesting, scoped bodies and instance placement through replay and save",async t=>{
  const {core,scene}=await startCore(t,"Part placements");
  const create=await partOnDatum(scene,"Bracket");
  assert.ok("id" in create);
  const part=create.id;
  await scene.parts.activate(part);
  const {ref}=await block(core,scene,0,10);
  await scene.parts.activate(null);
  const copy=await scene.parts.apply({type:"instance",part,parent:null});
  assert.ok("id" in copy);
  const transform={type:"move" as const,translation:[0,0,2] as [number,number,number],rotation:[0,0,0] as [number,number,number]};
  const move=await scene.parts.apply({type:"place",instances:[copy.id],transform,copy:false});
  assert.ok("id" in move);
  assert.equal((await scene.parts.list()).instances[copy.id]!.placement[2][3],2);
  assert.equal((await scene.parts.list()).instances[part]!.placement[2][3],0);
  assert.equal((await scene.parts.list()).owners[ref.id],part);
  await scene.parts.apply({type:"ground",instance:copy.id,grounded:true});
  await assert.rejects(scene.parts.apply({type:"place",instances:[copy.id],transform,copy:false}),/ground/i);
  await assert.rejects(scene.parts.apply({type:"instance",part,parent:part}),/itself/i);
  await scene.parts.apply({type:"transfer",objects:[ref.id],destination:null});
  assert.equal((await scene.parts.list()).owners[ref.id],undefined);
  await scene.history.undo();
  assert.equal((await scene.parts.list()).owners[ref.id],part);
  const opened=await core.scene.open((await scene.save()).file.base64);
  try {
    const report=await opened.scene.timeline.replay({branch:(await opened.scene.timeline.status()).branch,after:null});
    assert.ok(report.success,JSON.stringify(report.diagnostics));
    assert.deepEqual(await opened.scene.parts.list(),await scene.parts.list());
  } finally {await opened.scene.close();}
});

test("Move edits replace the original displacement and Mirror reflects a body across a construction plane",async t=>{
  const {core,scene}=await startCore(t,"Edit placements");
  const {ref}=await block(core,scene,0,10);
  const source={kind:"bodies" as const,bodies:[ref]};
  const first=await core.solid.move(scene.id,[ref],{translation:[0,0,2],rotation:[0,0,0]});
  assert.ok("id" in first);
  near(Math.min(...(await scene.getProxyFor(ref)).vertices.map(v=>v.position[2])),2);
  const edit=await core.solid.move(scene.id,[ref],{translation:[0,0,3],rotation:[0,0,0]},{editFeature:first.id});
  assert.ok("id" in edit);
  near(Math.min(...(await scene.getProxyFor(ref)).vertices.map(v=>v.position[2])),3);
  const reflected=await core.solid.mirror(scene.id,source,scene.construction.builtin.planes.xy);
  const body=reflected.newSolids[0]!;
  near(Math.max(...(await scene.getProxyFor(body)).vertices.map(v=>v.position[2])),-3);
  near((await (await scene.bodies.get(body.id)).properties()).volume.value,1000);
});

test("Move preview matrix agrees with exact geometry and legacy placements replay and edit", async t => {
  const {core,scene}=await startCore(t,"Body placement commands");
  const {ref}=await block(core,scene,0,10);
  const original=await scene.getProxyFor(ref);
  const before=await scene.timeline.list();
  const options={translation:[160,0,0] as [number,number,number],rotation:[0,37,0] as [number,number,number]};
  const preview=await core.solid.move(scene.id,[ref],options,{preview:true});
  assert.equal(preview.operation.type,"move");
  assert.ok(preview.operation.resolved);
  const matrix=preview.operation.resolved;
  assert.deepEqual(await scene.timeline.list(),before);
  const sorted=(points: number[][])=>points.map(p=>p.map(x=>Math.round(x*1e6)).join(",")).sort();
  const expected=sorted(original.vertices.map(v=>matrix.map(row=>row[0]*v.position[0]+row[1]*v.position[1]+row[2]*v.position[2]+row[3])));
  const exact=await scene.getProxyFor(ref,{preview:true,revision:preview.revision});
  assert.deepEqual(sorted(exact.vertices.map(v=>v.position)),expected);
  const move=await core.solid.move(scene.id,[ref],options);
  assert.equal(move.operation.type,"move");
  assert.deepEqual(move.affectedSolids,[ref]);
  assert.deepEqual(sorted((await scene.getProxyFor(ref)).vertices.map(v=>v.position)),expected);
  await scene.history.undo();
  assert.deepEqual(sorted((await scene.getProxyFor(ref)).vertices.map(v=>v.position)),sorted(original.vertices.map(v=>v.position)));
  await scene.history.redo();
  const source={kind:"bodies" as const,bodies:[ref]};
  const plane=scene.construction.builtin.planes.xy;
  const mirror=await core.solid.mirror(scene.id,source,plane);
  assert.equal(mirror.operation.type,"mirror");
  const mirrorBody=mirror.newSolids[0]!;
  assert.deepEqual((await scene.timeline.list()).slice(-2).map(entry=>entry.type),["move","mirror"]);
  const archive=(await scene.save()).file.base64;
  const current=await core.scene.open(archive);
  assert.deepEqual((await current.scene.timeline.list()).slice(-2).map(entry=>entry.type),["move","mirror"]);
  await current.scene.close();

  const files=unzipSync(Buffer.from(archive,"base64"));
  const doc=JSON.parse(strFromU8(files["document.json"]!));
  const moveRecord=doc.features[move.id], mirrorRecord=doc.features[mirror.id];
  moveRecord.operation={type:"pattern",outputKeys:moveRecord.operation.outputKeys,faceOrigins:moveRecord.operation.faceOrigins,
    parameters:{sceneId:scene.id,source,layout:{type:"transform",copy:false,transform:{type:"move",...options}}}};
  mirrorRecord.operation={type:"pattern",outputKeys:mirrorRecord.operation.outputKeys,faceOrigins:mirrorRecord.operation.faceOrigins,
    parameters:{sceneId:scene.id,source,layout:{type:"transform",copy:true,transform:{type:"mirror",plane}}}};
  for(const entry of doc.branches.main.entries) if(entry.id===move.id || entry.id===mirror.id) entry.type="pattern";
  files["document.json"]=strToU8(JSON.stringify(doc));
  delete files["scene.json"];
  const opened=await core.scene.open(Buffer.from(zipSync(files)).toString("base64"));
  const legacy=opened.scene;
  try {
    assert.ok(opened.rebuilt);
    assert.deepEqual((await legacy.timeline.list()).slice(-2).map(entry=>entry.type),["pattern","pattern"]);
    const bodyRef={...ref,sceneId:legacy.id};
    assert.deepEqual(sorted((await legacy.getProxyFor(bodyRef)).vertices.map(v=>v.position)),expected);
    const legacyPlane=legacy.construction.builtin.planes.xy;
    const editedMove=await core.solid.move(legacy.id,[bodyRef],{...options,rotation:[0,43,0]},{editFeature:move.id});
    assert.equal(editedMove.id,move.id);
    assert.equal(editedMove.operation.type,"move");
    const editedMirror=await core.solid.mirror(legacy.id,{kind:"bodies",bodies:[bodyRef]},legacyPlane,{editFeature:mirror.id});
    assert.equal(editedMirror.id,mirror.id);
    assert.equal(editedMirror.operation.type,"mirror");
    assert.equal(editedMirror.newSolids[0]!.id,mirrorBody.id);
    assert.deepEqual((await legacy.timeline.list()).slice(-2).map(entry=>entry.type),["move","mirror"]);
    const report=await legacy.timeline.replay({branch:(await legacy.timeline.status()).branch,after:null});
    assert.ok(report.success,JSON.stringify(report.diagnostics));
  } finally { await legacy.close(); }
});

test("transferring a body and sketch preserves the selected occurrence's world position at the transfer boundary",async t=>{
  const {core,scene}=await startCore(t,"Part transfer");
  const part=await partOnDatum(scene,"Plate");
  assert.ok("id" in part);
  await scene.parts.activate(part.id);
  const {ref,profile}=await block(core,scene,0,10);
  await scene.parts.activate(null);
  const move=await scene.parts.apply({type:"place",instances:[part.id],copy:false,transform:{type:"move",translation:[0,0,12],rotation:[0,0,0]}});
  assert.ok("id" in move);
  const before=(await scene.timeline.status()).cursor;
  await scene.parts.apply({type:"transfer",objects:[ref.id,profile.sketchId],destination:null,sources:{[ref.id]:[part.id],[profile.sketchId]:[part.id]}});
  const height=async()=>Math.min(...(await scene.getProxyFor(ref)).vertices.map(v=>v.position[2]));
  near(await height(),12);
  near((await scene.sketches.getProxy(profile.sketchId)).frame.origin[2],12);
  await scene.timeline.seek(before);
  near(await height(),0);
  assert.equal((await scene.parts.list()).owners[ref.id],part.id);
  await scene.timeline.seek(before+1);
  await scene.parts.apply({type:"place",instances:[part.id],copy:false,transform:{type:"move",translation:[0,0,16],rotation:[0,0,0]}},move.id);
  near(await height(),16);
  near((await scene.sketches.getProxy(profile.sketchId)).frame.origin[2],16);
  const xy=scene.construction.builtin.planes.xy;
  const plane=await scene.construction.create({type:"offsetPlane",support:xy,offset:30});
  assert.ok("id" in plane);
  const planeHeight=async()=>(await scene.construction.list()).planes.find(p=>p.reference.id===plane.id)!.frame.origin[2];
  await scene.parts.apply({type:"transfer",objects:[plane.id],destination:part.id,destinationPath:[part.id]});
  near(await planeHeight(),14);
  await scene.parts.apply({type:"transfer",objects:[plane.id],destination:null,sources:{[plane.id]:[part.id]}});
  near(await planeHeight(),30);
  await assert.rejects(scene.parts.apply({type:"transfer",objects:[xy.id],destination:part.id}),/construction object/);
});

test("copied sketches remain usable as modeling profiles and replay from the source definition", async t=>{
  const {core,scene}=await startCore(t,"Linked sketch placement");
  const {profile}=await block(core,scene,0,10);
  const action={type:"moveSketches" as const,sketches:[profile.sketchId],copy:true,transform:{type:"move" as const,translation:[0,0,15] as [number,number,number],rotation:[0,0,0] as [number,number,number]}};
  const move=await scene.parts.apply(action);
  assert.ok("id" in move);
  const [id]=Object.keys((await scene.parts.list()).linkedSketches);
  const proxy=await scene.sketches.getProxy(id!);
  near(proxy.frame.origin[2],15);
  assert.equal(proxy.regions![0]!.region.sketchId,id);
  const feature=await core.solid.extrude(proxy.regions![0]!.region,{length1:2});
  const opened=await core.scene.open((await scene.save()).file.base64);
  try {
    const reopened=opened.scene;
    near((await reopened.sketches.getProxy(id!)).frame.origin[2],15);
    const replay=await reopened.timeline.replay({branch:(await reopened.timeline.status()).branch,after:null});
    assert.ok(replay.success,JSON.stringify(replay.diagnostics));
    near((await (await reopened.bodies.get(feature.newSolids[0]!.id)).properties()).volume.value,200);
  } finally {await opened.scene.close();}
});

test("nested assemblies share definition geometry and keep independent mirrored placements",async t=>{
  const {core,scene}=await startCore(t,"Nested instances");
  const frame=await partOnDatum(scene,"Frame");
  assert.ok("id" in frame);
  const plate=await partOnDatum(scene,"Plate",frame.id);
  assert.ok("id" in plate);
  await scene.parts.activate(plate.id);
  const {ref,profile,feature}=await block(core,scene,0,10);
  await scene.parts.activate(null);
  const root=await block(core,scene,0,10);
  const mirror=await scene.parts.apply({type:"place",instances:[frame.id],copy:true,transform:{type:"mirror",plane:scene.construction.builtin.planes.yz}});
  assert.ok("id" in mirror);
  const parts=await scene.parts.list();
  assert.equal(parts.instances[mirror.id+"/"+frame.id]?.part,frame.id);
  assert.equal(parts.instances[mirror.id+"/"+frame.id]?.placement[0][0],-1);
  assert.equal(parts.instances[plate.id]?.parent,frame.id);
  await assert.rejects(scene.parts.apply({type:"instance",part:frame.id,parent:plate.id}),/itself/);
  await scene.parts.activate(plate.id);
  await core.solid.extrude(profile,{length1:14},{editFeature:feature.id});
  await core.solid.extrude(profile,{start:{type:"offset",offset:14},length1:2,mode:"join"});
  near((await (await scene.bodies.get(ref.id)).properties()).volume.value,1600);
  near((await root.body.properties()).volume.value,1000);
  assert.equal((await scene.bodies.all()).length,2);
  assert.deepEqual((await scene.parts.list()).instances,parts.instances);
});

test("mirror repeats a cut on its target and Move Copy rotates around the picked vertex",async t=>{
  const {core,scene}=await startCore(t,"Mirror cut and pivot");
  const stock=await core.solid.extrude((await rectangle(scene,[-10,-5],[10,5])).profile,{length1:5});
  const body=await scene.bodies.get(stock.newSolids[0]!.id);
  const cutProfile=await rectangle(scene,[3,-1],[5,1]);
  const cut=await core.solid.extrude(cutProfile.profile,{length1:5,mode:"cut",targets:[body]});
  await core.solid.mirror(scene.id,{kind:"features",features:[cut.id]},scene.construction.builtin.planes.yz);
  near((await body.properties()).volume.value,960);
  const original=await scene.getProxyFor(stock.newSolids[0]!);
  const pivot=original.vertices.find(vertex=>vertex.position[0]===10 && vertex.position[1]===5)!;
  const placement=await core.solid.move(scene.id,stock.newSolids,{copy:true,pivot:{type:"vertex",vertex:pivot.vertex},translation:[0,0,"2 mm"],rotation:[0,0,"90 deg"]});
  const copy=await scene.getProxyFor(placement.newSolids[0]!);
  near(Math.min(...copy.vertices.map(v=>v.position[0])),10);
  near(Math.max(...copy.vertices.map(v=>v.position[0])),20);
  near(Math.min(...copy.vertices.map(v=>v.position[1])),-15);
  near(Math.max(...copy.vertices.map(v=>v.position[2])),7);
  near((await body.properties()).volume.value,960);
});

test("grouping a moved cube follows its input on replay and rotates copied Parts about their local origin", async t => {
  const {core, scene} = await startCore(t, "Group moved cube");
  const {ref} = await block(core, scene, 0, 10);
  const transform = (z: number) => ({translation: [0,0,z] as [number,number,number], rotation: [0,0,0] as [number,number,number]});
  const move = await core.solid.move(scene.id, [ref], transform(10));
  assert.ok("id" in move);
  await assert.rejects(scene.parts.apply({type: "create", name: "Empty", parent: null, objects: []}), /at least one/);
  const group = await scene.parts.apply({type: "create", name: "Cube", parent: null, objects: [ref.id]});
  assert.ok("id" in group);
  const copy = await scene.parts.apply({type: "place", instances: [group.id], copy: true,
    transform: {type:"move", translation:[20,0,0], rotation:[90,0,0]}});
  assert.ok("id" in copy);
  const check = async (scene: Scene, z: number) => {
    const parts = await scene.parts.list();
    assert.equal(parts.owners[ref.id], group.id);
    const original = parts.instances[group.id]!.placement, duplicate = parts.instances[copy.id+"/"+group.id]!.placement;
    near(original[2][3], z + 5);
    near(duplicate[2][3], z + 5);
    near(duplicate[0][3], original[0][3] + 20);
    const proxy = await scene.getProxyFor({id: ref.id, sceneId: scene.id});
    near(Math.min(...proxy.vertices.map(v => v.position[2] + original[2][3])), z);
    near(Math.max(...proxy.vertices.map(v => v.position[2] + original[2][3])), z + 10);
  };
  await check(scene, 10);
  await core.solid.move(scene.id, [ref], transform(15), {editFeature:move.id});
  await check(scene, 15);
  const {scene: reopened} = await core.scene.open((await scene.save()).file.base64);
  try {
    const report = await reopened.timeline.replay({branch:(await reopened.timeline.status()).branch, after:null});
    assert.ok(report.success, JSON.stringify(report.diagnostics));
    await check(reopened, 15);
  } finally { await reopened.close(); }
});

test("New Part groups mixed members atomically and edits membership at the creation boundary", async t => {
  const {core,scene} = await startCore(t,"Part members");
  const {ref,profile} = await block(core,scene,0,10);
  const datum = await scene.construction.create({type:"offsetPlane",support:scene.construction.builtin.planes.xy,offset:30});
  assert.ok("id" in datum);
  const before = (await scene.timeline.list()).length;
  const objects = [ref.id, profile.sketchId, datum.id];
  const create = {type:"create" as const, name:"Bracket", parent:null, objects};
  const part = await scene.parts.apply(create);
  assert.ok("id" in part);
  assert.equal((await scene.timeline.list()).length,before+1);
  const parts = await scene.parts.list();
  assert.ok(objects.every(id => parts.owners[id] === part.id));
  near(parts.instances[part.id]!.placement[2][3],15);
  near((await scene.sketches.getProxy(profile.sketchId)).frame.origin[2],-15);
  near((await scene.construction.list()).planes.find(p=>p.reference.id===datum.id)!.frame.origin[2],15);

  await scene.parts.apply({...create,objects:[ref.id]},part.id);
  const edited = await scene.parts.list();
  assert.equal(edited.owners[profile.sketchId],undefined);
  assert.equal(edited.owners[datum.id],undefined);
  near(edited.instances[part.id]!.placement[2][3],5);
  near((await scene.construction.list()).planes.find(p=>p.reference.id===datum.id)!.frame.origin[2],30);
  await assert.rejects(scene.parts.apply({...create,objects:[scene.construction.builtin.planes.xy.id]}),/custom construction/);
  assert.equal((await scene.timeline.list()).length,before+1);

  const curved = await scene.sketches.create(scene.construction.builtin.planes.xy);
  await curved.primitives.add("arc",{center:[0,0],radius:7,start:13,end:143});
  await curved.complete();
  const arcPart = await scene.parts.apply({...create,objects:[curved.id]});
  assert.ok("id" in arcPart);
  const position = (await scene.parts.list()).instances[arcPart.id]!.placement;
  near(position[1][3],3.5);
});
