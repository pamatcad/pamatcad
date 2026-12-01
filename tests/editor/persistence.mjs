import assert from "node:assert/strict";

export async function testPersistence(browser,url) {
  const page=await browser.newPage({viewport:{width:1280,height:840},acceptDownloads:true});
  page.on("pageerror",error=>console.error(error));
  try {
    await page.goto(url);await page.waitForFunction(()=>document.getElementById("loading-screen").hidden);
    await page.addScriptTag({path:"tests/editor/persistence.js"});
    const download=page.waitForEvent("download");
    const [result,file]=await Promise.all([page.evaluate(()=>testPersistenceEditor()),download]);
    assert.ok(file.suggestedFilename().endsWith(".pamatcad"));assert.equal(await file.failure(),null);
    await page.reload();await page.waitForFunction(()=>document.getElementById("loading-screen").hidden);
    await page.getByRole("button",{name:"Home",exact:true}).click();
    const card=page.locator(`[data-file-id="${result.recovery}"]`);
    await card.locator(".recent-open").click();
    await page.waitForFunction(()=>document.getElementById("document-home-panel").hidden&&!document.getElementById("js").disabled);
    if (!await page.locator("#js").isVisible()) await page.locator("#toggle-output").click();
    await page.locator("#js").fill(`return (await (await scene.bodies.get(${JSON.stringify(result.body)})).properties()).volume.value`);
    await page.locator("#js").press("Enter");
    await page.waitForFunction(expected=>Math.abs(Number(document.querySelector("#console-output > :last-child")?.textContent)-expected)<1e-6,result.expectedVolume);
    await page.addScriptTag({path:"tests/editor/persistence.js"});
    const stored=()=>page.evaluate(async id=>{const record=await persistenceStoredFile(id);return {modifiedAt:record.modifiedAt,bytes:Array.from(new Uint8Array(await record.file.arrayBuffer()))};},result.recovery);
    const run=async source=>{
      await page.locator("#js").fill(source);await page.locator("#js").press("Enter");
      await page.waitForFunction(()=>!document.getElementById("js").disabled);
    };
    const flush=async()=>{
      await page.getByRole("button",{name:"Home",exact:true}).click();
      await page.locator("#document-home-panel").waitFor({state:"visible"});
      await page.getByRole("button",{name:"Back to editor",exact:true}).click();
    };
    const before=await stored();
    await run(`const profile=await (await scene.sketches.get(${JSON.stringify(result.sketch)})).regions.only();await core.solid.extrude(profile,{length1:2,mode:"newBody"},{preview:true});await scene.discardPreview();try{await core.solid.extrude(profile,{length1:"unknownLength"});throw new Error("Expected failure");}catch(error){if(error.message==="Expected failure")throw error;}return "Excluded previews and failures";`);
    await page.waitForFunction(()=>document.querySelector("#console-output > :last-child")?.textContent==='Excluded previews and failures');
    await flush();assert.deepEqual(await stored(),before,"Previews and rejected operations do not autosave");
    await page.evaluate(()=>{window.showSaveFilePicker=async()=>{window.persistenceCancelled=true;throw new DOMException("Cancelled","AbortError");};document.getElementById("menu-save").click();});
    await page.waitForFunction(()=>window.persistenceCancelled);
    assert.deepEqual(await stored(),before,"Cancelled picker preserves recovery");
    await page.evaluate(()=>{
      window.persistencePut=IDBObjectStore.prototype.put;
      IDBObjectStore.prototype.put=function(value,...args){if(this.name==="files"&&value.kind==="autosave")throw new DOMException("Simulated quota exhaustion","QuotaExceededError");return window.persistencePut.call(this,value,...args);};
    });
    try {
      await run(`await scene.parameters.update(${JSON.stringify(result.parameter)},{formula:"14"});return (await (await scene.bodies.get(${JSON.stringify(result.body)})).properties()).volume.value;`);
      await page.waitForFunction(()=>document.getElementById("console-output").textContent.includes("Autosave failed:"));
      await flush();assert.deepEqual(await stored(),before,"Failed storage write preserves the previous archive");
      await run(`return (await (await scene.bodies.get(${JSON.stringify(result.body)})).properties()).volume.value;`);
      await page.waitForFunction(()=>Math.abs(Number(document.querySelector("#console-output > :last-child")?.textContent)-320)<1e-6);
    } finally {await page.evaluate(()=>{IDBObjectStore.prototype.put=window.persistencePut;delete window.persistencePut;});}
    await run(`await scene.parameters.update(${JSON.stringify(result.parameter)},{formula:"15"});return "Storage recovered";`);
    await flush();assert.notDeepEqual(await stored(),before,"Later writes recover after storage failure");

    // Open the downloaded manual archive through the real File Open flow.
    const tabs=await page.locator('#document-tabs [role="tab"]').count();
    const chooser=page.waitForEvent("filechooser");
    await page.evaluate(()=>document.getElementById("menu-open").click());
    await (await chooser).setFiles(await file.path());
    await page.waitForFunction(count=>document.querySelectorAll('#document-tabs [role="tab"]').length>count&&!document.getElementById("js").disabled,tabs);
    await run(`return (await (await scene.bodies.get(${JSON.stringify(result.body)})).properties()).volume.value;`);
    await page.waitForFunction(()=>Math.abs(Number(document.querySelector("#console-output > :last-child")?.textContent)-280)<1e-6);
    await page.getByRole("button",{name:"Home",exact:true}).click();
    await page.locator('.recent-document[data-kind="manual"]').first().waitFor();
    if(process.env.PAMATCAD_PERSISTENCE_SCREENSHOT)await page.screenshot({path:process.env.PAMATCAD_PERSISTENCE_SCREENSHOT});
    console.log("Persistence: geometry, constraints, deletion, reload, File Open, cancellation, and storage failure recovery passed");
  }finally{await page.close();}
}
