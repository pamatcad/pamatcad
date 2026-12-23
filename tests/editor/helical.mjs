import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { resolve } from "node:path";

const require = createRequire(resolve("apps/editor/package.json"));
const { createServer } = await import(require.resolve("vite"));

export async function testHelicalEditor(browser) {
  const server = await createServer({
    root: resolve("apps/editor"),
    configFile: resolve("apps/editor/vite.config.ts"),
    mode: "web",
    server: { host: "127.0.0.1", port: 0, watch: null, hmr: false },
    logLevel: "error",
  });
  await server.listen();
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(String(error)));
  try {
    await page.goto("http://127.0.0.1:" + server.httpServer.address().port);
    await page.waitForFunction(() => !document.querySelector("#new-sketch").disabled);
    await page.evaluate(async () => {
      const { Viewport } = await import("/src/viewport.ts");
      const original = Viewport.prototype.setHandles;
      Viewport.prototype.setHandles = function (...args) {
        window.helicalViewport = this;
        return original.apply(this, args);
      };
    });
    let serial = 0;
    async function run(source) {
      if (await page.locator("#output-dock").isHidden()) await page.locator("#toggle-output").click();
      const marker = "offset-" + ++serial;
      await page.locator("#js").fill(`return {marker:${JSON.stringify(marker)},value:await(async()=>{${source}})()}`);
      await page.locator("#js").press("Enter");
      await page.waitForFunction(
        (marker) =>
          !document.querySelector("#js").disabled &&
          document.querySelector("#console-output").lastElementChild?.textContent.includes(marker),
        marker,
      );
      return JSON.parse(await page.locator("#console-output > :last-child").textContent()).value;
    }
    async function ready() {
      try {
        await page.waitForFunction(
          () =>
            !document.querySelector("#apply")?.disabled &&
            document.querySelector("#progress").hidden &&
            !!document.querySelector("#h-pitch"),
        );
      } catch (error) {
        const state = await page.evaluate(() => ({
          error: document.querySelector("#h-error")?.textContent,
          status: document.querySelector("#status")?.textContent,
          hover: window.helicalViewport?.hover,
          selection: window.helicalViewport?.selection,
        }));
        throw new Error("Helical editor state " + JSON.stringify(state), { cause: error });
      }
    }
    async function pick(world, kind) {
      const point = await page.evaluate(async (world) => {
        await new Promise(requestAnimationFrame);
        await new Promise(requestAnimationFrame);
        const view = window.helicalViewport;
        const bounds = document.querySelector("#model-canvas").getBoundingClientRect();
        view.camera.updateMatrixWorld();
        const projected = view.camera.position
          .clone()
          .set(...world)
          .project(view.camera);
        return {
          x: bounds.x + ((projected.x + 1) * bounds.width) / 2,
          y: bounds.y + ((1 - projected.y) * bounds.height) / 2,
        };
      }, world);
      await page.mouse.move(point.x, point.y);
      await page.waitForFunction((expected) => window.helicalViewport.hover?.kind === expected, kind);
      await page.mouse.click(point.x, point.y);
    }
    const open = async (id) => page.locator("#" + id).evaluate((b) => b.click());
    const apply = async () => {
      await ready();
      await page.locator("#apply").click();
      await page.waitForFunction(() => document.querySelector("#tool-panel").hidden);
    };
    await open("coil");
    await ready();
    await page.locator("#h-section").selectOption("rectangle");
    await ready();
    const widthGrip = page.locator('[data-handle="width"]');
    await widthGrip.hover();
    await page.mouse.down();
    const target = await page.evaluate(() => {
      const {start,axis,scale,value} = window.helicalViewport.handles.drag;
      const distance = (3.25-value)/scale;
      return [start.x+axis.x*distance,start.y+axis.y*distance];
    });
    await page.mouse.move(...target,{steps:5});
    await page.mouse.up();
    assert.equal(parseFloat(await page.locator("#h-width").inputValue()),3.25);
    await page.waitForFunction(() => document.querySelector("#h-error").textContent.includes("overlaps adjacent turns"));
    assert.ok(await page.locator("#apply").isDisabled());
    await page.locator("#coil-canvas-width").fill("2.85 mm");
    await ready();
    assert.equal(await page.locator("#h-error").textContent(),"");
    assert.equal(parseFloat(await page.locator("#h-width").inputValue()),2.85);
    await page.locator("#cancel").click();
    await page.waitForFunction(() => document.querySelector("#tool-panel").hidden);

    await open("coil");
    await ready();
    await page.locator('[data-handle="height"]').waitFor();
    assert.equal(await page.locator(".dimension-grip").count(), 4);
    await page.locator("#coil-canvas-height").fill("3 mm + 1 mm");
    await ready();
    assert.equal(parseFloat(await page.locator("#h-height").inputValue()), 4);
    await page.locator("#h-shape").selectOption("conical");
    await ready();
    await page.locator('[data-handle="endDiameter-opposite"]').waitFor();
    assert.equal(await page.locator('[data-handle^="endDiameter"]').count(), 2);
    await page.locator("#h-wire").focus();
    await page.locator('[data-handle="wire-opposite"]').waitFor();
    assert.equal(await page.locator('[data-handle^="wire"]').count(), 2);
    await page.locator("#h-height").focus();
    assert.equal(await page.locator("#h-height").inputValue(), "3 mm + 1 mm");
    await page.locator('[data-handle="height"]').waitFor();
    assert.equal(await page.locator(".dimension-grip").count(), 6);
    await page.locator("#h-shape").selectOption("circular");
    await ready();
    await page.locator("#h-orientation").selectOption("axial");
    await ready();
    await page.locator("#h-section").selectOption("trapezoid");
    await ready();
    await page.locator('[data-handle="width-opposite"]').waitFor();
    assert.equal(await page.locator('[data-handle^="width"]').count(), 2);
    for (const key of ["topWidth", "wireHeight"]) {
      await page.locator("#h-" + key).focus();
      await page.locator('[data-handle="' + key + '-opposite"]').waitFor();
      assert.equal(await page.locator('[data-handle^="' + key + '"]').count(), 2);
      assert.equal(await page.locator(".edge-grip").count(), 2);
    }
    await page.locator("#cancel").click();
    await page.waitForFunction(() => document.querySelector("#tool-panel").hidden);
    await open("helix");
    await ready();
    const grips=page.locator(".dimension-grip");
    assert.equal(await grips.count(),4);
    const diameter=await page.locator("#h-diameter").inputValue();
    await page.locator('[data-handle="diameter-opposite"]').press("ArrowRight");await ready();
    assert.ok(parseFloat(await page.locator("#h-diameter").inputValue())>parseFloat(diameter));
    const inlineDiameter=page.locator("#helix-canvas-diameter");
    await inlineDiameter.fill("");
    await page.waitForFunction(()=>document.querySelector("#h-error")?.textContent && document.querySelector("#apply").disabled);
    assert.ok(await inlineDiameter.evaluate(input=>input===document.activeElement));
    await inlineDiameter.fill(diameter);await ready();
    await page.locator("#h-axis").selectOption("x");await ready();
    await page.locator("#h-shape").selectOption("conical");await ready();
    assert.equal(await grips.count(),6);
    await page.locator("#h-extent").selectOption("heightTurns");await ready();
    assert.equal(await page.locator("#helix-canvas-pitch").count(),0);
    await page.locator("#h-extent").selectOption("pitchTurns");await ready();
    assert.equal(await page.locator("#helix-canvas-height").count(),0);
    await page.locator("#h-extent").selectOption("pitchHeight");await ready();
    await page.locator("#h-shape").selectOption("circular");await ready();
    await page.locator("#h-axis").selectOption("z");await ready();
    await page.locator("#h-height").fill("6 mm");
    await apply();
    assert.equal(await page.locator(".helix-guides,.dimension-grip").count(),0);
    await page.getByRole("button", { name: "Helix 1 timeline feature", exact: true }).click({ button: "right" });
    await page.getByRole("menuitem", { name: "Edit", exact: true }).click();
    await ready();
    assert.equal(parseFloat(await page.locator("#helix-canvas-height").inputValue()),6);
    await page.locator("#h-height").fill("4 mm");
    await apply();
    await page.locator("#object-list").getByText("Helix 1", { exact: true }).first().click();
    await open("coil");
    await ready();
    assert.equal(await page.locator("#h-trajectory").inputValue(), "helix");
    await page.locator('[data-handle="wire-opposite"]').waitFor();
    assert.equal(await grips.count(), 0);
    assert.equal(await page.locator('[data-handle^="wire"]').count(), 2);
    await page.locator('[data-handle="wire-opposite"]').press("ArrowRight");
    await ready();
    assert.ok(parseFloat(await page.locator("#h-wire").inputValue()) > 1);
    await page.locator("#coil-canvas-wire").fill("0.5 mm * 2");
    await ready();
    await apply();
    await page.getByRole("button", { name: "Coil 1 timeline feature", exact: true }).click({ button: "right" });
    await page.getByRole("menuitem", { name: "Edit", exact: true }).click();
    await ready();
    await page.locator("#coil-canvas-wire").focus();
    assert.equal(await page.locator("#coil-canvas-wire").inputValue(), "0.5 mm * 2");
    assert.equal(await page.locator("#coil-canvas-pitch").count(), 0);
    await page.locator("#cancel").click();
    await page.waitForFunction(() => document.querySelector("#tool-panel").hidden);
    await run(
      'const s=await scene.sketches.create(scene.construction.builtin.planes.xy);await s.primitives.add("circle",{center:[0,0],diameter:8});await s.complete();await core.solid.extrude(await s.regions.only(),{length1:4});return true',
    );
    await page.locator("#toggle-output").click();
    await page.evaluate(() => {
      const view = window.helicalViewport;
      view.restoreView({ ...view.captureView(), position: [24, -32, 23], target: [0, 0, 2], span: 14, zoom: 1 });
    });
    await open("thread");
    await pick([2.4, -3.2, 2], "face");
    await ready();
    assert.match(await page.locator("#h-info").textContent(), /External/);
    await page.locator('[data-handle="pitch"]').waitFor();
    assert.equal(await grips.count(), 3);
    assert.equal(await page.locator("#thread-canvas-length").count(), 0);
    const catalogSize = await page.locator("#h-size").inputValue();
    assert.ok(catalogSize);
    await page.locator("#h-cosmetic").check();
    await ready();
    await page.waitForFunction(() => window.helicalViewport.bodies.getObjectByName("thread-annotations"));
    const [x, y, dx, dy] = await page.locator('[data-handle="pitch"]').evaluate(el => {
      const box = el.getBoundingClientRect(), axis = el.querySelector(".edge-axis").getScreenCTM();
      return [box.x + box.width / 2, box.y + box.height / 2, axis.c, axis.d];
    });
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x - dx * 10, y - dy * 10, { steps: 4 });
    await page.mouse.up();
    await ready();
    assert.ok(parseFloat(await page.locator("#h-pitch").inputValue()) > 1.25);
    assert.equal(await page.locator("#h-size").inputValue(), "");
    await page.locator("#h-size").selectOption(catalogSize);
    await ready();
    assert.equal(parseFloat(await page.locator("#thread-canvas-pitch").inputValue()), 1.25);
    await page.locator("#h-partial").check();
    await page.locator("#h-length").fill("3 mm");
    await ready();
    const length = page.locator("#thread-canvas-length");
    await length.fill("5 mm");
    await page.waitForFunction(() => document.querySelector("#h-error")?.textContent && document.querySelector("#apply").disabled);
    assert.ok(await length.evaluate(input => input === document.activeElement));
    await length.fill("2 mm + 1 mm");
    await ready();
    const start = await page.locator(".helix-origin").getAttribute("transform");
    await page.locator("#h-reverse").check();
    await ready();
    assert.notEqual(await page.locator(".helix-origin").getAttribute("transform"), start);
    assert.equal(await page.locator("#h-size").inputValue(), catalogSize);
    await page.locator("#h-partial").uncheck();
    await page.locator("#h-reverse").uncheck();
    await ready();
    assert.equal(await length.count(), 0);
    await page.locator("#h-cosmetic").uncheck();
    await ready();
    await page.locator("#h-clearance").fill("0.04 mm");
    await apply();
    await page.getByRole("button", { name: "Thread 1 timeline feature", exact: true }).waitFor();
    await page.getByRole("button", { name: "Thread 1 timeline feature", exact: true }).click({ button: "right" });
    await page.getByRole("menuitem", { name: "Edit", exact: true }).click();
    await ready();
    assert.match(await page.locator("#h-clearance").inputValue(), /0.04/);
    assert.equal(parseFloat(await page.locator("#thread-canvas-diameter").inputValue()), 8);
    assert.equal(await page.locator("#thread-canvas-length").count(), 0);
    await page.locator("#cancel").click();
    await page.waitForFunction(() => document.querySelector("#tool-panel").hidden);

    // Full-length M16×2 used to leave a smooth preparation bore even though
    // the profile plot and the committed timeline entry looked correct.
    const plate = await run(`
      const xy = scene.construction.builtin.planes.xy;
      const base = await scene.sketches.create(xy);
      await base.primitives.add("rectangle", {from:[27,-13], to:[53,13]});
      await base.complete();
      const blank = await core.solid.extrude(await base.regions.only(), {length1:20});
      const body = await scene.bodies.get(blank.newSolids[0].id);
      const hole = await scene.sketches.create(xy);
      await hole.primitives.add("circle", {center:[40,0], diameter:16});
      await hole.complete();
      await core.solid.extrude(await hole.regions.only(), {length1:20, mode:"cut", targets:[body]});
      return body.id;
    `);
    await page.locator("#toggle-output").click();
    await page.evaluate(() => {
      const view = window.helicalViewport;
      view.restoreView({ ...view.captureView(), position: [64, -32, 90], target: [40, 0, 10], span: 42, zoom: 1 });
    });
    await open("thread");
    await pick([35.2, 6.4, 14], "face");
    await ready();
    assert.match(await page.locator("#h-info").textContent(), /Internal/);
    assert.equal(await page.locator("#h-size option:checked").textContent(), "M16x2");
    const checkBore = async (group) => {
      const diameter = await page.evaluate(({ group, plate }) => {
        const solid = window.helicalViewport[group].children.find((s) => s.visible && s.proxy.body.id === plate);
        const positions = solid.geometry.getAttribute("position");
        let min = Infinity;
        for (let i = 0; i < positions.count; i++) {
          min = Math.min(min, Math.hypot(positions.getX(i) - 40, positions.getY(i)));
        }
        return 2 * min;
      }, { group, plate });
      assert.ok(Math.abs(diameter - 13.83494) < 0.001, `${group} bore diameter was ${diameter}`);
    };
    await checkBore("preview");
    await apply();
    const boreFeature = page.getByRole("button", { name: "Thread 2 timeline feature", exact: true });
    await boreFeature.waitFor();
    await checkBore("bodies");
    await boreFeature.click({ button: "right" });
    await page.getByRole("menuitem", { name: "Edit", exact: true }).click();
    await ready();
    await checkBore("preview");
    await page.locator("#cancel").click();
    await page.waitForFunction(() => document.querySelector("#tool-panel").hidden);
    assert.deepEqual(errors, []);
    console.log("Helix, Coil and Thread editor checks passed");
  } catch (e) {
    console.error(errors, await page.locator("#status").textContent(), await page.locator("#tool-panel").innerText());
    throw e;
  } finally {
    await context.close();
    await server.close();
  }
}
