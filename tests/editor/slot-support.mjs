import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { resolve } from "node:path";

const require = createRequire(resolve("apps/editor/package.json"));
const { createServer } = await import(require.resolve("vite"));

export async function testSlotSupport(browser) {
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
    await page.locator("#loading-screen").waitFor({state:"hidden"});
    await page.evaluate(async()=>{
      const {Viewport} = await import("/src/viewport.ts");
      const original = Viewport.prototype.setSketches;
      Viewport.prototype.setSketches = function(...args) {
        window.slotView = this;
        return original.apply(this,args);
      };
    });
    if (await page.locator("#output-dock").isHidden()) await page.locator("#toggle-output").click();
    await page.locator("#js").fill(`
      for (const x of [0,42]) {
        for(const cut of [false,true]) {
          const s=await scene.sketches.create(scene.construction.builtin.planes.xy);
          const [a,b]=cut?[10,15]:[16,19];
          await s.primitives.add("rectangle",{from:[x-a,-b],to:[x+a,b]});
          await s.complete();
          await core.solid.extrude(await s.regions.only(),{length1:10,mode:cut?"cut":"newBody"});
        }
      }
      const bodies=await scene.bodies.all();
      await core.mesh.tessellate({bodies:[{sceneId:scene.id,id:bodies[1].id}],keepOriginalBody:false});
      return "slot fixture ready";
    `);
    await page.locator("#js").press("Enter");
    await page.waitForFunction(()=>document.querySelector("#console-output > :last-child")?.textContent==="slot fixture ready" && !document.querySelector("#js").disabled);
    await page.locator("#toggle-output").click();
    await page.locator("#workbench").click();
    await page.getByRole("menuitemradio",{name:"3D",exact:true}).click();
    await page.getByRole("toolbar",{name:"Support",exact:true}).waitFor();
    const ready = async () => {
      await page.waitForFunction(()=>document.querySelector("#slot-error")?.textContent || document.querySelector("#apply")?.disabled===false);
      assert.equal(await page.locator("#slot-error").textContent(),"");
    };
    const capture = async name => {
      if (!process.env.PAMATCAD_TEST_REPORT_DIR) return;
      await page.evaluate(async () => {
        window.slotView.restoreView({mode:"orthographic",position:[5,-7,65],target:[0,0,5],up:[0,1,0],span:60,zoom:1});
        await new Promise(requestAnimationFrame);
        await new Promise(requestAnimationFrame);
      });
      await page.screenshot({path:resolve(process.env.PAMATCAD_TEST_REPORT_DIR,name+".png")});
    };
    const close = async button => {
      await page.locator("#"+button).click();
      await page.locator("#tool-panel").waitFor({state:"hidden"});
    };
    const wall = async (x,sign,end=false) => {
      await page.evaluate(async ([x,sign,end])=>{
        const v=window.slotView;
        v.restoreView({mode:"orthographic",position:end?[x,-sign*34,50]:[x-sign*34,0,50],target:[x,0,5],up:[0,1,0],span:60,zoom:1});
        await new Promise(requestAnimationFrame);
      },[x,sign,end]);
      return async (along,z=5) => page.evaluate(xyz=>window.slotView.projectToClient(xyz).slice(0,2),
        end?[x+along,sign*15,z]:[x+sign*10,along,z]);
    };
    const sample = async (x,checkLock=false,tilt=false) => {
      for (const sign of [-1,1]) {
        const at = await wall(x,sign);
        for (const y of [-10,10]) await page.mouse.click(...await at(y,tilt?5+0.4*sign+0.03*y:5));
        if (sign===-1 && checkLock) {
          const other=await wall(42,1);
          await page.mouse.click(...await other(0));
          assert.match(await page.locator("#pick-slot-points .extrude-pick-label").textContent(),/2$/);
        }
      }
      assert.match(await page.locator("#pick-slot-points .extrude-pick-label").textContent(),/4$/);
    };
    await page.locator("#membraneSlot").click();
    await sample(0,true);
    await ready();
    assert.equal(await page.locator("#slot-tab-width").isVisible(),false);
    await page.locator("#slot-separation").selectOption("tabs");
    await ready();
    assert.equal(await page.locator("#slot-plane").isVisible(),false);
    await capture("membrane-slot");
    await page.locator("#clear-slot-points").click();
    assert.ok(await page.locator("#apply").isDisabled());
    await close("cancel");
    await page.locator("#branchedSlot").click();
    await sample(0,false,true);
    await page.locator("#pick-slot-walls").click();
    for (const sign of [-1,1]) {
      const at = await wall(0,sign);
      await page.mouse.click(...await at(0));
    }
    await ready();
    assert.match(await page.locator("#pick-slot-walls .extrude-pick-label").textContent(),/2$/);
    for (const sign of [-1,1]) {
      const at = await wall(0,sign,true);
      await page.mouse.click(...await at(0));
    }
    await ready();
    assert.match(await page.locator("#pick-slot-walls .extrude-pick-label").textContent(),/4$/);
    await capture("branched-slot");
    await close("apply");
    await page.locator('.timeline-feature[data-icon="branchedSlot"]').click({button:"right"});
    await page.getByRole("menuitem",{name:"Edit",exact:true}).click();
    await ready();
    assert.match(await page.locator("#pick-slot-walls .extrude-pick-label").textContent(),/4$/);
    await close("cancel");
    await page.locator("#branchedSlot").click();
    await sample(42);
    await page.locator("#pick-slot-walls").click();
    const at = await wall(42,1);
    await page.mouse.move(...await at(-8));
    await page.mouse.down();
    await page.mouse.move(...await at(8),{steps:8});
    await page.mouse.up();
    assert.match(await page.locator("#pick-slot-walls .extrude-pick-label").textContent(),/2$/);
    await ready();
    await page.locator("#slot-erase").check();
    await page.mouse.click(...await at(-8));
    assert.match(await page.locator("#pick-slot-walls .extrude-pick-label").textContent(),/1$/);
    await ready();
    await close("apply");
    assert.deepEqual(errors,[]);
    console.log("Slot support sampling, locking, face picking, paint, erase, preview and editing passed");
  } catch (error) {
    console.error(errors,await page.locator("#tool-panel").innerText(),await page.locator("#console-output > :last-child").allTextContents());
    throw error;
  } finally { await page.close(); await server.close(); }
}
