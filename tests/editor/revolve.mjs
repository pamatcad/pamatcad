import assert from "node:assert/strict";

export async function testRevolveEditor(browser,url) {
  const context=await browser.newContext({viewport:{width:1440,height:1000}}),page=await context.newPage();
  const errors=[];page.on("pageerror",error=>errors.push(error.message));
  try {
    await page.goto(url);await page.waitForFunction(()=>document.querySelector("#revolve")&&!document.querySelector("#revolve").disabled);
    await page.locator("#toggle-output").click();
    let serial=0;
    const run=async source=>{
      const marker="revolve-check-"+(++serial);
      await page.locator("#js").fill(`return {marker:${JSON.stringify(marker)},value:await(async()=>{${source}})()};`);await page.locator("#js").press("Enter");
      await page.waitForFunction(marker=>!document.querySelector("#js").disabled&&document.querySelector("#console-output").lastElementChild?.textContent.includes(marker),marker);
      return JSON.parse(await page.locator("#console-output > :last-child").textContent()).value;
    };
    const ready=async()=>{
      try{await page.waitForFunction(()=>document.querySelector("#apply")&&!document.querySelector("#apply").disabled&&document.querySelector("#progress").hidden);}
      catch(error){throw new Error("Revolve: "+await page.locator("#status").textContent(),{cause:error});}
    };
    const idle=()=>page.waitForFunction(()=>document.querySelector("#progress").hidden);
    const selectSketch=async name=>{await page.locator("#sketches-tab").click();await page.locator("#object-list").getByRole("button",{name,exact:true}).click();};
    const open=async()=>{await page.locator(".timeline-feature").last().click({button:"right"});await page.getByRole("menuitem",{name:"Edit",exact:true}).click();await ready();};
    const info=()=>run(`const entries=await scene.timeline.list(),f=await scene.features.get(entries.at(-1).id);return {f,volumes:await Promise.all((await scene.bodies.all()).map(async b=>(await(await scene.bodies.get(b.id)).properties()).volume.value))};`);
    await run(`const s=await scene.sketches.create(scene.construction.builtin.planes.xy);await s.primitives.add("rectangle",{from:[2,0],to:[5,10]});await s.complete();`);
    await page.locator("#revolve").hover();await page.waitForFunction(()=>document.querySelector("#ui-tooltip").classList.contains("ui-tooltip-expanded")&&!document.querySelector("#ui-tooltip img").hidden);
    assert.match(await page.locator("#ui-tooltip img").getAttribute("alt"),/Revolve/);
    assert.ok(await page.locator("#ui-tooltip img").evaluate(img => img.complete && img.naturalWidth > 0));
    await page.mouse.move(900,850);await page.waitForFunction(()=>document.querySelector("#ui-tooltip").hidden);
    await selectSketch("Sketch 1");await page.locator("#revolve").click();await idle();
    assert.ok(await page.locator("#apply").isDisabled(), "A new Revolve must require an explicit axis");
    assert.equal(await page.locator("#axis-source").count(), 0);
    assert.ok(await page.locator("#pick-axis").isVisible());
    assert.match(await page.locator("#pick-axis").textContent(), /Select axis, line or edge/);
    await page.locator("#cancel").click();await idle();
    await run('const s=(await scene.timeline.list())[0];await core.solid.revolve({sceneId:scene.id,id:s.id},{type:"global",axis:"y"},{});');
    await open();
    assert.match(await page.locator("#pick-axis").textContent(), /Y axis/, "Saved global axes remain editable without a dropdown");
    assert.ok(await page.locator("#partial-fields").isHidden());assert.ok(await page.locator("#direction-field").isHidden());assert.ok(await page.locator("#limit-selection").isHidden());
    assert.equal(await page.locator('[data-revolve-extent="fullCircle"]').getAttribute("aria-pressed"),"true");
    await page.locator('[data-revolve-extent="partial"]').click();await ready();
    const partialGap = await page.locator("#partial-fields").evaluate(node => node.getBoundingClientRect().top - node.previousElementSibling.getBoundingClientRect().bottom);
    assert.ok(partialGap >= 8, "Partial side controls need vertical separation");
    await page.locator("#angle1").fill("720deg");await idle();assert.ok(await page.locator("#apply").isDisabled());assert.match(await page.locator("#revolve-error").textContent(),/360/);
    await page.locator("#angle1").fill("45deg + 45deg");await ready();
    await page.locator("#angle1").evaluate(input => input.blur());
    assert.equal(await page.locator("#angle1").inputValue(), "90 deg");
    const canvasAngle = page.locator("#revolve-canvas-angle1");
    assert.equal(await canvasAngle.inputValue(), "90 deg");
    await canvasAngle.focus();
    assert.equal(await canvasAngle.inputValue(), "45deg + 45deg");
    await canvasAngle.fill("1 rad / 3"); await ready();
    await canvasAngle.evaluate(input => input.blur());
    assert.equal(await page.locator("#angle1").inputValue(), "19.0986 deg");
    await page.locator("#angle1").focus();
    assert.equal(await page.locator("#angle1").inputValue(), "1 rad / 3");
    await page.locator('[data-revolve-sides="twoSides"]').click();await page.locator("#angle1").fill("30deg");await page.locator("#angle2").fill("60deg");await ready();assert.ok(await page.locator("#angle2").isVisible());
    await page.locator('[data-revolve-sides="symmetric"]').click();await page.locator("#symmetric-angle").selectOption("total");await page.locator("#angle1").fill("90deg");await ready();assert.ok(await page.locator("#angle2-field").isHidden());assert.ok(await page.locator("#direction-field").isHidden());
    await page.locator('[data-revolve-sides="oneSide"]').click();await ready();
    const handle=page.locator('[data-handle="revolve-angle-1"]');await handle.waitFor({state:"visible"});
    const h=await handle.boundingBox();const original=await page.locator("#angle1").inputValue();
    await page.mouse.move(h.x+h.width/2,h.y+h.height/2);await page.mouse.down();await page.mouse.move(h.x+h.width/2+50,h.y+h.height/2-30,{steps:8});await page.mouse.up();await ready();
    assert.notEqual(await page.locator("#angle1").inputValue(),original,"Angular handle changes its formula value");
    await page.locator("#angle1").fill("45deg + 45deg");await ready();
    if(process.env.PAMATCAD_REVOLVE_SCREENSHOT)await page.screenshot({path:process.env.PAMATCAD_REVOLVE_SCREENSHOT});
    await page.locator("#apply").click();await idle();let result=await info();assert.equal(result.f.operation.type,"revolve");assert.ok(Math.abs(result.volumes[0]-52.5*Math.PI)<1e-6);
    assert.ok(await page.getByRole("button",{name:"Revolve 1 timeline feature",exact:true}).isVisible());
    await open();assert.equal(await page.locator("#angle1").inputValue(),"90 deg");
    await page.locator("#angle1").focus();assert.equal(await page.locator("#angle1").inputValue(),"45deg + 45deg");
    assert.equal(await page.locator('.timeline-boundary[aria-current="true"]').getAttribute("data-after"),"1");
    await page.locator("#angle1").fill("180deg");await ready();await page.locator("#cancel").click();await idle();result=await info();assert.ok(Math.abs(result.volumes[0]-52.5*Math.PI)<1e-6);
    await open();await page.locator("#angle1").fill("180deg");await ready();await page.locator("#apply").click();await idle();result=await info();assert.ok(Math.abs(result.volumes[0]-105*Math.PI)<1e-6);assert.equal(await page.locator(".timeline-feature").count(),2);
    await run('await scene.parameters.add({name:"turn",unit:"deg",formula:"30"});const f=await scene.features.get((await scene.timeline.list()).at(-1).id);await core.solid.revolve(f.operation.inputs.profile,f.operation.inputs.axis,{extent:{type:"partial",sides:"twoSides",angle1:"turn",angle2:"turn * 2",direction:"negative"},mode:"newBody"},{editFeature:f.id});');
    await open();assert.equal(await page.locator("#angle1").inputValue(),"-30 deg");assert.equal(await page.locator("#angle2").inputValue(),"-60 deg");
    assert.ok(await page.locator("#direction-field").isHidden());
    await page.locator("#angle1").focus();assert.equal(await page.locator("#angle1").inputValue(),"-(turn)");
    await page.locator("#apply").click();await idle();result=await info();
    assert.equal(result.f.operation.parameters.extent.direction,undefined,"Editing legacy Flip must save signed formulas");
    assert.ok(Math.abs(result.volumes[0]-52.5*Math.PI)<1e-6);
    await run('const p=(await scene.parameters.list()).parameters.find(p=>p.name==="turn");await scene.parameters.update(p.id,{formula:"20"});');
    result=await info();assert.ok(Math.abs(result.volumes[0]-35*Math.PI)<1e-6,"Converted signed formulas must retain their parameter bindings");
    // A second scene exercises both To-object pick modes and draft restoration.
    await page.evaluate(()=>document.querySelector("#menu-new").click());await idle();
    await run(`const s=await scene.sketches.create(scene.construction.builtin.planes.xz);await s.primitives.add("rectangle",{from:[-1,-5],to:[0,-2]});await s.complete();await core.solid.extrude(await s.regions.only(),{length1:-10});const p=await scene.sketches.create(scene.construction.builtin.planes.xy);await p.primitives.add("rectangle",{from:[2,0],to:[5,10]});await p.complete();`);
    await run('const s=(await scene.timeline.list()).at(-1);await core.solid.revolve({sceneId:scene.id,id:s.id},{type:"global",axis:"y"},{extent:{type:"partial",angle1:45},mode:"newBody"});');
    await open();await page.locator('[data-revolve-extent="toObject"]').click();await idle();
    const limitGap = await page.locator("#limit-selection .extrude-pick-group").evaluate(node => node.getBoundingClientRect().top - node.previousElementSibling.getBoundingClientRect().bottom);
    assert.ok(limitGap >= 8, "Object type and geometry picker need vertical separation");
    assert.ok(await page.locator("#partial-fields").isHidden());assert.ok(await page.locator("#direction-field").isVisible());assert.ok(await page.locator("#apply").isDisabled());
    await page.locator("#pick-limit").click();await page.locator("#bodies-tab").click();await page.locator("#object-list").getByRole("button",{name:"Body 1",exact:true}).click();await ready();
    assert.match(await page.locator("#pick-limit .extrude-pick-label").textContent(), /^Body 1$/);
    assert.match(await page.locator("#pick-limit").getAttribute("data-tooltip"), /Body 1/);
    await page.locator("#clear-limit").click();await idle();assert.ok(await page.locator("#apply").isDisabled());
    await page.locator("#object-list").getByRole("button",{name:"Body 1",exact:true}).click();await ready();
    await page.locator("#revolve-mode").selectOption("newBody");await ready();
    await page.locator("#revolve-direction").click();await ready();await page.locator("#revolve-direction").click();await ready();
    const doc=await page.locator('#document-tabs [aria-selected="true"]').getAttribute("data-document");
    await page.evaluate(()=>document.querySelector("#menu-new").click());await idle();await page.locator(`#document-tabs [data-document="${doc}"]`).click();await ready();
    assert.equal(await page.locator('[data-revolve-extent="toObject"]').getAttribute("aria-pressed"),"true");
    await page.locator("#apply").click();await idle();result=await info();assert.ok(Math.abs(result.f.operation.resolvedAngle-90)<1e-5);
    assert.deepEqual(errors,[]);
    console.log("Revolve editor: extent modes, formulas, angular dragging, tooltip, timeline editing, body limit and document switching passed");
  } catch (error) { await page.screenshot({path:"/private/tmp/pamat-revolve-ui-failure.png"}); throw error; } finally { await context.close(); }
}
