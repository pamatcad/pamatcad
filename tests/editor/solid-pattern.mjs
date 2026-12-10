import assert from "node:assert/strict";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";

export async function testSolidPatterns(browser, url) {
  const page = await browser.newPage({ viewport: { width: 1700, height: 1000 } });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  try {
    await page.goto(url);
    await page.waitForFunction(
      () => document.querySelector("#extrude") && !document.querySelector("#extrude").disabled,
    );
    if (await page.locator("#output-dock").isHidden()) await page.locator("#toggle-output").click();
    await page
      .locator("#js")
      .fill(
        'const s=await scene.sketches.create(scene.construction.builtin.planes.xy);await s.primitives.add("rectangle",{from:[1,1],to:[4,4]});await s.complete();await core.solid.extrude(await s.regions.only(),{length1:2});',
      );
    await page.locator("#js").press("Enter");
    await page.waitForFunction(() => document.querySelectorAll(".timeline-feature").length === 2);
    for (const [kind, description] of [["rectangular", "one or two directions"], ["circular", "around an axis"], ["line", "along connected curves"]]) {
      await page.locator("#pattern-" + kind).hover();
      await page.waitForFunction(expected => {
        const tip = document.querySelector("#ui-tooltip"), image = tip.querySelector("img");
        return !tip.hidden && !tip.querySelector(".ui-tooltip-description").hidden &&
          tip.querySelector(".ui-tooltip-description").textContent.includes(expected) &&
          !image.hidden && image.complete && image.naturalWidth === 512;
      }, description);
    }
    for (const kind of ["line", "circular"]) {
      await page.locator("#pattern-" + kind).click();
      assert.equal(await page.locator("#pattern-copy").inputValue(), "bodies");
      await page.locator("#cancel").click();
    }
    await page.locator("#pattern-rectangular").click();
    await page.locator("#pattern-copy").selectOption("features");
    const feature = page.getByRole("button", { name: "Extrude 1 timeline feature", exact: true });
    await feature.click();
    assert.match(await page.locator("#pick-source").textContent(), /extrude/i);
    await page.locator("#pick-axis").click();
    await page.locator("#construction-tab").click();
    await page.locator("#object-list").getByRole("button", { name: "X axis", exact: true }).click();
    await page.waitForFunction(() => !document.querySelector("#apply").disabled);
    await page.locator("#apply").click();
    await page.waitForFunction(
      () =>
        document.querySelectorAll(".timeline-feature").length === 3 &&
        document.querySelector("#tool-panel").hidden,
    );
    await page
      .getByRole("button", { name: "Pattern 1 timeline feature", exact: true })
      .click({ button: "right" });
    await page.getByRole("menuitem", { name: "Edit", exact: true }).click();
    await page.waitForFunction(
      () =>
        document.querySelector("#pattern-copy")?.value === "features" &&
        !document.querySelector("#apply").disabled,
    );
    assert.match(await page.locator("#pick-source").textContent(), /extrude/i);
    await page.locator("#cancel").click();
    await page.waitForFunction(() => document.querySelector("#tool-panel").hidden && !document.querySelector("#js").disabled);
    await page.locator("#js").fill(`
      const source = (await scene.timeline.list()).find(entry => entry.type === "extrude");
      const pattern = await core.solid.pattern({
        sceneId: scene.id, source: {kind:"features", features:[source.id]},
        layout:{type:"circular", mode:"full", count:3, axis:{type:"global",axis:"z"}},
      });
      return {id:pattern.id, archive:(await scene.save()).file.base64};
    `);
    await page.locator("#js").press("Enter");
    const output = page.locator("#console-output > :last-child");
    await page.waitForFunction(() => !document.querySelector("#js").disabled &&
      document.querySelector("#console-output")?.lastElementChild?.textContent.includes('"archive"'));
    const { id, archive } = JSON.parse(await output.textContent());
    const pattern = page.locator(`.timeline-feature[data-feature="${id}"]`);
    assert.equal(await pattern.getAttribute("data-icon"), "pattern-circular");
    const files = unzipSync(Buffer.from(archive, "base64"));
    const document = JSON.parse(strFromU8(files["document.json"]));
    const layout = document.features[id].operation.parameters.layout;
    const sketch = document.branches.main.entries.find(entry => entry.type === "sketch");
    layout.axis = {type:"sketchLine", line:{sceneId:document.scene.id, sketchId:sketch.id, id:"missing-axis"}};
    document.cursors.main = document.branches.main.entries.length - 1;
    document.engineFingerprint = "earlier-pattern-engine";
    files["document.json"] = strToU8(JSON.stringify(document));
    const chooser = page.waitForEvent("filechooser");
    await page.evaluate(() => document.querySelector("#menu-upload").click());
    await (await chooser).setFiles({name:"missing-axis.pamatcad", mimeType:"application/vnd.pamatcad+zip", buffer:Buffer.from(zipSync(files))});
    await page.waitForFunction(id => document.querySelector(`.timeline-feature[data-feature="${id}"]`) &&
      document.querySelector("#progress").hidden, id);
    assert.equal(await pattern.getAttribute("data-icon"), "pattern-circular");
    await pattern.click({button:"right"});
    await page.getByRole("menuitem", {name:"View after feature", exact:true}).click();
    await page.waitForFunction(({id, head}) => document.querySelector(`.timeline-feature[data-feature="${id}"]`)?.dataset.diagnostic === "failed" &&
      document.querySelector('.timeline-boundary[aria-current="true"]')?.dataset.after === String(head),
    {id, head:document.branches.main.entries.length});
    assert.equal(await page.getByRole("dialog", {name:"Could not evaluate timeline", exact:true}).count(), 0);
    assert.match(await page.locator(".branch-notice").textContent(), /need repair/i);
    await pattern.click({button:"right"});
    await page.getByRole("menuitem", {name:"Edit", exact:true}).click();
    await page.waitForFunction(() => document.querySelector("#pattern-error")?.textContent.includes("Rotation axis is missing"));
    assert.equal(await page.locator("#apply").isDisabled(), true);
    await page.locator("#construction-tab").click();
    await page.locator("#object-list").getByRole("button", {name:"Z axis", exact:true}).click();
    await page.waitForFunction(() => !document.querySelector("#apply").disabled);
    await page.locator("#apply").click();
    await page.waitForFunction(id => document.querySelector("#tool-panel").hidden &&
      document.querySelector(`.timeline-feature[data-feature="${id}"]`)?.dataset.diagnostic === "", id);
    assert.equal(await pattern.getAttribute("data-icon"), "pattern-circular");
    assert.deepEqual(errors, []);
  } finally {
    await page.close();
  }
}
