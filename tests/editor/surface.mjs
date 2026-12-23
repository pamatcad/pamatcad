import assert from "node:assert/strict";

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
