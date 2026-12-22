import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { slotPlate } from "../support/fillet.ts";

const require = createRequire(resolve("apps/editor/package.json"));
const { createServer } = await import(require.resolve("vite"));

export async function testOffsetFaceEditor(browser) {
  const server = await createServer({
    root: resolve("apps/editor"), configFile: resolve("apps/editor/vite.config.ts"), mode: "web",
    server: {host: "127.0.0.1", port: 0, watch: null, hmr: false}, logLevel: "error",
  });
  await server.listen();
  const context = await browser.newContext({viewport: {width: 1440, height: 1000}});
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", error => errors.push(String(error)));
  try {
    await page.goto("http://127.0.0.1:" + server.httpServer.address().port);
    await page.waitForFunction(() => !document.querySelector("#new-sketch").disabled);
    await page.evaluate(async () => {
      const { Viewport } = await import("/src/viewport.ts");
      const original = Viewport.prototype.setSketches;
      Viewport.prototype.setSketches = function (...args) {
        window.offsetViewport = this;
        return original.apply(this, args);
      };
    });
    let serial = 0;
    async function run(source) {
      if (await page.locator("#output-dock").isHidden()) await page.locator("#toggle-output").click();
      const marker = "offset-" + ++serial;
      await page.locator("#js").fill(`return {marker:${JSON.stringify(marker)},value:await(async()=>{${source}})()}`);
      await page.locator("#js").press("Enter");
      await page.waitForFunction(marker => !document.querySelector("#js").disabled
        && document.querySelector("#console-output").lastElementChild?.textContent.includes(marker), marker);
      return JSON.parse(await page.locator("#console-output > :last-child").textContent()).value;
    }
    async function ready() {
      try {
        await page.waitForFunction(() => !document.querySelector("#apply")?.disabled
          && document.querySelector("#progress").hidden && !!document.querySelector("#offset-distance"));
      } catch (error) {
        const state = await page.evaluate(() => ({
          error: document.querySelector("#offset-error")?.textContent,
          status: document.querySelector("#status")?.textContent,
          hover: window.offsetViewport.hover,
          selection: window.offsetViewport.selection,
        }));
        throw new Error("OffsetFace editor state " + JSON.stringify(state), {cause: error});
      }
    }
    async function pick(world, kind) {
      const point = await page.evaluate(async world => {
        await new Promise(requestAnimationFrame);
        await new Promise(requestAnimationFrame);
        const view = window.offsetViewport;
        const bounds = document.querySelector("#model-canvas").getBoundingClientRect();
        view.camera.updateMatrixWorld();
        const projected = view.camera.position.clone().set(...world).project(view.camera);
        return {x: bounds.x + (projected.x + 1) * bounds.width / 2, y: bounds.y + (1 - projected.y) * bounds.height / 2};
      }, world);
      await page.mouse.move(point.x, point.y);
      await page.waitForFunction(expected => window.offsetViewport.hover?.kind === expected, kind);
      await page.mouse.click(point.x, point.y);
    }
    await run('const s=await scene.sketches.create(scene.construction.builtin.planes.xy);await s.primitives.add("rectangle",{from:[0,0],to:[10,10]});await s.complete();await core.solid.extrude(await s.regions.only(),{length1:10});await scene.parameters.add({name:"wall",unit:"mm",formula:"4"});');
    await page.locator("#toggle-output").click();
    await page.evaluate(() => {
      const view=window.offsetViewport;
      view.restoreView({...view.captureView(),position:[24,-32,23],target:[5,5,5],span:30,zoom:1});
    });
    const tool=page.locator("#offsetFace");
    assert.equal(await tool.evaluate(b=>b.nextElementSibling.id),"splitBody");
    assert.equal(await tool.evaluate(b=>b.nextElementSibling.nextElementSibling.id),"boolean");
    assert.equal(await tool.evaluate(b=>b.nextElementSibling.nextElementSibling.nextElementSibling.id),"pattern-move");
    await tool.hover();
    await page.waitForFunction(()=>{
      const image=document.querySelector("#ui-tooltip img");
      return image && !image.hidden && image.complete && image.naturalWidth===512;
    });
    const tip=page.getByRole("tooltip");
    assert.match(await tip.locator(".ui-tooltip-description").textContent(),/narrows holes/);
    if(process.env.PAMATCAD_TEST_REPORT_DIR){
      await tip.screenshot({path:resolve(process.env.PAMATCAD_TEST_REPORT_DIR,"offset-face-tooltip.png")});
      await tool.screenshot({path:resolve(process.env.PAMATCAD_TEST_REPORT_DIR,"offset-face-ribbon.png")});
    }
    await tool.click();
    assert.ok(await page.locator("#apply").isDisabled());
    await pick([5,5,10],"face");await ready();
    const axis=page.locator('[data-handle="offset-distance"] .edge-axis');
    const [from,to]=await axis.evaluate(async node=>{
      await new Promise(resolve=>requestAnimationFrame(resolve));
      return [0,80].map(y=>{
        const p=new DOMPoint(0,y).matrixTransform(node.getScreenCTM());return [p.x,p.y];
      });
    });
    await page.mouse.move(...from);await page.mouse.down();await page.mouse.move(...to,{steps:8});await page.mouse.up();await ready();
    assert.ok(parseFloat(await page.locator("#offset-distance").inputValue())<0);
    assert.equal(await page.locator("#offset-canvas-distance").inputValue(),await page.locator("#offset-distance").inputValue());
    assert.ok(await axis.evaluate(node=>node.getScreenCTM().d<0));
    await page.locator("#offset-distance").fill("wall / 2");await ready();
    // Pick the newly extended strip, outside the height of the input box.
    await pick([10,5,11],"face");await ready();
    assert.match(await page.locator("#pick-faces").textContent(),/2 items/);
    await page.locator("#apply").click();
    await page.waitForFunction(()=>document.querySelector("#tool-panel").hidden);
    assert.equal(await page.locator(".edge-grip,.edge-field").count(),0);
    const volume='return (await (await scene.bodies.get((await scene.bodies.all())[0].id)).properties()).volume.value;';
    assert.ok(Math.abs((await run(volume))-1440)<1e-6);
    await page.locator("#toggle-output").click();
    await page.getByRole("button",{name:"Offset Face 1 timeline feature",exact:true}).click({button:"right"});
    await page.getByRole("menuitem",{name:"Edit",exact:true}).click();await ready();
    await page.locator("#offset-distance").fill("-1");await ready();
    assert.equal(parseFloat(await page.locator("#offset-canvas-distance").inputValue()),-1);
    await page.locator("#apply").click();
    await page.waitForFunction(()=>document.querySelector("#tool-panel").hidden);
    assert.ok(Math.abs((await run(volume))-810)<1e-6);

    const archive=await run(`const fixture=await (${slotPlate.toString()})(core);const file=(await fixture.scene.save()).file.base64;await fixture.scene.close();return file;`);
    await page.locator("#toggle-output").click();
    const chooser=page.waitForEvent("filechooser");
    await page.evaluate(()=>document.getElementById("menu-upload").click());
    await(await chooser).setFiles({name:"offset-slot.pamatcad",mimeType:"application/octet-stream",buffer:Buffer.from(archive,"base64")});
    await page.waitForFunction(()=>window.offsetViewport.bodies.children[0]?.proxy.faces.length===10 && document.querySelector("#progress").hidden);
    await page.evaluate(()=>{
      const view=window.offsetViewport;
      view.restoreView({...view.captureView(),position:[-45,-40,85],target:[-6,0,2.5],span:32,zoom:1});
    });
    await tool.click();
    await page.locator("#offset-distance").fill("1 mm");
    await pick([-4.949952036,-2.5,4],"face");await ready();
    // Pick the rounded end on the narrowed preview, then reverse the drag.
    const end=[-7.949952036,3.054273483,4];
    await pick(end,"face");await ready();
    assert.match(await page.locator("#pick-faces").textContent(),/2 items/);
    const [start,back]=await axis.evaluate(node=>[0,65].map(y=>{
      const p=new DOMPoint(0,y).matrixTransform(node.getScreenCTM());return [p.x,p.y];
    }));
    await page.mouse.move(...start);await page.mouse.down();
    await page.mouse.move(...back,{steps:8});await ready();
    assert.ok(parseFloat(await page.locator("#offset-distance").inputValue())<0);
    await page.mouse.move(...start,{steps:8});await page.mouse.up();await ready();
    assert.equal(parseFloat(await page.locator("#offset-distance").inputValue()),1);
    const top=[0,0,5];
    for(const [point,count,height] of [[top,3,6],[top,2,5],[end,1,5],[end,2,5],[end,1,5]]){
      await pick(point,"face");await ready();
      assert.equal(await page.evaluate(()=>window.offsetViewport.selection.length),count);
      const [width,z]=await page.evaluate(()=>{
        const proxy=window.offsetViewport.preview.children[0].proxy;
        const xs=proxy.vertices.filter(v=>Math.abs(v.position[1])<4).map(v=>v.position[0]);
        return [Math.max(...xs)-Math.min(...xs),Math.max(...proxy.vertices.map(v=>v.position[2]))];
      });
      assert.ok(Math.abs(width-4)<1e-6);
      assert.equal(z,height);
    }
    const original=await page.evaluate(()=>window.offsetViewport.bodies.children[0].proxy.revision);
    await page.locator("#apply").click();
    await page.waitForFunction(revision=>document.querySelector("#tool-panel").hidden &&
      window.offsetViewport.bodies.children[0]?.proxy.revision!==revision && document.querySelector("#progress").hidden,original);
    assert.equal(await page.evaluate(()=>{
      const proxy=window.offsetViewport.bodies.children[0].proxy;
      return proxy.vertices.filter(v=>Math.abs(v.position[0]+5.949952036)<1e-6).length;
    }),4);
    assert.deepEqual(errors,[]);
  } finally {await context.close();await server.close();}
}
