import assert from "node:assert/strict";
import {mkdir,writeFile} from "node:fs/promises";

export async function testCursorProfiles(browser,url) {
  const page=await browser.newPage({viewport:{width:1440,height:1000}}),errors=[];
  page.on("pageerror",e=>errors.push(e.message));
  try {
    await page.goto(url);
    await page.waitForFunction(()=>document.querySelector("#new-sketch")&&!document.querySelector("#new-sketch").disabled);
    await page.locator("#toggle-output").click();let serial=0;
    const run=async source=>{
      const marker="cursor-check-"+ ++serial;
      await page.locator("#js").fill(`return {marker:${JSON.stringify(marker)},value:await(async()=>{${source}})()};`);
      await page.locator("#js").press("Enter");
      await page.waitForFunction(marker=>!document.querySelector("#js").disabled&&document.querySelector("#console-output").lastElementChild?.textContent.includes(marker),marker);
      return JSON.parse(await page.locator("#console-output > :last-child").textContent()).value;
    };
    const initial=await run(`const s=await scene.sketches.create(scene.construction.builtin.planes.xy);
      await s.primitives.add('circle',{center:[0,0],diameter:20});await s.complete();
      const profile=await s.regions.only(),f=await core.solid.extrude(profile,{type:'twoSides',length1:15,length2:8,taperAngle1:5,taperAngle2:10});
      const b=await scene.bodies.get(f.newSolids[0].id);return {sketch:s.id,feature:f.id,volume:(await b.properties()).volume.value,evaluations:(await scene.cache.breakdown()).modelingEvaluations};`);
    await page.locator("#toggle-output").click();
    const sketch=page.locator(`button.timeline-feature[data-feature="${initial.sketch}"]`);
    await sketch.click({button:"right"});await page.getByText("View after feature",{exact:true}).click();
    await page.waitForFunction(()=>document.querySelector("#progress").hidden);
    await sketch.dblclick();
    await page.getByRole("button",{name:"Finish sketch",exact:true}).waitFor();
    await page.locator('#sketch-ribbon [data-tool="line"]').click();
    const canvas=await page.locator("#model-canvas").boundingBox();
    await page.mouse.click(canvas.x+canvas.width*.30,canvas.y+canvas.height*.5);
    await page.mouse.move(canvas.x+canvas.width*.70,canvas.y+canvas.height*.5);
    await page.mouse.click(canvas.x+canvas.width*.70,canvas.y+canvas.height*.5);
    await page.keyboard.press("Escape");
    await page.waitForFunction(()=>!document.querySelector("#apply").disabled);
    await page.getByRole("button",{name:"Finish sketch",exact:true}).click();
    await page.waitForFunction(()=>!document.querySelector("#js").disabled);
    await page.locator("#toggle-output").click();
    const state=await run(`const s=await scene.sketches.get(${JSON.stringify(initial.sketch)});return {status:await scene.timeline.status(),regions:(await s.regions.all()).length,bodies:await scene.bodies.all(),evaluations:(await scene.cache.breakdown()).modelingEvaluations};`);
    assert.equal(state.status.cursor,1);assert.equal(state.regions,2);assert.deepEqual(state.bodies,[]);assert.equal(state.evaluations,initial.evaluations);
    await page.locator("#toggle-output").click();
    await page.locator(`button.timeline-feature[data-feature="${initial.feature}"]`).click({button:"right"});
    await page.getByRole("menuitem",{name:"Edit",exact:true}).click();
    await page.waitForFunction(()=>!document.querySelector("#apply").disabled);
    assert.equal(await page.locator("#extrude-error").textContent(),"");
    await page.locator("#apply").click();await page.waitForFunction(()=>!document.querySelector("#js").disabled);
    await page.locator("#toggle-output").click();
    const result=await run(`const b=await scene.bodies.get((await scene.bodies.all())[0].id);return {volume:(await b.properties()).volume.value,cursor:(await scene.timeline.status()).cursor,archive:(await scene.save()).file.base64};`);
    assert.equal(result.cursor,2);assert.ok(Math.abs(result.volume-initial.volume)<1e-6);assert.deepEqual(errors,[]);
    await mkdir("reports/tests/cursor-profiles",{recursive:true});
    await writeFile("reports/tests/cursor-profiles/browser.pamatcad",Buffer.from(result.archive,"base64"));
    await page.locator("#toggle-output").click();await page.mouse.move(10,10);
    await page.screenshot({path:"reports/tests/cursor-profiles/browser.png"});
    console.log("Cursor-bounded Finish, crossing-line subdivision, retained-profile feature editing and taper passed in Chrome",JSON.stringify({volume:result.volume,cursor:result.cursor}));
  } finally {await page.close();}
}
