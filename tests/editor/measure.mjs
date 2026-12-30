import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { resolve } from "node:path";

export async function testMeasure(browser) {
  const require = createRequire(resolve("apps/editor/package.json"));
  const { createServer } = await import(require.resolve("vite"));
  const server = await createServer({
    root: resolve("apps/editor"), configFile: resolve("apps/editor/vite.config.ts"), mode: "web",
    server: { host: "127.0.0.1", port: 0, watch: null, hmr: false }, logLevel: "error",
  });
  await server.listen();
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 }, permissions: ["clipboard-read", "clipboard-write"],
  });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", error => errors.push(String(error)));
  try {
    await page.goto("http://127.0.0.1:" + server.httpServer.address().port);
    await page.waitForFunction(() => !document.querySelector("#measure").disabled);
    await page.evaluate(async () => {
      const { Viewport } = await import("/src/viewport.ts");
      const original = Viewport.prototype.setSketches;
      Viewport.prototype.setSketches = function (...args) {
        window.measureViewport = this;
        return original.apply(this, args);
      };
    });
    if (await page.locator("#output-dock").isHidden()) await page.locator("#toggle-output").click();
    await page.locator("#js").fill(`
      const s = await scene.sketches.create(scene.construction.builtin.planes.xy);
      await s.primitives.add("rectangle", {from: [0, 0], to: [10, 10]});
      await s.complete();
      await core.solid.extrude(await s.regions.only(), {length1: 10});
      const disk = await scene.sketches.create(scene.construction.builtin.planes.xy);
      await disk.primitives.add("circle", {center: [18, 5], diameter: 8});
      await disk.complete();
      await core.solid.extrude(await disk.regions.only(), {length1: 10});
      return "measure fixture";
    `);
    await page.locator("#js").press("Enter");
    await page.waitForFunction(() =>
      document.querySelector("#console-output > :last-child")?.textContent === "measure fixture" &&
      !document.querySelector("#js").disabled);
    await page.locator("#toggle-output").click();
    await page.evaluate(() => {
      const viewport = window.measureViewport;
      viewport.restoreView({
        ...viewport.captureView(), position: [24, -32, 35], target: [5, 5, 5], span: 30, zoom: 1,
      });
    });

    const command = page.locator("#tools-ribbon").getByRole("button", { name: "Measure", exact: true });
    await command.hover();
    await page.getByText("Measure distances, angles, edge lengths and face areas.", { exact: true }).waitFor();
    await command.click();
    const panel = page.locator("#tool-panel");
    const pick = async world => {
      const [x, y] = await page.evaluate(point => {
        const viewport = window.measureViewport;
        viewport.camera.updateMatrixWorld();
        return viewport.projectToClient(point);
      }, world);
      await page.mouse.click(x, y);
    };
    await pick([5, 0, 10]);
    await panel.getByRole("button", { name: "Copy Length: 10 mm" }).waitFor();
    await pick([0, 0, 10]);
    await panel.getByRole("heading", { name: /2 · Vertex/ }).waitFor();
    await pick([3, 3, 10]);
    await panel.getByRole("button", { name: "Copy Area: 100 mm²" }).waitFor();
    assert.equal(await panel.getByRole("button", { name: /^Copy (Radius|Diameter):/ }).count(), 0);
    const angle = panel.getByRole("button", { name: /Copy 3D angle: 45/ });
    await angle.click();
    const displayed = (await angle.textContent()).replace("°", "");
    assert.equal(await page.evaluate(() => navigator.clipboard.readText()), displayed);
    assert.deepEqual(await panel.getByRole("heading", { name: /^Distance/ }).allTextContents(),
      ["Distance · 1–2", "Distance · 2–3"]);
    assert.deepEqual(await page.locator(".measure-overlay [data-kind=shortest] text")
      .allTextContents().then(labels => labels.map(label => label.split(" · ")[0])), ["1–2", "2–3"]);
    assert.ok(await page.locator(".measure-overlay [data-kind=longest]").count() > 0);
    await page.locator(".measure-overlay [data-kind=angle] polyline[points]").waitFor();
    const highlights = () => page.evaluate(() => {
      const viewport = window.measureViewport;
      const solid = viewport.bodies.children[0];
      const selectedVertex = viewport.sourcePoints.children.find(node => {
        const item = node.userData.item;
        return item.kind === "vertex" && viewport.selection.some(pick =>
          pick.kind === "vertex" && pick.ref.vertexId === item.ref.vertexId);
      });
      return {
        edge: solid.edgeHighlight?.visible ? solid.edgeHighlight.material.color.getHexString() : null,
        vertex: selectedVertex?.material.color.getHexString() ?? null,
        face: solid.geometry.groups.some(group => group.materialIndex === 1)
          ? solid.material[1].color.getHexString() : null,
        faceTint: solid.material[0].color.clone().lerp(
          solid.material[0].color.clone().set(viewport.theme.colors.measureSelection), viewport.theme.opacity.selectedFill,
        ).getHexString(),
      };
    });
    const selected = await highlights();
    assert.deepEqual([selected.edge, selected.vertex, selected.face], ["d55e00", "d55e00", selected.faceTint]);
    await page.emulateMedia({colorScheme:"dark"});
    await page.waitForFunction(() => window.measureViewport.theme.colors.measureSelection === "#ffae6b");
    const dark = await highlights();
    assert.deepEqual([dark.edge, dark.vertex, dark.face], ["ffae6b", "ffae6b", dark.faceTint]);
    assert.equal(await page.locator(".measure-overlay polyline").first().evaluate(el => getComputedStyle(el).stroke), "rgb(255, 174, 107)");
    await page.emulateMedia({colorScheme:"light"});
    await page.waitForFunction(() => window.measureViewport.theme.colors.measureSelection === "#d55e00");
    await panel.getByRole("button", { name: "Remove selection 3" }).click();
    const remaining = await highlights();
    assert.deepEqual([remaining.edge, remaining.vertex, remaining.face], ["d55e00", "d55e00", null]);

    await panel.getByRole("button", { name: "Clear", exact: true }).click();
    assert.equal(await page.locator(".measure-overlay g").count(), 0);
    const cleared = await highlights();
    assert.deepEqual([cleared.edge, cleared.vertex, cleared.face], [null, null, null]);
    for (const [z, property] of [[10, "Length"], [5, "Area"]]) {
      await pick([18, 1, z]);
      await panel.getByRole("button", { name: new RegExp(`^Copy ${property}:`) }).waitFor();
      for (const [label, value] of [["Radius", "4"], ["Diameter", "8"]]) {
        await panel.getByRole("button", { name: `Copy ${label}: ${value} mm`, exact: true }).click();
        assert.equal(await page.evaluate(() => navigator.clipboard.readText()), value);
      }
      await panel.getByRole("button", { name: "Clear", exact: true }).click();
    }
    await pick([5, 0, 10]);
    await pick([0, 0, 10]);
    await page.locator(".measure-overlay [data-kind=shortest] text").waitFor();
    await panel.getByRole("button", { name: "Close", exact: true }).click();
    assert.equal(await page.locator(".measure-overlay g").count(), 0);
    const closed = await highlights();
    assert.deepEqual([closed.edge, closed.vertex, closed.face], [null, null, null]);
    assert.ok(await panel.isHidden());

    await page.setViewportSize({ width: 850, height: 650 });
    await page.locator("#ribbon-more").click();
    await page.locator("#ribbon-overflow-menu").getByRole("button", { name: "Measure", exact: true }).click();
    await panel.getByRole("heading", { name: "Measure", exact: true }).waitFor();
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
    await server.close();
  }
}
