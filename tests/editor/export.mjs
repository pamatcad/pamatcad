import assert from "node:assert/strict";

export async function testGeometryExport(browser, url) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 840 } });
  try {
    await page.goto(url);
    await page.waitForFunction(() => document.getElementById("loading-screen").hidden);
    if (await page.locator("#output-dock").isHidden()) await page.locator("#toggle-output").click();
    const js = page.locator("#js");
    await js.fill(`
      let bracketBody;
      for (const x of [0, 20, 40]) {
        const sketch = await scene.sketches.create(scene.construction.builtin.planes.xy);
        await sketch.primitives.add("rectangle", {from: [x, 0], to: [x + 10, 10]});
        await sketch.complete();
        const feature = await core.solid.extrude(await sketch.regions.only(), {length1: 10, mode: "newBody"});
        bracketBody = feature.newSolids[0].id;
      }
      await scene.parts.apply({type: "create", name: "Bracket", parent: null, objects: [bracketBody]});
      return "Export fixtures ready";
    `);
    await js.press("Enter");
    await page.locator("#console-output").getByText("Export fixtures ready").waitFor();
    const row = name => page.locator("#object-list").getByRole("button", {name, exact: true});
    const part = row("Bracket · 1");
    await part.waitFor();
    await page.locator("#bodies-tab").click();
    const visibleBodyRows = page.locator("#object-list").getByRole("button", {name: /^Body \d+$/});
    const context = async (target, name) => {
      await target.click({button: "right"});
      await page.getByRole("menuitem", {name, exact: true}).click();
    };
    const exportMenu = async name => {
      await page.locator('[aria-controls="edit-menu-items"]').click();
      await page.locator('[aria-controls="export-menu-items"]').click();
      await page.locator("#export-menu-items").getByRole("button", {name, exact: true}).click();
    };
    const download = async extension => {
      const downloaded = page.waitForEvent("download");
      await page.getByRole("button", {name: "Export", exact: true}).click();
      const result = await downloaded;
      assert.ok(result.suggestedFilename().endsWith("." + extension));
      const stream = await result.createReadStream();
      const chunks = [];
      for await (const chunk of stream) chunks.push(chunk);
      await page.locator("#tool-panel").waitFor({state: "hidden"});
      return Buffer.concat(chunks).toString("utf8");
    };

    await visibleBodyRows.nth(0).click();
    await visibleBodyRows.nth(1).click({modifiers: ["Shift"]});
    await context(visibleBodyRows.nth(0), "Export Mesh…");
    assert.equal(await page.locator("#export-scope").isVisible(), false);
    assert.equal(await page.locator("#export-encoding").inputValue(), "binary");
    await page.locator("#export-encoding").selectOption("text");
    const stl = await download("stl");
    assert.match(stl, /^solid PamatCAD/);
    assert.equal([...stl.matchAll(/facet normal/g)].length, 24);

    await context(visibleBodyRows.nth(1), "Export Solid…");
    assert.equal(await page.locator("#export-scope").isVisible(), false);
    assert.equal(await page.locator("#export-step").inputValue(), "ap242");
    await page.locator("#export-format").selectOption("brep");
    assert.equal(await page.locator("#export-encoding").inputValue(), "text");
    assert.match(await download("brep"), /CASCADE Topology V/);

    await page.locator("#parts-tab").click();
    const child = visibleBodyRows.first();
    await part.click();
    await child.click({modifiers: ["Shift"]});
    await context(part, "Export Mesh…");
    await page.locator("#export-format").selectOption("obj");
    await page.locator("#export-preset").selectOption("high");
    assert.equal(await page.locator("#export-linear").inputValue(), "0.02 mm");
    await page.locator("#export-angular").fill("16 deg / 2");
    assert.equal(await page.locator("#export-preset").inputValue(), "custom");
    const obj = await download("obj");
    assert.equal([...obj.matchAll(/^o /gm)].length, 1);
    assert.match(obj, /^v 40 /m);

    await exportMenu("Mesh…");
    assert.equal(await page.locator("#export-scope").inputValue(), "selected");
    assert.equal(await page.locator("#export-format").inputValue(), "obj");
    await page.locator("#export-scope").selectOption("all");
    assert.equal([...(await download("obj")).matchAll(/^o /gm)].length, 3);

    await page.locator("#object-list").getByRole("button", {name: "Hide Bracket · 1", exact: true}).click();
    await exportMenu("Mesh…");
    await page.locator("#export-scope").selectOption("visible");
    assert.equal([...(await download("obj")).matchAll(/^o /gm)].length, 2);

    await exportMenu("Solid…");
    await page.locator("#export-scope").selectOption("selected");
    await page.locator("#export-step").selectOption("ap214");
    const step = await download("step");
    assert.match(step, /AUTOMOTIVE_DESIGN/);
    assert.match(step, /Bracket/);
    await page.evaluate(() => document.querySelector("#menu-new").click());
    await page.waitForFunction(() => document.querySelectorAll('#document-tabs [role="tab"]').length === 2 && !document.querySelector("#menu-new").disabled);
    await js.fill(`
      await core.mesh.import({sceneId:scene.id, filename:"panel.obj", format:"obj",
        base64:btoa("o Panel\\nv 30 10 5\\nv 40 10 5\\nv 30 20 5\\nf 1 2 3")});
      return "Panel imported";
    `);
    await js.press("Enter");
    await page.locator("#console-output").getByText("Panel imported").waitFor();
    await page.locator("#bodies-tab").click();
    const panel = row("Panel");
    await panel.waitFor();
    assert.ok(await page.locator("#menu-export-solid").isDisabled());
    assert.ok(await page.locator("#menu-export-mesh").isEnabled());
    const checkMeshOnly = async target => {
      await target.click({button: "right"});
      assert.equal(await page.getByRole("menuitem", {name: "Export Solid…"}).count(), 0);
      assert.ok(await page.getByRole("menuitem", {name: "Export Mesh…"}).isVisible());
      await page.keyboard.press("Escape");
    };
    await checkMeshOnly(panel);
    await js.fill(`
      const sketch = await scene.sketches.create(scene.construction.builtin.planes.xy);
      await sketch.primitives.add("rectangle", {from: [0, 0], to: [10, 10]});
      await sketch.complete();
      await core.solid.extrude(await sketch.regions.only(), {length1: 10, mode: "newBody"});
      return "Mixed fixtures ready";
    `);
    await js.press("Enter");
    await page.locator("#console-output").getByText("Mixed fixtures ready").waitFor();
    await page.locator("#bodies-tab").click();
    await panel.click();
    await exportMenu("Solid…");
    const warning = page.locator("#export-warning");
    assert.equal(await page.locator("#export-scope").inputValue(), "selected");
    assert.ok(await page.locator("#apply").isDisabled());
    await page.locator("#export-scope").selectOption("all");
    assert.match(await warning.innerText(), /Meshes won’t be exported/);
    assert.ok(await page.locator("#apply").isEnabled());
    await page.locator("#cancel").click();
    await visibleBodyRows.first().click();
    await panel.click({modifiers: ["Shift"]});
    await checkMeshOnly(panel);
    await context(visibleBodyRows.first(), "Export Solid…");
    assert.ok(await warning.isVisible());
    assert.match(await download("step"), /ISO-10303-21/);
    await panel.click();
    await exportMenu("Mesh…");
    assert.equal(await page.locator("#export-scope").inputValue(), "selected");
    await page.locator("#export-scope").selectOption("all");
    const mixed = await download("obj");
    assert.equal([...mixed.matchAll(/^o /gm)].length, 2);
    assert.equal([...mixed.matchAll(/^f /gm)].length, 13);
    await row("Hide Panel").click();
    await js.fill(`
      let parent = null;
      for (const name of ["Scan", "Nested"]) {
        const datum = await scene.construction.create({type:"offsetPlane", support:scene.construction.builtin.planes.xy, offset:0});
        const part = await scene.parts.apply({type:"create", name, parent, objects:[datum.id]});
        parent = part.id;
        await scene.parts.activate(parent);
      }
      await core.mesh.import({sceneId:scene.id, filename:"scan.obj", format:"obj",
        base64:btoa("o Surface\\nv 50 10 5\\nv 60 10 5\\nv 50 20 5\\nf 1 2 3")});
      await scene.parts.activate(null);
      return "Scan part ready";
    `);
    await js.press("Enter");
    await page.locator("#console-output").getByText("Scan part ready").waitFor();
    await page.locator("#parts-tab").click();
    await checkMeshOnly(row("Scan · 1"));
    await context(row("Scan · 1"), "Export Mesh…");
    assert.match(await download("obj"), /^o Surface$/m);
    await row("Hide Scan · 1").click();
    await exportMenu("Solid…");
    await page.locator("#export-scope").selectOption("visible");
    assert.ok(await warning.isHidden());
    assert.ok(await page.locator("#apply").isEnabled());
    await page.locator("#export-scope").selectOption("all");
    assert.ok(await warning.isVisible());
    console.log("Geometry export: Navigator multi-selection, part overlap, Edit → Export scopes, formats, mesh options and downloads passed");
  } finally { await page.close(); }
}
