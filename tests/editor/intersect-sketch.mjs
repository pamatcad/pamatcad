import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { resolve } from "node:path";

const require = createRequire(resolve("apps/editor/package.json"));
const { createServer } = await import(require.resolve("vite"));

export async function testIntersectSketch(browser) {
  const server = await createServer({
    root:resolve("apps/editor"),configFile:resolve("apps/editor/vite.config.ts"),mode:"web",
    server:{host:"127.0.0.1",port:0,watch:null,hmr:false},logLevel:"error",
  });
  await server.listen();
  const page = await browser.newPage({viewport:{width:1600,height:1000}});
  page.setDefaultTimeout(7500);
  const errors = [];
  page.on("pageerror",error=>errors.push(String(error)));
  try {
    await page.goto("http://127.0.0.1:"+server.httpServer.address().port);
    await page.waitForFunction(()=>!document.querySelector("#new-sketch").disabled);
    await page.evaluate(async()=>{
      const {Viewport} = await import("/src/viewport.ts");
      const original = Viewport.prototype.setSketches;
      Viewport.prototype.setSketches = function(...args) {
        window.intersectionView = this;
        return original.apply(this,args);
      };
    });
    if (await page.locator("#output-dock").isHidden()) await page.locator("#toggle-output").click();
    await page.locator("#js").fill(`
      const {xy,xz,yz}=scene.construction.builtin.planes;
      for(const [plane,y] of [[xy,2],[xz,3]]) {
        const s=await scene.sketches.create(plane);
        await s.primitives.add("line",{from:[0,y],to:[10,y]}); await s.complete();
      }
      const profile=await scene.sketches.create(yz);
      await profile.primitives.add("circle",{center:[2,3],diameter:2}); await profile.complete();
      return "intersection ready";`);
    await page.locator("#js").press("Enter");
    await page.waitForFunction(()=>document.querySelector("#console-output > :last-child")?.textContent==="intersection ready" && !document.querySelector("#js").disabled);
    await page.locator("#toggle-output").click();
    await page.evaluate(()=>{
      const view=window.intersectionView;
      view.restoreView({...view.captureView(),position:[15,-32,45],target:[5,2,2],span:22,zoom:1});
    });
    const row=name=>page.locator("#object-list").getByRole("button",{name,exact:true});
    const pick=async world=>{
      await page.locator("#progress").waitFor({state:"hidden"});
      const [x,y]=await page.evaluate(async p=>{
        await new Promise(requestAnimationFrame);
        return window.intersectionView.projectToClient(p);
      },world);
      await page.mouse.click(x,y);
    };
    const bench=async name=>{
      await page.locator("#workbench").click();
      await page.getByRole("menuitemradio",{name,exact:true}).click();
    };
    const ready=async()=>{
      await page.waitForFunction(()=>document.querySelector("#intersect-error")?.textContent || document.querySelector("#apply")?.disabled===false);
      assert.equal(await page.locator("#intersect-error").textContent(),"");
      assert.ok(await page.evaluate(()=>window.intersectionView.draft.children.length>0));
    };
    const apply=async()=>{
      await page.locator("#apply").click();
      await page.locator("#tool-panel").waitFor({state:"hidden"});
      await page.locator("#progress").waitFor({state:"hidden"});
    };
    await bench("Sketch");
    const command=page.locator("#intersectSketch");
    assert.equal(await command.getAttribute("aria-label"),"Intersect Sketch");
    await command.click();
    await pick([5,2,0]); await pick([5,0,3]); await ready();
    assert.match(await page.locator("#pick-intersect-first").textContent(),/Curve 1/);
    await page.locator("#cancel").click();
    await page.locator("#tool-panel").waitFor({state:"hidden"});
    assert.equal(await page.evaluate(()=>window.intersectionView.draft.children.length),0);
    await page.locator("#sketches-tab").click();
    await row("Sketch 1").click();
    await command.click(); await row("Sketch 2").click(); await ready();
    assert.ok(await page.locator("#intersect-hide").isChecked());
    await apply();
    await row("Show Sketch 1").waitFor(); await row("Show Sketch 2").waitFor();
    await row("Hide 3D Sketch 4").waitFor();
    await page.locator(".timeline-toolbar").getByRole("button",{name:"Undo",exact:true}).click();
    await row("3D Sketch 4").waitFor({state:"hidden"});
    await page.locator(".timeline-toolbar").getByRole("button",{name:"Redo",exact:true}).click();
    await row("3D Sketch 4").waitFor();
    await page.locator(".timeline-feature").last().click({button:"right"});
    await page.getByRole("menuitem",{name:"Edit",exact:true}).click();
    await ready(); await apply();
    await bench("Solid"); await row("Sketch 3").click(); await page.locator("#sweep").click();
    await page.locator("#pick-path").click(); await pick([5,2,3]);
    await page.waitForFunction(()=>document.querySelector("#apply")?.disabled===false);
    await page.locator("#clear-path").click();
    await row("3D Sketch 4").click(); await apply();
    await row("Body 1").waitFor();
    assert.deepEqual(errors,[]);
    console.log("Intersect Sketch: curve picks, preview, Cancel, visibility, undo/redo, Edit and Sweep passed");
  } catch (error) {
    console.error(errors,await page.locator("#status").textContent(),await page.locator("#tool-panel").innerText());
    throw error;
  } finally { await page.close(); await server.close(); }
}
