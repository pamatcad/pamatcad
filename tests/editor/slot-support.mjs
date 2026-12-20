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
      const scan=["o Scan"];
      for(const x of [74,94]) for(const [y,z] of [[-15,0],[15,0],[15,10],[-15,10]])
        scan.push("v "+x+" "+y+" "+z);
      scan.push("f 1 2 3 4","f 5 8 7 6");
      await core.mesh.import({sceneId:scene.id,filename:"scan.obj",format:"obj",base64:btoa(scan.join("\\n"))});
      await scene.construction.create({type:"offsetPlane",support:scene.construction.builtin.planes.yz,offset:0});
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
    const capture = async (name,x=0) => {
      if (!process.env.PAMATCAD_TEST_REPORT_DIR) return;
      await page.evaluate(async x => {
        window.slotView.restoreView({mode:"orthographic",position:[x+5,-7,65],target:[x,0,5],up:[0,1,0],span:60,zoom:1});
        await new Promise(requestAnimationFrame);
        await new Promise(requestAnimationFrame);
      },x);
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
    assert.equal(await page.locator("#slot-output").inputValue(),"solid");
    await sample(0,true);
    await ready();
    assert.ok(await page.locator("#slot-warning").isHidden());
    await page.locator("#pick-slot-cutoff").click();
    await page.locator("#construction-tab").click();
    await page.locator("#object-list").getByRole("button",{name:"Offset plane 1",exact:true}).click();
    await page.waitForFunction(()=>document.querySelector("#slot-error")?.textContent.includes("more opening points"));
    assert.ok(await page.locator("#apply").isDisabled());
    const extra=await wall(0,-1);
    await page.mouse.click(...await extra(0));
    await ready();
    assert.match(await page.locator("#pick-slot-cutoff .extrude-pick-label").textContent(),/Offset plane/i);
    assert.ok(await page.evaluate(()=>window.slotView.preview.children.every(node=>!node.proxy || node.proxy.positions.every((v,i)=>i%3!==0||v<=1e-4))));
    await page.locator("#clear-slot-cutoff").click();
    await ready();
    assert.ok(await page.evaluate(()=>window.slotView.preview.children.some(node=>node.proxy?.positions.some((v,i)=>i%3===0&&v>9))));
    // A solid wall defines an infinite plane; selecting it must not change the body lock.
    await page.locator("#pick-slot-cutoff").click();
    const solidCutoff=await wall(0,1);
    // Stay clear of the XZ datum displayed while choosing a plane.
    await page.mouse.click(...await solidCutoff(6));
    await ready();
    assert.match(await page.locator("#pick-slot-cutoff .extrude-pick-label").textContent(),/face/i);
    await page.locator("#clear-slot-cutoff").click();
    await ready();
    assert.equal(await page.locator("#slot-tab-width").isVisible(),false);
    await page.locator("#slot-separation").selectOption("tabs");
    await ready();
    assert.equal(await page.locator("#slot-plane").isVisible(),false);
    await capture("membrane-slot");
    await page.locator("#slot-output").selectOption("mesh");
    await ready();
    await page.locator("#clear-slot-points").click();
    assert.ok(await page.locator("#apply").isDisabled());
    await close("cancel");
    await page.locator("#branchedSlot").click();
    assert.equal(await page.locator("#slot-output").inputValue(),"solid");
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
    assert.equal(await page.locator("#slot-output").inputValue(),"solid");
    assert.match(await page.locator("#pick-slot-walls .extrude-pick-label").textContent(),/4$/);
    await page.locator("#slot-output").selectOption("mesh");
    await ready();
    await close("apply");
    await page.locator('.timeline-feature[data-icon="branchedSlot"]').click({button:"right"});
    await page.getByRole("menuitem",{name:"Edit",exact:true}).click();
    await ready();
    assert.equal(await page.locator("#slot-output").inputValue(),"mesh");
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
    await page.locator("#pick-slot-cutoff").click();
    await page.mouse.click(...await at(0));
    await ready();
    assert.match(await page.locator("#pick-slot-cutoff .extrude-pick-label").textContent(),/Polygon/);
    await close("apply");
    await page.locator('.timeline-feature[data-icon="branchedSlot"]').nth(1).click({button:"right"});
    await page.getByRole("menuitem",{name:"Edit",exact:true}).click();
    await ready();
    assert.match(await page.locator("#pick-slot-cutoff .extrude-pick-label").textContent(),/Polygon/);
    await close("cancel");
    await page.locator("#membraneSlot").click();
    await sample(84);
    await ready();
    assert.ok(await page.locator("#slot-warning").isVisible());
    assert.match(await page.locator("#slot-warning").textContent(),/incomplete.*5%/);
    await capture("scan-support",84);
    await page.locator("#clear-slot-points").click();
    assert.ok(await page.locator("#slot-warning").isHidden());
    await close("cancel");
    await page.locator("#toggle-output").click();
    await page.locator("#js").fill(`
      const base=await scene.sketches.create(scene.construction.builtin.planes.xy);
      await base.primitives.add("rectangle",{from:[110,-20],to:[150,20]});
      await base.complete();
      await core.solid.extrude(await base.regions.only(),{start:{type:"offset",offset:12},length1:28,mode:"newBody"});
      await scene.construction.create({type:"offsetPlane",support:scene.construction.builtin.planes.xy,offset:11});
      return "overhang ready";
    `);
    await page.locator("#js").press("Enter");
    await page.waitForFunction(()=>document.querySelector("#console-output > :last-child")?.textContent==="overhang ready" && !document.querySelector("#js").disabled);
    await page.locator("#toggle-output").click();
    for(const kind of ["membraneBottom","branchedBottom","membraneSide","branchedSide"]){
      await page.locator("#"+kind).click();
      assert.equal(await page.locator("#slot-output").inputValue(),"solid");
      assert.equal(await page.locator("#slot-flip").isVisible(),kind.endsWith("Side"));
      assert.equal(await page.locator("#slot-bottom-extension").isVisible(),kind.endsWith("Bottom"));
      assert.equal(await page.locator("#slot-count").isVisible(),kind.startsWith("branched"));
      assert.match(await page.locator("#pick-slot-cutoff").textContent(),/XY/);
      const side=kind.endsWith("Side");
      await page.evaluate(async side=>{
        window.slotView.restoreView({mode:"orthographic",position:side?[210,0,24]:[130,0,-55],
          target:side?[150,0,24]:[130,0,12],up:side?[0,0,1]:[0,1,0],span:60,zoom:1});
        await new Promise(requestAnimationFrame);
      },side);
      const pick=async d=>page.evaluate(p=>window.slotView.projectToClient(p).slice(0,2),
        side?[150,0,24+d]:[130+d,0,12]);
      for(const d of [-10,10])await page.mouse.click(...await pick(d));
      await page.locator("#pick-slot-walls").click();
      await page.mouse.click(...await pick(0));
      await ready();
      if(process.env.PAMATCAD_TEST_REPORT_DIR){
        await page.evaluate(async side=>{
          window.slotView.restoreView({mode:"orthographic",position:side?[182,-70,38]:[190,-19,0],
            target:side?[151,0,17]:[130,0,7],up:[0,0,1],span:side?48:26,zoom:1});
          await new Promise(requestAnimationFrame);
          await new Promise(requestAnimationFrame);
        },side);
        await page.screenshot({path:resolve(process.env.PAMATCAD_TEST_REPORT_DIR,kind+".png")});
      }
      if(kind==="branchedBottom"){
        await page.locator("#pick-slot-cutoff").click();
        await page.locator("#construction-tab").click();
        await page.locator("#object-list").getByRole("button",{name:"Offset plane 2",exact:true}).click();
        await ready();
        const pieceCount=()=>page.evaluate(()=>window.slotView.preview.children.filter(n=>n.proxy).length);
        assert.equal(await pieceCount(),3);
        await page.locator("#slot-direction").selectOption("parallel");
        await ready();
        assert.equal(await pieceCount(),6);
        await page.locator("#slot-output").selectOption("mesh");
        await ready();
        assert.equal(await pieceCount(),6);
      }
      if(kind==="branchedSide"){
        await page.locator("#slot-direction").selectOption("parallel");
        await ready();
        if(process.env.PAMATCAD_TEST_REPORT_DIR)
          await page.screenshot({path:resolve(process.env.PAMATCAD_TEST_REPORT_DIR,"branchedSide-parallel.png")});
        await close("apply");
        await page.locator('.timeline-feature[data-icon="branchedSide"]').click({button:"right"});
        await page.getByRole("menuitem",{name:"Edit",exact:true}).click();
        await ready();
        assert.equal(await page.locator("#slot-direction").inputValue(),"parallel");
        await close("cancel");
      }else await close("cancel");
    }
    assert.deepEqual(errors,[]);
    console.log("Slot, bottom and side support picking, previews and editing passed");
  } catch (error) {
    console.error(errors,await page.locator("#tool-panel").innerText(),await page.locator("#console-output > :last-child").allTextContents());
    throw error;
  } finally { await page.close(); await server.close(); }
}
