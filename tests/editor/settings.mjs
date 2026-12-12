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
    assert.equal(await dialog.locator("[data-search-match], mark").count(), 0, "Empty search has no search highlights");
    const inactivePage = dialog.getByRole("button", {name: "Viewport", exact: true});
    assert.equal(await inactivePage.evaluate(element => getComputedStyle(element).backgroundColor), "rgba(0, 0, 0, 0)", "Inactive page has no highlight");
    const unitsPage = dialog.getByRole("button", {name: "Units", exact: true});
    const category = dialog.locator("nav > details");
    const general = category.locator("summary");
    const section = dialog.locator("#settings-units .settings-section");
    const sectionTitle = section.locator("summary");
    const search = dialog.getByRole("searchbox", {name: "Search settings"});
    const reset = dialog.getByRole("button", {name: "Reset all settings to defaults", exact: true});
    const noMatches = dialog.getByText("No matching settings.", {exact: true});
    await general.click();
    await unitsPage.waitFor({state: "hidden"});
    await general.click();
    await unitsPage.click();
    assert.equal(await dialog.getByRole("group", {name: "Default units"}).isVisible(), true);
    assert.deepEqual(await selected(), defaults);
    assert.deepEqual(await unitField("Length").locator("option").evaluateAll(options => options.map(o => o.value)), ["mm", "m", "in", "ft"]);
    assert.deepEqual(await unitField("Angle").locator("option").evaluateAll(options => options.map(o => o.value)), ["deg", "rad"]);
    assert.deepEqual(await unitField("Weight").locator("option").evaluateAll(options => options.map(o => o.value)), ["g", "kg", "lb"]);

    const draft = {length: "m", angle: "rad", weight: "kg"};
    await select(draft);
    await sectionTitle.click();
    await general.click();
    await search.fill("dE  Un");
    assert.equal(await category.getAttribute("open"), "");
    assert.equal(await section.getAttribute("open"), "");
    assert.deepEqual(await sectionTitle.locator("mark").allTextContents(), ["De", "un"]);
    await search.fill("fee");
    assert.deepEqual(await section.locator("label[data-search-match] span").allTextContents(), ["Length"]);
    await search.fill("ge we");
    assert.deepEqual(await general.locator("mark").allTextContents(), ["Ge"]);
    assert.deepEqual(await section.locator("label mark").allTextContents(), ["We"]);
    await search.fill("eet");
    await noMatches.waitFor();
    await search.press("Enter");
    assert.equal(await dialog.isVisible(), true);
    await search.clear();
    assert.equal(await dialog.locator("[data-search-match], mark").count(), 0, "Clearing search removes all search highlights");
    assert.equal(await section.getAttribute("open"), null);
    assert.equal(await category.getAttribute("open"), null);
    assert.equal(await dialog.locator("mark").count(), 0);
    await sectionTitle.click();
    assert.deepEqual(await selected(), draft);
    await dialog.getByRole("button", {name: "Cancel", exact: true}).click();
    await openSettings();
    assert.deepEqual(await selected(), defaults);
    await dialog.getByRole("button", {name: "Viewport", exact: true}).click();
    const viewportSize = dialog.getByRole("textbox", {name: "Viewport size"});
    const gridBase = unitField("Grid base");
    assert.equal(await viewportSize.inputValue(), "10 m");
    assert.ok(await viewportSize.evaluate(e => document.activeElement === e && e.selectionStart === 0 && e.selectionEnd === 4));
    await gridBase.focus();
    await viewportSize.click();
    assert.deepEqual(await viewportSize.evaluate(e => [e.selectionStart, e.selectionEnd]), [0, 4]);
    assert.equal(await gridBase.inputValue(), "metric");
    await viewportSize.fill("666 ft");
    await gridBase.selectOption("imperial");
    await dialog.getByRole("button", {name: "Save", exact: true}).click();
    await dialog.waitFor({state: "hidden"});
    await openSettings();
    await dialog.getByRole("button", {name: "Viewport", exact: true}).click();
    assert.equal(await viewportSize.inputValue(), "666 ft");
    assert.equal(await gridBase.inputValue(), "imperial");
    await viewportSize.fill("parameters[width]");
    await dialog.getByRole("button", {name: "Save", exact: true}).click();
    await dialog.locator(".settings-error").waitFor({state: "visible"});
    assert.equal(await dialog.isVisible(), true);
    await dialog.getByRole("button", {name: "Cancel", exact: true}).click();
    await openSettings();
    await dialog.getByRole("button", {name: "Units", exact: true}).click();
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

    await search.fill("zzzzz");
    await noMatches.waitFor();
    await reset.click();
    await search.clear();
    assert.deepEqual(await selected(), defaults);
    await dialog.getByRole("button", {name: "Cancel", exact: true}).click();
    await openSettings();
    assert.deepEqual(await selected(), saved);
    await reset.click();
    await dialog.getByRole("button", {name: "Save", exact: true}).click();
    await dialog.waitFor({state: "hidden"});
    assert.deepEqual(await documentUnits(), saved);
    await page.reload();
    await page.waitForFunction(() => document.getElementById("loading-screen").hidden);
    assert.deepEqual(await documentUnits(), defaults);
  } finally {
    await page.close();
  }
}
