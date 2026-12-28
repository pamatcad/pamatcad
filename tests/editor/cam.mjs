import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { resolve } from "node:path";
const require = createRequire(resolve("apps/editor/package.json"));
const { createServer } = await import(require.resolve("vite"));

export async function testCam(browser) {
  const server = await createServer({
    root: resolve("apps/editor"),
    configFile: resolve("apps/editor/vite.config.ts"),
    mode: "web",
    server: { host: "127.0.0.1", port: 0, watch: null, hmr: false },
    logLevel: "error",
  });
  await server.listen();
  const page = await browser.newPage({ viewport: { width: 1440, height: 960 } });
  const errors = [];
  page.on("pageerror", (error) => errors.push(String(error)));
  page.setDefaultTimeout(15000);
  try {
    await page.goto("http://127.0.0.1:" + server.httpServer.address().port);
    await page.waitForFunction(() => !document.querySelector("#new-sketch").disabled);
    await page.evaluate(async () => {
      const { Viewport } = await import("/src/viewport.ts");
      const orig = Viewport.prototype.setBodies;
      Viewport.prototype.setBodies = function (...args) {
        window.camView = this;
        return orig.apply(this, args);
      };
    });
    if (await page.locator("#output-dock").isHidden()) await page.locator("#toggle-output").click();
    await page.locator("#js").fill(`
      const s=await scene.sketches.create(scene.construction.builtin.planes.xy);
      await s.primitives.add("rectangle",{from:[0,0],to:[40,30]});
      await s.complete();
      await core.solid.extrude(await s.regions.only(),{length1:10});
      return "CAM model ready";
   `);
    await page.locator("#js").press("Enter");
    await page.waitForFunction(
      () =>
        document.querySelector("#console-output > :last-child")?.textContent === "CAM model ready" &&
        !document.querySelector("#js").disabled,
    );
    await page.locator("#toggle-output").click();
    await page.locator("#workbench").click();
    await page.getByRole("menuitemradio", { name: "CAM", exact: true }).click();
    const action = (name) => page.locator('[data-cam="' + name + '"]').click();
    const panel = page.locator("#cam-panel");
    const click = (name) => panel.getByRole("button", { name, exact: true }).click();
    await action("Machines");
    await panel.locator("img").waitFor();
    const machineImage = await panel.locator("img").getAttribute("srcset");
    await page.emulateMedia({colorScheme:"dark"});
    await page.waitForFunction(src => document.querySelector("#cam-panel img").srcset !== src, machineImage);
    await page.emulateMedia({colorScheme:"light"});
    await page.waitForFunction(src => document.querySelector("#cam-panel img").srcset === src, machineImage);
    await click("Duplicate");
    assert.equal(await panel.getByLabel("Name",{exact:true}).isEnabled(),true);
    await click("Close");
    await page.evaluate(()=>{
      const view=window.camView;
      view.restoreView({...view.captureView(),position:[90,-60,90],target:[20,15,5],span:90,zoom:1});
    });
    await action("New setup");
    await panel.getByLabel("Body 1", {exact:true}).waitFor();
    assert.equal(await panel.locator(".actions").evaluate(el => el.offsetHeight), 52);
    const tabs = await panel.locator(".cam-body > .cam-strip button").evaluateAll(buttons => buttons.map(b => b.offsetTop));
    assert.equal(new Set(tabs).size, 1);
    await click("Collapse tool window");
    assert.ok(await panel.locator(".cam-body").isHidden());
    await click("Expand tool window");
    await click("Stock");
    await panel.getByLabel("Sides", {exact:true}).fill("4 mm / 2");
    await panel.getByLabel("Top", {exact:true}).focus();
    await page.waitForFunction(() => document.querySelector("#cam-panel textarea").value === "2 mm");
    await panel.getByLabel("Sides", {exact:true}).focus();
    assert.equal(await panel.getByLabel("Sides", {exact:true}).inputValue(), "4 mm / 2");
    await click("Axes");
    assert.equal(await panel.locator(".cam-zero button").count(), 9);
    await panel.getByRole("button",{name:"Pick stock zero 0.5, 0.5, 1",exact:true}).click();
    assert.equal(await panel.locator(".cam-zero button").nth(4).getAttribute("aria-pressed"),"true");
    if (process.env.PAMATCAD_TEST_REPORT_DIR)
      await page.screenshot({path:resolve(process.env.PAMATCAD_TEST_REPORT_DIR,"cam-setup.png")});
    await click("Save setup");
    await page.locator("#cam-tree").getByText("Setup 1", { exact: true }).waitFor();
    const point = await page.evaluate(async () => {
      const view = window.camView;
      view.restoreView({ ...view.captureView(), position: [90, -60, 90], target: [20, 15, 5], span: 90, zoom: 1 });
      await new Promise(requestAnimationFrame);
      const bounds = document.querySelector("#model-canvas").getBoundingClientRect();
      view.camera.updateMatrixWorld();
      const p = view.camera.position.clone().set(22, 16, 10).project(view.camera);
      return [bounds.x + ((p.x + 1) * bounds.width) / 2, bounds.y + ((1 - p.y) * bounds.height) / 2];
    });
    await page.mouse.click(...point);
    await action("Pocket");
    await click("Save and generate");
    await page.waitForFunction(() => document.querySelector("#cam-message")?.textContent.includes("path"));
    await action("Tool library");
    await panel.getByLabel("Feed (mm/min)", { exact: true }).fill("750");
    await click("Save");
    await page.locator(".cam-step button.warning").waitFor();
    await action("Generate G-code");
    await click("Generate");
    assert.match(await panel.locator("textarea").inputValue(), /F600\b/);
    await click("Close");
    await action("Simulate");
    assert.equal(await panel.getByLabel("Playback").inputValue(), "1");
    assert.equal(await panel.getByLabel("Simulation time").inputValue(), "0");
    await click("Play");
    await page.waitForFunction(() => +document.querySelector("#cam-panel input[type=range]").value > 0);
    await click("Pause");
    await panel.getByLabel("Simulation time").evaluate((el) => {
      el.value = el.max;
      el.dispatchEvent(new Event("input"));
    });
    const heights = await page.evaluate(() => {
      const stock = window.camView.camLayer.children[0].children.find((o) => o.isInstancedMesh);
      return Array.from(stock.instanceMatrix.array).filter((_, i) => i % 16 === 10);
    });
    assert.equal(Math.min(...heights), 9);
    const time = await panel.getByLabel("Simulation time").inputValue();
    assert.deepEqual(await page.evaluate(async () => {
      const {editorTheme,lightTheme} = await import("/src/theme.ts");
      const layer=window.camView.camLayer.children[0];
      const stock=layer.children.find(o=>o.isInstancedMesh);
      const path=layer.children.find(o=>o.renderOrder===10);
      const colors=path.geometry.attributes.color;
      const before=colors.version;
      editorTheme.set({...lightTheme,colors:{...lightTheme.colors,camSimulation:"#a12345",camCut:"#123443"}});
      const result=[layer===window.camView.camLayer.children[0],stock.material.color.getHexString(),colors.version>before];
      editorTheme.set(lightTheme);
      return result;
    }),[true,"a12345",true]);
    assert.equal(await panel.getByLabel("Simulation time").inputValue(),time);
    if (process.env.PAMATCAD_TEST_REPORT_DIR)
      await page.screenshot({ path: resolve(process.env.PAMATCAD_TEST_REPORT_DIR, "cam-simulation.png") });
    await click("Close");
    await page.locator(".cam-step button.warning").dblclick();
    await click("Update from library");
    await click("Save and generate");
    await panel.waitFor({state:"detached"});
    await page.waitForFunction(() => document.querySelector("#cam-message")?.textContent.includes("path"));
    assert.equal(await page.locator(".cam-step button.warning").count(), 0);
    await action("Generate G-code");
    await click("Generate");
    assert.match(await panel.locator("textarea").inputValue(), /F750\b/);
    await click("Close");
    await action("Posts");
    await click("Duplicate");
    await panel.getByLabel("JavaScript source").fill('function post(p){return [{name:"test.nc",content:p.paths[0].name}]}');
    await click("Test");
    await panel.locator("textarea[readonly]").waitFor();
    assert.equal(await panel.locator("textarea[readonly]").inputValue(),"Pocket");
    await panel.getByLabel("Split on tool change").uncheck();
    const [download]=await Promise.all([page.waitForEvent("download"),click("Download")]);
    const chunks=[];
    for await(const chunk of await download.createReadStream())chunks.push(chunk);
    await click("Save");
    await action("Posts");
    await panel.locator("input[type=file]").setInputFiles({
      name:"custom.js",mimeType:"text/javascript",buffer:Buffer.concat(chunks)
    });
    await page.waitForFunction(()=>document.querySelector("#cam-panel textarea").value.includes("test.nc"));
    assert.equal(await panel.getByLabel("Split on tool change").isChecked(),false);
    await click("Close");
    assert.deepEqual(errors, []);
  } catch (error) {
    console.error(
      errors,
      await page.locator("#cam-tree").textContent(),
      await page.locator("#cam-panel").allTextContents(),
    );
    await page.screenshot({ path: "/private/tmp/pamatcad-cam-ui.png" });
    throw error;
  } finally {
    await page.close();
    await server.close();
  }
}
