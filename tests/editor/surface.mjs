import assert from "node:assert/strict";

export async function testReverseNormals(browser, url) {
  const page = await browser.newPage({viewport: {width: 1490, height: 1010}});
  page.setDefaultTimeout(12000);
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  const capture = async name => {
    if (process.env.PAMATCAD_SURFACE_SCREENSHOTS)
      await page.screenshot({path: process.env.PAMATCAD_SURFACE_SCREENSHOTS + "/" + name + ".png"});
  };
  try {
    await page.goto(url);
    await page.waitForFunction(() => document.getElementById("loading-screen").hidden);
    if (await page.locator("#output-dock").isHidden()) await page.locator("#toggle-output").click();
    const js = page.locator("#js");
    await js.fill(`
      const sceneId=scene.id, corners=[[-15,-18],[-10,-2],[8,2],[13,18]];
      for (const [a,b] of [[0,1],[2,1],[2,3]]) {
        const poles=[a,b].flatMap(i=>[-9,9].map(z=>[...corners[i],z]));
        await core.surface.patch({sceneId, net:{u:2,v:2,degreeU:1,degreeV:1,poles}});
      }
      return "Panels ready";
    `);
    await js.press("Enter");
    await page.waitForFunction(() => document.querySelector("#console-output > :last-child")?.textContent === "Panels ready" &&
      !document.getElementById("js").disabled);
    await page.locator("#toggle-output").click();
    await page.locator("#workbench").click();
    await page.locator('#workbench-menu button[value="surface"]').click();
    await page.locator("#construction-tab").click();
    const eye = page.locator('.tree-visibility[aria-controls="object-list"]');
    if (await eye.getAttribute("aria-pressed") === "true") await eye.click();
    await page.locator("#bodies-tab").click();
    const select = n => page.locator("#browser-content").getByRole("button", {name: "Surface " + n, exact: true}).click();
    const mode = page.locator("#surface-normalsMode");
    const reference = page.locator("#surface-reference");
    const flip = page.locator("#surface-flip");
    const result = (changed, total = 3) => page.waitForFunction(([n,m]) =>
      document.querySelector("#normals-result")?.textContent === n + " reversed, " + (m-n) + " unchanged" &&
      document.querySelectorAll(".surface-normal").length === m &&
      document.querySelectorAll(".surface-normal.reversed").length === n &&
      document.querySelector("#apply").disabled === (n === 0), [changed,total]);
    await page.locator("#surfaceReverseNormals").click();
    await select(1);
    await result(1,1);
    assert.ok(await reference.isHidden());
    await select(3);
    await result(2,2);
    await mode.selectOption("Make consistent");
    await page.waitForFunction(() => document.querySelector("#surface-error")?.textContent.includes("connected"));
    assert.ok(await page.locator("#apply").isDisabled());
    const box = await page.locator("#model-canvas").boundingBox();
    await page.mouse.click(box.x + box.width/2, box.y + box.height/2);
    await result(1);
    assert.equal(await reference.locator("option:checked").textContent(), "Surface 1");
    await page.mouse.move(350, 184);
    await capture("normals-consistent");
    await flip.check();
    await result(2);
    await reference.selectOption({label: "Surface 2"});
    await result(1);
    await flip.uncheck();
    await result(2);
    await mode.selectOption("Reverse selected");
    await result(3);
    await page.mouse.move(350, 184);
    await capture("normals-selected");
    await mode.selectOption("Make consistent");
    await result(2);
    await page.locator("#apply").click();
    const feature = page.getByRole("button", {name: /Reverse Normals 1 timeline feature/});
    await feature.waitFor();
    await feature.click({button: "right"});
    await page.getByRole("menuitem", {name: "Edit", exact: true}).click();
    await result(2);
    assert.equal(await reference.locator("option:checked").textContent(), "Surface 2");
    await page.locator("#cancel").click();
    await page.locator("#surfaceReverseNormals").click();
    await mode.selectOption("Make consistent");
    for (const n of [1,2,3]) await select(n);
    await result(0);
    await flip.check();
    await result(3);
    await page.locator("#cancel").click();
    assert.deepEqual(errors, []);
  } catch (error) {
    await capture("normals-error");
    console.error(errors, await page.locator("#surface-error, #selection-hint, #normals-result, #console-output > :last-child").allTextContents());
    throw error;
  } finally {
    await page.close();
  }
}

export async function testUnstitch(browser, url) {
  const page = await browser.newPage({viewport: {width: 1490, height: 1010}});
  page.setDefaultTimeout(12000);
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  const capture = async name => {
    if (process.env.PAMATCAD_SURFACE_SCREENSHOTS)
      await page.screenshot({path: process.env.PAMATCAD_SURFACE_SCREENSHOTS + "/" + name + ".png"});
  };
  try {
    await page.goto(url);
    await page.waitForFunction(() => document.getElementById("loading-screen").hidden);
    if (await page.locator("#output-dock").isHidden()) await page.locator("#toggle-output").click();
    const js = page.locator("#js");
    await js.fill(`
      const sceneId=scene.id, plane=scene.construction.builtin.planes.xy;
      const sketch=await scene.sketches.create(plane), curves=[];
      const corners=[[-15,-18],[-10,-2],[8,2],[13,18]];
      for(let i=1;i<corners.length;i++) {
        const line=await sketch.primitives.add("line",{from:corners[i-1],to:corners[i]});
        curves.push({type:"sketch",curve:line.curves[0]});
      }
      await sketch.complete();
      await core.surface.extrude({sceneId,profile:{curves},distance:18});
      return "Fold ready";
    `);
    await js.press("Enter");
    await page.waitForFunction(() => document.querySelector("#console-output > :last-child")?.textContent === "Fold ready" &&
      !document.getElementById("js").disabled);
    await page.locator("#toggle-output").click();
    await page.locator("#workbench").click();
    await page.locator('#workbench-menu button[value="surface"]').click();
    for (const id of ["sketches-tab", "construction-tab"]) {
      await page.locator("#" + id).click();
      const eye = page.locator('.tree-visibility[aria-controls="object-list"]');
      if (await eye.getAttribute("aria-pressed") === "true") await eye.click();
    }
    await page.locator("#bodies-tab").click();
    await page.locator("#surfaceUnstitch").click();
    const box = await page.locator("#model-canvas").boundingBox();
    const pick = (x,y,z=9) => page.mouse.click(box.x+box.width/2+(x+y)*box.height/60/Math.SQRT2,
      box.y+box.height/2+(x-y-2*z)*box.height/60/Math.sqrt(6));
    const mode = page.locator("#surface-unstitchBy");
    const keep = page.locator("#surface-keepConnected");
    const result = count => page.waitForFunction(n => document.querySelector("#unstitch-result")?.textContent ===
      (n === 1 ? "1 surface" : n + " surfaces") &&
      !document.querySelector("#apply").disabled, count);
    assert.ok(await keep.isChecked());
    await pick(-1,0);
    await result(3);
    await pick(10.5,10);
    await result(2);
    await page.mouse.move(350, 184);
    await capture("unstitch-faces");
    await keep.uncheck();
    await result(3);
    await capture("unstitch-individual");
    await mode.selectOption("Edges");
    assert.ok(await keep.isHidden() && await page.locator("#apply").isDisabled());
    await pick(-10,-2);
    await result(2);
    await page.mouse.move(350, 184);
    await capture("unstitch-edges");
    await pick(8,2);
    await result(3);
    await pick(8,2);
    await result(2);
    await page.locator("#apply").click();
    const feature = page.getByRole("button", {name: /Surface Unstitch 1 timeline feature/});
    await feature.waitFor();
    await capture("unstitch-applied");
    await feature.click({button: "right"});
    await page.getByRole("menuitem", {name: "Edit", exact: true}).click();
    await result(2);
    assert.equal(await mode.inputValue(), "Edges");
    await pick(8,2);
    await result(3);
    await page.locator("#apply").click();
    await mode.waitFor({state: "hidden"});
    await page.getByRole("button", {name: "Hide Surface 3", exact: true}).waitFor();
    assert.equal(await feature.count(), 1);

    await page.waitForFunction(() => !document.querySelector("#menu-new").disabled && document.querySelector("#progress").hidden);
    await page.evaluate(() => document.querySelector("#menu-new").click());
    await page.waitForFunction(() => !document.querySelector(".timeline-feature") && document.querySelector("#progress").hidden);
    if (await page.locator("#workbench").evaluate(el => el.value) !== "surface") {
      await page.locator("#workbench").click();
      await page.locator('#workbench-menu button[value="surface"]').click();
    }
    if (await page.locator("#output-dock").isHidden()) await page.locator("#toggle-output").click();
    await js.fill(`
      const s=await scene.sketches.create(scene.construction.builtin.planes.xy);
      await s.primitives.add("rectangle",{from:[-7,-7],to:[7,7]});
      await s.complete();
      await core.solid.extrude(await s.regions.only(),{length1:14});
      return "Cube ready";
    `);
    await js.press("Enter");
    await page.waitForFunction(() => document.querySelector("#console-output > :last-child")?.textContent === "Cube ready" &&
      !document.getElementById("js").disabled);
    await page.locator("#toggle-output").click();
    await page.locator("#surfaceUnstitch").click();
    await mode.selectOption("Edges");
    await pick(7,-7,7);
    await result(1);
    await page.mouse.move(350, 184);
    await capture("unstitch-slit");
    await page.locator("#clear-surface-edges").click();
    assert.ok(await page.locator("#apply").isDisabled());
    for (const [x,y] of [[0,-7],[7,0],[0,7],[-7,0]]) await pick(x,y,14);
    await result(2);
    await page.mouse.move(350, 184);
    await capture("unstitch-loop");
    await page.locator("#cancel").click();
    await mode.waitFor({state:"hidden"});
    assert.equal(await feature.count(), 0);
    assert.deepEqual(errors, []);
    console.log("Unstitch grouping, individual faces, edge selection, open and closed cuts and timeline editing passed");
  } catch (error) {
    await capture("unstitch-error");
    console.error(errors, await page.locator("#surface-error, #selection-hint").allTextContents());
    throw error;
  } finally {
    await page.close();
  }
}

export async function testControlPoints(browser, url) {
  const page = await browser.newPage({viewport: {width: 1560, height: 1040}});
  page.setDefaultTimeout(12000);
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  const field = key => page.locator("#surface-" + key);
  const poles = page.locator(".surface-pole");
  const selected = page.locator('.surface-pole[aria-pressed="true"]');
  const preview = () => page.waitForFunction(() => !document.querySelector("#apply").disabled);
  const capture = async name => {
    if (process.env.PAMATCAD_SURFACE_SCREENSHOTS)
      await page.screenshot({path: process.env.PAMATCAD_SURFACE_SCREENSHOTS + "/" + name + ".png"});
  };
  try {
    await page.goto(url);
    await page.waitForFunction(() => document.getElementById("loading-screen").hidden);
    if (await page.locator("#output-dock").isHidden()) await page.locator("#toggle-output").click();
    const js = page.locator("#js");
    await js.fill(`
      const poles=Array.from({length:64},(_,i)=>[(Math.floor(i/8)-3.5)*5,(i%8-3.5)*5,0]);
      await core.surface.patch({sceneId:scene.id,net:{u:8,v:8,degreeU:3,degreeV:3,poles}});
      return "Grid ready";
    `);
    await js.press("Enter");
    await page.waitForFunction(() => document.querySelector("#console-output > :last-child")?.textContent === "Grid ready" &&
      !document.getElementById("js").disabled);
    await page.locator("#toggle-output").click();
    await page.locator("#workbench").click();
    await page.locator('#workbench-menu button[value="surface"]').click();
    await page.locator("#construction-tab").click();
    const eye = page.locator('.tree-visibility[aria-controls="object-list"]');
    if ((await eye.getAttribute("aria-pressed")) === "true") await eye.click();
    await page.locator("#bodies-tab").click();
    await page.locator("#surfaceEditControlPoints").click();
    const canvas = await page.locator("#model-canvas").boundingBox();
    await page.mouse.click(canvas.x + canvas.width / 2 + 20, canvas.y + canvas.height / 2);
    await poles.first().waitFor();
    assert.equal(await poles.count(), 64);
    assert.ok(await field("radius").isHidden() && await field("passes").isHidden());
    await field("group").selectOption("Box");
    const box = async (ids, key, cancel = false) => {
      await page.waitForFunction(() => !!document.querySelector(".surface-pole")?.style.left);
      const corners = await Promise.all(ids.map(i => poles.nth(i).boundingBox()));
      const x = corners.map(p => p.x + p.width / 2), y = corners.map(p => p.y + p.height / 2);
      if (key) await page.keyboard.down(key);
      await page.mouse.move(Math.min(...x) - 13, Math.min(...y) - 13);
      await page.mouse.down();
      await page.mouse.move(Math.max(...x) + 13, Math.max(...y) + 13, {steps: 4});
      await page.locator(".surface-selection-box").waitFor();
      if (cancel) await page.keyboard.press("Escape");
      await page.mouse.up();
      if (key) await page.keyboard.up(key);
    };
    await box([27, 28, 35, 36]);
    assert.equal(await selected.count(), 4);
    await box([0], "Shift");
    assert.equal(await selected.count(), 5);
    await box([0], "Alt");
    assert.equal(await selected.count(), 4);
    await box([0], undefined, true);
    assert.equal(await selected.count(), 4);
    await page.locator(".surface-pole-count button").click();
    assert.equal(await selected.count(), 0);
    await box([27, 28, 35, 36]);
    await page.mouse.move(350, 185);
    await page.locator('button[data-handle="surface-move-Z"]').waitFor();
    await capture("control-selection");
    await field("soft").check();
    await page.waitForFunction(() => document.querySelectorAll(".surface-influenced").length === 20);
    await field("movement").selectOption("Normal");
    const arrow = page.locator('button[data-handle="surface-move-N"]');
    await arrow.waitFor();
    const grip = await arrow.boundingBox();
    await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2);
    await page.mouse.down();
    await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2 - 60, {steps: 4});
    await preview();
    assert.ok(parseFloat(await field("normal").inputValue()) > 0);
    await page.keyboard.press("Escape");
    await page.mouse.up();
    await page.waitForFunction(() => document.querySelector("#apply").disabled &&
      parseFloat(document.querySelector("#surface-normal").value) === 0);
    await field("normal").fill("3 + 2");
    await preview();
    await field("smooth").check();
    await preview();
    await page.mouse.move(350, 185);
    await capture("control-points");
    await page.locator("#apply").click();
    const edit = page.getByRole("button", {name: /Surface Edit Control Points 1 timeline feature/});
    await edit.waitFor();
    await capture("control-applied");
    await edit.click({button: "right"});
    await page.getByRole("menuitem", {name: "Edit", exact: true}).click();
    await preview();
    assert.equal(await selected.count(), 4);
    assert.equal(await field("movement").inputValue(), "Normal");
    assert.ok(await field("soft").isChecked() && await field("smooth").isChecked());
    assert.equal(await field("normal").inputValue(), "5 mm");
    await field("strength").fill("50");
    await preview();
    await page.locator("#apply").click();
    await poles.first().waitFor({state: "detached"});
    assert.equal(await page.getByRole("button", {name: /Surface Edit Control Points .*timeline feature/}).count(), 1);
    assert.deepEqual(errors, []);
    console.log("Box selection, soft falloff, normal drag, Escape, smoothing and timeline editing passed");
  } catch (error) {
    await capture("control-error");
    console.error(errors, await field("error").textContent());
    throw error;
  } finally {
    await page.close();
  }
}

export async function testExtend(browser, url) {
  const page = await browser.newPage({viewport: {width: 1680, height: 980}});
  page.setDefaultTimeout(15000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const command = (name) => page.locator("#surface" + name);
  const preview = () => page.waitForFunction(() => !document.querySelector("#apply").disabled);
  const capture = async (name) => {
    if (process.env.PAMATCAD_SURFACE_SCREENSHOTS)
      await page.screenshot({path: process.env.PAMATCAD_SURFACE_SCREENSHOTS + "/" + name + ".png"});
  };
  try {
    await page.goto(url);
    await page.waitForFunction(() => document.getElementById("loading-screen").hidden);
    const consoleInput = page.locator("#js");
    if (await page.locator("#output-dock").isHidden()) await page.locator("#toggle-output").click();
    await consoleInput.fill(`
      const sceneId=scene.id, plane=scene.construction.builtin.planes.xy;
      const sketch=await scene.sketches.create(plane);
      const rect=await sketch.primitives.add("rectangle",{from:[-14,-9],to:[14,9]});
      await sketch.complete();
      const profile={curves:rect.curves.map(curve=>({type:"sketch",curve}))};
      await core.surface.extrude({sceneId,profile,distance:-12});
      await core.surface.patch({sceneId,net:{u:2,v:2,degreeU:1,degreeV:1,
        poles:[[-18,-12,9],[-18,12,9],[18,-12,17],[18,12,17]]}});
      return "Extend ready";
    `);
    await consoleInput.press("Enter");
    await page.waitForFunction(() => document.querySelector("#console-output > :last-child")?.textContent === "Extend ready" &&
      !document.getElementById("js").disabled);
    await page.locator("#toggle-output").click();
    await page.locator("#workbench").click();
    await page.locator('#workbench-menu button[value="surface"]').click();
    for (const id of ["sketches-tab", "construction-tab"]) {
      await page.locator("#"+id).click();
      const eye = page.locator('.tree-visibility[aria-controls="object-list"]');
      if ((await eye.getAttribute("aria-pressed")) === "true") await eye.click();
    }
    await page.locator("#bodies-tab").click();
    const row = name => page.locator("#browser-content").getByRole("button",{name,exact:true});
    await row("Hide Surface 2").click();
    await command("Extend").click();
    const box = await page.locator("#model-canvas").boundingBox();
    // Project two adjacent rim edges and the center of the tilted target.
    const pick = (x,y,z=0) => page.mouse.click(box.x+box.width/2+(x+y)*box.height/60/Math.SQRT2,
      box.y+box.height/2+(x-y-2*z)*box.height/60/Math.sqrt(6));
    const extent = command("-extent");
    const loop = command("-entire-loop");
    const handle = page.locator('[data-handle="surface-extend-distance"]');
    await pick(0,-9);
    await preview();
    await pick(14,0);
    await preview();
    assert.match(await page.locator("#pick-surface-edge").innerText(), /2 items selected/);
    await handle.waitFor();
    assert.equal(await handle.count(),1);
    await page.mouse.move(350,180);
    await capture("extend-chain");
    await loop.check();
    await preview();
    await page.mouse.move(350,180);
    assert.match(await page.locator("#selection-hint").innerText(), /Entire loop, 4 edges/);
    await capture("extend-loop");
    await row("Show Surface 2").click();
    await extent.selectOption("To Object");
    await handle.waitFor({state:"detached"});
    assert.ok(await command("-distance").isHidden());
    assert.ok(await page.locator("#apply").isDisabled());
    await page.locator("#construction-tab").click();
    await row("XZ plane").click();
    await page.locator("#surface-error").filter({hasText:/Extend edge/}).waitFor();
    assert.ok(await page.locator("#apply").isDisabled());
    await page.locator("#bodies-tab").click();
    await pick(0,0,13);
    await preview();
    assert.match(await page.locator("#pick-surface-extendTarget").innerText(), /Surface 2/);
    await page.mouse.move(350,180);
    await capture("extend-to-object");
    await page.locator("#apply").click();
    const feature = page.getByRole("button", {name:/Surface Extend 1 timeline feature/});
    await feature.waitFor();
    await page.mouse.move(350,180);
    await row("Hide Surface 2").click();
    await page.mouse.move(350,180);
    await capture("extend-applied");
    await row("Show Surface 2").click();
    await feature.click({button:"right"});
    await page.getByRole("menuitem", {name:"Edit",exact:true}).click();
    await preview();
    assert.ok(await loop.isChecked());
    assert.equal(await extent.inputValue(), "To Object");
    await command("-limitKind").selectOption("Body");
    assert.ok(await page.locator("#apply").isDisabled());
    await page.locator("#browser-content").getByRole("button",{name:"Surface 2",exact:true}).click();
    await preview();
    await extent.selectOption("Distance");
    await handle.waitFor();
    await page.locator("#cancel").click();
    await feature.waitFor();
    assert.deepEqual(errors, []);
    console.log("Extend chain, entire loop, face and body targets, edit and Cancel passed");
  } catch (error) {
    await capture("extend-error");
    console.error(errors, await page.locator("#status, #surface-error, #selection-hint").allTextContents());
    throw error;
  } finally {
    await page.close();
  }
}

export async function testPatchGaps(browser, url) {
  const page = await browser.newPage({viewport: {width: 1680, height: 980}});
  page.setDefaultTimeout(15000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const command = (name) => page.locator("#surface" + name);
  const preview = () => page.waitForFunction(() => !document.querySelector("#apply").disabled);
  const capture = async (name) => {
    if (process.env.PAMATCAD_SURFACE_SCREENSHOTS)
      await page.screenshot({path: process.env.PAMATCAD_SURFACE_SCREENSHOTS + "/" + name + ".png"});
  };
  try {
    await page.goto(url);
    await page.waitForFunction(() => document.getElementById("loading-screen").hidden);
    const consoleInput = page.locator("#js");
    if (await page.locator("#output-dock").isHidden()) await page.locator("#toggle-output").click();
    await consoleInput.fill(`
      const sceneId=scene.id, plane=scene.construction.builtin.planes.xy;
      for (const [section, ends] of [
        [[[-18,0],[0,8],[18,0]],[-17,-10]],
        [[[-10,0],[3,14],[16,0]],[10,17]],
      ]) {
        const poles=section.flatMap(([x,z])=>ends.map(y=>[x,y,z]));
        await core.surface.patch({sceneId,net:{u:3,v:2,degreeU:2,degreeV:1,poles}});
      }
      const sketch=await scene.sketches.create(plane);
      await sketch.primitives.add("line",{from:[-18,-10],to:[-10,10]});
      await sketch.primitives.add("line",{from:[18,-10],to:[16,10]});
      await sketch.complete();
      return "Patch ready";
    `);
    await consoleInput.press("Enter");
    await page.waitForFunction(() => document.querySelector("#console-output > :last-child")?.textContent === "Patch ready" &&
      !document.getElementById("js").disabled);
    await page.locator("#toggle-output").click();
    await page.locator("#workbench").click();
    await page.locator('#workbench-menu button[value="surface"]').click();
    await page.locator("#construction-tab").click();
    const eye = page.locator('.tree-visibility[aria-controls="object-list"]');
    if ((await eye.getAttribute("aria-pressed")) === "true") await eye.click();
    await page.locator("#bodies-tab").click();
    await command("Patch").click();
    const box = await page.locator("#model-canvas").boundingBox();
    // Project the midpoints of the facing spline edges and the two straight closing curves.
    const pick = (x,y,z=0) => page.mouse.click(box.x+box.width/2+(x+y)*box.height/60/Math.SQRT2,
      box.y+box.height/2+(x-y-2*z)*box.height/60/Math.sqrt(6));
    const issues = page.locator(".patch-issues button");
    const apply = page.locator("#apply");
    await pick(0,-10,4);
    await pick(3,10,7);
    await issues.nth(1).waitFor();
    assert.ok(await apply.isDisabled());
    await page.mouse.move(350,180);
    assert.deepEqual((await issues.locator("strong").allTextContents()).sort(), ["20.0998 mm", "21.5407 mm"]);
    assert.equal(await page.locator(".patch-end").count(), 4);
    await capture("patch-gaps");
    await issues.first().click();
    await page.mouse.move(350,180);
    assert.equal(await page.locator(".patch-focused").count(),2);
    assert.equal(await page.locator(".patch-curve").count(),2);
    await capture("patch-focus");
    await pick(-14,0);
    await page.waitForFunction(() => document.querySelectorAll(".patch-distance").length === 1);
    await page.mouse.move(350,180);
    assert.ok(await apply.isDisabled());
    assert.equal(await issues.locator("strong").innerText(), "20.0998 mm");
    assert.equal(await page.locator(".patch-mismatch").count(), 2);
    assert.equal(await issues.locator("span").innerText(), "Rows 1, 2");
    await capture("patch-remaining");
    await pick(17,0);
    await preview();
    assert.equal(await issues.count(),0);
    assert.equal(await page.locator(".patch-overlay").count(),0);
    await page.mouse.move(350,180);
    await capture("patch-preview");
    await apply.click();
    await page.locator("#browser-content").getByRole("button", {name:"Surface 3", exact:true}).waitFor();
    await page.mouse.move(350,180);
    await capture("patch-applied");
    await page.locator(".timeline-feature").last().click({button: "right"});
    await page.getByRole("menuitem", {name: "Edit", exact: true}).click();
    await preview();
    await pick(0,-10,4);
    await issues.first().waitFor();
    assert.ok(await apply.isDisabled());
    await page.locator("#cancel").click();
    await page.locator(".patch-overlay").waitFor({state:"detached"});
    await page.locator("#browser-content").getByRole("button", {name:"Surface 3", exact:true}).waitFor();
    assert.deepEqual(errors, []);
    console.log("Patch boundary gaps, edge focus, preview and Apply passed");
  } catch (error) {
    console.error(errors, await page.locator("#console-output, #status, #surface-error").allTextContents());
    throw error;
  } finally {
    await page.close();
  }
}

export async function testTrim(browser, url) {
  const page = await browser.newPage({viewport: {width: 1680, height: 980}});
  page.setDefaultTimeout(15000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const command = (name) => page.locator("#surface" + name);
  const preview = () => page.waitForFunction(() => !document.querySelector("#apply").disabled);
  const capture = async (name) => {
    if (process.env.PAMATCAD_SURFACE_SCREENSHOTS)
      await page.screenshot({path: process.env.PAMATCAD_SURFACE_SCREENSHOTS + "/" + name + ".png"});
  };
  try {
    await page.goto(url);
    await page.waitForFunction(() => document.getElementById("loading-screen").hidden);
    const consoleInput = page.locator("#js");
    if (await page.locator("#output-dock").isHidden()) await page.locator("#toggle-output").click();
    await consoleInput.fill(`
      const sceneId=scene.id, plane=scene.construction.builtin.planes.xy;
      const sketch=await scene.sketches.create(plane);
      const rect=await sketch.primitives.add("rectangle",{from:[-10,-10],to:[10,10]});
      await sketch.complete();
      await core.surface.patch({sceneId,boundary:{curves:rect.curves.map(curve=>({type:"sketch",curve}))}});
      for(const [from,to] of [[[-14,0],[14,0]],[[0,-14],[0,14]]]) {
        const s=await scene.sketches.create(plane);
        await s.primitives.add("line",{from,to});
        await s.complete();
      }
      return "Trim ready";
    `);
    await consoleInput.press("Enter");
    await page.waitForFunction(() => document.querySelector("#console-output > :last-child")?.textContent === "Trim ready" &&
      !document.getElementById("js").disabled);
    await page.locator("#toggle-output").click();
    await page.locator("#workbench").click();
    await page.locator('#workbench-menu button[value="surface"]').click();
    const row = name => page.locator("#browser-content").getByRole("button", {name, exact:true});
    const result = command("-result");
    const regions = page.locator("#pick-trim-regions");
    const picking = () => page.waitForFunction(() => document.getElementById("pick-trim-regions")?.getAttribute("aria-pressed") === "true");
    const count = n => page.waitForFunction(n => document.querySelector("#pick-trim-regions .extrude-pick-label")?.textContent === n+" selected", n);
    await command("Trim").click();
    await page.locator("#bodies-tab").click();
    await row("Surface 1").click();
    await page.locator("#sketches-tab").click();
    await row("Sketch 2").click();
    await picking();
    assert.equal(await result.inputValue(), "Remove selected");
    assert.ok(await page.locator("#apply").isDisabled());
    await page.getByRole("button", {name: "Add sketch", exact:true}).click();
    await row("Sketch 3").click();
    await picking();
    const bounds = await page.locator("#model-canvas").boundingBox();
    // The projected square is centered at the origin. Pick opposite quadrants.
    const x = bounds.x + bounds.width/2, y = bounds.y + bounds.height/2;
    await page.mouse.click(x-70,y);
    await count(1);
    await preview();
    await page.mouse.click(x-70,y);
    assert.ok(await page.locator("#apply").isDisabled());
    await page.mouse.click(x+70,y);
    await count(1);
    await preview();
    await page.mouse.click(x-70,y);
    await count(2);
    await preview();
    await result.selectOption("Keep selected");
    await preview();
    await capture("trim-selected");
    await page.locator("#apply").click();
    await result.waitFor({state:"hidden"});
    await page.locator("#bodies-tab").click();
    await row("Surface 2").waitFor();
    await page.locator(".timeline-feature").last().click({button:"right"});
    await page.getByRole("menuitem", {name:"Edit",exact:true}).click();
    await count(2);
    await preview();
    assert.equal(await result.inputValue(),"Keep selected");
    await result.selectOption("Keep both sides");
    await preview();
    assert.ok(await regions.isHidden());
    await page.locator("#apply").click();
    await result.waitFor({state:"hidden"});
    await row("Surface 4").waitFor();
    await page.locator(".timeline-feature").last().click({button:"right"});
    await page.getByRole("menuitem",{name:"Edit",exact:true}).click();
    await result.waitFor();
    await preview();
    await page.getByRole("button",{name:"Remove cutter"}).last().click();
    await preview();
    await page.locator("#cancel").click();
    await row("Surface 4").waitFor();
    console.log("Trim region toggles, multiple cutters, edit, both sides and cancel passed");
    assert.deepEqual(errors, []);

  } catch (error) {
    await capture("trim-error");
    console.error(errors, await page.locator("#status, #surface-error, #extrude-error").allTextContents());
    throw error;
  } finally {
    await page.close();
  }
}

export async function testSurface(browser, url) {
  const page = await browser.newPage({viewport: {width: 1680, height: 980}});
  page.setDefaultTimeout(15000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const command = (name) => page.locator("#surface" + name);
  const preview = () => page.waitForFunction(() => !document.querySelector("#apply").disabled);
  const capture = async (name) => {
    if (process.env.PAMATCAD_SURFACE_SCREENSHOTS)
      await page.screenshot({path: process.env.PAMATCAD_SURFACE_SCREENSHOTS + "/" + name + ".png"});
  };
  try {
    await page.goto(url);
    await page.addScriptTag({path: "tests/editor/rectangle.js"});
    await page.waitForFunction(() => document.getElementById("loading-screen").hidden);
    await page.locator("#workbench").click();
    await page.locator('#workbench-menu button[value="surface"]').click();
    assert.deepEqual(
      await page.locator("#surface-ribbon .tools button").evaluateAll((items) => items.map((b) => b.dataset.tooltip)),
      [
        "Create Sketch",
        "Patch",
        "Extrude",
        "Sweep",
        "Revolve",
        "Loft",
        "Trim",
        "Stitch",
        "Unstitch",
        "Move Faces",
        "Delete Faces",
        "Reverse Normals",
        "Extend",
        "Cut Surface by Plane",
        "Edit Control Points",
      ]
    );
    assert.ok(await page.locator("#construction-ribbon").isVisible());
    await command("-sketch").click();
    await page.evaluate(() => chooseSketchPlane());
    await page.locator("#cancel").click();
    await page.waitForFunction(() => document.querySelector("#workbench").value === "surface");
    await command("Patch").hover();
    await page.locator("#ui-tooltip img").first().waitFor();
    await capture("ribbon");
    await command("Patch").click();
    await command("-mode").selectOption("Grid");
    await preview();
    await capture("patch");
    await page.locator("#apply").click();
    await page.getByRole("button", {name: /Surface Patch 1 timeline feature/}).waitFor();
    await page.getByRole("tab", {name: "Bodies", exact: true}).click();
    const sheet = page.locator("#browser-content").getByRole("button", {name: "Surface 1", exact: true});
    await sheet.waitFor();
    await command("ReverseNormals").click();
    await sheet.click();
    await preview();
    assert.equal(await page.locator(".surface-normal").count(), 1);
    await page.locator("#cancel").click();
    await sheet.waitFor();
    await command("EditControlPoints").click();
    const bounds = await page.locator("#model-canvas").boundingBox();
    await page.mouse.click(bounds.x + bounds.width / 2 + 25, bounds.y + bounds.height / 2);
    const points = page.locator(".surface-pole");
    await points.first().waitFor({timeout: 3000});
    assert.equal(await points.count(), 16);
    await command("-refine").selectOption("Insert V");
    await preview();
    assert.equal(await points.count(), 20);
    await points.nth(14).click();
    await command("-x").fill("1");
    await preview();
    assert.match(await page.locator("#selection-hint").textContent(), /stays flat/);
    await command("-z").fill("3");
    await preview();
    assert.equal(await points.nth(14).getAttribute("aria-pressed"), "true");
    assert.doesNotMatch(await page.locator("#selection-hint").textContent(), /stays flat/);
    await page.locator("#cancel").click();
    await command("EditControlPoints").click();
    await page.mouse.click(bounds.x + bounds.width / 2 + 25, bounds.y + bounds.height / 2);
    await points.first().waitFor();
    assert.equal(await points.count(), 16);
    // The projected control points locate a free edge without assuming the camera zoom.
    await page.waitForFunction(() => {
      const points = document.querySelectorAll(".surface-pole");
      return points[0]?.style.left && points[3]?.style.left && points[0].style.left !== points[3].style.left;
    });
    const corners = await points.evaluateAll((items) =>
      [items[0], items[3]].map((item) => {
        const r = item.getBoundingClientRect();
        return [r.x + r.width / 2, r.y + r.height / 2];
      })
    );
    await page.locator("#cancel").click();
    await command("Extend").click();
    const mode = command("-extension");
    await page.waitForFunction(
      () => document.getElementById("progress").hidden && !document.getElementById("cancel").disabled
    );
    assert.equal(await mode.inputValue(), "Natural");
    await page.mouse.click(...corners[0].map((x, i) => (x + corners[1][i]) / 2));
    await preview();
    const extendArrow = page.locator('[data-handle="surface-extend-distance"]');
    await extendArrow.waitFor();
    await mode.selectOption("Tangent");
    await preview();
    const arrow = await extendArrow.boundingBox();
    const start = [arrow.x + arrow.width / 2, arrow.y + arrow.height / 2];
    const angle = await extendArrow.locator("svg").evaluate((svg) => {
      const {c, d} = new DOMMatrix(getComputedStyle(svg).transform);
      return {c, d};
    });
    await page.mouse.move(...start);
    await page.mouse.down();
    await page.mouse.move(start[0] - 60 * angle.c, start[1] - 60 * angle.d, {steps: 6});
    await page.mouse.up();
    await preview();
    assert.ok(parseFloat(await command("-distance").inputValue()) > 10);
    await mode.selectOption("Straight");
    await preview();
    const override = page.locator("#pick-surface-direction");
    assert.match(await override.textContent(), /Automatic/);
    await override.click();
    await page.locator("#construction-tab").click();
    await page.locator("#object-list").getByRole("button", {name: "Z axis", exact: true}).click();
    await preview();
    assert.match(await override.textContent(), /Z axis/);
    await command("-canvas-distance").fill("3 + 4");
    await preview();
    await mode.focus();
    await page.waitForFunction(() => document.querySelector("#surface-distance").value === "7 mm");
    await capture("extend");
    await page.locator("#apply").click();
    const extension = page.getByRole("button", {name: /Surface Extend 1 timeline feature/});
    await extension.click({button: "right"});
    await page.getByRole("menuitem", {name: "Edit", exact: true}).click();
    await preview();
    assert.equal(await mode.inputValue(), "Straight");
    assert.match(await override.textContent(), /Z axis/);
    await command("-distance").focus();
    assert.match(await command("-distance").inputValue(), /3\s*\+\s*4/);
    await page.locator("#clear-surface-direction").click();
    await preview();
    assert.match(await override.textContent(), /Automatic/);
    await mode.selectOption("Natural");
    await preview();
    await override.waitFor({state: "hidden"});
    await page.keyboard.press("Escape");
    await extendArrow.waitFor({state: "detached"});
    await page.locator(".timeline-toolbar").getByRole("button", {name: "Undo", exact: true}).click();
    await extension.waitFor({state: "detached"});
    await page.locator("#bodies-tab").click();
    await sheet.waitFor();
    await command("EditControlPoints").click();
    await page.mouse.click(bounds.x + bounds.width / 2 + 25, bounds.y + bounds.height / 2);
    await points.first().waitFor();
    console.log("Surface Extend distance drag, inline formula, direction, mode changes, timeline edit and Escape passed");
    await command("-group").selectOption("U row");
    await points.nth(5).click();
    assert.equal(await page.locator('.surface-pole[aria-pressed="true"]').count(), 4);
    await command("-group").selectOption("Point");
    await points.nth(9).click();
    await page.waitForFunction(() => {
      const point = document.querySelector('.surface-pole[aria-pressed="true"]')?.getBoundingClientRect();
      const grip = document.querySelector('[data-handle="surface-move-Z"]')?.getBoundingClientRect();
      return point && grip && Math.abs(point.x + point.width / 2 - grip.x - grip.width / 2) < 2;
    });
    const grip = await page.locator('button[data-handle="surface-move-Z"]').boundingBox();
    assert.ok(grip, "The Z control-point handle is available");
    await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2);
    await page.mouse.down();
    await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2 - 75, {steps: 5});
    await page.mouse.up();
    await preview();
    assert.ok(parseFloat(await command("-z").inputValue()) > 0);
    await command("-z").fill("3 + 5");
    await preview();
    await capture("points");
    await page.locator("#apply").click();
    const edit = page.getByRole("button", {name: /Surface Edit Control Points 1 timeline feature/});
    await edit.click({button: "right"});
    await page.getByRole("menuitem", {name: "Edit", exact: true}).click();
    await points.first().waitFor();
    await preview();
    assert.equal(await command("-z").inputValue(), "8 mm");
    await command("-z").focus();
    assert.match(await command("-z").inputValue(), /3\s*\+\s*5/);
    await page.locator("#cancel").click();
    await sheet.waitFor();
    await page.setViewportSize({width: 590, height: 730});
    await command("EditControlPoints").waitFor({state: "hidden"});
    const group = page.locator("#surfaceEditControlPoints").locator("xpath=ancestor::div[contains(@class,'tool-group')][1]");
    const caption = group.locator(".section-caption");
    await ((await caption.isVisible()) ? caption : page.locator("#ribbon-more")).click();
    await page.locator('#ribbon-overflow-menu [data-tooltip="Edit Control Points"]').click();
    await command("-group").waitFor();
    await page.locator("#cancel").click();
    await page.setViewportSize({width: 1680, height: 980});

    // Use this same sculpted lid to close a box and then reopen its top in the viewport.
    if (await page.locator("#output-dock").isHidden()) await page.locator("#toggle-output").click();
    const consoleInput = page.locator("#js");
    await consoleInput.fill(`
      const sceneId=scene.id, plane=scene.construction.builtin.planes.xy;
      const lid=(await scene.bodies.all())[0];
      const proxy=await scene.getProxyFor(lid);
      const rise=Math.max(...proxy.positions.filter((_,i)=>i%3===2));
      if(Math.abs(rise-8*(4/9)**2)>0.02) throw Error("Unexpected lid height "+rise);
      const sketch=await scene.sketches.create(plane);
      const rect=await sketch.primitives.add("rectangle",{from:[0,0],to:[40,20]});
      await sketch.complete();
      const profile={curves:rect.curves.map(curve=>({type:"sketch",curve}))};
      await core.surface.extrude({sceneId,profile,distance:-10});
      await core.surface.patch({sceneId,grid:{plane,width:40,height:20,offset:-10}});
      return "Surface enclosure ready";
    `);
    await consoleInput.press("Enter");
    await page.waitForFunction(
      () =>
        document.querySelector("#console-output > :last-child")?.textContent === "Surface enclosure ready" &&
        !document.getElementById("js").disabled
    );
    await page.locator("#toggle-output").click();
    const bodyRow = (name) => page.locator("#browser-content").getByRole("button", {name, exact: true});
    await command("Stitch").click();
    for (const n of [1, 2, 3]) await bodyRow("Surface " + n).click();
    await page.waitForFunction(() => document.querySelector("#selection-hint")?.textContent === "1 solid");
    await page.locator("#apply").click();
    await bodyRow("Body 1").waitFor();
    assert.equal(await sheet.count(), 0);
    const pickLid = () => page.mouse.click(bounds.x + bounds.width / 2 + 85, bounds.y + bounds.height / 2);
    await command("EditControlPoints").click();
    await pickLid();
    await points.first().waitFor();
    assert.equal(await page.locator(".surface-pole:disabled").count(), 12);
    await page.emulateMedia({colorScheme: "dark"});
    await capture("locked");
    await page.emulateMedia({colorScheme: "light"});
    await page.locator("#cancel").click();
    // Cancel preserves the face selection, which seeds Unstitch.
    await command("Unstitch").click();
    await preview();
    await page.locator("#apply").click();
    // The three sheets used by Stitch keep their original numbers in history.
    await bodyRow("Surface 5").waitFor();
    assert.equal(await bodyRow("Body 1").count(), 0);
    assert.equal(await sheet.count(), 0);
    await command("Stitch").click();
    await bodyRow("Surface 4").click();
    await bodyRow("Surface 5").click();
    await page.waitForFunction(() => document.querySelector("#selection-hint")?.textContent === "1 solid");
    await page.locator("#apply").click();
    await bodyRow("Body 1").waitFor();

    await command("MoveFaces").hover();
    await page.waitForFunction(() => {
      const image = document.querySelector("#ui-tooltip .ui-tooltip-illustration");
      return image?.complete && image.naturalWidth === 512 && document.querySelector("#ui-tooltip.ui-tooltip-expanded")?.textContent.includes("detaches");
    });
    await capture("move-faces-help");
    await command("MoveFaces").click();
    await page.locator("#pick-source").waitFor();
    await pickLid();
    await preview();
    assert.ok(await page.locator("#pattern-copy").isHidden());
    assert.equal(await page.locator(".tool-move-access").count(), 7);
    await page.locator(".sketch-move-pivot").click();
    assert.equal(await page.locator("#pick-pivot").getAttribute("aria-pressed"), "true");
    await page.locator("#pick-source").click();
    const arrowZ = await page.locator('.tool-move-access[data-handle="translateZ"]').boundingBox();
    await page.mouse.move(arrowZ.x + arrowZ.width / 2, arrowZ.y + arrowZ.height / 2);
    await page.mouse.down();
    await page.mouse.move(arrowZ.x + arrowZ.width / 2, arrowZ.y + arrowZ.height / 2 - 50, {steps: 6});
    await page.mouse.up();
    await preview();
    assert.ok(parseFloat(await page.locator("#pattern-translateZ").inputValue()) > 0);
    await page.locator("#pattern-translateZ").fill("3 + 5");
    await preview();
    await page.locator("#pattern-rotateZ").fill("10 deg");
    await preview();
    await page.locator("#pattern-duplicate").check();
    await preview();
    await page.locator("#pattern-duplicate").uncheck();
    await preview();
    await page.mouse.move(20, 20);
    await capture("move-faces");
    await page.locator("#apply").click();
    const moved = page.getByRole("button", {name: /Surface Move Faces 1 timeline feature/});
    await moved.waitFor();
    assert.equal(await bodyRow("Body 1").count(), 0);
    await moved.click({button: "right"});
    await page.getByRole("menuitem", {name: "Edit", exact: true}).click();
    await preview();
    assert.match(await page.locator("#pattern-rotateZ").inputValue(), /10/);
    await page.locator("#pattern-translateZ").focus();
    assert.match(await page.locator("#pattern-translateZ").inputValue(), /3\s*\+\s*5/);
    await page.locator("#cancel").click();
    await page.locator("#tool-panel").waitFor({state: "hidden"});
    console.log("Move Faces illustration, pivot, drag, formulas, copy, detached lid and timeline edit passed");

    // Multiple non-touching profiles use one shared set of Extrude controls.
    await page.getByText("File", {exact: true}).click();
    await page.locator("#menu-new").click();
    await page.waitForFunction(
      () => !document.querySelector("#features").children.length && document.getElementById("progress").hidden
    );
    if (await page.locator("#output-dock").isHidden()) await page.locator("#toggle-output").click();
    await consoleInput.fill(`
      const plane=scene.construction.builtin.planes.xy;
      for(const y of [0,18]){
        const s=await scene.sketches.create(plane);
        await s.primitives.add("line",{from:[-20,y],to:[20,y]});
        await s.complete();
      }
      await scene.parameters.add({name:"rise",formula:"10",unit:"mm"});
      await core.surface.patch({sceneId:scene.id,grid:{plane,width:40,height:30,offset:24}});
      return "Surface extrusion ready";
    `);
    await consoleInput.press("Enter");
    await page.waitForFunction(
      () =>
        document.querySelector("#console-output > :last-child")?.textContent === "Surface extrusion ready" &&
        !document.getElementById("js").disabled
    );
    await page.locator("#toggle-output").click();
    await page.locator("#workbench").click();
    await page.locator('#workbench-menu button[value="surface"]').click();
    await page.locator("#bodies-tab").click();
    await bodyRow("Hide Surface 1").click();
    await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
    await page.mouse.wheel(0, 900);
    await command("Extrude").click();
    const choice = (value) => page.locator('[data-extrude-type="' + value + '"]').click();
    assert.ok(await page.locator("#extrude-mode").isHidden());
    await page.locator("#sketches-tab").click();
    await bodyRow("Sketch 1").click();
    await preview();
    const atOrigin = async (previous) => {
      // Preview completion can precede projection of the reused handle by one frame.
      await page.waitForFunction((previous) => {
        const marker = document.querySelector(".extrude-origin");
        const box = marker?.getBoundingClientRect();
        return marker?.style.left && (!previous || Math.abs(box.x + box.width / 2 - previous[0]) > 5);
      }, previous);
      const box = await page.locator(".extrude-origin").boundingBox();
      return [box.x + box.width / 2, box.y + box.height / 2];
    };
    const firstLine = await atOrigin();
    await page.locator("#clear-profiles").click();
    await bodyRow("Sketch 2").click();
    await preview();
    const secondLine = await atOrigin(firstLine);
    await page.locator("#clear-profiles").click();
    await page.mouse.click(...firstLine);
    await preview();
    await page.mouse.click(...secondLine);
    await preview();
    assert.match(await page.locator("#pick-profiles").textContent(), /2 items/);
    const handle = page.locator('[data-handle="length"]');
    await handle.waitFor();
    const depth = await handle.boundingBox();
    const initialDepth = parseFloat(await page.locator("#length").inputValue());
    await page.mouse.move(depth.x + depth.width / 2, depth.y + depth.height / 2);
    await page.mouse.down();
    await page.mouse.move(depth.x + depth.width / 2, depth.y - 60, {steps: 8});
    await page.mouse.up();
    await preview();
    assert.notEqual(parseFloat(await page.locator("#length").inputValue()), initialDepth);
    await page.locator("#extrude-start").selectOption("offset");
    await page.locator("#offset").fill("5");
    await page.locator("#length").fill("rise * 2");
    await choice("twoSides");
    await page.locator("#length2").fill("12");
    await page.locator("#taper1").fill("5 deg");
    await page.locator("#taper2").fill("10 deg");
    await preview();
    for (const id of ["length", "length2", "taper1", "taper2", "offset"])
      await page.locator('[data-handle="' + id + '"]').waitFor();
    await page.locator("#extrude-profiles-heading").scrollIntoViewIfNeeded();
    await capture("extrude");
    await choice("symmetric");
    await preview();
    await page.locator("#symmetric-length").selectOption("half");
    await preview();
    assert.match(await page.locator("#extrude-canvas-length-side2").getAttribute("aria-label"), /half-length/);
    await choice("twoSides");
    await preview();
    await page.locator("#apply").click();
    await page.locator("#bodies-tab").click();
    await bodyRow("Surface 3").waitFor();
    assert.equal(await page.locator(".extrude-grip").count(), 0);
    const editExtrude = async () => {
      await page.locator(".timeline-feature").last().click({button: "right"});
      await page.getByRole("menuitem", {name: "Edit", exact: true}).click();
      await preview();
    };
    await editExtrude();
    assert.equal(await page.locator("#extrude-type").inputValue(), "twoSides");
    assert.equal(await page.locator("#length2").inputValue(), "12 mm");
    await page.locator("#length").focus();
    assert.match(await page.locator("#length").inputValue(), /rise\s*\*\s*2/);
    await page.locator("#extent1").selectOption("throughAll");
    await preview();
    await page.locator("#extent1").selectOption("toObject");
    await page.locator("#limit-kind1").selectOption("body");
    await page.locator("#pick-limit1").click();
    await page.locator("#bodies-tab").click();
    await bodyRow("Surface 1").click();
    await preview();
    assert.match(await page.locator("#pick-limit1").textContent(), /Surface 1/);
    await page.locator("#apply").click();
    await bodyRow("Surface 3").waitFor();
    await editExtrude();
    assert.equal(await page.locator("#extent1").inputValue(), "toObject");
    assert.match(await page.locator("#pick-limit1").textContent(), /Surface 1/);
    await page.locator("#clear-profiles").click();
    assert.equal(await page.locator(".extrude-grip").count(), 0);
    await page.locator("#cancel").click();
    await bodyRow("Surface 3").waitFor();
    console.log(
      "Surface Extrude multi-selection, depth drag, tapers, offset, symmetry, through all, object limits and timeline edit passed"
    );

    await page.getByText("File", {exact: true}).click();
    await page.locator("#menu-new").click();
    await page.waitForFunction(() => !document.querySelector("#features").children.length && document.getElementById("progress").hidden);
    if (await page.locator("#output-dock").isHidden()) await page.locator("#toggle-output").click();
    await consoleInput.fill(`
      const sceneId=scene.id, plane=scene.construction.builtin.planes.xy;
      const sketch=await scene.sketches.create(plane);
      const rect=await sketch.primitives.add("rectangle",{from:[-10,-10],to:[10,10]});
      await sketch.complete();
      const sketch2=await scene.sketches.create(plane);
      const line=await sketch2.primitives.add("line",{from:[-6,1],to:[6,1]});
      const point=(await sketch2.primitives.add("point",{position:[0,0]})).points[0];
      await sketch2.complete();
      const path=({curves})=>({curves:curves.map(curve=>({type:"sketch",curve}))});
      const base=await core.surface.patch({sceneId,boundary:path(rect)});
      const mesh=await scene.getProxyFor(base.newSurfaces[0]);
      const curves=mesh.edges.map(({edge})=>({type:"edge",edge}));
      const conditions=["g0","g1","g2","g0"].map(continuity=>({continuity}));
      await core.surface.patch({sceneId,boundary:{curves},conditions,interiorPoints:[{type:"sketch",point}],guides:[path(line)]});
      return "Mixed Patch ready";
    `);
    await consoleInput.press("Enter");
    await page.waitForFunction(() => document.querySelector("#console-output > :last-child")?.textContent === "Mixed Patch ready" &&
      !document.getElementById("js").disabled);
    await page.locator("#toggle-output").click();
    await page.locator("#workbench").click();
    await page.locator('#workbench-menu button[value="surface"]').click();
    const patch = page.locator(".timeline-feature").last();
    await patch.click({button: "right"});
    await page.getByRole("menuitem", {name: "Edit", exact: true}).click();
    const bulk = command("-continuity");
    await bulk.waitFor();
    await preview();
    const rows = page.locator("#surface-selections .loft-profile-row select");
    assert.equal(await bulk.inputValue(), "Mixed");
    assert.deepEqual(await rows.evaluateAll(items => items.map(el => el.value)), ["g0", "g1", "g2", "g0"]);
    assert.match(await page.locator("#pick-surface-interiorPoints").innerText(), /Point/);
    assert.match(await page.locator("#pick-surface-guide1").innerText(), /Line/);
    await bulk.selectOption("G1");
    await preview();
    assert.deepEqual(await rows.evaluateAll(items => items.map(el => el.value)), ["g1", "g1", "g1", "g1"]);
    await rows.first().selectOption("g2");
    await preview();
    assert.equal(await bulk.inputValue(), "Mixed");
    await page.locator("#patch-add-guide").click();
    await page.waitForFunction(() => document.querySelector("#selection-hint").textContent.includes("guide 2"));
    assert.ok(await page.locator("#apply").isDisabled());
    await page.getByRole("button", {name: "Remove guide"}).last().click();
    await preview();
    await page.locator("#apply").click();
    await bulk.waitFor({state: "hidden"});
    await patch.click({button: "right"});
    await page.getByRole("menuitem", {name: "Edit", exact: true}).click();
    await bulk.waitFor();
    await preview();
    assert.deepEqual(await rows.evaluateAll(items => items.map(el => el.value)), ["g2", "g1", "g1", "g1"]);
    await page.locator("#clear-surface-interiorPoints").click();
    await page.getByRole("button", {name: "Remove guide"}).click();
    await preview();
    await page.locator("#cancel").click();
    console.log("Patch edge conditions, points, guides, preview validation and timeline editing passed");

    const dir = process.env.PAMATCAD_SURFACE_EXAMPLES;
    if (dir) {
      const {readdir} = await import("node:fs/promises");
      const files = (await readdir(dir)).filter((f) => f.endsWith(".pamatcad")).sort();
      assert.equal(files.length, 7);
      for (const file of files) {
        const tabs = await page.locator('#document-tabs [role="tab"]').count();
        const chooser = page.waitForEvent("filechooser");
        await page.evaluate(() => document.getElementById("menu-upload").click());
        await (await chooser).setFiles(dir + "/" + file);
        await page.waitForFunction(
          (n) =>
            document.querySelectorAll('#document-tabs [role="tab"]').length > n && document.querySelector("#progress").hidden,
          tabs,
          {timeout: 30000}
        );
        await page.locator("#workbench").click();
        await page.locator('#workbench-menu button[value="surface"]').click();
        if (process.env.PAMATCAD_SURFACE_SCREENSHOTS) {
          for (const id of ["sketches-tab", "construction-tab"]) {
            await page.locator("#" + id).click();
            const eye = page.locator('.tree-visibility[aria-controls="object-list"]');
            if ((await eye.getAttribute("aria-pressed")) === "true") await eye.click();
          }
        }
        await page.getByRole("tab", {name: "Bodies", exact: true}).click();
        await page.locator("#home").click();
        const count = file.startsWith("05") || file.startsWith("06") || file.startsWith("07") ? 2 : 1;
        await page.waitForFunction((count) => document.querySelectorAll("#object-list .object-row").length === count, count);
        await page.waitForFunction(() => document.getElementById("progress").hidden);
        await page.evaluate(async () => {
          for (let i = 0; i < 20; i++) await new Promise(requestAnimationFrame);
        });
        await capture(file.slice(0, 2));
        if (file.startsWith("01") && process.env.PAMATCAD_SURFACE_SCREENSHOTS) {
          const view = await page.locator("#model-canvas").boundingBox();
          const x = view.x + view.width * 0.72;
          await page.mouse.move(x, view.y + view.height * 0.65);
          await page.keyboard.down("Shift");
          await page.mouse.down({button: "middle"});
          await page.mouse.move(x, view.y + view.height * 0.365, {steps: 12});
          await page.mouse.up({button: "middle"});
          await page.keyboard.up("Shift");
          await page.mouse.wheel(0, -1350);
          await page.mouse.move(10, 10);
          await page.evaluate(async () => {
            for (let i = 0; i < 10; i++) await new Promise(requestAnimationFrame);
          });
          await capture("hole");
        }
      }
    }
    assert.deepEqual(errors, []);
    console.log("Surface ribbon, sketch return, control grid, formula editing, Stitch, Unstitch and boundary locks passed");
  } catch (error) {
    await capture("error");
    console.error(errors, await page.locator("#status, #surface-error, #extrude-error").allTextContents());
    throw error;
  } finally {
    await page.close();
  }
}
