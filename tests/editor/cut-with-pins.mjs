import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { resolve } from "node:path";

const require = createRequire(resolve("apps/editor/package.json"));
const { createServer } = await import(require.resolve("vite"));

export async function testCutWithPins(browser) {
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
        window.pinView = this;
        return original.apply(this,args);
      };
    });
    if (await page.locator("#output-dock").isHidden()) await page.locator("#toggle-output").click();
    await page.locator("#js").fill(`
      for (const x of [0,20]) {
        const s=await scene.sketches.create(scene.construction.builtin.planes.xy);
        await s.primitives.add("rectangle",{from:[-5,x-5],to:[5,x+5]});
        await s.complete();
        const feature=await core.solid.extrude(await s.regions.only(),{length1:10});
        if(x) await core.mesh.tessellate({bodies:feature.newSolids,keepOriginalBody:false});
      }
      return "pin fixture ready";
    `);
    await page.locator("#js").press("Enter");
    await page.waitForFunction(()=>document.querySelector("#console-output > :last-child")?.textContent==="pin fixture ready" && !document.querySelector("#js").disabled);
    await page.locator("#toggle-output").click();
    await page.locator("#workbench").click();
    await page.getByRole("menuitemradio",{name:"3D",exact:true}).click();
    const ready = async () => {
      await page.waitForFunction(()=>document.querySelector("#pin-error")?.textContent || document.querySelector("#apply")?.disabled===false);
      assert.equal(await page.locator("#pin-error").textContent(),"");
    };
    const close = async button => {
      await page.locator("#"+button).click();
      await page.locator("#tool-panel").waitFor({state:"hidden"});
      assert.equal(await page.locator('[data-handle^="pin-"],.edge-field textarea[id^="pin-"]').count(),0);
    };
    const pick = async (x,sign,y) => {
      const xy = await page.evaluate(async ([x,sign,y])=>{
        const v=window.pinView;
        v.restoreView({mode:"orthographic",position:[sign*25,x,13],target:[0,x,5],up:[0,0,1],span:23,zoom:1});
        await new Promise(requestAnimationFrame);
        return v.projectToClient([sign*5,x+y,3]).slice(0,2);
      },[x,sign,y]);
      await page.mouse.click(...xy);
    };
    for (const x of [0,20]) {
      await page.locator("#cutWithPins").click();
      await page.locator("#pin-surface").waitFor();
      await page.locator("#progress").waitFor({state:"hidden"});
      await pick(x,1,4.9);
      await pick(20-x,1,0);
      assert.match(await page.locator("#pick-pin-points .extrude-pick-label").textContent(),/1$/);
      await pick(x,1,4.9);
      assert.match(await page.locator("#pick-pin-points .extrude-pick-label").textContent(),/0$/);
      await pick(x,1,4.9);
      await pick(x,1,-4.9);
      await pick(x,-1,4.9);
      await pick(x,-1,-4.9);
      await ready();
      assert.match(await page.locator("#pin-depth").getAttribute("placeholder"),/Auto · 4/);
      assert.match(await page.locator("#pin-baseSize").getAttribute("placeholder"),/Auto · 7/);
      await page.evaluate(async x=>{
        window.pinView.restoreView({mode:"orthographic",position:[24,x-32,19],target:[0,x,0],up:[0,0,1],span:25,zoom:1});
        await new Promise(requestAnimationFrame);
      },x);
      if (process.env.PAMATCAD_TEST_REPORT_DIR) {
        await page.screenshot({path:resolve(process.env.PAMATCAD_TEST_REPORT_DIR,x?"mesh-pin-cut.png":"solid-pin-cut.png")});
      }
      const seamColor=()=>page.evaluate(()=>window.pinView.draft.children[0]?.material.color.getHex());
      assert.equal(await seamColor(),0x30df8b);
      if (x) assert.ok(await page.evaluate(()=>{
        const parts=window.pinView.preview.children.filter(p=>p.proxy?.meshName!==undefined);
        return parts.length===2 && parts.every(p=>p.material.every(m=>!m.polygonOffset));
      }),"Mesh cut rims use the same depth as their facet outlines");
      const base=page.locator("#pin-baseSize-canvas");
      assert.equal(await page.locator('[data-handle^="pin-baseSize"]').count(),2);
      assert.equal(await base.inputValue(),"");
      assert.match(await base.getAttribute("placeholder"),/^Auto 7/);
      const [px,py,dx,dy]=await page.locator('[data-handle="pin-baseSize-opposite"]').evaluate(el=>{
        const box=el.getBoundingClientRect(), axis=el.querySelector(".edge-axis").getScreenCTM();
        return [box.x+box.width/2,box.y+box.height/2,axis.c,axis.d];
      });
      await page.mouse.move(px,py);
      await page.mouse.down();
      await page.mouse.move(px+dx*10,py+dy*10,{steps:4});
      await page.mouse.up();
      await ready();
      const width=await page.locator("#pin-baseSize").inputValue();
      assert.ok(parseFloat(width)>5 && parseFloat(width)<7);
      assert.equal(await base.inputValue(),width);
      await base.fill("");
      await ready();
      assert.equal(await page.locator("#pin-baseSize").inputValue(),"");
      await page.locator("#pin-offset").focus();
      const offset=page.locator("#pin-offset-canvas");
      await offset.fill("0 mm");
      await ready();
      await page.locator('[data-handle="pin-offset"]').press("ArrowDown");
      await ready();
      assert.equal(await page.locator("#pin-offset").inputValue(),"0 mm");
      await offset.fill("");
      await ready();
      await page.locator("#pin-taper").focus();
      const taper=page.locator("#pin-taper-canvas");
      const [a,b]=await page.locator('[data-handle="pin-taper"] .chamfer-arc').evaluate(el=>{
        const matrix=el.getScreenCTM();
        return [10,-4].map(d=>{
          const angle=d*Math.PI/180;
          const p=new DOMPoint(78*Math.cos(angle),78*Math.sin(angle)).matrixTransform(matrix);
          return [p.x,p.y];
        });
      });
      await page.mouse.move(...a);
      await page.mouse.down();
      await page.mouse.move(...b,{steps:5});
      await page.mouse.up();
      await ready();
      assert.equal(await page.locator("#pin-taper").inputValue(),"0 deg");
      await taper.fill("");
      await ready();
      assert.equal(await taper.getAttribute("placeholder"),"Auto 10 deg");
      await page.locator("#pin-depth").focus();
      const depth=page.locator("#pin-depth-canvas");
      await depth.fill("1 mm +");
      await page.waitForFunction(()=>document.querySelector("#pin-error").textContent);
      assert.ok(await depth.evaluate(el=>document.activeElement===el));
      await depth.fill("1 mm + 1 mm");
      await ready();
      assert.equal(await page.locator("#pin-depth").inputValue(),"2 mm");
      assert.ok(await page.evaluate(()=>Math.abs(window.pinView.handles.items[0].origin[2]+1)<1e-4));
      await page.locator("#pin-depth").fill("25 mm");
      await page.waitForFunction(()=>document.querySelector("#pin-error").textContent);
      assert.equal(await seamColor(),0xf45c49);
      await page.locator("#pin-depth").fill("");
      await page.waitForFunction(()=>document.querySelector("#apply").disabled===false);
      assert.equal(await seamColor(),0x30df8b);
      await page.locator("#pin-reverse").check();
      await ready();
      assert.ok(await page.evaluate(()=>{
        const grip=window.pinView.handles.items[0];
        return grip.id==="pin-depth" && grip.direction[2]<-.999 && Math.abs(grip.origin[2]-3)<1e-4;
      }));
      assert.match(await depth.getAttribute("placeholder"),/^Auto 2/);
      assert.match(await page.locator("#pin-depth").getAttribute("placeholder"),/Auto · 2/);
      await page.locator("#pin-baseSize").fill("2 mm");
      await ready();
      const style=page.locator("#pin-style");
      assert.equal(await style.inputValue(),"round");
      for(const pinStyle of ["triangle","square"]){
        await style.selectOption(pinStyle);
        await ready();
        assert.equal(await page.getByLabel("Base width",{exact:true}).inputValue(),"2 mm");
        await page.locator("#pin-baseSize").focus();
        const circle=await page.locator('[data-handle="pin-baseSize"] .edge-track').first().getAttribute("points");
        assert.equal(!!circle,pinStyle==="triangle");
        await page.locator("#pin-offset").focus();
        const radialDistance=await page.evaluate(x=>{
          const [a,b]=window.pinView.handles.items[0].origin;
          return Math.hypot(a,b-x);
        },x);
        assert.ok(Math.abs(radialDistance-(pinStyle==="triangle" ? .5 : 1))<1e-4);
      }
      await page.locator("#pin-surface").selectOption("smoothed");
      await ready();
      await close("apply");
      assert.equal(await seamColor(),undefined);
      const entry = page.getByRole("button",{name:"Cut with Pins "+(x?2:1)+" timeline feature"});
      await entry.click({button:"right"});
      await page.getByRole("menuitem",{name:"Edit",exact:true}).click();
      await ready();
      assert.ok(await page.locator("#pin-reverse").isChecked());
      assert.equal(await page.locator("#pin-surface").inputValue(),"smoothed");
      assert.equal(await style.inputValue(),"square");
      await style.selectOption("round");
      await ready();
      await page.locator("#pin-baseSize").fill("");
      await ready();
      assert.match(await base.getAttribute("placeholder"),/^Auto 7/);
      await page.locator("#pick-pin-points").click();
      assert.equal(await page.locator('[data-handle^="pin-"]').count(),0);
      await page.locator("#clear-pin-points").click();
      assert.ok(await page.locator("#apply").isDisabled());
      await close("cancel");
      assert.equal(await entry.count(),1);
    }
    assert.deepEqual(errors,[]);
  } finally { await page.close(); await server.close(); }
}
