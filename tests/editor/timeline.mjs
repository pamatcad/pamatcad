import assert from "node:assert/strict";

export async function testTimeline(page) {
  const idle = () => page.waitForFunction(() => document.querySelector("#progress").hidden, {timeout: 60000});
  await page.waitForFunction(() => !document.querySelector("#new-sketch").disabled);
  const sceneId = await page.locator('#document-tabs [aria-selected="true"]').getAttribute("data-document");
  // Use the same public console command path that an interactive script uses.
  await page.evaluate(() => {
    document.querySelector("#js").value = `
      const s = await scene.sketches.create(scene.construction.builtin.planes.xy);
      await s.primitives.add("rectangle", {from:[0,0], to:[10,10]});
      await s.complete();
      const p = await s.regions.only();
      await core.solid.extrude(p, {length1:10});
      for (const length1 of [1,3,5,7]) await core.solid.extrude(p, {mode:"cut", length1});
      console.log("Timeline fixture ready");`;
    document.querySelector("#console-form").requestSubmit();
  });
  await page.waitForFunction(() => document.querySelectorAll("#features li").length === 6 && document.querySelector("#progress").hidden);
  assert.equal(await page.locator("#features .timeline-feature svg").count(), 6);
  assert.equal(await page.locator('.timeline-boundary[aria-current="true"]').getAttribute("data-after"), "6");
  assert.equal(await page.locator("#features .timeline-feature").first().getAttribute("data-tooltip").then(Boolean), true);
  await page.locator("#features .timeline-feature").nth(1).click(); await idle();
  assert.equal(await page.locator('.timeline-boundary[aria-current="true"]').getAttribute("data-after"), "6", "Feature selection leaves cursor unchanged");
  assert.equal(await page.locator('#features .timeline-feature[aria-pressed="true"]').count(), 1);
  await page.locator('.timeline-boundary[data-after="2"]').click(); await idle();
  assert.equal(await page.locator("#new-sketch").isDisabled(), true);
  assert.equal(await page.locator("#features li").count(), 6);
  await page.locator('.timeline-boundary[aria-current="true"]').focus();
  await page.keyboard.press("Home"); await idle();
  assert.equal(await page.locator('.timeline-boundary[aria-current="true"]').getAttribute("data-after"), "0");
  await page.locator(".timeline-head").click(); await idle();
  assert.equal(await page.locator("#new-sketch").isEnabled(), true);

  const open = async action => {
    await page.locator('#web-menu > details').nth(1).locator(':scope > summary').click();
    await page.locator(`[data-action="${action}"]`).click();
  };
  await open("dependency-graph");
  await page.waitForSelector("#scene-inspector .graph-node");
  assert.ok(await page.locator(".graph-node").count() > 6, "Implicit query nodes are shown");
  await page.locator(".graph-node").first().click();
  assert.match(await page.locator(".graph-details").textContent(), /Inputs.*Consumers/s);
  await page.getByRole("searchbox", {name: "Find feature or parameter"}).fill("sketch");
  await page.getByRole("searchbox").press("Enter");
  assert.ok(await page.locator(".graph-node.search-match").count() >= 1);
  await page.getByRole("button", {name: "Zoom in", exact: true}).click();
  await page.getByRole("button", {name: "Fit", exact: true}).click();
  await page.screenshot({path: "/private/tmp/pamatcad-dependency-graph.png"});
  await page.locator("#scene-inspector").getByRole("button", {name: "Close", exact: true}).click();
  assert.equal(await page.locator('.timeline-boundary[aria-current="true"]').getAttribute("data-after"), "6");
  await open("cache-breakdown");
  await page.waitForSelector("#scene-inspector tbody tr");
  assert.match(await page.locator("#scene-inspector").textContent(), /Pinned.*Evictable/s);
  assert.match(await page.locator("#scene-inspector").textContent(), /Serialized backing in memory/);
  assert.match(await page.locator("#scene-inspector").textContent(), /not OCCT heap usage/);
  await page.screenshot({path: "/private/tmp/pamatcad-cache-breakdown.png"});
  await page.locator("#scene-inspector").getByRole("button", {name: "Close", exact: true}).click();

  await page.locator('.timeline-boundary[data-after="2"]').click(); await idle();
  await page.evaluate(() => document.querySelector("#menu-new").click());
  await page.waitForFunction(old => document.querySelector('#document-tabs [aria-selected="true"]').dataset.document !== old && document.querySelector("#progress").hidden, sceneId);
  assert.equal(await page.locator("#features li").count(), 0);
  await page.locator(`#document-tabs [data-document="${sceneId}"]`).first().click(); await idle();
  assert.equal(await page.locator('.timeline-boundary[aria-current="true"]').getAttribute("data-after"), "2");
  await page.locator(".timeline-head").click(); await idle();
  await page.locator("#features li").first().dblclick();
  await page.waitForFunction(() => !document.querySelector("#tool-panel").hidden && document.querySelector("#progress").hidden);
  await page.locator("#cancel").click(); await idle();
  assert.equal(await page.locator("#features li").count(), 6);
  const size = page.viewportSize();
  await page.setViewportSize({width: 680, height: 760});
  await page.evaluate(() => { document.querySelector(".timeline-track").style.maxWidth = "180px"; });
  assert.ok(await page.locator(".timeline-track").evaluate(el => el.scrollWidth > el.clientWidth));
  await page.locator('.timeline-boundary[data-after="0"]').click(); await idle();
  await page.locator('.timeline-boundary[aria-current="true"]').focus(); await page.keyboard.press("End"); await idle();
  assert.equal(await page.locator('.timeline-boundary[aria-current="true"]').getAttribute("data-after"), "6");
  await page.evaluate(() => { document.querySelector(".timeline-track").style.maxWidth = ""; });
  if (size) await page.setViewportSize(size);
  console.log("Timeline: shared icons, independent cursor/selection, keyboard navigation, document isolation, sketch editing, overflow and read-only inspectors passed");
}
