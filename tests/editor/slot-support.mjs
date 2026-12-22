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
      await page.locator('.edge-field textarea[id^="slot-"]').waitFor({state:"visible"});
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
    assert.equal(await page.locator('button[data-handle^="slot-thickness"]').count(),2);
    // Both grips must stay usable when the thickness axis points at the camera.
    await page.evaluate(async()=>{
      window.slotView.restoreView({mode:"orthographic",position:[0,0,65],target:[0,0,5],up:[0,1,0],span:60,zoom:1});
      await new Promise(requestAnimationFrame);
    });
    const upper=await page.locator('button[data-handle="slot-thickness"]').boundingBox();
    const lower=await page.locator('button[data-handle="slot-thickness-opposite"]').boundingBox();
    assert.ok(lower.y>upper.y+upper.height);
    await page.mouse.move(lower.x+lower.width/2,lower.y+lower.height/2);
    await page.mouse.down();
    await page.mouse.move(lower.x+lower.width/2,lower.y+lower.height/2+6,{steps:3});
    await page.mouse.up();
    await ready();
    const width=await page.locator("#slot-thickness").inputValue();
    assert.ok(parseFloat(width)>2);
    assert.equal(await page.locator("#slot-thickness-canvas").inputValue(),width);
    await page.locator("#slot-thickness-canvas").fill("2 mm");
    await ready();
    await wall(0,1);
    await page.locator("#slot-plane").focus();
    const thin = page.locator("#slot-plane-canvas");
    await thin.fill("0.2 mm +");
    await page.waitForFunction(()=>document.querySelector("#slot-error").textContent);
    assert.ok(await thin.evaluate(el=>document.activeElement===el));
    assert.ok(await page.locator("#apply").isDisabled());
    await thin.fill("0.2 mm + 0.2 mm");
    await ready();
    assert.equal(await page.locator("#slot-plane").inputValue(),"0.4 mm");
    await page.locator('button[data-handle="slot-plane-opposite"]').press("ArrowUp");
    await ready();
    assert.equal(await page.locator("#slot-plane").inputValue(),"0.5 mm");
    await page.locator("#slot-thickness").focus();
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
    await page.locator("#slot-plane").focus();
    await page.locator("#slot-separation").selectOption("tabs");
    await ready();
    assert.equal(await page.locator("#slot-plane").isVisible(),false);
    assert.equal(await page.locator("#slot-plane-canvas").count(),0);
    const tabGrip=page.locator('button[data-handle="slot-tab-width"]');
    const [x,y,dx,dy]=await tabGrip.evaluate(el=>{
      const box=el.getBoundingClientRect(), axis=el.querySelector(".edge-axis").getScreenCTM();
      return [box.x+box.width/2,box.y+box.height/2,-axis.c,-axis.d];
    });
    await page.mouse.move(x,y);
    await page.mouse.down();
    await page.mouse.move(x+dx*8,y+dy*8,{steps:4});
    await page.mouse.up();
    await ready();
    assert.ok(parseFloat(await page.locator("#slot-tab-width").inputValue())>1);
    await page.locator("#slot-tab-spacing").focus();
    await page.locator('[data-handle="slot-tab-spacing"] .edge-extensions circle').first().waitFor({state:"visible"});
    const tab=await page.evaluate(()=>{
      const {origin,direction}=window.slotView.handles.items[0];
      return {origin,direction};
    });
    assert.ok(Math.abs(tab.direction[1])>.999 && Math.abs(tab.origin[0]+9)<.001);
    await capture("membrane-slot");
    await page.locator("#slot-output").selectOption("mesh");
    await ready();
    await page.locator("#clear-slot-points").click();
    assert.ok(await page.locator("#apply").isDisabled());
    assert.equal(await page.locator('button[data-handle^="slot-"],.edge-field').count(),0);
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
    await page.locator("#slot-branch-spacing").focus();
    await page.locator("#slot-branch-spacing-canvas").fill("3.1 mm");
    await ready();
    const normal=await page.evaluate(()=>window.slotView.handles.items[0].direction);
    assert.ok(normal[2]>.99 && Math.abs(normal[0]+.04)<.001 && Math.abs(normal[1]+.03)<.001);
    await capture("branched-slot");
    await close("apply");
    await page.locator('.timeline-feature[data-icon="branchedSlot"]').click({button:"right"});
    await page.getByRole("menuitem",{name:"Edit",exact:true}).click();
    await ready();
    assert.equal(await page.locator("#slot-output").inputValue(),"solid");
    assert.match(await page.locator("#pick-slot-walls .extrude-pick-label").textContent(),/4$/);
    assert.equal(await page.locator("#slot-branch-spacing").inputValue(),"3.1 mm");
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
    assert.equal(await page.locator(".edge-field").count(),0);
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
      assert.equal(await page.locator('button[data-handle^="slot-thickness"]').count(),2);
      if(side){
        await page.locator("#slot-end-width").focus();
        await page.locator('button[data-handle="slot-end-width-opposite"]').waitFor();
        const end=await page.evaluate(()=>window.slotView.handles.items[0].origin);
        assert.ok(Math.abs(end[0]-160)<.001 && Math.abs(end[2])<.001);
        await page.locator("#slot-base-extension").focus();
        await page.locator("#slot-base-extension-canvas").waitFor();
      }else if(kind==="membraneBottom"){
        await page.locator("#slot-connection").focus();
        await page.locator('[data-handle="slot-connection"] .edge-extensions circle').first().waitFor();
        await page.locator("#slot-bottom-extension").focus();
        await page.locator("#slot-bottom-extension-canvas").fill("0 mm");
        await ready();
        await page.locator('button[data-handle="slot-bottom-extension"]').press("ArrowDown");
        await ready();
        assert.equal(await page.locator("#slot-bottom-extension").inputValue(),"0 mm");
        await page.locator("#slot-bottom-extension").fill("3 mm");
        await ready();
      }
      if(kind.startsWith("branched")){
        await page.locator("#slot-branch-spacing").focus();
        assert.ok(await page.evaluate(()=>window.slotView.handles.items[0].direction[1]>.99));
      }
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
        assert.ok(await page.evaluate(()=>window.slotView.handles.items[0].direction[0]>.99));
        assert.equal(await pieceCount(),6);
        await page.locator("#slot-output").selectOption("mesh");
        await ready();
        assert.equal(await pieceCount(),6);
      }
      if(kind==="branchedSide"){
        await page.locator("#slot-direction").selectOption("parallel");
        await ready();
        assert.ok(await page.evaluate(()=>window.slotView.handles.items[0].direction[2]>.99));
        await page.locator("#slot-separation").selectOption("tabs");
        await ready();
        await page.locator("#slot-tab-spacing").focus();
        await page.locator("#slot-tab-spacing-canvas").fill("4 mm");
        await ready();
        assert.equal(await page.locator("#slot-tab-spacing").inputValue(),"4 mm");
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
