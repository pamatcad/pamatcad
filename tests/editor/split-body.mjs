import assert from "node:assert/strict";

export async function testSplitBody(browser, url) {
  const page = await browser.newPage({viewport: {width: 1280, height: 840}});
  try {
    await page.goto(url);
    await page.waitForFunction(() => document.getElementById("loading-screen").hidden);
    if (await page.locator("#output-dock").isHidden()) await page.locator("#toggle-output").click();
    const consoleInput = page.locator("#js");
    await consoleInput.fill(`
      const xy = scene.construction.builtin.planes.xy;
      const sketch = await scene.sketches.create(xy);
      await sketch.primitives.add("rectangle", {from: [0, 0], to: [10, 10]});
      await sketch.complete();
      await core.solid.extrude(await sketch.regions.only(), {length1: 10});
      await scene.construction.create({type: "offsetPlane", support: xy, offset: 5});
      await scene.construction.create({type: "offsetPlane", support: scene.construction.builtin.planes.yz, offset: 5});
      return "split fixture ready";
    `);
    await consoleInput.press("Enter");
    await page.waitForFunction(() => document.querySelector("#console-output > :last-child")?.textContent === "split fixture ready" &&
      !document.getElementById("js").disabled);
    await page.locator("#toggle-output").click();

    const command = page.getByRole("button", {name: "Split Body", exact: true});
    await command.hover();
    const illustration = page.locator("#ui-tooltip").getByRole("img", {name: "Split Body illustration"});
    await illustration.waitFor();
    const illustrationWidth = await illustration.evaluate(async image => {
      await image.decode();
      return image.naturalWidth;
    });
    assert.equal(illustrationWidth, 512);
    await command.click();
    const objects = page.locator("#browser-content");
    await page.getByRole("tab", {name: "Bodies", exact: true}).click();
    await objects.getByRole("button", {name: "Body 1", exact: true}).click();
    await page.getByRole("tab", {name: "Construction", exact: true}).click();
    const preview = count => page.waitForFunction(count =>
      document.getElementById("status").textContent === `Split Body preview · ${count} bodies` &&
      !document.getElementById("apply").disabled, count);
    await objects.getByRole("button", {name: "Offset plane 1", exact: true}).click();
    await preview(2);
    await objects.getByRole("button", {name: "Offset plane 2", exact: true}).click();
    await preview(4);
    assert.match(await page.locator("#pick-split-tools").textContent(), /2 items selected/);
    await page.getByRole("button", {name: "Apply", exact: true}).click();
    const entry = page.getByRole("button", {name: "Split Body 1 timeline feature"});
    await entry.waitFor();
    await objects.getByRole("button", {name: "Body 4", exact: true}).waitFor();

    await entry.click({button: "right"});
    await page.getByRole("menuitem", {name: "Edit", exact: true}).click();
    await preview(4);
    assert.match(await page.locator("#pick-split-tools").textContent(), /2 items selected/);
    await page.getByRole("button", {name: "Cancel", exact: true}).click();
    await objects.getByRole("button", {name: "Body 4", exact: true}).waitFor();
    assert.equal(await entry.count(), 1);
  } finally { await page.close(); }
}
