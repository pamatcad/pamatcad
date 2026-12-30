import assert from "node:assert/strict";
import {test} from "node:test";
import {unzipSync, zipSync} from "fflate";
import type {AssemblyResult} from "@pamatcad/sdk";
import {startCore} from "../../support/core.js";
import {near, rectangle} from "../../support/extrude.js";
import {trackedDrive} from "../../support/tracked-drive.js";

test("Tracked drive advances 36 rigid shoes and stops on a blocked tread", async t => {
  const {core,scene} = await startCore(t, "Tracked drive");
  const {driver,idler,rollers,shoes} = await trackedDrive(core,scene);
  const initial = await scene.assembly.inspect();
  assert.equal(initial.freedoms,1);
  // The inner plate and pad of each shoe share a seat. Different
  // occurrences must stay separate throughout the cycle.
  const contacts = await scene.assembly.interference();
  assert.equal(contacts.length,36);
  assert.ok(contacts.every(p => p.a === p.b && p.volume === 0));
  const drive = {joint: driver, axis: "rz" as const, angle: 30, collision: {mode:"stop" as const}};
  const check = (result: AssemblyResult, angle: number) => {
    near(result.coordinates[driver]!.rz!, angle);
    near(result.coordinates[idler]!.rz!, angle);
    for (const roller of rollers) near(result.coordinates[roller]!.rz!, angle * 144 / (20*Math.PI));
    for (const [i,id] of shoes.entries()) {
      const current = result.placements["|"+id]!;
      const next = result.placements["|"+shoes[(i+1)%36]]!;
      near(Math.hypot(current[0][0],current[1][0]),1);
      for (const k of [0,1,2] as const) {
        near(current[k][3]+6*current[k][0],next[k][3]-6*next[k][0]);
      }
      if (angle%30===0) {
        const station = ((i+angle/30)%36 + 36)%36;
        const expected = initial.placements["|"+shoes[station]]!;
        current.flat().forEach((value,k) => near(value,expected.flat()[k]!));
      }
    }
  };
  for (const angle of [10, 15, 30, 60, 30, -30, -60, 15]) {
    const preview = await scene.assembly.drive({...drive,angle,preview:true});
    assert.ok(preview.operation.type==="assemblyDrive" && preview.operation.result);
    check(preview.operation.result,angle);
  }
  check(await scene.assembly.inspect(),0);
  await scene.discardPreview();
  for (const angle of [14.999,15,15.001,30,360,1080]) {
    const move = await scene.assembly.drive({...drive,angle});
    assert.ok(move.operation.type==="assemblyDrive" && move.operation.result);
    check(move.operation.result,angle);
  }
  await scene.history.undo();
  check(await scene.assembly.inspect(),360);
  await scene.history.redo();
  check(await scene.assembly.inspect(),1080);
  assert.ok((await scene.assembly.interference()).every(p => p.a === p.b && p.volume === 0));
  // Exercise replay without cached checkpoints on the native transport.
  // The full evaluated history exceeds the WebSocket request size.
  let saved = (await scene.save()).file.base64;
  if (process.env.PAMATCAD_TEST_RUNTIME !== "wasm") {
    const files = unzipSync(Buffer.from(saved,"base64"));
    delete files["scene.json"];
    saved = Buffer.from(zipSync(files)).toString("base64");
  }
  const {scene:restored} = await core.scene.open(saved);
  check(await restored.assembly.inspect(),1080);
  await restored.assembly.drive({...drive, angle:1050});
  check(await restored.assembly.inspect(),1050);
  const forward = {...drive,angle:1080};
  const boundary = {...forward,reach:"stopAtBoundary" as const};
  // A small fixed post in a gap between tread pads is clear at both ends
  // of a one-pitch movement, but blocks the intermediate path.
  const post = await rectangle(restored,[10.4,-27],[10.8,-26.5]);
  const clear = await restored.assembly.drive({...boundary,preview:true});
  assert.ok(clear.operation.type==="assemblyDrive" && clear.operation.result);
  check(clear.operation.result,1080);
  const stop = await core.solid.extrude(post.profile, {
    start:{type:"offset",offset:10},length1:2,mode:"newBody",
  });
  assert.ok((await restored.assembly.interference()).every(p => p.a === p.b && p.volume === 0));
  const blocked = await restored.assembly.drive({...boundary,preview:true});
  assert.ok(blocked.operation.type==="assemblyDrive" && blocked.operation.result?.stop==="contact");
  await assert.rejects(restored.assembly.drive(forward),/collision/i);
  for (const mode of ["off","detect"] as const) {
    const preview = await restored.assembly.drive({...boundary,collision:{mode},preview:true});
    assert.ok(preview.operation.type==="assemblyDrive" && preview.operation.result);
    check(preview.operation.result,1080);
    assert.equal(preview.operation.result.contacts.length>0,mode==="detect");
  }
  for (const angle of [1050.5,1051]) {
    const preview = await restored.assembly.drive({...boundary,angle,preview:true});
    assert.ok(preview.operation.type==="assemblyDrive" && preview.operation.result);
    check(preview.operation.result,angle);
  }
  check(await restored.assembly.inspect(),1050);
  const preview = await restored.assembly.drive({...boundary,preview:true});
  assert.ok(preview.operation.type==="assemblyDrive" && preview.operation.result?.stop==="contact");
  near(preview.operation.result.coordinates[driver]!.rz!,blocked.operation.result.coordinates[driver]!.rz!,1e-4);
  const partial = await restored.assembly.drive(boundary);
  assert.ok(partial.operation.type==="assemblyDrive" && partial.operation.result?.stop==="contact");
  assert.deepEqual(partial.operation.result,preview.operation.result);
  const hit = partial.operation.result.contacts[0]!;
  assert.ok([hit.bodyA,hit.bodyB].includes(stop.newSolids[0]!.id));
  const achieved = partial.operation.result.coordinates[driver]!.rz!;
  assert.ok(achieved > 1050 && achieved < 1055);
  check(partial.operation.result,achieved);
});
