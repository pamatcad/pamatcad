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
    assert.equal(await page.locator("#export-linear").inputValue(), "0.02");
    await page.locator("#export-angular").fill("8");
    assert.equal(await page.locator("#export-preset").inputValue(), "custom");
    const obj = await download("obj");
    assert.equal([...obj.matchAll(/^o /gm)].length, 1);
    assert.match(obj, /^v 40 /m);

    await exportMenu("Mesh…");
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
    console.log("Geometry export: Navigator multi-selection, part overlap, Edit → Export scopes, formats, mesh options and downloads passed");
  } finally { await page.close(); }
}
