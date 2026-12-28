import assert from "node:assert/strict";

export async function testExtrudeEditor(browser, url) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  const page = await context.newPage();
  try {
    await page.goto(url);
    await page.waitForFunction(() => document.querySelector("#new-sketch") && !document.querySelector("#new-sketch").disabled);
    await page.locator("#toggle-output").click();
    let serial = 0;
    const run = async (source) => {
      const marker = "extrude-check-" + ++serial;
      await page.locator("#js").fill(`return { marker: ${JSON.stringify(marker)}, value: await (async () => { ${source} })() };`);
      await page.locator("#js").press("Enter");
      await page.waitForFunction((marker) => !document.querySelector("#js").disabled &&
        document.querySelector("#console-output").lastElementChild?.textContent.includes(marker), marker);
      return JSON.parse(await page.locator("#console-output > :last-child").textContent()).value;
    };
    const fresh = async (script) => {
      await page.getByText("File", { exact: true }).click();
      await page.locator("#menu-new").click();
      await page.waitForFunction(() => !document.querySelector("#js").disabled && !document.querySelector("#features").children.length);
      return run(script);
    };
    const ready = async () => {
      try { await page.waitForFunction(() => document.querySelector("#apply") && !document.querySelector("#apply").disabled); }
      catch (error) { throw new Error(`Extrude preview: ${await page.locator("#status").textContent()}`, { cause: error }); }
    };
    const choose = (id, value) => id === "extrude-type"
      ? page.locator(`[data-extrude-type="${value}"]`).click()
      : page.locator("#" + id).selectOption(value);
    const row = (name) => page.locator("#object-list").getByRole("button", { name, exact: true });
    const bodyRow = (id) => page.locator(`#object-list .tree-label[data-node-id="${id}"]`);
    const sketch = async (name = "Sketch 1") => { await page.locator("#sketches-tab").click(); await row(name).click(); };
    const volume = () => run(`const bodies = await scene.bodies.all(); return Promise.all(bodies.map(async b => (await (await scene.bodies.get(b.id)).properties()).volume.value));`);
    const volumes = async (expected) => {
      const actual = await volume();
      assert.equal(actual.length, expected.length);
      expected.forEach((value, index) => assert.ok(Math.abs(actual[index] - value) < 1e-7, `Volume ${actual[index]} should equal ${value}`));
    };
    const start = async () => { await page.locator("#extrude").click(); await page.locator("#tool-panel").waitFor(); };
    const apply = async () => { await ready(); await page.locator("#apply").click(); await page.waitForFunction(() => !document.querySelector("#js").disabled); };
    const base = `const s = await scene.sketches.create(scene.construction.builtin.planes.xy);
      await s.primitives.add("rectangle", {from:[0,0],to:[10,10]}); await s.complete();`;

    // Both rectangles include the shared region, so targeting the hidden body would cut it.
    const [left, middle, right] = await fresh(`const s = await scene.sketches.create(scene.construction.builtin.planes.xy);
      await s.primitives.add("rectangle", {from:[0,0],to:[10,10]});
      await s.primitives.add("rectangle", {from:[5,5],to:[15,15]}); await s.complete();
      const regions = (await s.getProxy()).regions;
      return [[0,10], [5,10], [5,15]].map(([min,max]) => "Region " + (1 + regions.findIndex(({boundary}) =>
        Math.min(...boundary.map(p=>p[0])) === min && Math.max(...boundary.map(p=>p[0])) === max)));`);
    await page.locator("#sketches-tab").click();
    await row(left).click(); await row(middle).click({ modifiers: ["Shift"] }); await start();
    await page.locator("#length").fill("10"); await apply(); await volumes([1000]);
    await row("Hide Body 1").click();
    await page.locator("#sketches-tab").click(); await row("Show Sketch 1").click();
    await row(right).click(); await row(middle).click({ modifiers: ["Shift"] }); await start();
    await page.locator("#length").fill("10"); await ready();
    const autoLabel = page.locator("#extrude-mode option:checked");
    assert.equal(await autoLabel.textContent(), "Auto — New body");
    assert.equal(await page.locator("#target-scope").inputValue(), "visible");
    await choose("target-scope", "all"); await ready();
    assert.equal(await autoLabel.textContent(), "Auto — Cut");
    await choose("target-scope", "visible"); await ready();
    await page.locator("#bodies-tab").click(); await row("Show Body 1").click(); await ready();
    assert.equal(await autoLabel.textContent(), "Auto — Cut");
    await row("Hide Body 1").click(); await ready();
    assert.equal(await autoLabel.textContent(), "Auto — New body");
    await apply(); await volumes([1000, 1000]);
    assert.equal(await row("Show Body 1").getAttribute("aria-pressed"), "false");
    assert.equal(await row("Hide Body 2").getAttribute("aria-pressed"), "true");
    await page.locator("#home").click();
    const canvas = page.locator("#model-canvas");
    const secondBody = await canvas.screenshot();
    await row("Hide Body 2").click();
    assert.ok(!secondBody.equals(await canvas.screenshot()), "The second body must be rendered independently");
    await row("Show Body 2").click();
    await row("Show Body 1").click();
    await page.locator(".timeline-feature").last().click({ button: "right" });
    await page.getByRole("menuitem", { name: "Edit", exact: true }).click(); await ready();
    assert.equal(await autoLabel.textContent(), "Auto — New body");
    await apply(); await volumes([1000, 1000]);
    await run(`await scene.timeline.recompute({scope:"active"}); return true;`);
    await volumes([1000, 1000]);
    console.log("Extrude hidden-body preview, visibility changes, Apply and timeline Edit passed");

    await fresh(base + `await core.solid.extrude(await s.regions.only(), {start:{type:"offset",offset:-10},length1:2});`); await sketch(); await start(); await choose("extrude-mode", "newBody"); await choose("extent1", "toObject");
    await choose("limit-kind1", "face");
    await page.locator("#home").click(); const faceView = await page.locator("#model-canvas").boundingBox();
    await page.mouse.click(faceView.x + faceView.width - 60, faceView.y + 38);
    await page.mouse.click(faceView.x + faceView.width / 2 + 60, faceView.y + faceView.height / 2 + 35);
    await ready();
    assert.match(await page.locator("#pick-limit1 .extrude-pick-label").textContent(), /^Face /);
    assert.ok(await page.locator("#limit1-selection").evaluate(row =>
      row.querySelector(".extrude-pick-group").getBoundingClientRect().top -
      row.querySelector("#limit-kind1").getBoundingClientRect().bottom >= 6));
    await page.locator("#extrude-reverse").check();
    await page.waitForFunction(() => /behind/i.test(document.querySelector("#extrude-error").textContent));
    await page.locator("#extrude-reverse").uncheck();
    await apply(); await volumes([200, 800]);
    await page.locator(".timeline-feature").last().click({ button: "right" });
    await page.getByRole("menuitem", { name: "Edit", exact: true }).click(); await ready();
    assert.equal(await page.locator("#limit-kind1").inputValue(), "face");
    assert.match(await page.locator("#pick-limit1 .extrude-pick-label").textContent(), /^Face /);
    await page.locator("#cancel").click();
    await page.waitForFunction(() => document.querySelector("#tool-panel").hidden && document.querySelector("#progress").hidden);
    console.log("Extrude face limit picking, Apply and timeline Edit passed");

    await fresh(`const s = await scene.sketches.create(scene.construction.builtin.planes.xy);
      await s.primitives.add("rectangle", {from:[0,0],to:[10,10]});
      await s.primitives.add("circle", {center:[20,5],diameter:4}); await s.complete();`);
    await start();
    assert.ok(await page.locator("#apply").isDisabled());
    await page.locator("#sketches-tab").click();
    await row("Region 1").click(); await ready();
    await row("Region 2").click({ modifiers: ["Shift"] }); await ready();
    assert.match(await page.locator("#pick-profiles .extrude-pick-label").textContent(), /^2 regions, Sketch 1$/);
    await row("Region 2").click({ modifiers: ["Shift"] }); await ready();
    assert.match(await page.locator("#pick-profiles .extrude-pick-label").textContent(), /^1 region, Sketch 1$/);
    assert.deepEqual(await page.locator(".extrude-section > h3").allTextContents(), ["Profiles", "Extent", "Result"]);
    assert.equal((await page.locator("#tool-panel").boundingBox()).width, 320);
    assert.ok(await page.locator("#tool-panel .extrude-heading svg").isVisible());
    assert.ok(await page.locator("#tool-panel").evaluate(panel => [...panel.querySelectorAll('button, select, input:not([type="hidden"])')].every(el => !!el.dataset.tooltip && !el.hasAttribute("title"))));
    assert.equal(await page.locator("#length").evaluate(el => getComputedStyle(el).fontFamily), await page.locator("#tool-panel").evaluate(el => getComputedStyle(el).fontFamily));
    await page.locator("#toggle-output").click();
    await page.locator("#tool-panel").screenshot({ path: "/private/tmp/pamatcad-extrude-refresh.png" });
    await page.locator("#toggle-output").click();
    await page.locator("#pick-profiles").hover();
    await page.waitForFunction(() => !document.querySelector("#ui-tooltip").hidden && document.querySelector("#ui-tooltip").textContent.includes("Region 1, Sketch 1"));
    await page.locator("#clear-profiles").click();
    assert.ok(await page.locator("#apply").isDisabled());
    assert.equal(await page.locator(".extrude-origin, .extrude-grip").count(), 0);
    assert.ok(await page.locator("#clear-profiles").isDisabled());
    await page.locator("#extrude-profiles-heading").hover();
    await page.locator("#clear-profiles").hover({ force: true });
    await page.waitForFunction(() => !document.querySelector("#ui-tooltip").hidden && document.querySelector("#ui-tooltip .ui-tooltip-name").textContent === "Clear profiles");
    await row("Region 1").click(); await ready();
    await page.locator('[data-extrude-type="twoSides"]').hover();
    await page.waitForFunction(() => !document.querySelector("#ui-tooltip").hidden && document.querySelector("#ui-tooltip .ui-tooltip-name").textContent === "Two sides");
    await page.locator("#length").fill("2 deg");
    await page.waitForFunction(() => document.querySelector("#length").getAttribute("aria-invalid") === "true");
    assert.ok(await page.locator("#apply").isDisabled());
    // The error can scroll the tool window. Re-enter after that layout change;
    // shared tooltips intentionally dismiss when their scroll container moves.
    await page.locator("#length").scrollIntoViewIfNeeded();
    await page.locator("#extrude-profiles-heading").hover();
    await page.locator("#length").hover();
    await page.waitForFunction(() => !document.querySelector("#ui-tooltip").hidden && document.querySelector("#ui-tooltip .ui-tooltip-name").textContent === "Side 1: length");
    assert.ok((await page.locator("#length").getAttribute("aria-describedby")).includes("extrude-error"));
    assert.equal(await page.locator("#tool-panel .field-error:visible").count(), 1);
    assert.notEqual(await page.locator("#extrude-error").textContent(), await page.locator("#status").textContent());
    await page.locator("#length").fill("8 / 2"); await ready();
    await page.locator("#length").evaluate((input) => input.setSelectionRange(1, 1));
    await page.keyboard.type("0"); await ready();
    assert.equal(await page.locator("#length").inputValue(), "80 / 2", "Typed formulas keep cursor editing");
    await page.locator("#length").fill("8 / 2"); await ready();
    const handle = page.locator('[data-handle="length"]');
    await page.locator(".extrude-origin").waitFor();
    assert.equal(await handle.locator(".depth-guide").count(), 1);
    assert.ok(await page.locator(".taper-track").evaluate(track => {
      const box = track.ownerSVGElement.getBoundingClientRect();
      const hit = document.elementFromPoint(box.x + box.width/2, box.y + box.height/2);
      return hit?.id === "model-canvas";
    }), "The open taper center leaves the model pickable");
    const h = await handle.boundingBox();
    await page.mouse.move(h.x + h.width / 2, h.y + h.height / 2);
    await page.mouse.down(); await page.mouse.move(h.x + h.width / 2, h.y - 60, { steps: 8 }); await page.mouse.up();
    await ready();
    const dragged = await page.locator("#length").inputValue();
    assert.match(dragged, / mm$/);
    assert.notEqual(parseFloat(dragged), 4);
    assert.deepEqual(await page.locator("#extrude-canvas-length").evaluate((input) => [input.selectionStart, input.selectionEnd]), [0, dragged.length]);
    await page.keyboard.type("6 / 2"); await ready();
    assert.equal(await page.locator("#extrude-canvas-length").inputValue(), "6 / 2");
    assert.equal(await page.locator("#length").inputValue(), "3 mm");

    // Rotation and offset controls also update fields; perspective dragging keeps the camera fixed.
    const taper = await page.locator('[data-handle="taper1"]').boundingBox();
    await page.mouse.move(taper.x + taper.width / 2, taper.y + taper.height / 2); await page.mouse.down();
    await page.mouse.move(taper.x + taper.width / 2 + 40, taper.y + taper.height / 2 + 35, { steps: 6 }); await page.mouse.up();
    const angle = await page.locator("#taper1").inputValue();
    assert.match(angle, / deg$/);
    assert.notEqual(parseFloat(angle), 0);
    assert.equal(parseFloat(angle) % 5, 0);
    await page.locator("#taper1").fill("0"); await ready();
    await choose("extrude-start", "offset"); await page.locator("#offset").fill("-3"); await ready();
    const offset = await page.locator('[data-handle="offset"]').boundingBox();
    await page.mouse.move(offset.x + offset.width / 2, offset.y + offset.height / 2); await page.mouse.down();
    await page.mouse.move(offset.x + offset.width / 2, offset.y - 30, { steps: 5 }); await page.mouse.up();
    await ready();
    assert.match(await page.locator("#offset").inputValue(), / mm$/);
    await choose("extrude-start", "profilePlane"); await ready();
    await page.locator("#camera-mode").click(); await page.getByRole("radio", { name: "Perspective", exact: true }).click();
    const perspective = await page.locator('[data-handle="length"]').boundingBox();
    const viewBefore = await page.locator("#model-canvas").boundingBox();
    const cube = { x: viewBefore.x + viewBefore.width - 110, y: viewBefore.y + 5, width: 100, height: 110 };
    const orientation = await page.screenshot({ clip: cube });
    await page.mouse.move(perspective.x + 15, perspective.y + 5); await page.mouse.down();
    await page.mouse.move(perspective.x + 15, perspective.y - 40, { steps: 5 }); await page.mouse.up(); await ready();
    assert.ok((await page.screenshot({ clip: cube })).equals(orientation), "Handle dragging must not orbit the camera");
    await page.locator("#camera-mode").click(); await page.getByRole("radio", { name: "Orthographic", exact: true }).click();

    // Window layout changes retain the live extrusion draft.
    const title = await page.locator("#tool-panel h2").boundingBox();
    const before = await page.locator("#tool-panel").boundingBox();
    const draftLength = await page.locator("#length").inputValue();
    await page.mouse.move(title.x + 20, title.y + 5); await page.mouse.down();
    await page.mouse.move(title.x - 180, title.y - 80, { steps: 5 }); await page.mouse.up();
    const draggedWindow = await page.locator("#tool-panel").boundingBox();
    assert.ok(draggedWindow.x < before.x && draggedWindow.y < before.y);
    assert.equal(draggedWindow.height, before.height, "Moving preserves automatic height");
    for (const [edge, dx, dy] of [["w", -30, 0], ["n", 0, 15], ["e", 30, 0], ["s", 0, -30],
      ["nw", -20, -10], ["ne", 20, -10], ["sw", -20, -20], ["se", 20, -20]]) {
      const old = await page.locator("#tool-panel").boundingBox();
      const grip = await page.locator(`.tool-window-resize[data-edge="${edge}"]`).boundingBox();
      await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2); await page.mouse.down();
      await page.mouse.move(grip.x + grip.width / 2 + dx, grip.y + grip.height / 2 + dy, { steps: 4 }); await page.mouse.up();
      const resized = await page.locator("#tool-panel").boundingBox();
      assert.equal(resized.width, old.width + (edge.includes("w") ? -dx : dx), edge + " width");
      assert.equal(resized.height, old.height + (edge.includes("n") ? -dy : dy), edge + " height");
      assert.equal(resized.x, old.x + (edge.includes("w") ? dx : 0), edge + " opposite edge stays fixed");
      assert.equal(resized.y, old.y + (edge.includes("n") ? dy : 0), edge + " opposite edge stays fixed");
    }
    const resizedWindow = await page.locator("#tool-panel").boundingBox();
    await page.locator("#tool-panel h2").press("ArrowRight");
    await page.locator('.tool-window-resize[data-edge="se"]').press("ArrowDown");
    const expanded = await page.locator("#tool-panel").boundingBox();
    assert.equal(expanded.x, resizedWindow.x + 10);
    assert.equal(expanded.height, resizedWindow.height + 10);
    await page.getByRole("button", { name: "Collapse tool window", exact: true }).click();
    const collapsed = await page.locator("#tool-panel").boundingBox();
    assert.equal(collapsed.width, expanded.width);
    assert.ok(collapsed.height < 60, "Only the header remains");
    assert.ok(await page.locator("#tool-window-fields").isHidden());
    assert.ok(await page.locator("#apply").isHidden());
    assert.equal(await page.locator(".tool-window-toggle").getAttribute("aria-expanded"), "false");
    await page.locator("#tool-panel h2").press("ArrowLeft");
    await page.getByRole("button", { name: "Expand tool window", exact: true }).click();
    const moved = await page.locator("#tool-panel").boundingBox();
    assert.equal(moved.x, expanded.x - 10);
    assert.equal(moved.height, expanded.height);
    assert.equal(await page.locator("#length").inputValue(), draftLength);
    await choose("extrude-start", "offset"); await page.locator("#offset").fill("-3 mm");
    await choose("extrude-type", "twoSides"); await page.locator("#length").fill("7"); await page.locator("#length2").fill("3");
    const draftId = await page.locator('#document-tabs [aria-selected="true"]').getAttribute("data-document");
    await page.getByText("File", { exact: true }).click(); await page.locator("#menu-new").click();
    await page.waitForFunction(() => !document.querySelector("#js").disabled && !document.querySelector("#features").children.length);
    await page.locator(`#document-tabs [data-document="${draftId}"]`).click(); await ready();
    assert.equal(await page.locator("#extrude-type").inputValue(), "twoSides");
    assert.equal(await page.locator("#offset").inputValue(), "-3 mm");
    assert.equal(await page.locator("#length2").inputValue(), "3 mm");
    const restored = await page.locator("#tool-panel").boundingBox();
    assert.equal(restored.x, moved.x); assert.equal(restored.y, moved.y);
    assert.equal(restored.width, moved.width); assert.equal(restored.height, moved.height);
    await page.setViewportSize({ width: 760, height: 530 });
    await page.waitForFunction(() => {
      const panel = document.querySelector("#tool-panel").getBoundingClientRect();
      const view = document.querySelector("#viewport").getBoundingClientRect();
      const actions = document.querySelector("#tool-window-actions").getBoundingClientRect();
      return panel.x >= view.x && panel.y >= view.y && panel.right <= view.right && panel.bottom <= view.bottom &&
        actions.top >= panel.top && actions.bottom <= panel.bottom;
    });
    assert.ok(await page.locator(".tool-fields").evaluate(el => el.scrollHeight > el.clientHeight));
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.waitForFunction(height => document.querySelector("#tool-panel").offsetHeight === height, moved.height);
    const cancellation = await page.locator("#tool-panel h2").boundingBox();
    await page.mouse.move(cancellation.x + 15, cancellation.y + 10); await page.mouse.down();
    await page.mouse.move(cancellation.x - 20, cancellation.y + 10);
    await page.locator("#tool-panel").dispatchEvent("pointercancel", { pointerId: 1 });
    const cancelled = await page.locator("#tool-panel").boundingBox();
    await page.mouse.move(cancellation.x - 60, cancellation.y + 10); await page.mouse.up();
    assert.deepEqual(await page.locator("#tool-panel").boundingBox(), cancelled, "Cancellation ends dragging");

    await page.getByRole("button", { name: "Collapse tool window", exact: true }).click();
    await page.getByText("File", { exact: true }).click(); await page.locator("#menu-new").click();
    await page.waitForFunction(() => !document.querySelector("#new-sketch").disabled);
    await page.locator("#new-sketch").click();
    await page.waitForFunction(() => !document.querySelector("#menu-reset-ui").disabled);
    assert.deepEqual(await page.locator("#tool-panel").evaluate(p => [p.style.left, p.style.top, p.style.width]), ["", "", ""], "New document has default layout");
    await page.locator("#tool-panel h2").press("ArrowLeft");
    await page.locator('.tool-window-resize[data-edge="se"]').press("ArrowRight");
    await page.getByRole("button", { name: "Collapse tool window", exact: true }).click();
    await page.getByText("Help", { exact: true }).click(); await page.locator("#menu-reset-ui").click();
    assert.equal(await page.locator("#tool-panel").evaluate(p => p.style.width), "");
    assert.ok(await page.locator("#cancel").isVisible(), "Reset expands the active draft");
    await page.locator(`#document-tabs [data-document="${draftId}"]`).click(); await ready();
    assert.equal(await page.locator("#offset").inputValue(), "-3 mm");
    assert.equal(await page.locator("#length").inputValue(), "7 mm");
    assert.equal(await page.locator("#length2").inputValue(), "3 mm");
    assert.deepEqual(await page.locator("#tool-panel").evaluate(panel => [panel.style.left, panel.style.top, panel.style.width, panel.style.height]), ["", "", "", ""]);
    assert.equal((await page.locator("#tool-panel").boundingBox()).width, 320, "Reset also clears the inactive Extrude draft layout");
    assert.equal(await page.locator(".tool-window-toggle").getAttribute("aria-expanded"), "true");
    assert.equal(await page.locator("#features li").count(), 1, "Layout changes preserve the original sketch timeline");
    await page.locator("#toggle-output").click();
    console.log("Tool windows: all resize edges, header movement, collapse, keyboard, viewport bounds, cancellation, document layouts and Reset UI passed");
    await apply();
    await volumes([1000]);
    const bounds = await run(`const p = await scene.getProxyFor((await scene.bodies.all())[0]); const z = [...p.positions].filter((_,i)=>i%3===2); return [Math.min(...z), Math.max(...z)];`);
    assert.deepEqual(bounds, [-6, 4]);

    for (const half of ["total", "half"]) {
      await fresh(base); await sketch(); await start();
      await choose("extrude-type", "symmetric"); await choose("symmetric-length", half);
      assert.equal(await page.locator('[data-extrude-type="symmetric"]').getAttribute("aria-pressed"), "true");
      assert.equal(await page.locator("#length1-label").textContent(), half === "total" ? "Total length" : "Half-length");
      assert.ok(await page.locator("#side2").isHidden());
      await page.locator("#length").fill("8"); await ready();
      await page.waitForFunction(() => {
        const [a,b] = [...document.querySelectorAll(".extrude-grip:not(.move-ring-grip)")].map(el => el.getBoundingClientRect());
        const pivot = document.querySelector(".extrude-origin").getBoundingClientRect();
        return a && b && (a.y-pivot.y)*(b.y-pivot.y) < 0;
      });
      assert.equal(await page.locator(".taper-track").count(), 1, "Both symmetric sides share a taper");
      await apply();
      await volumes([half === "total" ? 800 : 1600]);
    }

    // A zero-length preview is invalid, but dragging can cross it in either direction.
    await fresh(base); await sketch(); await start(); await page.locator("#length").fill("1"); await ready();
    assert.ok(await page.locator("#extrude-direction-field").isHidden());
    await page.locator("#length").fill("0");
    await page.waitForFunction(() => document.querySelector("#extrude-error").textContent.includes("nonzero"));
    assert.ok(await page.locator("#apply").isDisabled());
    const zeroHandle = await page.locator('[data-handle="length"]').boundingBox();
    await page.mouse.move(zeroHandle.x + zeroHandle.width / 2, zeroHandle.y + zeroHandle.height / 2);
    await page.mouse.down(); await page.mouse.move(zeroHandle.x + zeroHandle.width / 2, zeroHandle.y + 150, { steps: 15 }); await page.mouse.up();
    await ready();
    assert.ok(parseFloat(await page.locator("#length").inputValue()) < 0, "Dragging past the origin must permit negative lengths");
    await page.locator("#length").fill("-4 mm"); await ready();
    assert.equal(await page.locator("#extrude-canvas-length").inputValue(), "-4 mm");
    assert.equal(await page.locator(".tool-handle-label").count(), 0);
    await apply(); await volumes([400]);
    assert.deepEqual(await run(`const p = await scene.getProxyFor((await scene.bodies.all())[0]); const z = [...p.positions].filter((_,i)=>i%3===2); return [Math.min(...z), Math.max(...z)];`), [-4, 0]);

    // Reversing a lengthless side does not change the signed length of the other side.
    await fresh(base + `await core.solid.extrude(await s.regions.only(), {start:{type:"offset",offset:-10},length1:8});`);
    await sketch(); await start(); await choose("extrude-mode", "newBody");
    await choose("extrude-type", "twoSides"); await page.locator("#length2").fill("-2");
    await choose("extent1", "throughAll"); await page.locator("#extrude-reverse").check(); await ready();
    assert.equal(await page.locator("#length2").inputValue(), "-2 mm");
    await choose("extent1", "length"); await page.locator("#length").fill("5"); await ready();
    assert.ok(await page.locator("#extrude-direction-field").isHidden());
    await choose("extent1", "throughAll"); await ready(); await apply(); await volumes([800, 1200]);
    assert.deepEqual(await run(`const p = await scene.getProxyFor((await scene.bodies.all())[1]); const z = [...p.positions].filter((_,i)=>i%3===2); return [Math.min(...z), Math.max(...z)];`), [-10, 2]);

    await fresh(base + `await core.solid.extrude(await s.regions.only(), {start:{type:"offset",offset:-10},length1:8});`);
    await sketch(); await start(); await choose("extrude-mode", "newBody"); await choose("extent1", "toObject");
    await page.locator("#pick-limit1").click(); await page.locator("#bodies-tab").click(); await row("Body 1").click();
    assert.equal(await page.locator("#extrude-reverse").isChecked(), false);
    await apply(); await volumes([800, 200]);

    // Pick a preselected planar cap through the actual canvas and join outward.
    await fresh(base + `await core.solid.extrude(await s.regions.only(), {length1:10});`);
    await page.locator("#home").click();
    let view = await page.locator("#model-canvas").boundingBox();
    await page.mouse.click(view.x + view.width - 60, view.y + 38);
    await page.mouse.click(view.x + view.width / 2, view.y + view.height / 2);
    assert.equal(await page.locator("#status").textContent(), "Face selected");
    await start(); await ready();
    assert.equal(await page.locator("#extrude-mode").inputValue(), "auto");
    assert.equal(await page.locator('#extrude-mode option:checked').textContent(), "Auto — Join");
    await page.locator("#length").fill("5"); await apply();
    await volumes([1500]);

    // Detection follows the current volume, and an explicit choice disables it for this session.
    await fresh(base + `await core.solid.extrude(await s.regions.only(), {length1:10});`);
    await sketch(); await start(); await choose("extrude-start", "offset");
    await page.locator("#length").fill("5");
    for (const [offset, mode] of [[20, "New body"], [10, "Join"], [5, "Cut"]]) {
      await page.locator("#offset").fill(String(offset)); await ready();
      assert.equal(await page.locator("#extrude-mode").inputValue(), "auto");
      assert.equal(await page.locator('#extrude-mode option:checked').textContent(), "Auto — " + mode);
    }
    await choose("extrude-mode", "newBody"); await ready();
    assert.ok(await page.locator('#extrude-mode option[value="auto"]').isDisabled());
    await page.locator("#offset").fill("2"); await ready();
    assert.equal(await page.locator("#extrude-mode").inputValue(), "newBody");
    await apply(); await volumes([1000, 500]);

    // Intersect is manual; only overlapping bodies are trimmed.
    await fresh(base + `await core.solid.extrude(await s.regions.only(), {length1:10});
      const other = await scene.sketches.create(scene.construction.builtin.planes.xy);
      await other.primitives.add("rectangle", {from:[20,0],to:[30,10]}); await other.complete();
      await core.solid.extrude(await other.regions.only(), {length1:10});
      const trim = await scene.sketches.create(scene.construction.builtin.planes.xy);
      await trim.primitives.add("rectangle", {from:[0,0],to:[4,10]}); await trim.complete();`);
    await sketch("Sketch 3"); await start();
    assert.equal(await page.locator("#extrude-mode").inputValue(), "auto");
    await choose("extrude-mode", "intersect"); await page.locator("#length").fill("10"); await apply();
    await volumes([400, 1000]);

    // Restrict a through-all cut to one of two aligned bodies.
    const blocks = `const s = await scene.sketches.create(scene.construction.builtin.planes.xy);
      await s.primitives.add("rectangle", {from:[0,0],to:[10,10]}); await s.complete();
      const p = await s.regions.only();
      const lower = await core.solid.extrude(p, {start:{type:"offset",offset:3},length1:1});
      const upper = await core.solid.extrude(p, {start:{type:"offset",offset:8},length1:2});
      return {lower:lower.newSolids[0].id, upper:upper.newSolids[0].id};`;
    await fresh(blocks); await page.locator("#bodies-tab").click(); await row("Hide Body 1").click();
    await sketch(); await start(); await choose("extrude-mode", "cut");
    await choose("extent1", "throughAll"); await apply(); await volumes([100]);
    const cutBlocks = await fresh(blocks); await sketch(); await start();
    await choose("extrude-mode", "cut"); await choose("target-scope", "selected");
    await page.locator("#pick-targets").click(); await page.locator("#bodies-tab").click(); await bodyRow(cutBlocks.upper).click();
    await choose("extent1", "throughAll"); await apply();
    await volumes([100]);

    // A split cut previews and commits both surviving solids through the actual UI.
    await fresh(base + `await core.solid.extrude(await s.regions.only(), {length1:10});
      const cutter = await scene.sketches.create(scene.construction.builtin.planes.xy);
      await cutter.primitives.add("rectangle", {from:[3,-1],to:[5,11]}); await cutter.complete();`);
    const originalId = await run(`return (await scene.bodies.all())[0].id;`);
    await sketch("Sketch 2"); await start(); await choose("extrude-mode", "cut");
    await page.locator("#length").fill("10"); await ready(); await apply();
    const fragments = await run(`return Promise.all((await scene.bodies.all()).map(async ref => ({id:ref.id,
      volume:(await (await scene.bodies.get(ref.id)).properties()).volume.value,
      faces:(await scene.getProxyFor(ref)).faces.length})));`);
    assert.equal(fragments.length, 2);
    assert.ok(Math.abs(fragments.find(fragment => fragment.id === originalId).volume - 500) < 1e-7);
    assert.ok(Math.abs(fragments.find(fragment => fragment.id !== originalId).volume - 300) < 1e-7);
    assert.ok(fragments.every(fragment => fragment.faces === 6));

    for (const [extent, height] of [["closest", 8], ["touch", 8], ["intersect", 8], ["farthest", 10]]) {
      const limits = await fresh(blocks); await sketch(); await start(); await choose("extrude-mode", "newBody"); await choose("extent1", "toObject");
      await page.locator("#pick-limit1").click(); await page.locator("#bodies-tab").click(); await bodyRow(limits.upper).click();
      await choose("object-extent1", extent); await apply();
      const byId = await run(`return Object.fromEntries(await Promise.all((await scene.bodies.all()).map(async b =>
        [b.id, (await (await scene.bodies.get(b.id)).properties()).volume.value])));`);
      const created = Object.keys(byId).filter(id => id !== limits.lower && id !== limits.upper);
      assert.equal(created.length, 1);
      assert.ok(Math.abs(byId[limits.lower] - 100) < 1e-7);
      assert.ok(Math.abs(byId[limits.upper] - 200) < 1e-7);
      assert.ok(Math.abs(byId[created[0]] - height * 100) < 1e-7);
    }

    // From-face start has its own face-only selector; profiles remain selected separately.
    await fresh(blocks);
    const beforeStartExtrude = await run(`return (await scene.bodies.all()).map(b => b.id);`);
    await sketch(); await start(); await choose("extrude-mode", "newBody"); await ready();
    await choose("extrude-start", "object"); await page.locator("#pick-start").click();
    await page.locator("#home").click(); view = await page.locator("#model-canvas").boundingBox();
    await page.mouse.click(view.x + view.width - 60, view.y + 38);
    await page.mouse.click(view.x + view.width / 2 + 60, view.y + view.height / 2 + 35);
    await page.waitForFunction(() => document.querySelector("#pick-start .extrude-pick-label").textContent.startsWith("Face "));
    await page.locator("#length").fill("-4"); await apply();
    const capBounds = await run(`const body = (await scene.bodies.all()).find(b => !${JSON.stringify(beforeStartExtrude)}.includes(b.id));
      const p = await scene.getProxyFor(body); const z = [...p.positions].filter((_,i)=>i%3===2); return [Math.min(...z), Math.max(...z)];`);
    assert.deepEqual(capBounds, [6, 10]);

    await fresh(`const s = await scene.sketches.create(scene.construction.builtin.planes.xy);
      await s.primitives.add("circle", {center:[0,0],diameter:20}); await s.complete();`);
    await sketch(); await start(); await choose("extrude-type", "twoSides");
    await page.locator("#length").fill("4"); await page.locator("#length2").fill("4");
    await page.locator("#taper1").fill("45 deg"); await page.locator("#taper2").fill("0"); await ready();
    await page.waitForFunction(() => {
      const tracks = [...document.querySelectorAll(".taper-track")];
      return tracks.length === 2 && parseFloat(tracks[0].getAttribute("stroke-dasharray")) > parseFloat(tracks[1].getAttribute("stroke-dasharray"));
    });
    await apply();
    assert.ok(Math.abs((await volume())[0] - Math.PI * (4 * (100 + 140 + 196) / 3 + 400)) < 1e-7);
    await fresh(base + `await scene.parameters.add({name:"height",unit:"mm",formula:"6"});
      await scene.parameters.add({name:"draft_angle",unit:"deg",formula:"5"});`);
    await sketch(); await start(); await ready();
    const canvasLength = page.locator("#extrude-canvas-length"), canvasAngle = page.locator("#extrude-canvas-taper1");
    const suggestions = page.getByRole("listbox", { name: "Parameter suggestions" });
    assert.equal(await canvasLength.inputValue(), "15 mm");
    assert.equal(await canvasAngle.inputValue(), "0 deg");
    await page.locator("#length").fill("hei"); await suggestions.waitFor();
    await page.locator("#length").press("Enter"); await ready();
    assert.equal(await page.locator("#length").inputValue(), "height");
    assert.equal(await canvasLength.inputValue(), "6 mm");
    await canvasLength.focus();
    assert.equal(await canvasLength.inputValue(), "height");
    assert.equal(await page.locator("#length").inputValue(), "6 mm");
    await canvasLength.fill("height * 2"); await ready();
    assert.equal(await page.locator("#length").inputValue(), "12 mm");
    await canvasAngle.fill("dra"); await suggestions.waitFor();
    await canvasAngle.press("Enter"); await ready();
    assert.equal(await canvasAngle.inputValue(), "draft_angle", "Completion must not apply the tool");
    assert.equal(await page.locator("#taper1").inputValue(), "5 deg");
    await canvasAngle.fill("7.25 deg"); await ready();
    assert.equal(await page.locator("#taper1").inputValue(), "7.25 deg", "Typed angles are not snapped to drag increments");
    await canvasLength.fill("1/0");
    await page.waitForFunction(() => document.querySelector("#extrude-canvas-length").getAttribute("aria-invalid") === "true");
    assert.equal(await page.locator("#length").getAttribute("aria-invalid"), "true");
    assert.ok(await page.locator("#apply").isDisabled());
    await canvasLength.fill("height * 3"); await ready();
    await page.locator("#length").focus();
    assert.equal(await page.locator("#length").inputValue(), "height * 3", "Mirrors preserve formula source");
    const longFormula = "height" + " + 0 mm".repeat(12);
    await canvasLength.fill(longFormula); await ready();
    const fieldBounds = await canvasLength.boundingBox(), canvasBounds = await page.locator("#model-canvas").boundingBox();
    assert.ok(fieldBounds.x >= canvasBounds.x && fieldBounds.x + fieldBounds.width <= canvasBounds.x + canvasBounds.width);
    assert.ok(await canvasLength.evaluate(input => input.rows > 1));
    await canvasLength.fill("height * 3"); await ready();
    await choose("extrude-type", "symmetric"); await ready();
    const opposite = page.locator("#extrude-canvas-length-side2");
    assert.equal(await opposite.inputValue(), "18 mm");
    await opposite.fill("height * 4"); await ready();
    assert.equal(await canvasLength.inputValue(), "24 mm");
    assert.equal(await page.locator("#length").inputValue(), "24 mm");
    await choose("symmetric-length", "half"); await ready();
    assert.match(await opposite.getAttribute("aria-label"), /half-length/);
    await choose("extrude-type", "oneSide"); await ready();
    assert.equal(await opposite.count(), 0);
    await canvasAngle.fill("0 deg"); await ready();
    await apply(); await volumes([2400]);
    assert.equal(await page.locator(".tool-handle-input").count(), 0);
    assert.equal(await page.locator(".extrude-origin, .extrude-grip").count(), 0);
    assert.equal(await page.locator(".tool-handle-label").count(), 0);
    await fresh(`const s = await scene.sketches.create(scene.construction.builtin.planes.xy);
      await s.primitives.add("spline", {points:[[0,0],[5,8],[15,8],[20,0]],fit:true});
      await s.primitives.add("line", {from:[20,0],to:[0,0]}); await s.complete();`);
    await sketch(); await start(); await choose("extrude-type", "twoSides");
    await page.locator("#length").fill("15"); await page.locator("#length2").fill("15");
    await page.locator("#taper1").fill("5 deg"); await page.locator("#taper2").fill("-5 deg");
    await apply();
    const splineVolumes = await volume(); assert.equal(splineVolumes.length, 1); assert.ok(splineVolumes[0] > 0);
    assert.deepEqual(await run(`const proxy=await scene.getProxyFor((await scene.bodies.all())[0]);
      const z=Array.from(proxy.positions).filter((_,i)=>i%3===2);return [Math.min(...z),Math.max(...z)];`),[-15,15]);
    for (const region of ["Region 1", "Region 2"]) {
      await fresh(`const s = await scene.sketches.create(scene.construction.builtin.planes.xz);
        await s.primitives.add("spline", {points:[[-10,-10],[10,10],[-10,10],[10,-10]],fit:true,closed:true});
        await s.complete();`);
      await page.locator("#sketches-tab").click(); await row(region).click(); await start();
      await page.locator("#length").fill("15"); await page.locator("#taper1").fill("5 deg");
      await apply();
      const crossingVolumes = await volume(); assert.equal(crossingVolumes.length, 1); assert.ok(crossingVolumes[0] > 0);
    }
    console.log("Interactive Extrude: profiles, mirrored formula inputs, autocomplete, units, dragging, window lifecycle, sides, starts, limits, Boolean targets, split cuts and tapers passed");
  } finally {
    await context.close();
  }
}
