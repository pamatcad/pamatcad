import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { resolve } from "node:path";

const require = createRequire(resolve("apps/editor/package.json"));
const { createServer } = await import(require.resolve("vite"));

export async function testShellEditor(browser) {
  const server = await createServer({
    root:resolve("apps/editor"),configFile:resolve("apps/editor/vite.config.ts"),mode:"web",
    server:{host:"127.0.0.1",port:0,watch:null,hmr:false},logLevel:"error",
  });
  await server.listen();
  const page = await browser.newPage({viewport:{width:1440,height:1000}});
  const errors = [];
  page.on("pageerror",error=>errors.push(String(error)));
  try {
    await page.goto("http://127.0.0.1:"+server.httpServer.address().port);
    await page.waitForFunction(()=>!document.querySelector("#new-sketch").disabled);
    await page.evaluate(async()=>{
      const {Viewport} = await import("/src/viewport.ts");
      const original = Viewport.prototype.setSketches;
      Viewport.prototype.setSketches = function(...args) {
        window.shellView = this;
        return original.apply(this,args);
      };
    });
    if (await page.locator("#output-dock").isHidden()) await page.locator("#toggle-output").click();
    await page.locator("#js").fill(`
      for (const x of [0,16]) {
        const s=await scene.sketches.create(scene.construction.builtin.planes.xy);
        await s.primitives.add("rectangle",{from:[x,0],to:[x+10,10]});
        await s.complete();
        await core.solid.extrude(await s.regions.only(),{length1:10});
      }
      return "shell fixture ready";
    `);
    await page.locator("#js").press("Enter");
    await page.waitForFunction(()=>document.querySelector("#console-output > :last-child")?.textContent==="shell fixture ready" && !document.querySelector("#js").disabled);
    await page.locator("#toggle-output").click();
    await page.evaluate(()=>{
      const view=window.shellView;
      view.restoreView({...view.captureView(),position:[32,-35,32],target:[13,5,5],span:40,zoom:1});
    });
    const pick=async world=>{
      const point=await page.evaluate(async world=>{
        await new Promise(requestAnimationFrame);
        const view=window.shellView;
        const bounds=document.querySelector("#model-canvas").getBoundingClientRect();
        view.camera.updateMatrixWorld();
        const p=view.camera.position.clone().set(...world).project(view.camera);
        return [bounds.x+(p.x+1)*bounds.width/2,bounds.y+(1-p.y)*bounds.height/2];
      },world);
      await page.mouse.click(...point);
    };
    const ready=async()=>{
      await page.waitForFunction(()=>document.querySelector("#shell-error")?.textContent || document.querySelector("#apply")?.disabled===false);
      assert.equal(await page.locator("#shell-error").textContent(),"");
    };
    const tool=page.locator("#shell");
    await tool.hover();
    await page.getByRole("img",{name:"Shell illustration"}).waitFor();
    assert.match(await page.locator(".ui-tooltip-description").textContent(),/Hollow a solid/);
    if (process.env.PAMATCAD_TEST_REPORT_DIR)
      await page.locator("#ui-tooltip").screenshot({path:resolve(process.env.PAMATCAD_TEST_REPORT_DIR,"shell-tooltip.png")});
    await tool.click();
    assert.ok(await page.locator("#apply").isDisabled());
    const bodyPick=page.locator("#pick-shell-body"), facePick=page.locator("#pick-shell-faces");
    const highlight=button=>button.evaluate(e=>{
      const style=getComputedStyle(e);
      return [style.outlineStyle,style.outlineWidth,style.backgroundColor];
    });
    const active=await highlight(bodyPick);
    assert.deepEqual(active.slice(0,2),["solid","2px"]);
    await pick([5,5,10]);
    await page.locator('#pick-shell-faces[aria-pressed="true"]').waitFor();
    assert.deepEqual(await highlight(facePick),active);
    assert.notEqual((await highlight(bodyPick))[2],active[2]);
    await pick([21,5,10]);
    assert.ok(await page.locator("#apply").isDisabled());
    await pick([5,5,10]); await ready();
    assert.equal(await page.locator(".edge-grip").count(),1);
    await page.locator("#shell-thickness-canvas").fill("1.5 mm");await ready();
    assert.equal(await page.locator("#shell-thickness").inputValue(),"1.5 mm");
    await page.locator("#shell-thickness-canvas").fill("2 mm");await ready();
    const label=await page.locator("#pick-shell-faces").textContent();
    assert.match(label,/Face .*Body 1/);
    assert.deepEqual(await highlight(facePick),active);
    await bodyPick.click();
    assert.deepEqual(await highlight(bodyPick),active);
    assert.equal((await highlight(facePick))[0],"none");
    await facePick.click();
    const thickness=page.locator("#shell-thickness");
    await thickness.click();
    assert.equal(await thickness.evaluate(e=>e.value.slice(e.selectionStart,e.selectionEnd)),await thickness.inputValue());
    assert.deepEqual(await highlight(facePick),active);
    await thickness.click({position:{x:12,y:12}});
    assert.ok(await thickness.evaluate(e=>e.selectionStart===e.selectionEnd));
    await page.locator("#shell-hollow").check(); await ready();
    assert.ok(await page.locator("#shell-openings").isHidden());
    assert.ok(await page.locator("#pick-shell-body").isVisible());
    await page.locator("#shell-hollow").uncheck(); await ready();
    assert.equal(await page.locator("#pick-shell-faces").textContent(),label);
    const internal=page.locator("#shell-internal-fillet"),external=page.locator("#shell-external-fillet");
    const innerRadius=page.locator("#shell-internal-radius"),outerRadius=page.locator("#shell-external-radius");
    assert.ok(await innerRadius.isDisabled() && await outerRadius.isDisabled());
    await internal.check(); await ready();
    await innerRadius.fill("1.25 mm"); await ready();
    assert.equal(await page.locator("#shell-corners").count(),0);
    if (process.env.PAMATCAD_TEST_REPORT_DIR)
      await page.screenshot({path:resolve(process.env.PAMATCAD_TEST_REPORT_DIR,"shell-inner.png")});
    await external.check(); await ready();
    await outerRadius.fill("1.75 mm"); await ready();
    if (process.env.PAMATCAD_TEST_REPORT_DIR)
      await page.screenshot({path:resolve(process.env.PAMATCAD_TEST_REPORT_DIR,"shell-combined.png")});
    await internal.uncheck(); await ready();
    assert.ok(await innerRadius.isDisabled() && await outerRadius.isEnabled());
    await external.uncheck(); await ready();
    await page.locator("#shell-walls summary").click();
    await page.locator("#pick-shell-walls").click();
    await pick([5,0,5]);
    await page.locator("#shell-wall-list textarea").first().fill("1 mm"); await ready();
    assert.equal(await page.locator(".edge-grip").count(),2);
    assert.equal(parseFloat(await page.locator('.edge-field textarea[id^="shell-wall-"]').inputValue()),1);
    if (process.env.PAMATCAD_TEST_REPORT_DIR)
      await page.screenshot({path:resolve(process.env.PAMATCAD_TEST_REPORT_DIR,"shell-open.png")});
    await page.locator("#shell-wall-list h4 button").click();
    assert.equal(await page.locator("#shell-wall-list textarea").count(),0);
    await ready();
    await pick([5,0,5]); await ready();
    assert.equal(await page.locator("#shell-wall-list textarea").count(),2);
    await page.locator("#pick-shell-body").click();
    await pick([21,5,10]);
    assert.equal(await page.locator("#shell-wall-list textarea").count(),0);
    assert.ok(await page.locator("#clear-shell-faces").isDisabled());
    assert.ok(await page.locator("#apply").isDisabled());
    await page.locator("#shell-hollow").check(); await ready();
    await page.locator("#shell-direction").selectOption("both");
    await thickness.focus();
    await page.keyboard.press("Tab");
    assert.ok(await page.locator("#shell-outside").evaluate(e=>
      document.activeElement===e && e.selectionStart===0 && e.selectionEnd===e.value.length));
    await page.locator("#shell-outside").fill("1.5 mm"); await ready();
    const directions=await page.locator(".edge-grip .edge-axis").evaluateAll(async nodes=>{
      await new Promise(resolve=>requestAnimationFrame(resolve));
      return nodes.map(node=>node.getScreenCTM()).map(m=>[m.c,m.d]);
    });
    assert.equal(directions.length,2);
    assert.ok(directions[0][0]*directions[1][0]+directions[0][1]*directions[1][1]<-.99);
    await internal.check(); await ready();
    await external.check(); await ready();
    if (process.env.PAMATCAD_TEST_REPORT_DIR)
      await page.locator("#tool-panel").screenshot({path:resolve(process.env.PAMATCAD_TEST_REPORT_DIR,"shell-panel.png")});
    await page.locator("#apply").click();
    const entry=page.getByRole("button",{name:"Shell 1 timeline feature",exact:true});
    await entry.click({button:"right"});
    await page.getByRole("menuitem",{name:"Edit",exact:true}).click();
    await ready();
    assert.ok(await page.locator("#shell-hollow").isChecked());
    assert.ok(await page.locator("#shell-openings").isHidden());
    assert.match(await page.locator("#pick-shell-body").textContent(),/Body 2/);
    assert.equal(await page.locator("#shell-direction").inputValue(),"both");
    assert.equal(parseFloat(await page.locator("#shell-outside-canvas").inputValue()),1.5);
    assert.match(await page.locator("#shell-outside").inputValue(),/1\.5/);
    assert.ok(await internal.isChecked() && await external.isChecked());
    assert.match(await innerRadius.inputValue(),/1\.25/);
    assert.match(await outerRadius.inputValue(),/1\.75/);
    await page.locator("#cancel").click();
    await page.locator("#tool-panel").waitFor({state:"hidden"});
    assert.equal(await page.locator(".edge-field,.edge-grip").count(),0);
    assert.equal(await entry.count(),1);

    // Older Rounded shells must keep their join mode through a UI edit.
    await page.locator("#toggle-output").click();
    await page.locator("#js").fill(`
      const [body]=await scene.bodies.all();
      await core.solid.shell({body,hollow:true,direction:"outside",thickness:1,corners:"rounded"});
      return "rounded shell ready";
    `);
    await page.locator("#js").press("Enter");
    await page.waitForFunction(()=>document.querySelector("#console-output > :last-child")?.textContent==="rounded shell ready" && !document.querySelector("#js").disabled);
    await page.getByRole("button",{name:"Shell 2 timeline feature",exact:true}).click({button:"right"});
    await page.getByRole("menuitem",{name:"Edit",exact:true}).click();
    await ready();
    await page.locator("#shell-thickness").fill("1.5 mm"); await ready();
    await page.locator("#apply").click();
    await page.locator("#tool-panel").waitFor({state:"hidden"});
    await page.locator("#js").fill(`
      const last=(await scene.timeline.list()).at(-1);
      return "edited joins "+(await scene.features.get(last.id)).operation.inputs.corners;
    `);
    await page.locator("#js").press("Enter");
    await page.waitForFunction(()=>document.querySelector("#console-output > :last-child")?.textContent.startsWith("edited joins "));
    assert.equal(await page.locator("#console-output > :last-child").textContent(),"edited joins rounded");
    assert.deepEqual(errors,[]);
  } catch (error) {
    console.error(await page.evaluate(()=>({status:document.querySelector("#status")?.textContent,
      error:document.querySelector("#shell-error")?.textContent,filter:window.shellView?.filter,
      selection:window.shellView?.selection})),errors);
    throw error;
  } finally {await page.close();await server.close();}
}
