import assert from "node:assert/strict";

export async function testImportSolid(browser, url) {
  const page = await browser.newPage({viewport: {width: 1280, height: 840}});
  try {
    await page.goto(url);
    await page.waitForFunction(() => document.getElementById("loading-screen").hidden);
    if (await page.locator("#output-dock").isHidden()) await page.locator("#toggle-output").click();
    const data = await page.evaluate(async () => {
      const input = document.getElementById("js");
      input.value = `const source = await core.scene.create("Source STEP");
        try {
          const sketch = await source.sketches.create(source.construction.builtin.planes.xy);
          await sketch.primitives.add("rectangle", {from: [0, 0], to: [10, 10]});
          await sketch.complete();
          await core.solid.extrude(await sketch.regions.only(), {length1: 10});
          const {bytes} = await source.export({format: "step"});
          return {step: btoa(String.fromCharCode(...bytes))};
        } finally { await source.close(); }`;
      document.getElementById("console-form").requestSubmit();
      const output = document.getElementById("console-output");
      const until = performance.now() + 10000;
      while (performance.now() < until) {
        const text = output.lastElementChild?.textContent;
        if (text?.startsWith("{")) {
          const value = JSON.parse(text);
          if (typeof value.step === "string") return value.step;
        }
        await new Promise(resolve => setTimeout(resolve, 30));
      }
      throw new Error("Could not export a STEP test fixture: " + output.lastElementChild?.textContent);
    });
    const menu = page.locator('[aria-controls="edit-menu-items"]');
    const choose = async () => {
      await menu.click();
      await page.locator('[aria-controls="import-menu-items"]').click();
      const chooser = page.waitForEvent("filechooser");
      await page.locator("#import-menu-items").getByRole("button", {name: "Solid…", exact: true}).click();
      return chooser;
    };
    const cancelled = await choose();
    await cancelled.element().dispatchEvent("cancel");
    const entry = page.getByRole("button", {name: "Import Solid 1 timeline feature"});
    assert.equal(await entry.count(), 0);

    await (await choose()).setFiles({
      name: "test.step", mimeType: "application/step", buffer: Buffer.from(data, "base64"),
    });
    try {
      await entry.waitFor();
    } catch (error) {
      throw new Error("Import Solid did not appear in the timeline: " + await page.locator("#status").textContent(), {cause: error});
    }
    await page.waitForFunction(() => document.getElementById("status").textContent === "Imported 1 body from test.step");
    await page.locator("#object-list").getByRole("button", {name: "Body 1", exact: true}).waitFor();
    assert.equal(await page.locator("#web-menu [data-action=undo]").getAttribute("title"), "Undo Import Solid");
  } finally { await page.close(); }
}
