import assert from "node:assert/strict";

export async function testTimelineEditing(page) {
  await page.evaluate(async () => {
    const {Viewport} = await import("/src/viewport.ts");
    const {ExtrudeTool} = await import("/src/tools/extrude.ts");
    const {SketchTool} = await import("/src/tools/sketch.ts");
    const set = Viewport.prototype.setSketches, load = ExtrudeTool.prototype.load, start = SketchTool.prototype.start;
    window.timelineEditCheck = {restore() {Viewport.prototype.setSketches = set; ExtrudeTool.prototype.load = load; SketchTool.prototype.start = start;}};
    SketchTool.prototype.start = function(...args) {window.timelineEditCheck.sketchTool = this; return start.apply(this, args);};
    Viewport.prototype.setSketches = function(...args) {window.timelineEditCheck.viewport = this; return set.apply(this, args);};
    ExtrudeTool.prototype.load = function(...args) {window.timelineEditCheck.tool = this; return load.apply(this, args);};
  });
  const idle = () => page.waitForFunction(() => document.querySelector("#progress").hidden);
  const ready = () => page.waitForFunction(() => document.querySelector("#apply") && !document.querySelector("#apply").disabled && document.querySelector("#progress").hidden);
  const cursor = () => page.locator('.timeline-boundary[aria-current="true"]').getAttribute("data-after");
  const renderedSketches = () => page.evaluate(() => window.timelineEditCheck.viewport.sketches.children.filter(n => n.visible).map(n => n.userData.sketch));
  const open = async (index, keyboard = false) => {
    const button = page.locator(".timeline-feature").nth(index);
    if (keyboard) {await button.focus(); await page.keyboard.press("Shift+F10");}
    else await button.click({button: "right"});
    await page.getByRole("menuitem", {name: "Edit", exact: true}).click();
    try {await ready();} catch (error) {console.error(await page.locator("#status").textContent()); throw error;}
  };
  const sceneData = () => page.evaluate(async () => {
    const {scene} = window.timelineEditCheck.tool;
    const refs = await scene.bodies.all();
    return {entries: await scene.timeline.list(), features: await Promise.all((await scene.timeline.list()).filter(e => e.type === "extrude").map(e => scene.features.get(e.id))),
      volumes: await Promise.all(refs.map(async r => (await (await scene.bodies.get(r.id)).properties()).volume.value))};
  });
  try {
    await page.evaluate(() => document.querySelector("#menu-new").click()); await idle();
    await page.evaluate(() => {
      document.querySelector("#js").value = `
        const s = await scene.sketches.create(scene.construction.builtin.planes.xy);
        await s.primitives.add("rectangle", {from:[0,0],to:[10,10]}); await s.complete();
        const p = await s.regions.only();
        await core.solid.extrude(p, {length1:"10 + 5"});
        await core.solid.extrude(p, {mode:"cut",length1:"2 + 1"});
        await core.solid.extrude(p, {mode:"cut",length1:5});`;
      document.querySelector("#console-form").requestSubmit();
    });
    await page.waitForFunction(() => document.querySelectorAll(".timeline-feature").length === 4 && document.querySelector("#progress").hidden);
    const docId = await page.locator('#document-tabs [aria-selected="true"]').getAttribute("data-document");
    await page.locator("#sketches-tab").click();
    await page.getByRole("button", {name: "Hide Sketch 1", exact: true}).click();
    assert.deepEqual(await renderedSketches(), []);
    // Closing an edit of a hidden sketch must not leave its temporary profile displayed.
    await page.locator(".timeline-feature").first().click();
    const highlight = await page.locator('.timeline-feature[aria-pressed="true"]').evaluate(el => ({border:getComputedStyle(el).borderTopWidth, background:getComputedStyle(el).backgroundColor}));
    assert.equal(highlight.border,"0px");
    assert.equal(highlight.background,"rgb(210, 227, 243)");
    await open(0);
    assert.equal(await cursor(),"1");
    assert.equal(await page.evaluate(() => window.timelineEditCheck.viewport.bodies.children.length),0);
    assert.ok(await page.locator('[data-tool="line"]').isEnabled(), "Sketch tools stay enabled during rollback");
    await page.evaluate(() => document.querySelector("#menu-new").click()); await idle();
    await page.locator(`#document-tabs [data-document="${docId}"]`).first().click(); await ready();
    assert.equal(await cursor(),"1");
    assert.equal(await page.evaluate(() => window.timelineEditCheck.viewport.bodies.children.length),0);
    await page.locator("#cancel").click(); await idle();
    assert.equal(await cursor(),"4");
    assert.deepEqual(await renderedSketches(), []);
    assert.equal(await page.getByRole("button", {name: "Show Sketch 1", exact: true}).getAttribute("aria-pressed"), "false");
    const sizes = await page.evaluate(() => [document.querySelector('.timeline-feature').getBoundingClientRect().width, document.querySelector('.timeline-boundary').getBoundingClientRect().width]);
    assert.deepEqual(sizes, [30,6]);

    await open(1);
    await page.locator("#length").focus();
    assert.equal(await page.locator("#length").inputValue(), "10 + 5");
    assert.equal(await cursor(), "1");
    await page.locator("#length").fill("10 + 10"); await ready();
    assert.equal((await sceneData()).features[0].operation.parameters.length1.expression, "10 + 5", "Preview leaves the definition unchanged");
    // Switch away with an open edit, return, and cancel to the original cursor/visibility.
    await page.evaluate(() => document.querySelector("#menu-new").click()); await idle();
    await page.locator(`#document-tabs [data-document="${docId}"]`).first().click(); await ready();
    await page.locator("#length").focus();
    assert.equal(await page.locator("#length").inputValue(), "10 + 10");
    await page.locator("#cancel").click(); await idle();
    assert.equal(await cursor(), "4"); assert.deepEqual(await renderedSketches(), []);
    assert.ok(Math.abs((await sceneData()).volumes[0] - 1000) < 1e-6);

    await open(1, true);
    await page.locator("#length").fill("10 + 10"); await ready();
    await page.locator("#apply").click(); await idle();
    assert.equal(await cursor(), "4", "Apply returns to the previous cursor");
    const changed = await sceneData();
    assert.equal(changed.entries.length, 4); assert.ok(Math.abs(changed.volumes[0] - 1500) < 1e-6);
    assert.equal(changed.features[0].operation.parameters.length1.expression, "10 + 10");
    assert.deepEqual(await renderedSketches(), []);
    await open(2);
    assert.equal(await page.locator("#extrude-mode").inputValue(), "cut");
    await page.locator("#length").focus();
    assert.equal(await page.locator("#length").inputValue(), "2 + 1");
    await page.locator("#length").fill("7"); await ready(); await page.locator("#apply").click(); await idle();
    // The valid edit commits and the later cut is marked at the branch head.
    const failedCut = page.locator('#features .timeline-feature[data-diagnostic="failed"]');
    assert.match(await failedCut.getAttribute("aria-label"), /cut|material|target/i);
    assert.equal(await cursor(), "4");
    assert.equal(await page.getByRole("dialog", {name:"Could not evaluate timeline", exact:true}).count(), 0);
    assert.equal((await sceneData()).features[1].operation.parameters.length1.expression, "7");
    await open(2);
    await page.locator("#length").fill("4"); await ready(); await page.locator("#apply").click(); await idle();
    assert.equal(await cursor(), "4", "Repair returns to its starting boundary");
    assert.equal(await failedCut.count(), 0);
    assert.ok(Math.abs((await sceneData()).volumes[0] - 1500) < 1e-6);
    await open(3);
    await page.locator("#length").fill("9"); await ready(); await page.locator("#apply").click(); await idle();
    const final = await sceneData();
    assert.ok(Math.abs(final.volumes[0] - 1100) < 1e-6);
    assert.deepEqual(final.entries, changed.entries);
    await page.locator('.timeline-boundary[data-after="2"]').click(); await idle();
    await open(1);
    await page.locator("#cancel").click(); await idle();
    assert.equal(await cursor(), "2"); assert.deepEqual(await renderedSketches(), []);
    await page.locator('.timeline-boundary[aria-current="true"]').focus(); await page.keyboard.press("End"); await idle();

    // Hold the edit preview response; cancellation must settle it before restoring history.
    await open(1);
    await page.evaluate(() => {
      const t = window.timelineEditCheck.tool, request = t.transport.request.bind(t.transport);
      t.transport.request = async (method, params) => {
        const result = await request(method, params);
        if (method === "solid.extrude" && params.preview) {await new Promise(resolve => {window.timelineEditCheck.release = resolve;});}
        return result;
      };
      window.timelineEditCheck.restoreRequest = () => {t.transport.request = request;};
    });
    await page.locator("#length").fill("30");
    await page.waitForFunction(() => !!window.timelineEditCheck.release);
    await page.locator("#cancel").click();
    await page.evaluate(() => window.timelineEditCheck.release()); await idle();
    await page.evaluate(() => window.timelineEditCheck.restoreRequest());
    assert.equal(await cursor(), "4"); assert.deepEqual(await renderedSketches(), []);
    assert.deepEqual((await sceneData()).features, final.features);

    // Load all geometry selectors and bound formulas from a face-profile extrusion.
    await page.evaluate(() => document.querySelector("#menu-new").click()); await idle();
    await page.evaluate(() => {
      document.querySelector("#js").value = `
        const s = await scene.sketches.create(scene.construction.builtin.planes.xy, {name:"base"});
        const r = await s.primitives.add("rectangle", {from:[0,0],to:[10,10]});
        const d = await s.dimensions.add("length", {line:r.lines[0],name:"width",value:10,mode:"driving"});
        await s.complete(); const p = await s.regions.only();
        const a = await core.solid.extrude(p, {length1:10});
        const face = await a.faces.endCap1({profile:p}).only();
        const body = await scene.bodies.get(a.newSolids[0].id);
        await core.solid.extrude(face, {type:"twoSides",length1:"sketches[base]dimension[width] / 5",length2:"1 mm",
          taperAngle1:"2 deg",taperAngle2:"-1 deg",start:{type:"object",face},mode:"join",targets:[body]});
        await s.edit(); await s.dimensions.update(d.id,{name:"span"}); await s.complete();`;
      document.querySelector("#console-form").requestSubmit();
    });
    await page.waitForFunction(() => document.querySelectorAll(".timeline-feature").length === 3 && document.querySelector("#progress").hidden);
    await open(2);
    assert.equal(await page.locator("#extrude-type").inputValue(), "twoSides");
    assert.equal(await page.locator("#extrude-start").inputValue(), "object");
    assert.equal(await page.locator("#target-scope").inputValue(), "selected");
    await page.locator("#length").focus();
    assert.equal(await page.locator("#length").inputValue(), "sketches[base]dimension[width] / 5");
    assert.equal(await page.locator("#length2").inputValue(), "1 mm");
    assert.equal(await page.locator("#taper1").inputValue(), "2 deg");
    assert.equal(await page.locator("#taper2").inputValue(), "-1 deg");
    for (const field of ["#pick-profiles", "#pick-start", "#pick-targets"]) assert.match(await page.locator(field).getAttribute("class"), /has-selection/);
    const parameters = (await sceneData()).features[1].operation.parameters;
    await page.locator("#apply").click(); await idle();
    const reapplied = await sceneData();
    assert.deepEqual(reapplied.features[1].operation.parameters.length1, parameters.length1, "Unchanged formulas retain their binding after a dimension rename");
    assert.equal(reapplied.entries.length, 3);
    // A supported sketch sees the historical supporting body, without later bodies or cuts.
    await page.evaluate(() => document.querySelector("#menu-new").click()); await idle();
    await page.evaluate(() => {
      document.querySelector("#js").value = `
        const s = await scene.sketches.create(scene.construction.builtin.planes.xy);
        await s.primitives.add("rectangle",{from:[0,0],to:[10,10]}); await s.complete();
        const p = await s.regions.only(); const base = await core.solid.extrude(p,{length1:10});
        const support = await base.faces.endCap1({profile:p}).only();
        const mounted = await scene.sketches.create(support);
        const r = await mounted.primitives.add("rectangle",{from:[1,1],to:[3,3]});
        await mounted.dimensions.add("length",{line:r.lines[0],value:2,mode:"driving",name:"width"});
        await mounted.dimensions.add("length",{line:r.lines[1],value:2,mode:"driving"});
        await mounted.complete(); await core.solid.extrude(await mounted.regions.only(),{length1:3});
        await core.solid.extrude(p,{length1:1,mode:"cut"});
        await core.solid.extrude(p,{length1:2,mode:"cut"});`;
      document.querySelector("#console-form").requestSubmit();
    });
    await page.waitForFunction(() => document.querySelectorAll(".timeline-feature").length === 6 && document.querySelector("#progress").hidden);
    const renderedBodies = () => page.evaluate(() => window.timelineEditCheck.viewport.bodies.children.map(n => ({id:n.proxy.body.id,revision:n.proxy.revision})));
    const headBodies = await renderedBodies(); assert.equal(headBodies.length,2);
    await page.locator('.timeline-boundary[data-after="2"]').click(); await idle();
    const supportBodies = await renderedBodies();
    await page.locator('.timeline-boundary[data-after="5"]').click(); await idle();
    const previousBodies = await renderedBodies();
    await page.locator("#bodies-tab").click();
    await page.getByRole("button",{name:"Body 1",exact:true}).click();
    const previousSelection = await page.evaluate(() => window.timelineEditCheck.viewport.selection);
    await open(2);
    assert.equal(await cursor(),"3"); assert.deepEqual(await renderedBodies(),supportBodies);
    const mountedDocId = await page.locator('#document-tabs [aria-selected="true"]').getAttribute("data-document");
    await page.evaluate(() => document.querySelector("#menu-new").click()); await idle();
    await page.locator(`#document-tabs [data-document="${mountedDocId}"]`).first().click(); await ready();
    assert.deepEqual(await renderedBodies(),supportBodies);
    await page.locator("#cancel").click(); await idle();
    assert.equal(await cursor(),"5"); assert.deepEqual(await renderedBodies(),previousBodies);
    assert.deepEqual(await page.evaluate(() => window.timelineEditCheck.viewport.selection),previousSelection);
    await page.locator('.timeline-boundary[aria-current="true"]').focus(); await page.keyboard.press("End"); await idle();
    const recovery = await page.evaluate(async () => (await window.timelineEditCheck.sketchTool.scene.save()).file.base64);
    await open(2);
    await page.evaluate(async () => {
      const t = window.timelineEditCheck.sketchTool;
      const state = await t.sketch.state();
      await t.sketch.remove(state.entities.filter(e => e.geometry.type === "line").map(e => e.reference.id));
      await t.reload();
    });
    await ready(); await page.locator("#apply").click(); await idle();
    assert.equal(await page.locator("#tool-panel").isVisible(),false,"The committed sketch closes even when downstream replay fails");
    assert.equal(await cursor(),"6");
    assert.deepEqual((await renderedBodies()).map(body => body.id),supportBodies.map(body => body.id));
    const failedExtrude = page.locator('#features .timeline-feature[data-diagnostic="failed"]');
    assert.match(await failedExtrude.getAttribute("aria-label"),/region|profile|unavailable|missing/i);
    const mountedVolumes = () => page.evaluate(async () => {
      const scene = window.timelineEditCheck.sketchTool.scene;
      return Promise.all((await scene.bodies.all()).map(async r => (await (await scene.bodies.get(r.id)).properties()).volume.value));
    });
    assert.ok(Math.abs((await mountedVolumes())[0]-800)<1e-6);
    const chooser = page.waitForEvent("filechooser");
    await page.evaluate(() => document.querySelector("#menu-upload").click());
    await (await chooser).setFiles({name:"timeline-recovery.pamatcad",mimeType:"application/octet-stream",buffer:Buffer.from(recovery,"base64")});
    // Both documents have a cursor at 6. Wait for the uploaded tab to take over.
    await page.waitForFunction(previous=>document.querySelector('#document-tabs [aria-selected="true"]')?.dataset.document!==previous &&
      document.querySelector('.timeline-boundary[aria-current="true"]')?.dataset.after==="6"&&document.querySelector("#progress").hidden, mountedDocId);
    await open(2);
    await page.evaluate(async () => {
      const t = window.timelineEditCheck.sketchTool;
      const width = await t.sketch.dimensions.findByName("width");
      await t.sketch.dimensions.update(width.id,{value:4}); await t.reload();
    });
    await ready(); await page.locator("#apply").click(); await idle();
    assert.equal(await cursor(),"6"); assert.equal(await page.locator("#tool-panel").isVisible(),false);
    const volumes = await mountedVolumes();
    assert.ok(Math.abs(volumes[0]-800)<1e-6); assert.ok(Math.abs(volumes[1]-24)<1e-6);
    await page.screenshot({path: "/private/tmp/pamatcad-timeline-edit.png"});
    console.log("Timeline editing: borderless selection, sketch rollback, historical body versions, apply/cancel/failure, document switching, and extrusion editing passed");
  } finally {await page.evaluate(() => {window.timelineEditCheck?.restoreRequest?.(); window.timelineEditCheck?.restore(); delete window.timelineEditCheck;});}
}
