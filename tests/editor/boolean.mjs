import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { resolve } from "node:path";

const require = createRequire(resolve("apps/editor/package.json"));
const { createServer } = await import(require.resolve("vite"));

export async function testBoolean(browser) {
  const server = await createServer({
    root:resolve("apps/editor"),configFile:resolve("apps/editor/vite.config.ts"),mode:"web",
    server:{host:"127.0.0.1",port:0,watch:null,hmr:false},logLevel:"error",
  });
  await server.listen();
  const page = await browser.newPage({viewport:{width:1600,height:1000}});
  const errors = [];
  page.on("pageerror",error=>errors.push(String(error)));
  try {
    await page.goto("http://127.0.0.1:"+server.httpServer.address().port);
    await page.waitForFunction(()=>!document.querySelector("#new-sketch").disabled);
    await page.evaluate(async()=>{
      const {Viewport} = await import("/src/viewport.ts");
      const original = Viewport.prototype.setSketches;
      Viewport.prototype.setSketches = function(...args) {
        window.booleanView = this;
        return original.apply(this,args);
      };
    });
    if (await page.locator("#output-dock").isHidden()) await page.locator("#toggle-output").click();
    await page.locator("#js").fill(`
      for (const [x,x2] of [[0,10],[7,14],[-4,2]]) {
        const s=await scene.sketches.create(scene.construction.builtin.planes.xy);
        await s.primitives.add("rectangle",{from:[x,0],to:[x2,10]});
        await s.complete();
        await core.solid.extrude(await s.regions.only(),{length1:10,mode:"newBody"});
      }
      return "boolean fixture ready";
    `);
    await page.locator("#js").press("Enter");
    await page.waitForFunction(()=>document.querySelector("#console-output > :last-child")?.textContent==="boolean fixture ready" && !document.querySelector("#js").disabled);
    await page.locator("#toggle-output").click();
    await page.evaluate(()=>{
      const view=window.booleanView;
      view.restoreView({...view.captureView(),position:[14,-32,45],target:[5,5,5],span:30,zoom:1});
    });
    const pick=async world=>{
      await page.locator("#progress").waitFor({state:"hidden"});
      const point=await page.evaluate(async world=>{
        await new Promise(requestAnimationFrame);
        const view=window.booleanView;
        const bounds=document.querySelector("#model-canvas").getBoundingClientRect();
        view.camera.updateMatrixWorld();
        const p=view.camera.position.clone().set(...world).project(view.camera);
        return [bounds.x+(p.x+1)*bounds.width/2,bounds.y+(1-p.y)*bounds.height/2];
      },world);
      await page.mouse.click(...point);
    };
    const ready=async()=>{
      await page.waitForFunction(()=>document.querySelector("#boolean-error")?.textContent || document.querySelector("#apply")?.disabled===false);
      assert.equal(await page.locator("#boolean-error").textContent(),"");
    };
    const command=page.locator("#boolean"), apply=page.locator("#apply");
    const main=page.locator("#pick-boolean-main"), tools=page.locator("#pick-boolean-tools");
    const keep=page.locator("#boolean-keep");
    const mode=name=>page.locator(`[data-boolean-mode="${name}"]`);
    const body=index=>page.locator("#browser-content").getByRole("button",{name:"Body "+index,exact:true});
    await command.hover();
    const image=page.getByRole("img",{name:"Boolean illustration"});
    await image.waitFor();
    assert.equal(await image.evaluate(async img=>{await img.decode(); return img.naturalWidth;}),512);
    assert.match(await page.locator(".ui-tooltip-description").textContent(),/Join solids.*cut.*shared volume/);
    if (process.env.PAMATCAD_TEST_REPORT_DIR)
      await page.locator("#ui-tooltip").screenshot({path:resolve(process.env.PAMATCAD_TEST_REPORT_DIR,"boolean-tooltip.png")});

    await command.click();
    assert.equal(await main.getAttribute("aria-pressed"),"true");
    assert.equal(await mode("join").getAttribute("aria-pressed"),"true");
    assert.ok(!await keep.isChecked() && await apply.isDisabled());
    await pick([5,5,10]);
    await page.locator('#pick-boolean-tools[aria-pressed="true"]').waitFor();
    assert.match(await main.textContent(),/Body 1/);
    await pick([12,5,10]); await ready();
    assert.match(await tools.textContent(),/Body 2/);
    await pick([12,5,10]);
    await page.locator("#clear-boolean-tools:disabled").waitFor();
    assert.ok(await apply.isDisabled());
    await page.getByRole("tab",{name:"Bodies",exact:true}).click();
    await body(2).click(); await ready();
    await page.locator("#cancel").click();
    await page.locator("#tool-panel").waitFor({state:"hidden"});
    await page.locator("#progress").waitFor({state:"hidden"});
    await body(3).waitFor();
    assert.equal(await page.getByRole("button",{name:"Boolean 1 timeline feature"}).count(),0);
    assert.ok(await page.evaluate(()=>window.booleanView.bodies.children.every(s=>!s.userData.booleanTool)));
    await command.click(); await ready();
    assert.match(await main.textContent(),/Body 1/);
    assert.match(await tools.textContent(),/Body 2/);
    await body(3).click(); await ready();
    assert.match(await tools.textContent(),/2 bodies selected/);
    await mode("cut").click(); await ready();
    assert.equal(await page.evaluate(()=>window.booleanView.preview.children.length),1);
    await mode("intersect").click(); await ready();
    assert.equal(await page.evaluate(()=>window.booleanView.preview.children.length),2);
    await keep.check(); await ready();
    if (process.env.PAMATCAD_TEST_REPORT_DIR)
      await page.locator("#tool-panel").screenshot({path:resolve(process.env.PAMATCAD_TEST_REPORT_DIR,"boolean-panel.png")});
    await apply.click();
    const entry=page.getByRole("button",{name:"Boolean 1 timeline feature"});
    await entry.waitFor();
    await body(4).waitFor();
    await page.locator("#progress").waitFor({state:"hidden"});
    await body(1).click();
    await command.click();
    assert.match(await main.textContent(),/Body 1/);
    await page.locator("#cancel").click();
    await page.locator("#tool-panel").waitFor({state:"hidden"});
    await page.locator("#progress").waitFor({state:"hidden"});
    await body(4).waitFor();
    await entry.click({button:"right"});
    await page.getByRole("menuitem",{name:"Edit",exact:true}).click();
    await page.locator("#tool-panel h2").filter({hasText:"Edit"}).waitFor();
    await ready();
    assert.match(await tools.textContent(),/2 bodies selected/);
    assert.equal(await mode("intersect").getAttribute("aria-pressed"),"true");
    assert.ok(await keep.isChecked());
    await keep.uncheck(); await ready();
    await mode("cut").click(); await ready();
    await apply.click();
    await page.locator("#tool-panel").waitFor({state:"hidden"});
    await body(2).waitFor({state:"detached"});
    await body(1).waitFor();
    assert.ok(await command.isDisabled());
    assert.equal(await entry.count(),1);
    assert.deepEqual(errors,[]);
  } catch (error) {
    console.error(await page.evaluate(()=>({status:document.querySelector("#status")?.textContent,
      error:document.querySelector("#boolean-error")?.textContent,filter:window.booleanView?.filter,
      selection:window.booleanView?.selection})),errors);
    throw error;
  } finally {await page.close();await server.close();}
}
