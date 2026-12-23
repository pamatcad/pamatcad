// Runs in the actual desktop webview and in the web editor.
async function testRevolveNative() {
  const find=id=>document.getElementById(id);
  const wait=async(check,label)=>{const until=Date.now()+60000;while(!check()){if(Date.now()>until)throw new Error(label+": "+find("status").textContent);await new Promise(ok=>setTimeout(ok,30));}};
  const idle=()=>wait(()=>find("progress").hidden,"Revolve idle");
  const ready=()=>wait(()=>find("apply")&&!find("apply").disabled&&find("progress").hidden,"Revolve preview");
  const check=(condition,label)=>{if(!condition)throw new Error(label);};
  let serial=0;
  const run=async script=>{
    if(find("output-dock").hidden)find("toggle-output").click();
    const marker="revolve-native-"+(++serial);
    find("js").value=`return {marker:${JSON.stringify(marker)},value:await(async()=>{${script}})()}`;
    find("console-form").requestSubmit();
    await wait(()=>!find("js").disabled&&find("console-output").lastElementChild?.textContent.includes(marker),"Revolve script");
    return JSON.parse(find("console-output").lastElementChild.textContent).value;
  };
  const fresh=async()=>{await idle();find("menu-new").click();await idle();};
  const edit=async()=>{
    const entry=[...document.querySelectorAll(".timeline-feature")].at(-1);
    entry.dispatchEvent(new MouseEvent("contextmenu",{bubbles:true,clientX:200,clientY:500}));
    [...document.querySelectorAll('[role="menuitem"]')].find(b=>b.textContent.trim()==="Edit").click();await ready();
  };
  await wait(()=>find("menu-new")&&!find("new-sketch").disabled,"Initialize editor");
  await fresh();
  await run('const s=await scene.sketches.create(scene.construction.builtin.planes.xy);await s.primitives.add("rectangle",{from:[2,0],to:[5,10]});await s.complete();');
  find("sketches-tab").click();[...document.querySelectorAll("#object-list .object-row")].find(b=>b.textContent.trim()==="Sketch 1").click();
  find("revolve").click();await idle();
  check(find("apply").disabled&&!find("axis-source")&&!find("pick-axis").hidden,"New revolve requires a picked axis, without global-axis choices");
  find("pick-axis").click();find("construction-tab").click();
  [...document.querySelectorAll("#object-list .object-row")].find(b=>b.textContent.trim()==="Y axis").click();await ready();
  check(find("pick-axis").textContent.includes("Y axis"),"Named construction axis must be selectable");
  check(find("partial-fields").hidden&&find("limit-selection").hidden&&find("direction-field").hidden,"Full circle must have no angle configuration");
  find("apply").click();await idle();
  let value=await run('return (await(await scene.bodies.get((await scene.bodies.all())[0].id)).properties()).volume.value;');
  check(Math.abs(value-210*Math.PI)<1e-6,"Native full-revolve volume");
  const axis=await run('return (await scene.features.get((await scene.timeline.list()).at(-1).id)).operation.inputs.axis;');
  check(axis.type==="construction","The feature must save a scene axis reference");
  await edit();document.querySelector('[data-revolve-extent="partial"]').click();await ready();
  document.querySelector('[data-revolve-sides="symmetric"]').click();await ready();
  await wait(()=>document.querySelectorAll('[data-handle^="revolve-angle-"]').length===1,"Symmetric handle rendering");
  check(document.querySelectorAll('[data-handle^="revolve-angle-"]').length===1&&!find("revolve-canvas-angle1-side2"),"Symmetric must have one angle handle and canvas formula");
  document.querySelector('[data-revolve-sides="oneSide"]').click();await ready();
  find("angle1").value="720deg";find("angle1").dispatchEvent(new Event("input",{bubbles:true}));await idle();
  check(find("apply").disabled&&find("revolve-error").textContent.includes("360"),"Invalid native angle must not commit");
  find("angle1").value="-(30deg + 60deg)";find("angle1").dispatchEvent(new Event("input",{bubbles:true}));await ready();
  check(find("direction-field").hidden,"Partial uses signed angles without a direction control");
  find("apply").click();await idle();
  value=await run('return (await(await scene.bodies.get((await scene.bodies.all())[0].id)).properties()).volume.value;');
  check(Math.abs(value-52.5*Math.PI)<1e-6,"Native partial-revolve volume");
  await edit();check(find("angle1").value==="-90 deg","Native edit must retain the signed angle");find("cancel").click();await idle();
  await fresh();
  await run('const s=await scene.sketches.create(scene.construction.builtin.planes.xz);await s.primitives.add("rectangle",{from:[-1,-5],to:[0,-2]});await s.complete();const limit=await core.solid.extrude(await s.regions.only(),{length1:-10});const face=await(await scene.bodies.get(limit.newSolids[0].id)).faces.query({normal:[1,0,0]}).only();const p=await scene.sketches.create(scene.construction.builtin.planes.xy);await p.primitives.add("rectangle",{from:[2,0],to:[5,10]});await p.complete();await core.solid.revolve(p,{type:"global",axis:"y"},{extent:{type:"toObject",object:face}});');
  await edit();check(find("limit-kind").value==="face"&&!find("limit-selection").hidden,"Restore a bounded-face limit");
  find("revolve-direction").click();await ready();find("apply").click();await idle();
  value=await run('return (await scene.features.get((await scene.timeline.list()).at(-1).id)).operation.resolvedAngle;');
  check(Math.abs(value-270)<1e-5,"Native flipped bounded-face limit");
  find("workbench").click();
  document.querySelector('#workbench-menu button[value="surface"]').click();
  const angle=await run(`
    const previous=await scene.features.get((await scene.timeline.list()).at(-1).id);
    const object=previous.operation.parameters.extent.object;
    const sketch=await scene.sketches.create(scene.construction.builtin.planes.xy);
    const line=await sketch.primitives.add("line",{from:[3,1],to:[3,8]});
    await sketch.complete();
    const sheet=await core.surface.revolve({sceneId:scene.id,axis:{type:"global",axis:"y"},
      profile:{curves:[{type:"sketch",curve:line.curves[0]}]},parameters:{extent:{type:"toObject",object}}});
    return sheet.operation.resolvedAngle;`);
  check(Math.abs(angle-90)<1e-5,"Surface stops at the bounded face");
  await edit();
  check(find("limit-kind").value==="face"&&!find("limit-selection").hidden,"Restore the surface face limit");
  check(find("revolve-mode").closest("section").hidden,"Surface Revolve omits solid operations");
  find("revolve-direction").click();await ready();find("apply").click();await idle();
  const result=await run('const f=await scene.features.get((await scene.timeline.list()).at(-1).id);return [f.operation.type,f.operation.resolvedAngle,f.newSurfaces.length];');
  check(result[0]==="surfaceRevolve"&&Math.abs(result[1]-270)<1e-5&&result[2]===1,"Flipped surface face limit");
  return {revolve:"full, partial, validation, timeline edit and flipped face limits on solids and surfaces passed"};
}
