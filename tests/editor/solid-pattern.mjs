import assert from "node:assert/strict";
import { strFromU8, strToU8, unzipSync, zipSync } from "fflate";

export async function testSolidPatterns(browser, url) {
  const page = await browser.newPage({ viewport: { width: 1700, height: 1000 } });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const ready = () => page.waitForFunction(() => !document.querySelector("#apply").disabled);
  const grip = id => page.locator(`button[data-handle="${id}"]`);
  const drag = async (id,dx,dy) => {
    const r = await grip(id).boundingBox();
    assert.ok(r,id+" is available");
    const x=r.x+r.width/2, y=r.y+r.height/2;
    await page.mouse.move(x,y); await page.mouse.down();
    await page.mouse.move(x+dx,y+dy,{steps:5}); await page.mouse.up(); await ready();
  };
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
    await page.locator("#pattern-move").click();
    await page.locator("#pattern-copy").selectOption("sketches");
    const selection = page.locator("#pick-source .extrude-pick-label");
    assert.equal(await selection.textContent(), "Select sketches…");
    await page.locator("#sketches-tab").click();
    await page.locator("#object-list").getByRole("button", {name:"Sketch 1", exact:true}).click();
    assert.equal(await selection.textContent(), "Sketch 1");
    await page.locator("#cancel").click();
    await page.locator("#bodies-tab").click();
    const autoJoin = page.getByRole("checkbox", { name: "Auto-join results" });
    for (const kind of ["line", "circular"]) {
      await page.locator("#pattern-" + kind).click();
      assert.equal(await page.locator("#pattern-copy").inputValue(), "bodies");
      assert.ok(await autoJoin.isVisible());
      assert.equal(await autoJoin.isChecked(), false);
      await page.locator("#cancel").click();
    }
    await page.locator("#pattern-rectangular").click();
    await autoJoin.check();
    await page.locator("#pattern-copy").selectOption("features");
    assert.ok(await autoJoin.isHidden());
    const feature = page.getByRole("button", { name: "Extrude 1 timeline feature", exact: true });
    await feature.click();
    assert.match(await page.locator("#pick-source").textContent(), /extrude/i);
    await page.locator("#pick-axis").click();
    await page.locator("#construction-tab").click();
    await page.locator("#object-list").getByRole("button", { name: "X axis", exact: true }).click();
    await ready();
    const first="solid-pattern-axisLength", grid=page.locator('button[data-handle^="solid-pattern-"]');
    await drag(first,60,35);
    assert.ok(parseFloat(await page.locator("#pattern-axisLength").inputValue())>10);
    const x=(await grip(first).boundingBox()).x;
    await page.locator("#pattern-axisReverse").check(); await ready();
    assert.ok((await grip(first).boundingBox()).x<x);
    await page.locator("#pattern-axisReverse").uncheck(); await ready();
    await page.locator("#pattern-mode").selectOption("total"); await ready();
    const length=page.locator("#pattern-canvas-axisLength");
    await length.fill("5 *"); await page.waitForFunction(()=>document.querySelector("#pattern-error").textContent);
    assert.ok(await length.isVisible()); assert.ok(await page.locator("#apply").isDisabled());
    await length.fill("5 * 4"); await ready();
    await page.locator("#pattern-axisLength").focus();
    assert.equal(await page.locator("#pattern-axisLength").inputValue(),"5 * 4");
    await page.locator("#pattern-axisSides").check(); await ready();
    await page.locator("#pattern-two").check(); await page.locator("#pick-second").click();
    await page.locator("#object-list").getByRole("button",{name:"Y axis",exact:true}).click(); await ready();
    await page.locator("#pattern-secondSides").check(); await ready();
    assert.equal(await grid.count(),4);
    await page.locator("#pattern-secondBackCount").fill("0"); await ready();
    assert.equal(await grid.count(),3);
    await page.locator("#pattern-two").uncheck(); await ready();
    await page.locator("#pattern-axisSides").uncheck(); await ready();
    assert.equal(await grid.count(),1);
    await page.locator("#pattern-axisCount").fill("1 - 1"); await ready();
    assert.equal(await grid.count(),0);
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
    assert.equal(await grid.count(),0);
    await page.locator("#pattern-axisCount").fill("2"); await ready();
    await length.focus(); assert.equal(await length.inputValue(),"5 * 4");
    await page.locator("#cancel").click();
    await page.waitForFunction(() => document.querySelector("#tool-panel").hidden && !document.querySelector("#js").disabled);
    assert.equal(await grid.count(),0);
    await page.locator("#pattern-circular").click();
    await page.locator("#bodies-tab").click();
    await page.locator("#object-list").getByRole("button",{name:"Body 1",exact:true}).click();
    await page.locator("#pick-axis").click(); await page.locator("#construction-tab").click();
    await page.locator("#object-list").getByRole("button",{name:"Z axis",exact:true}).click(); await ready();
    await page.locator(".revolve-origin .revolve-axis").waitFor({state:"visible"});
    await grip("pattern-count").press("ArrowUp"); await ready();
    assert.equal(await page.locator("#pattern-count").inputValue(),"4");
    await drag("pattern-count",60,20);
    assert.notEqual(await page.locator("#pattern-count").inputValue(),"4");
    await page.locator("#pattern-mode").selectOption("partial"); await ready();
    await page.locator("#pattern-canvas-start").fill("-30"); await ready();
    await page.locator("#pattern-canvas-end").fill("-250"); await ready();
    await drag("pattern-end",60,0);
    assert.notEqual(parseFloat(await page.locator("#pattern-end").inputValue()),-250);
    await page.locator("#pattern-count").fill("1"); await ready();
    await grip("pattern-end").waitFor({state:"detached"});
    await grip("pattern-start").waitFor({state:"visible"});
    assert.ok(await page.locator("#pattern-end").isDisabled());
    await page.locator("#clear-axis").click(); await page.waitForFunction(()=>!document.querySelector(".revolve-origin"));
    assert.ok(await page.locator("#apply").isDisabled());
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
    await page.locator(`.timeline-boundary[data-after="${document.branches.main.entries.length}"]`).click();
    await page.waitForFunction(({id, head}) => document.querySelector(`.timeline-feature[data-feature="${id}"]`)?.dataset.diagnostic === "failed" &&
      document.querySelector('.timeline-boundary[aria-current="true"]')?.dataset.after === String(head),
    {id, head:document.branches.main.entries.length});
    assert.equal(await page.getByRole("dialog", {name:"Could not evaluate timeline", exact:true}).count(), 0);
    assert.match(await page.locator(".branch-notice").textContent(), /need repair/i);
    await pattern.click({button:"right"});
    await page.getByRole("menuitem", {name:"Edit", exact:true}).click();
    await page.waitForFunction(() => document.querySelector("#pattern-error")?.textContent.includes("Rotation axis is missing"));
    assert.equal(await grip("pattern-count").count(),0);
    assert.equal(await page.locator("#apply").isDisabled(), true);
    await page.locator("#construction-tab").click();
    await page.locator("#object-list").getByRole("button", {name:"Z axis", exact:true}).click();
    await page.waitForFunction(() => !document.querySelector("#apply").disabled);
    assert.ok(await grip("pattern-count").isVisible());
    await page.locator("#apply").click();
    await page.waitForFunction(id => document.querySelector("#tool-panel").hidden &&
      document.querySelector(`.timeline-feature[data-feature="${id}"]`)?.dataset.diagnostic === "", id);
    assert.equal(await pattern.getAttribute("data-icon"), "pattern-circular");
    await page.locator("#js").fill(`
      const source=(await scene.timeline.list()).find(e=>e.type==="extrude");
      const body=(await scene.features.get(source.id)).newSolids[0];
      const s=await scene.sketches.create(scene.construction.builtin.planes.xy);
      const arc=await s.primitives.add("arc",{center:[0,0],radius:15,start:180,end:0});
      await s.complete();
      await core.solid.pattern({sceneId:scene.id,source:{kind:"bodies",bodies:[body]},
        layout:{type:"line",path:{curves:[{type:"sketch",curve:arc.curves[0]}]},orientation:"keep",mode:"spacing",count:2,distance:8}});
    `);
    await page.locator("#js").press("Enter");
    await page.locator('.timeline-feature[data-icon="pattern-line"]').click({button:"right"});
    await page.getByRole("menuitem",{name:"Edit",exact:true}).click(); await ready();
    const station=grip("pattern-distance"), startX=(await station.boundingBox()).x;
    await drag("pattern-distance",25,-24);
    assert.ok(parseFloat(await page.locator("#pattern-distance").inputValue())>8);
    await page.locator("#pattern-reverse").check(); await ready();
    assert.ok((await station.boundingBox()).x>startX);
    await page.locator("#pattern-mode").selectOption("total"); await ready();
    await page.locator("#pattern-canvas-distance").fill("55"); await page.waitForFunction(()=>document.querySelector("#pattern-error").textContent);
    assert.ok(await page.locator("#apply").isDisabled()); assert.ok(await station.isVisible());
    await page.locator("#pattern-canvas-distance").fill("30"); await ready();
    await page.locator("#pattern-reverse").uncheck(); await ready();
    await page.locator("#pattern-canvas-distance").fill("4"); await ready();
    await autoJoin.check(); await ready();
    await page.locator("#apply").click();
    await page.waitForFunction(()=>document.querySelector("#tool-panel").hidden);
    await page.locator('.timeline-feature[data-icon="pattern-line"]').click({button:"right"});
    await page.getByRole("menuitem",{name:"Edit",exact:true}).click(); await ready();
    assert.ok(await autoJoin.isChecked());
    await page.locator("#cancel").click(); await page.waitForFunction(()=>document.querySelector("#tool-panel").hidden);
    assert.equal(await station.count(),0);
    assert.deepEqual(errors, []);
    console.log("Solid pattern grips, formulas, directions, preview, timeline editing, missing axis repair and path reversal passed");
  } finally {
    await page.close();
  }
}
