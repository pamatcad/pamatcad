import assert from "node:assert/strict";

export async function testActionHistory(browser, url) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 840 } });
  try {
    await page.goto(url);
    await page.addScriptTag({ path: "tests/editor/rectangle.js" });
    await page.waitForFunction(() => !document.querySelector("#new-sketch").disabled);

    const toolbar = page.locator(".timeline-toolbar");
    const undo = toolbar.getByRole("button", { name: "Undo", exact: true });
    const redo = toolbar.getByRole("button", { name: "Redo", exact: true });
    const finish = page.getByRole("button", { name: "Finish sketch", exact: true });
    assert.equal(await undo.isDisabled(), true);
    assert.equal(await redo.isDisabled(), true);
    assert.deepEqual(await toolbar.locator(".timeline-expand ~ button").evaluateAll(buttons =>
      buttons.slice(0, 2).map(button => [button.getAttribute("aria-label"), !!button.querySelector("svg")])),
    [["Undo", true], ["Redo", true]]);

    await page.locator("#new-sketch").click();
    await page.evaluate(() => chooseSketchPlane("XY"));
    await finish.waitFor();
    const draw = async () => {
      await page.evaluate(() => beginRectangleDraft());
      await page.locator("#width").fill("10");
      await page.locator("#height").fill("8");
      await page.locator("#height").press("Enter");
      await page.waitForFunction(() => document.querySelector('.timeline-toolbar [aria-label="Undo"]:enabled')?.dataset.tooltip === "Undo Draw sketch geometry");
    };
    await draw();
    await page.locator("#model-canvas").focus();
    await page.keyboard.press("Control+z");
    await page.waitForFunction(() => document.querySelector('.timeline-toolbar [aria-label="Redo"]:enabled')?.dataset.tooltip === "Redo Draw sketch geometry");
    await page.keyboard.press("Meta+Shift+z");
    await page.waitForFunction(() => document.querySelector('.timeline-toolbar [aria-label="Undo"]:enabled')?.dataset.tooltip === "Undo Draw sketch geometry");
    await page.keyboard.press("Meta+z");
    await page.waitForFunction(() => document.querySelector('.timeline-toolbar [aria-label="Redo"]:enabled')?.dataset.tooltip === "Redo Draw sketch geometry");

    await page.locator("#web-menu").getByText("Edit", { exact: true }).click();
    await page.locator("#edit-menu-items").getByRole("button", { name: "Undo", exact: true }).click();
    await finish.waitFor({ state: "hidden" });
    await redo.click();
    await finish.waitFor();
    assert.equal(await page.locator("#sketch-ribbon").isVisible(), true);
    await draw();
    assert.equal(await redo.isDisabled(), true);

    await undo.click();
    await page.waitForFunction(() => document.querySelector('.timeline-toolbar [aria-label="Redo"]:enabled'));
    await page.locator("#web-menu").getByText("Edit", { exact: true }).click();
    await page.locator("#edit-menu-items").getByRole("button", { name: "Redo", exact: true }).click();
    await page.waitForFunction(() => document.querySelector('.timeline-toolbar [aria-label="Undo"]:enabled')?.dataset.tooltip === "Undo Draw sketch geometry");
    await page.locator("#model-canvas").focus();
    await page.keyboard.press("Control+z");
    await page.waitForFunction(() => document.querySelector('.timeline-toolbar [aria-label="Redo"]:enabled'));
    await page.keyboard.press("Control+Shift+z");
    await page.waitForFunction(() => document.querySelector('.timeline-toolbar [aria-label="Undo"]:enabled')?.dataset.tooltip === "Undo Draw sketch geometry");
    await finish.click();
    await finish.waitFor({ state: "hidden" });
    await page.waitForFunction(() => document.querySelectorAll("#features > li").length === 1);
    await page.locator("#sketches-tab").click();
    await page.locator("#object-list .object-row").filter({ hasText: "Sketch 1" }).click();
    await page.locator("#extrude").click();
    await page.locator("#length").fill("5");
    await page.locator("#apply").click();
    await page.waitForFunction(() => document.querySelectorAll("#features > li").length === 2);
    await undo.click();
    await page.waitForFunction(() => document.querySelectorAll("#features > li").length === 1);
    await undo.click();
    await finish.waitFor();
    await finish.click();
    await finish.waitFor({ state: "hidden" });
    await page.waitForFunction(() => document.querySelector('.timeline-toolbar [aria-label="Redo"]:enabled')?.dataset.tooltip === "Redo Extrude");
    await redo.click();
    await page.waitForFunction(() => document.querySelectorAll("#features > li").length === 2);
    console.log("Undo and Redo controls, sketch restoration, and extrusion redo after an unchanged finish passed");
  } finally {
    await page.close();
  }
}
