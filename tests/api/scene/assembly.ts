import assert from "node:assert/strict";
import {test} from "node:test";
import type {AlignReference, Scene, JointKind, AssemblyAxis} from "@pamatcad/sdk";
import {startCore} from "../../support/core.js";
import {block, near} from "../../support/extrude.js";
import {unzipSync,zipSync} from "fflate";

async function part(scene:Scene,name:string,parent:string|null=null){
  await scene.parts.activate(parent);
  const p=await scene.construction.create({type:"offsetPlane",support:scene.construction.builtin.planes.xy,offset:0});
  assert.ok("id" in p);
  const f=await scene.parts.apply({type:"create",name,parent,objects:[p.id]});
  assert.ok("id" in f);
  await scene.parts.activate(null);
  return f.id;
}
const frame=(...path:string[]):AlignReference=>({path,geometry:{type:"datum",datum:"frame"}});
const zero:[number,number,number]=[0,0,0];
const kinds:[JointKind,number,AssemblyAxis?][]=[
  ["rigid",0],["revolute",1,"rz"],["slider",1,"z"],["cylindrical",2,"z"],
  ["planar",3,"y"],["ball",3,"rx"],["pinSlot",2,"x"]
];
for(const [type,freedoms,axis] of kinds)test("Assembly joint placement and freedoms: "+type, async t=>{
  const {scene}=await startCore(t,type);
  const a=await part(scene,"moving");
  const input={a:frame(a),b:frame(),type};
  const before=await scene.timeline.list();
  const preview=await scene.assembly.joint({...input,preview:true});
  assert.equal(preview.operation.type,"assemblyJoint");
  assert.equal(preview.operation.result?.freedoms,freedoms);
  assert.deepEqual(await scene.timeline.list(),before);
  await scene.discardPreview();
  const f=await scene.assembly.joint(input);
  assert.ok("id" in f);
  if(axis){
    const value=axis.startsWith("r")?{angle:90}:{distance:12};
    const drive=await scene.assembly.drive({joint:f.id,axis,...value});
    assert.equal(drive.operation.type,"assemblyDrive");
    near(drive.operation.result!.coordinates[f.id]![axis]!,value.angle??12);
    const m=(await scene.parts.list()).instances[a]!.placement;
    if(axis.startsWith("r"))near(m[1][1],0);
    else near(m[axis==="x"?0:axis==="y"?1:2][3],12);
    await scene.history.undo();
    near((await scene.parts.list()).instances[a]!.placement[1][1],1);
    await scene.history.redo();
  }
  await assert.rejects(scene.assembly.drive({joint:f.id,axis:type==="ball"?"x":"ry",angle:25}));
  await assert.rejects(scene.assembly.joint({...input,b:frame(a)}));
});

test("Assembly connectors, drive limits, winding, home, named positions and rebuild",async t=>{
  const {core,scene}=await startCore(t,"Hinge");
  const a=await part(scene,"lid");
  const c=await scene.assembly.connector({name:"Pivot",origin:frame(a)});
  assert.ok("id" in c);
  const input={type:"revolute" as const,a:{connector:c.id},b:frame(),coordinates:{rz:{min:0,max:"110 deg",home:15}}};
  const f=await scene.assembly.joint(input);
  assert.ok("id" in f);
  const drive={joint:f.id,axis:"rz" as const};
  await assert.rejects(scene.assembly.drive({...drive,angle:120}),/limit/i);
  const d=await scene.assembly.drive({...drive,angle:120,reach:"stopAtBoundary"});
  assert.equal(d.operation.type,"assemblyDrive");
  assert.equal(d.operation.result!.stop,"limit");
  near(d.operation.result!.coordinates[f.id]!.rz!,110);
  const pose=await scene.assembly.position({name:"Open"});
  assert.ok("id" in pose);
  await scene.assembly.drive({...drive,home:true});
  near((await scene.parts.list()).instances[a]!.placement[0][0],Math.cos(Math.PI/12));
  await scene.assembly.position({name:"Restore",restore:pose.id});
  near((await scene.parts.list()).instances[a]!.placement[0][0],Math.cos(110*Math.PI/180));
  await scene.assembly.joint({...input,coordinates:{rz:{min:0,max:1080}},editFeature:f.id});
  const turns=await scene.assembly.drive({...drive,angle:900});
  assert.equal(turns.operation.type,"assemblyDrive");
  near(turns.operation.result!.coordinates[f.id]!.rz!,900);
  const saved=(await scene.save()).file.base64;
  const files=unzipSync(Buffer.from(saved,"base64"));
  delete files["scene.json"];
  for(const archive of [saved,Buffer.from(zipSync(files)).toString("base64")]){
    const {scene:restored}=await core.scene.open(archive);
    const replay=await restored.timeline.replay({branch:(await restored.timeline.status()).branch,after:null});
    assert.ok(replay.success,JSON.stringify(replay.diagnostics));
    near((await restored.parts.list()).instances[a]!.placement[0][0],-1);
  }
  await assert.rejects(scene.assembly.joint({...input,coordinates:{rz:{min:10,max:1}}}),/limit/i);
  await assert.rejects(scene.assembly.connector({name:"Bad",origin:frame(a),z:frame(a),x:frame(a)}));
});

test("Rigid group follows either member and respects grounding",async t=>{
  const {scene}=await startCore(t,"Group");
  const a=await part(scene,"a"), b=await part(scene,"b");
  await scene.assembly.move({paths:[[a]],translation:[5,0,0],rotation:zero});
  const f=await scene.assembly.rigidGroup({paths:[[a],[b]]});
  assert.equal(f.operation.type,"assemblyRigidGroup");
  assert.equal(f.operation.result!.freedoms,6);
  await scene.assembly.move({paths:[[b]],translation:[0,0,4],rotation:zero});
  const m=(await scene.parts.list()).instances[a]!.placement;
  near(m[0][3],5);near(m[2][3],4);
  await scene.parts.apply({type:"ground",instance:a,grounded:true});
  await assert.rejects(scene.assembly.move({paths:[[b]],translation:[1,0,0],rotation:zero}));
  await assert.rejects(scene.assembly.rigidGroup({paths:[[a],[a]]}));
});

test("Flexible occurrences independently position a shared nested Part",async t=>{
  const {scene}=await startCore(t,"Cylinders");
  const parent=await part(scene,"Housing"),child=await part(scene,"Piston",parent);
  const copy=await scene.parts.apply({type:"instance",part:parent,parent:null});
  assert.ok("id" in copy);
  for(const [id,z] of [[parent,10],[copy.id,35]] as const){
    const move={paths:[[id,child]],translation:[0,0,z] as [number,number,number],rotation:zero};
    await assert.rejects(scene.assembly.move(move),/flexible/i);
    await scene.assembly.flexibility({path:[id],flexible:true});
    await scene.assembly.move(move);
    await scene.assembly.flexibility({path:[id],flexible:false});
  }
  const p=await scene.parts.list();
  near(p.placements!["|"+parent+"|"+child]![2][3],10);
  near(p.placements!["|"+copy.id+"|"+child]![2][3],35);
});


test("Linked slider gaps follow a shared solid edit without changing either stroke", async t => {
  const {core,scene} = await startCore(t, "Linked cylinders");
  const parent = await part(scene,"Housing"), child = await part(scene,"Piston",parent);
  await scene.parts.activate(child);
  const {feature,profile,ref} = await block(core,scene,0,10);
  await scene.parts.activate(null);
  const copy = await scene.parts.apply({type:"instance",part:parent,parent:null});
  assert.ok("id" in copy);
  for (const [id,distance] of [[copy.id,35],[parent,10]] as const) {
    await scene.parts.apply({type:"ground",instance:id,grounded:true});
    await scene.assembly.flexibility({path:[id],flexible:true});
    const slide = await scene.assembly.joint({type:"slider",a:frame(id,child),b:frame(id)});
    assert.ok("id" in slide);
    // Both linked pistons initially occupy the same space.
    await scene.assembly.drive({joint:slide.id,axis:"z",distance,collision:{mode:"off"}});
  }
  const check = async (doc:Scene, gap:number) => {
    const result = await doc.assembly.inspect();
    assert.equal(result.freedoms,2);
    near(result.placements["|"+parent+"|"+child]![2][3],10);
    near(result.placements["|"+copy.id+"|"+child]![2][3],35);
    const pairs = await doc.assembly.interference({clearance:16});
    assert.equal(pairs.length,1);
    near(pairs[0]!.gap,gap);
    assert.equal(pairs[0]!.bodyA,ref.id);
    assert.equal(pairs[0]!.bodyB,ref.id);
  };
  await check(scene,15);
  await scene.parts.activate(child);
  await core.solid.extrude(profile,{length1:14},{editFeature:feature.id});
  await scene.parts.activate(null);
  await check(scene,11);
  const {scene:restored} = await core.scene.open((await scene.save()).file.base64);
  await check(restored,11);
});

test("Slider-crank closure, reversals, legacy placement validation and unwrapped drive",async t=>{
  const {scene}=await startCore(t,"Slider-crank");
  const crank=await part(scene,"Crank"),rod=await part(scene,"Connecting rod"),piston=await part(scene,"Slide");
  for(const [id,x] of [[crank,20],[rod,20],[piston,100]] as const){
    await scene.parts.apply({type:"place",instances:[id],copy:false,transform:{type:"move",translation:[x,0,0],rotation:zero}});
  }
  const revolute=(a:string,b?:string)=>scene.assembly.joint({type:"revolute",placement:"asBuilt",a:frame(a),b:b?frame(b):frame()});
  const base=await revolute(crank);
  assert.ok("id" in base);
  await revolute(rod,crank);
  await revolute(rod,piston);
  const close=await scene.assembly.joint({type:"slider",placement:"asBuilt",a:frame(piston),b:{geometry:{type:"datum",datum:"x"}}});
  assert.equal(close.operation.type,"assemblyJoint");
  assert.equal(close.operation.result?.freedoms,1);
  for(const [angle,x] of [[90,Math.sqrt(6000)],[180,60],[90,Math.sqrt(6000)],[0,100]] as const){
    await scene.assembly.drive({joint:base.id,axis:"rz",angle});
    const p=(await scene.parts.list()).instances;
    near(p[piston]!.placement[0][3],x);
    near(p[piston]!.placement[1][3],0);
    near(p[crank]!.placement[1][3],20*Math.sin(angle*Math.PI/180));
  }
  await assert.rejects(scene.parts.apply({type:"place",instances:[piston],copy:false,transform:{type:"move",translation:[0,5,0],rotation:zero}}));
});


test("A four-bar linkage has one internal freedom and reverses on its starting branch", async t => {
  const {scene} = await startCore(t, "Parallelogram");
  const fixed = await part(scene, "Ground pivot"), crank = await part(scene, "Crank");
  const follower = await part(scene, "Follower"), bar = await part(scene, "Coupler");
  for (const [id,x,y] of [[fixed,100,0],[crank,0,20],[follower,100,20],[bar,0,20]] as const) {
    await scene.parts.apply({type:"place", instances:[id], copy:false,
      transform:{type:"move", translation:[x,y,0], rotation:zero}});
  }
  await scene.parts.apply({type:"ground",instance:fixed,grounded:true});
  const hinge = (a:string, b?:string) => scene.assembly.joint({
    type:"revolute", placement:"asBuilt", a:frame(a), b:b ? frame(b) : frame(),
  });
  const motor = await hinge(crank);
  assert.ok("id" in motor);
  await hinge(follower, fixed);
  await hinge(bar, crank);
  await hinge(bar, follower);
  assert.equal((await scene.assembly.inspect()).freedoms, 1);
  for (const angle of [30, -30, 0]) {
    await scene.assembly.drive({joint:motor.id, axis:"rz", angle});
    const poses = (await scene.parts.list()).instances;
    const radians = angle * Math.PI / 180;
    near(poses[follower]!.placement[0][3], 100 - 20 * Math.sin(radians));
    near(poses[follower]!.placement[1][3], 20 * Math.cos(radians));
    near(poses[bar]!.placement[0][0], 1);
    near(poses[bar]!.placement[0][3], -20 * Math.sin(radians));
  }
});

test("Assembly inspection and consistently redundant mates remain editable",async t=>{
  const {scene}=await startCore(t,"Mobility");
  assert.equal((await scene.assembly.inspect()).freedoms,0);
  const a=await part(scene,"A");
  const input={a:frame(a),b:frame(),type:"coaxial" as const};
  await scene.assembly.constraint(input);
  const second=await scene.assembly.constraint({...input,preview:true});
  assert.equal(second.operation.type,"assemblyConstraint");
  assert.match(second.operation.result!.warnings![0]!,/redundant/i);
  await scene.discardPreview();
  const before=await scene.timeline.list();
  assert.equal((await scene.assembly.inspect()).freedoms,2);
  assert.deepEqual(await scene.timeline.list(),before);
  await scene.parts.apply({type:"place",instances:[a],copy:false,transform:{type:"move",translation:[0,0,15],rotation:zero}});
  near((await scene.assembly.inspect()).placements["|"+a]![2][3],15);
  await assert.rejects(scene.parts.apply({type:"place",instances:[a],copy:false,transform:{type:"move",translation:[1,0,0],rotation:zero}}));
});

test("Joint formulas and locking survive a parameter rename, replay and lock release",async t=>{
  const {scene}=await startCore(t,"Joint parameters");
  const a=await part(scene,"A");
  const length=await scene.parameters.add({name:"stroke",unit:"mm",formula:"12"});
  const base={a:frame(a),b:frame(),type:"slider" as const};
  const joint=await scene.assembly.joint({...base,coordinates:{z:{max:"stroke",lock:"stroke / 2"}}});
  assert.ok("id" in joint);
  const read=async()=>near((await scene.parts.list()).instances[a]!.placement[2][3],10);
  near((await scene.parts.list()).instances[a]!.placement[2][3],6);
  await scene.parameters.update(length.id,{name:"travel",formula:"20"});
  await read();
  await assert.rejects(scene.assembly.drive({joint:joint.id,axis:"z",distance:12}),/lock/i);
  await scene.assembly.joint({...base,coordinates:{z:{max:"travel",initial:10}},editFeature:joint.id});
  await read();
  await scene.assembly.drive({joint:joint.id,axis:"z",distance:"travel / 4"});
  near((await scene.parts.list()).instances[a]!.placement[2][3],5);
});


test("Assembly Move preserves hinge winding and validates removal of referenced occurrences",async t=>{
  const {scene}=await startCore(t,"Hinge winding");
  const a=await part(scene,"Wheel");
  const input={a:frame(a),b:frame(),type:"revolute" as const};
  const joint=await scene.assembly.joint({...input,coordinates:{rz:{min:0,max:110}}});
  assert.ok("id" in joint);
  const move={paths:[[a]],translation:zero,rotation:[0,0,360] as [number,number,number]};
  await assert.rejects(scene.assembly.move(move));
  const stop=await scene.assembly.move({...move,reach:"stopAtBoundary",preview:true});
  assert.equal(stop.operation.type,"assemblyMove");
  near(stop.operation.result!.coordinates[joint.id]!.rz!,110,1e-5);
  await scene.discardPreview();
  await scene.assembly.joint({...input,editFeature:joint.id});
  for(const angle of [180,360]){
    await scene.assembly.move({...move,rotation:[0,0,angle]});
    near((await scene.assembly.inspect()).coordinates[joint.id]!.rz!,angle===180?180:540);
  }
  const state=await scene.parts.list();
  await assert.rejects(scene.remove([{type:"part",occurrence:"|"+a}]),/assembly/i);
  assert.deepEqual(await scene.parts.list(),state);
});


test("Assembly Move slides along the allowed direction for an interactive diagonal drag",async t=>{
  const {scene}=await startCore(t,"Slide");
  const a=await part(scene,"Carriage");
  await scene.assembly.joint({type:"slider",a:frame(a),b:frame()});
  const input={paths:[[a]],translation:[3,4,10] as [number,number,number],rotation:zero};
  await assert.rejects(scene.assembly.move(input));
  const move=await scene.assembly.move({...input,reach:"stopAtBoundary"});
  assert.equal(move.operation.type,"assemblyMove");
  assert.equal(move.operation.result!.stop,"constraint");
  const m=(await scene.parts.list()).instances[a]!.placement;
  near(m[2][3],10);near(m[0][3],0);near(m[1][3],0);
});


test("Ball joint cone stops full turns, leaves twist free and validates initial and home angles",async t=>{
  const {scene}=await startCore(t,"Swing");
  const a=await part(scene,"Socket");
  const input={a:frame(a),b:frame(),type:"ball" as const,maxSwing:"15 deg * 2"};
  await assert.rejects(scene.assembly.joint({...input,coordinates:{rx:{home:40}}}),/cone/i);
  await assert.rejects(scene.assembly.joint({...input,coordinates:{ry:{initial:31}}}),/cone/i);
  const locked=await scene.assembly.joint({...input,maxSwing:0,preview:true});
  assert.equal(locked.operation.type,"assemblyJoint");
  assert.equal(locked.operation.result!.freedoms,1);
  await scene.discardPreview();
  const joint=await scene.assembly.joint(input);
  assert.ok("id" in joint);
  const ring={paths:[[a]],translation:zero,rotation:[360,0,0] as [number,number,number]};
  await assert.rejects(scene.assembly.move(ring));
  const partial=await scene.assembly.move({...ring,reach:"stopAtBoundary",preview:true});
  assert.equal(partial.operation.type,"assemblyMove");
  near(partial.operation.result!.coordinates[joint.id]!.rx!,30,1e-5);
  await scene.discardPreview();
  const turn={joint:joint.id,axis:"rx" as const,angle:360};
  await assert.rejects(scene.assembly.drive(turn),/limit/i);
  await scene.assembly.drive({...turn,reach:"stopAtBoundary"});
  near((await scene.assembly.inspect()).coordinates[joint.id]!.rx!,30);
  await scene.assembly.drive({...turn,axis:"rz"});
  near((await scene.assembly.inspect()).coordinates[joint.id]!.rz!,360);
});


test("Inclined Drive interpolates travel and angle as one editable operation",async t=>{
  const {core,scene}=await startCore(t,"Inclined Drive");
  const b=await part(scene,"Bracket"),a=await part(scene,"Spindle");
  await scene.parts.activate(a);
  const {ref}=await block(core,scene,0,10);
  await scene.parts.activate(null);
  await scene.parts.apply({type:"place",instances:[b],copy:false,transform:{type:"move",rotation:[0,45,0],translation:zero}});
  await scene.parts.apply({type:"ground",instance:b,grounded:true});
  const p=await scene.parameters.add({name:"stroke",unit:"mm",formula:"20"});
  const f=await scene.assembly.joint({type:"cylindrical",a:frame(a),b:frame(b),coordinates:{z:{max:10}}});
  assert.ok("id" in f);
  const joint=f.id;
  const target={joint,coordinates:{z:"stroke",rz:"90 deg"}};
  await assert.rejects(scene.assembly.drive({joint,coordinates:{}}));
  await assert.rejects(scene.assembly.drive({...target,axis:"z",distance:1}));
  await assert.rejects(scene.assembly.drive({joint,coordinates:{x:1}}));
  await assert.rejects(scene.assembly.drive(target),/limit/i);
  const before=await scene.timeline.list();
  const drive={...target,reach:"stopAtBoundary" as const};
  const preview=await scene.assembly.drive({...drive,preview:true});
  assert.equal(preview.operation.type,"assemblyDrive");
  const r=preview.operation.result!;
  assert.equal(r.stop,"limit");
  near(r.coordinates[joint]!.z!,10);
  near(r.coordinates[joint]!.rz!,45);
  const m=r.placements["|"+a]!;
  near(m[0][3],10*Math.SQRT1_2);
  near(m[2][3],10*Math.SQRT1_2);
  near(m[1][0],Math.SQRT1_2);
  await scene.discardPreview();
  assert.deepEqual(await scene.timeline.list(),before);
  const op=await scene.assembly.drive(drive);
  assert.ok("id" in op);
  assert.equal((await scene.timeline.list()).length,before.length+1);
  await scene.history.undo();
  near((await scene.parts.list()).instances[a]!.placement[0][3],0);
  await scene.history.redo();
  near((await scene.parts.list()).instances[a]!.placement[0][3],m[0][3]);
  await scene.assembly.drive({...drive,editFeature:op.id,coordinates:{z:"stroke / 4",rz:30}});
  await scene.parameters.update(p.id,{name:"height",formula:"24"});
  const {scene:restored}=await core.scene.open((await scene.save()).file.base64);
  const replay=await restored.timeline.replay({branch:(await restored.timeline.status()).branch,after:null});
  assert.ok(replay.success,JSON.stringify(replay.diagnostics));
  const pose=(await restored.assembly.inspect()).coordinates[joint]!;
  near(pose.z!,6);near(pose.rz!,30);
  near((await (await restored.bodies.get(ref.id)).properties()).volume.value,1000);
  await restored.assembly.drive({joint,home:true});
  const home=(await restored.assembly.inspect()).coordinates[joint]!;
  near(home.z!,0);near(home.rz!,0);
});

test("An edited ball tilt stops independently and survives Apply, undo and replay",async t=>{
  const {core,scene}=await startCore(t,"Ball tilt priority");
  const a=await part(scene,"Handle");
  const p=await scene.parameters.add({name:"inclination",unit:"deg",formula:"25 deg"});
  const f=await scene.assembly.joint({type:"ball",a:frame(a),b:frame(),maxSwing:35});
  assert.ok("id" in f);
  const joint=f.id;
  const bound=(held:number)=>Math.acos(Math.cos(35*Math.PI/180)/Math.cos(held*Math.PI/180))*180/Math.PI;
  const target={joint,coordinates:{rz:90,rx:"inclination",ry:30},adjustTilt:"ry" as const};
  await assert.rejects(scene.assembly.drive(target),/limit/i);
  await assert.rejects(scene.assembly.drive({...target,coordinates:{rx:20}}),/tilt/i);
  const drive={...target,reach:"stopAtBoundary" as const};
  for(const [adjustTilt,rx,ry,rz] of [["rx",-45,25,90],["ry",25,30,90],["ry",25,-30,180]] as const){
    const preview=await scene.assembly.drive({...drive,coordinates:{rx,ry,rz},adjustTilt,preview:true});
    assert.ok(preview.operation.type==="assemblyDrive"&&preview.operation.result?.stop==="limit");
    const q=preview.operation.result.coordinates[joint]!;
    near(q.rx!,adjustTilt==="rx"?-bound(ry):rx);
    near(q.ry!,adjustTilt==="ry"?Math.sign(ry)*bound(rx):ry);
    near(q.rz!,rz);
  }
  const simultaneous=await scene.assembly.drive({...drive,adjustTilt:undefined,preview:true});
  assert.ok(simultaneous.operation.type==="assemblyDrive"&&simultaneous.operation.result?.stop==="constraint");
  const scaled=simultaneous.operation.result.coordinates[joint]!;
  near(scaled.rx!/25,scaled.ry!/30);
  near(scaled.rz!/90,scaled.ry!/30);
  const preview=await scene.assembly.drive({...drive,preview:true});
  const applied=await scene.assembly.drive(drive);
  assert.ok(applied.operation.type==="assemblyDrive");
  assert.equal(applied.operation.inputs.adjustTilt,"ry");
  assert.deepEqual(applied.operation,preview.operation);
  await scene.history.undo();
  near((await scene.assembly.inspect()).coordinates[joint]!.ry!,0);
  await scene.history.redo();
  near((await scene.assembly.inspect()).coordinates[joint]!.ry!,bound(25));
  await scene.parameters.update(p.id,{name:"slope",formula:"27 deg"});
  const {scene:restored}=await core.scene.open((await scene.save()).file.base64);
  const replay=await restored.timeline.replay({branch:(await restored.timeline.status()).branch,after:null});
  assert.ok(replay.success,JSON.stringify(replay.diagnostics));
  const q=(await restored.assembly.inspect()).coordinates[joint]!;
  near(q.rx!,27);near(q.ry!,bound(27));near(q.rz!,90);
});

test("A wide swing cone stops a compound turn at the first interior violation",async t=>{
  const {scene}=await startCore(t,"Wide cone");
  const a=await part(scene,"Handle");
  const joint=await scene.assembly.joint({type:"ball",a:frame(a),b:frame(),maxSwing:120});
  assert.ok("id" in joint);
  const move={joint:joint.id,coordinates:{rx:360,ry:720,rz:60}};
  await assert.rejects(scene.assembly.drive(move),/limit/i);
  const partial=await scene.assembly.drive({...move,reach:"stopAtBoundary"});
  assert.ok(partial.operation.type==="assemblyDrive"&&partial.operation.result?.stop==="constraint");
  const q=partial.operation.result.coordinates[joint.id]!;
  assert.ok(q.rx!>135&&q.rx!<180);
  near(q.ry!,2*q.rx!);near(q.rz!,q.rx!/6);
  near(Math.cos(q.rx!*Math.PI/180)*Math.cos(q.ry!*Math.PI/180),-0.5);
});

test("Combined ball tilt cannot pass through a swing stop between valid endpoints",async t=>{
  const {scene}=await startCore(t,"Ball tilt");
  const a=await part(scene,"Wrist");
  const f=await scene.assembly.joint({type:"ball",a:frame(a),b:frame(),maxSwing:30,coordinates:{rz:{lock:0}}});
  assert.ok("id" in f);
  const target={joint:f.id,coordinates:{rx:360,ry:360}};
  await assert.rejects(scene.assembly.drive({joint:f.id,coordinates:{rx:1,rz:10}}),/lock/i);
  await assert.rejects(scene.assembly.drive(target));
  const op=await scene.assembly.drive({...target,reach:"stopAtBoundary"});
  assert.equal(op.operation.type,"assemblyDrive");
  const pose=op.operation.result!.coordinates[f.id]!;
  near(pose.rx!,pose.ry!);
  assert.ok(pose.rx!>0&&pose.rx!<30);
  near(Math.cos(pose.rx!*Math.PI/180)**2,Math.cos(Math.PI/6),1e-5);
});
