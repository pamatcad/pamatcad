import assert from "node:assert/strict";

export async function testSceneBrowser(browser, url) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 840 } });
  try {
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto(url);
    await page.addScriptTag({ path: "tests/editor/rectangle.js" });
    await page.evaluate(() => testRectangleEditor());
    await page.locator("#toggle-output").click();
    await page.locator("#home").click();

    const canvas = page.locator("#model-canvas");
    const tree = page.locator("#object-list");
    const row = (name) => tree.getByRole("button", { name, exact: true });
    const caption = page.locator("#browser-caption");
    const roots = tree.locator(":scope > li[role=treeitem]");
    const clickCenter = async () => {
      const bounds = await canvas.boundingBox();
      await page.mouse.click(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
    };
    const tab = async (name) => page.locator("#browser-tabs").getByRole("tab", { name, exact: true }).click();

    // Context actions reveal geometry and identify its producing feature.
    assert.equal(await caption.locator("h3").textContent(), "Bodies");
    assert.equal(await caption.locator("[aria-expanded]").count(), 0);
    assert.equal(await roots.getAttribute("aria-label"), "Body 1");
    assert.equal(await roots.getAttribute("aria-expanded"), null);
    await tab("Parts");
    assert.equal(await roots.count(), 0);
    assert.equal(await caption.locator(".browser-count").textContent(), "0");
    assert.ok(await caption.getByRole("button").isDisabled());
    await tab("Bodies");
    await row("Hide Body 1").click();
    await row("Body 1").click({ button: "right" });
    await page.getByRole("menuitem", { name: "Find in viewport" }).click();
    assert.equal(await row("Hide Body 1").getAttribute("aria-pressed"), "true");
    await row("Body 1").click({ button: "right" });
    await page.getByRole("menuitem", { name: "Highlight in timeline" }).click();
    await page.waitForFunction(() => /timeline feature.*highlighted/.test(document.querySelector("#status")?.textContent ?? ""));
    assert.ok(await page.locator(".timeline-related").count() > 0);
    await tab("Construction");
    await row("XY plane").click({ button: "right" });
    assert.equal(await page.getByRole("menuitem", { name: "Highlight in timeline" }).isDisabled(), true);
    assert.equal(await page.getByRole("menuitem", { name: "Rename", exact: true }).count(), 0);
    await page.keyboard.press("Escape");
    await tab("Bodies");
    await page.locator("#home").click();

    // Applying Extrude already hides its source sketch and clears the selection.
    assert.equal(await row("Body 1").getAttribute("aria-pressed"), "false");
    await tab("Sketches");
    assert.equal(await row("Show Sketch 1").getAttribute("aria-pressed"), "false");
    await tab("Bodies");
    await clickCenter();
    assert.match(await page.locator("#status").textContent(), /^(Face|Edge) selected$/);
    assert.equal(await row("Body 1").getAttribute("aria-pressed"), "true");
    const solid = await canvas.screenshot();
    await row("Hide Body 1").click();
    const hidden = await canvas.screenshot();
    assert.ok(!solid.equals(hidden), "Hiding a body must change the rendered model");
    await clickCenter();
    assert.equal(await page.locator("#status").textContent(), "Ready", "Hidden bodies must not be pickable");
    assert.equal(await row("Body 1").getAttribute("aria-pressed"), "false");
    await row("Show Body 1").click();
    await clickCenter();
    assert.match(await page.locator("#status").textContent(), /^(Face|Edge) selected$/);
    assert.ok(!(await canvas.screenshot()).equals(hidden), "Showing a body must restore its rendering");

    await caption.getByRole("button", { name: "Hide all bodies" }).click();
    assert.equal(await row("Show Body 1").getAttribute("aria-pressed"), "false", "Caption visibility propagates to bodies");
    await clickCenter();
    assert.equal(await page.locator("#status").textContent(), "Ready");
    await caption.getByRole("button", { name: "Show all bodies" }).click();
    assert.equal(await row("Hide Body 1").getAttribute("aria-pressed"), "true");
    await clickCenter();
    assert.match(await page.locator("#status").textContent(), /^(Face|Edge) selected$/);
    await row("Hide Body 1").click();

    await tab("Construction");
    const origin = tree.getByRole("treeitem", { name: "Origin", exact: true });
    assert.equal(await roots.getAttribute("aria-label"), "Origin");
    await row("Origin").focus();
    await page.keyboard.press("ArrowRight");
    assert.equal(await page.locator(":focus").getAttribute("title"), "XY plane");
    await page.keyboard.press("ArrowLeft");
    assert.equal(await page.locator(":focus").getAttribute("title"), "Origin");
    assert.equal(await origin.locator(":scope > ul[role=group] > li").count(), 6);
    const originBounds = await row("Origin").boundingBox();
    const planeBounds = await row("XY plane").boundingBox();
    assert.equal(planeBounds.x - originBounds.x, 11, "Each Navigator level indents by 11px");
    // Origin now includes individually visible scene axes as well as planes.
    await row("Hide Origin").click();
    const withoutPlanes = await canvas.screenshot();
    await row("Show Origin").click();
    for (const name of ["XY plane", "XZ plane", "YZ plane"]) {
      assert.equal(await row("Hide " + name).getAttribute("aria-pressed"), "true");
    }
    assert.ok(!(await canvas.screenshot()).equals(withoutPlanes), "Showing Origin must render its planes");
    await row("Hide Origin").click();
    for (const name of ["XY plane", "XZ plane", "YZ plane"]) {
      assert.equal(await row("Show " + name).getAttribute("aria-pressed"), "false");
    }

    await row("Show XY plane").click();
    const plane = await canvas.screenshot();
    await row("XY plane").click();
    assert.equal(await page.locator("#status").textContent(), "Plane selected");
    assert.ok(!(await canvas.screenshot()).equals(plane), "Tree selection must highlight the visible plane");
    await page.locator("#home").click(); // Hidden model geometry leaves the origin centered.
    // The gizmo's Top face gives an unambiguous hit inside the XY plane.
    const bounds = await canvas.boundingBox();
    await page.mouse.click(bounds.x + bounds.width - 60, bounds.y + 38);
    await tab("Bodies");
    // The plane is offset into positive XY and keeps a viewport-relative size.
    const size = Math.min(bounds.width, bounds.height) / 8;
    const pickPlane = () => page.mouse.click(bounds.x + bounds.width / 2 + size * 0.625, bounds.y + bounds.height / 2 - size * 0.625);
    await pickPlane();
    assert.equal(await page.locator("#status").textContent(), "Plane selected");
    assert.equal(await page.locator("#construction-tab").getAttribute("aria-selected"), "true");
    assert.equal(await row("XY plane").getAttribute("aria-pressed"), "true", "Viewport selection must highlight the plane in the tree");
    await row("Hide XY plane").click();
    await pickPlane();
    assert.equal(await page.locator("#status").textContent(), "Ready", "Hidden planes must not be pickable");

    await row("Collapse Origin").click();
    const resize = page.locator("#browser-resize");
    await resize.focus();
    for (let step = 0; step < 8; step++) await page.keyboard.press("ArrowRight");
    const savedWidth = await resize.getAttribute("aria-valuenow");
    assert.ok(Number(savedWidth) > 280);
    await page.locator("#toggle-browser").click();
    await page.reload();
    await page.waitForFunction(() => document.querySelector("#new-sketch") && !document.querySelector("#new-sketch").disabled);
    await page.locator("#loading-screen").waitFor({ state: "hidden" });
    assert.equal(await page.locator("#toggle-browser").getAttribute("aria-expanded"), "false", "Browser collapse must survive reload");
    assert.equal(await resize.getAttribute("aria-valuenow"), savedWidth, "Browser width must survive reload");
    await page.locator("#toggle-browser").click();
    assert.equal(await page.locator("#construction-tab").getAttribute("aria-selected"), "true", "Active browser tab must survive reload");
    assert.equal(await origin.getAttribute("aria-expanded"), "false", "Origin expansion must survive reload");
    assert.equal(await row("Origin").getAttribute("tabindex"), "0", "Restored tree is keyboard accessible");

    // Recreate geometry after reload; Reset UI must only affect its presentation.
    await page.addScriptTag({ path: "tests/editor/rectangle.js" });
    await page.evaluate(() => testRectangleEditor());
    await tab("Construction");
    // Recreating the fixture now chooses its support through this branch.
    if (await origin.getAttribute("aria-expanded") === "true") await row("Collapse Origin").click();
    assert.equal(await origin.getAttribute("aria-expanded"), "false");
    await page.locator("#toggle-browser").click();
    await page.locator("#web-menu").getByText("Help", { exact: true }).click();
    await page.getByRole("button", { name: "Reset UI", exact: true }).click();
    assert.equal(await page.locator("#toggle-browser").getAttribute("aria-expanded"), "true");
    assert.equal(await resize.getAttribute("aria-valuenow"), "280");
    assert.equal(await page.locator("#bodies-tab").getAttribute("aria-selected"), "true");
    assert.equal(await tree.locator(".object-row").count(), 1, "Reset UI must preserve the current body");
    assert.equal(await page.locator("#features li").count(), 2, "Reset UI must preserve the current timeline");
    await tab("Construction");
    assert.equal(await origin.getAttribute("aria-expanded"), "true", "Reset UI must restore expanded branches");

    if (!await page.locator("#output-dock").isVisible()) await page.locator("#toggle-output").click();
    await page.locator("#js").fill(`const bodies = await scene.bodies.all();
      return { bodies: bodies.length, preservedVolume: (await (await scene.bodies.get(bodies[0].id)).properties()).volume.value };`);
    await page.locator("#js").press("Enter");
    await page.waitForFunction(() => document.querySelector("#console-output").lastElementChild?.textContent.includes('"preservedVolume"') && !document.querySelector("#js").disabled);
    const result = JSON.parse(await page.locator("#console-output > :last-child").textContent());
    assert.deepEqual(result, { bodies: 1, preservedVolume: 1500 });

    // Use real model objects so tab changes exercise the editor's normal tree redraws.
    await page.locator("#js").fill(`for (let i = 0; i < 24; i++) {
      const sketch = await scene.sketches.create(scene.construction.builtin.planes.xy);
      await sketch.primitives.add("circle", { center: [20 + i * 12, 0], diameter: 5 });
      await sketch.complete();
      await core.solid.extrude(await sketch.regions.only(), { length1: 2 });
    }
    return { navigatorBodies: (await scene.bodies.all()).length };`);
    await page.locator("#js").press("Enter");
    await page.waitForFunction(() => document.querySelector("#console-output").lastElementChild?.textContent.includes('"navigatorBodies"') && !document.querySelector("#js").disabled);
    assert.equal(JSON.parse(await page.locator("#console-output > :last-child").textContent()).navigatorBodies, 25);
    await page.locator("#toggle-output").click();
    const content = page.locator("#browser-content");
    await tab("Bodies");
    assert.equal(await roots.count(), 25);
    assert.equal(await caption.locator(".browser-count").textContent(), "25");
    assert.equal(await tree.locator("ul").count(), 0, "Ungrouped bodies form a flat list");
    const rename = async (target, name) => {
      await target.click({button:"right"});
      await page.getByRole("menuitem", {name:"Rename", exact:true}).click();
      const dialog=page.getByRole("dialog",{name:"Rename"});
      await dialog.getByRole("textbox").fill(name);
      await dialog.getByRole("button",{name:"Rename"}).click();
      await row(name).waitFor();
    };
    assert.deepEqual(await roots.locator(".object-row").allTextContents(), Array.from({length:25},(_,i)=>"Body "+(i+1)));
    await rename(row("Body 1"), "Plate / 10");
    await row("Hide Plate / 10").waitFor();
    const captionPosition = await caption.boundingBox();
    await content.evaluate(element => { element.scrollTop = 140; });
    assert.deepEqual(await caption.boundingBox(), captionPosition);
    await tab("Sketches");
    assert.equal(await roots.count(), 25, "Sketch regions do not count as separate sketches");
    assert.equal(await roots.first().locator("ul[role=group]").count(), 1);
    await rename(row("Sketch 1"),"Base outline");
    if (await roots.first().getAttribute("aria-expanded") === "false") await row("Expand Base outline").click();
    await rename(roots.first().getByRole("button",{name:"Region 1",exact:true}), "Footprint");
    await row("Collapse Base outline").click();
    assert.equal(await content.evaluate(element => element.scrollTop), 0, "An unscrolled tab starts at the top");
    await content.evaluate(element => { element.scrollTop = 280; });
    await tab("Construction");
    assert.equal(await content.evaluate(element => element.scrollTop), 0, "Construction must not inherit another tab's scroll");
    await tab("Bodies");
    assert.equal(await content.evaluate(element => element.scrollTop), 140, "Bodies restore their own scroll position");
    await tab("Sketches");
    assert.equal(await content.evaluate(element => element.scrollTop), 280, "Sketches restore their own scroll position");
    await page.locator("#toggle-browser").click();
    await page.locator("#toggle-browser").click();
    assert.equal(await content.evaluate(element => element.scrollTop), 280, "Collapsing the Navigator preserves its scroll position");

    await page.setViewportSize({ width: 760, height: 530 });
    const card = await page.locator("#scene-browser").boundingBox();
    const workArea = await page.locator("main").boundingBox();
    const viewport = await page.locator("#viewport").boundingBox();
    assert.ok(card.x >= workArea.x && card.y > workArea.y && card.y + card.height <= workArea.y + workArea.height);
    assert.ok(card.y + card.height <= (await page.locator("#grid-scale").boundingBox()).y, "Scale stays clear of the list");
    assert.equal(viewport.x, workArea.x, "Viewport starts at the working area's left edge");
    assert.equal(viewport.width, workArea.width, "Viewport extends beneath the Navigator");
    assert.ok(await page.locator("#scene-browser").evaluate(element => {
      const bounds = element.getBoundingClientRect();
      return element.contains(document.elementFromPoint(bounds.x + bounds.width / 2, bounds.y + 20));
    }), "Navigator remains interactive above the viewport");
    const tabs = page.locator("#browser-tabs [role=tab]");
    assert.deepEqual(await tabs.evaluateAll(items => items.map(tab => tab.ariaLabel)), ["Parts", "Construction", "Bodies", "Sketches"]);
    assert.equal(new Set(await tabs.evaluateAll(items => items.map(tab => tab.offsetTop))).size, 1);
    assert.equal(await tabs.locator("img:visible").count(), 4);
    assert.equal(await caption.locator("h3").textContent(), "Sketches");
    assert.ok(await content.evaluate(element => element.scrollHeight > element.clientHeight), "Long trees scroll inside the card");
    await row("Sketch 25").focus();
    await page.keyboard.press("Home");
    await page.keyboard.press("End");
    // All 24 circles share the same local region ID. Each row remains reachable.
    assert.equal(await roots.last().locator(".object-row:focus").getAttribute("title"), "Region 1");
    await page.keyboard.press("ArrowLeft");
    assert.equal(await page.locator(":focus").getAttribute("title"), "Sketch 25");
    await page.keyboard.press("ArrowLeft");
    await page.keyboard.press("Home");
    await page.keyboard.press("End");
    assert.equal(await page.locator(":focus").getAttribute("title"), "Sketch 25", "Keyboard navigation reaches the last sketch");

    await page.setViewportSize({ width: 1280, height: 840 });
    await page.getByText("File", { exact: true }).click(); await page.locator("#menu-new").click();
    await page.waitForFunction(() => !document.querySelector("#new-sketch").disabled && !document.querySelector("#features").children.length);
    await page.locator("#new-sketch").click();
    await page.evaluate(() => chooseSketchPlane("XY"));
    await page.waitForFunction(() => !document.querySelector("#apply").disabled);
    const expandedCanvas = await canvas.boundingBox();
    await page.locator("#toggle-browser").click();
    assert.deepEqual(await canvas.boundingBox(), expandedCanvas, "Collapsing the Navigator does not shift the canvas");
    await page.locator("#toggle-browser").click();
    await resize.focus(); await page.keyboard.press("ArrowRight");
    assert.deepEqual(await canvas.boundingBox(), expandedCanvas, "Resizing the Navigator does not shift the canvas");
    const navigator = await page.locator("#scene-browser").boundingBox();
    const below = { x: navigator.x + navigator.width / 2, y: navigator.y + navigator.height + 60 };
    assert.equal(await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.id, below), "model-canvas", "The area below the Navigator belongs to the canvas");
    await page.locator('#sketch-ribbon [data-tool="line"]').click();
    await page.mouse.click(below.x - 40, below.y);
    await page.mouse.click(below.x + 40, below.y + 40);
    await page.waitForFunction(() => document.querySelector("#progress").hidden && document.querySelector("#sketch-dof").textContent === "4 DOF");
    await page.keyboard.press("Escape");
    await page.waitForFunction(() => !document.querySelector("#apply").disabled);
    await page.mouse.click(below.x, below.y + 20);
    await page.waitForFunction(() => document.querySelector("#sketch-status-label").textContent === "Line");
    await page.locator("#cancel").click();
    await page.waitForFunction(() => !document.querySelector("#new-sketch").disabled);
    assert.deepEqual(errors, []);
    console.log("Navigator nesting, visibility, viewport picking, persisted layout, independent tab scrolling, compact layout, Reset UI preservation, and sketch interaction below the card passed");
  } finally {
    await context.close();
  }
}
