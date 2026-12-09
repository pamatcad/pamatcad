import assert from "node:assert/strict";

export async function testSettings(browser, url) {
  const page = await browser.newPage({viewport: {width: 1280, height: 840}});
  try {
    const dialog = page.getByRole("dialog", {name: "Settings"});
    const file = page.locator('[aria-controls="file-menu-items"]');
    const openSettings = async () => {
      await file.click();
      await page.getByRole("button", {name: "Settings", exact: true}).click();
      await dialog.waitFor();
    };
    const unitField = name => dialog.getByRole("combobox", {name, exact: true});
    const selected = async () => ({
      length: await unitField("Length").inputValue(),
      angle: await unitField("Angle").inputValue(),
      weight: await unitField("Weight").inputValue(),
    });
    const select = async ({length, angle, weight}) => {
      await unitField("Length").selectOption(length);
      await unitField("Angle").selectOption(angle);
      await unitField("Weight").selectOption(weight);
    };
    let serial = 0;
    const documentUnits = async () => {
      if (await page.locator("#output-dock").isHidden()) await page.locator("#toggle-output").click();
      const marker = `settings-units-${++serial}`;
      const input = page.locator("#js");
      await input.fill(`return {marker: "${marker}", units: scene.units}`);
      await input.press("Enter");
      await page.waitForFunction(value => !document.getElementById("js").disabled &&
        document.querySelector("#console-output > :last-child")?.textContent.includes(value), marker);
      return JSON.parse(await page.locator("#console-output > :last-child").textContent()).units;
    };
    const defaults = {length: "mm", angle: "deg", weight: "g"};
    const saved = {length: "ft", angle: "rad", weight: "lb"};
    await page.goto(url);
    await page.waitForFunction(() => document.getElementById("loading-screen").hidden);
    assert.deepEqual(await documentUnits(), defaults);
    await openSettings();
    const unitsPage = dialog.getByRole("button", {name: "Units", exact: true});
    const general = dialog.locator("summary", {hasText: "General"});
    await general.click();
    await unitsPage.waitFor({state: "hidden"});
    await general.click();
    await unitsPage.click();
    assert.equal(await dialog.getByRole("group", {name: "Default units"}).isVisible(), true);
    assert.deepEqual(await selected(), defaults);
    assert.deepEqual(await unitField("Length").locator("option").evaluateAll(options => options.map(o => o.value)), ["mm", "m", "in", "ft"]);
    assert.deepEqual(await unitField("Angle").locator("option").evaluateAll(options => options.map(o => o.value)), ["deg", "rad"]);
    assert.deepEqual(await unitField("Weight").locator("option").evaluateAll(options => options.map(o => o.value)), ["g", "kg", "lb"]);

    await select({length: "m", angle: "rad", weight: "kg"});
    await dialog.getByRole("button", {name: "Cancel", exact: true}).click();
    await openSettings();
    assert.deepEqual(await selected(), defaults);
    await select(saved);
    await page.keyboard.press("Escape");
    await dialog.waitFor({state: "hidden"});
    await openSettings();
    assert.deepEqual(await selected(), defaults);
    await select(saved);
    await dialog.getByRole("button", {name: "Save", exact: true}).click();
    await dialog.waitFor({state: "hidden"});
    assert.deepEqual(await documentUnits(), defaults);

    await file.click();
    await page.getByRole("button", {name: "New", exact: true}).click();
    await page.waitForFunction(() => document.querySelectorAll('#document-tabs [role="tab"]').length === 2 &&
      !document.getElementById("menu-new").disabled);
    assert.deepEqual(await documentUnits(), saved);
    await page.reload();
    await page.waitForFunction(() => document.getElementById("loading-screen").hidden);
    assert.deepEqual(await documentUnits(), saved);
    await openSettings();
    assert.deepEqual(await selected(), saved);
  } finally {
    await page.close();
  }
}
