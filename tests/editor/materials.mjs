import assert from "node:assert/strict";
import {resolve} from "node:path";

export async function testMaterials(browser,url) {
  const page=await browser.newPage({viewport:{width:1280,height:840}});
  const failures=[];
  page.on("pageerror",error=>failures.push(String(error)));
  page.on("console",message=>{if(message.type()==="error" && /shader|webgl/i.test(message.text())) failures.push(message.text());});
  const capture=async (target,name)=>{
    if(process.env.PAMATCAD_TEST_REPORT_DIR) await target.screenshot({path:resolve(process.env.PAMATCAD_TEST_REPORT_DIR,name+".png")});
  };
  const button=(root,name)=>root.getByRole("button",{name,exact:true});
  const properties=page.getByRole("dialog",{name:"Properties"});
  const manager=page.getByRole("dialog",{name:"Materials"});
  const openMenu=()=>page.getByRole("menuitem",{name:"Properties",exact:true}).click();
  try {
    // A non-EUR document must never silently relabel a preset's EUR price.
    await page.addInitScript(()=>localStorage.setItem("pamatcad.settings.defaultUnits", JSON.stringify({currency:"USD"})));
    await page.goto(url);
    await page.waitForFunction(()=>document.querySelector("#loading-screen").hidden);
    if(await page.locator("#output-dock").isHidden()) await page.locator("#toggle-output").click();
    const js=page.locator("#js");
    await js.fill(`
      const s=await scene.sketches.create(scene.construction.builtin.planes.xy);
      await s.primitives.add("rectangle",{from:[-5,-5],to:[5,5]});
      await s.complete();
      await core.solid.extrude(await s.regions.only(),{length1:10});
      return "material ready";
    `);
    await js.press("Enter");
    await page.waitForFunction(()=>document.querySelector("#console-output > :last-child")?.textContent==="material ready" && !document.querySelector("#js").disabled);
    await page.locator("#toggle-output").click();
    await page.locator("#home").click();
    await page.locator("#model-canvas").click({button:"right"});
    await openMenu();
    await properties.waitFor();
    assert.match(await properties.innerText(),/Stainless steel 304/);
    assert.match(await properties.innerText(),/8 g/);
    assert.equal(await page.locator(".mass-marker").count(),1);
    assert.match(await properties.innerText(),/EUR/);
    await capture(page,"properties");
    await button(properties,"Material").click();
    await manager.waitFor();
    assert.ok(await manager.locator('[name="density"]').isDisabled());
    await capture(manager,"steel");
    const swatch = manager.locator('[name="color"]');
    const materialColor = await swatch.inputValue();
    await page.emulateMedia({colorScheme:"dark"});
    await page.waitForFunction(()=>document.documentElement.hasAttribute("data-dark"));
    assert.equal(await swatch.inputValue(),materialColor);
    await page.emulateMedia({colorScheme:"light"});
    await page.waitForFunction(()=>!document.documentElement.hasAttribute("data-dark"));
    assert.ok(await manager.evaluate(el=>el.querySelector(".add-collection").getBoundingClientRect().bottom<=el.querySelector("footer").getBoundingClientRect().top));
    await button(manager,"Steel").click();
    assert.deepEqual((await manager.locator(".material-list button").allTextContents()).sort(),
      ["AISI 1018", "AISI 1045", "AISI 4140", "Mild steel", "S235", "S355"]);
    await button(manager,"Common materials").click();
    assert.ok(await manager.locator(".material-list h4").count()>1);
    await button(manager,"Collapse Common materials").click();
    assert.equal(await button(manager,"Steel").count(),0);
    await button(manager,"Expand Common materials").click();
    const system=button(manager,"System collections");
    await system.click();
    assert.equal(await system.getAttribute("aria-expanded"),"false");
    await manager.getByRole("searchbox").fill("PLA orange");
    assert.equal(await system.getAttribute("aria-expanded"),"true");
    await manager.getByRole("searchbox").clear();
    assert.equal(await system.getAttribute("aria-expanded"),"false");
    await manager.getByRole("searchbox").fill("PLA orange");
    await button(manager,"PLA Orange").click();
    await button(manager,"Copy to collection…").click();
    const modal=page.locator(".material-action");
    await modal.getByLabel("Collection name").fill("Workshop");
    await button(modal,"Copy").click();
    await modal.waitFor({state:"detached"});
    assert.equal(await manager.locator('[name="currency"]').inputValue(),"USD");
    assert.equal(await manager.locator('[name="price"]').inputValue(),"");
    await manager.locator('[name="name"]').fill("Orange sample");
    await manager.locator('[name="density"]').fill("1250");
    await manager.locator('[name="price"]').fill("12");
    await manager.locator('[name="roughness"]').fill("0.32");
    await capture(manager,"materials");
    await button(manager,"Apply").click();
    await manager.waitFor({state:"hidden"});
    assert.match(await properties.innerText(),/Orange sample/);
    assert.match(await properties.innerText(),/1.25 g/);
    assert.match(await properties.innerText(),/USD/);
    assert.match(await properties.innerText(),/0.015/);
    await button(properties,"Close").click();
    await page.locator(".mass-marker").waitFor({state:"detached"});
    await capture(page,"orange");
    await page.getByRole("tab",{name:"Bodies",exact:true}).click();
    await button(page.locator("#browser-content"),"Body 1").click({button:"right"});
    await openMenu();
    await button(properties,"Material").click();
    assert.equal(await manager.locator('[name="roughness"]').inputValue(),"0.32");
    assert.equal(await system.getAttribute("aria-expanded"),"false");
    await system.click();
    await button(manager,"Rename").click();
    await modal.getByLabel("Collection name").fill("Other");
    await button(modal,"Rename").click();
    await modal.waitFor({state:"detached"});
    await button(manager,"Cancel").click();
    assert.match(await properties.innerText(),/Orange sample/);
    await button(properties,"Material").click();
    await button(manager,"Workshop").waitFor();
    assert.equal(await button(manager,"Other").count(),0);
    const action=async label=>{
      await button(modal,label).click();
      await modal.waitFor({state:"detached"});
    };
    await button(manager,"+ Section").click();
    await modal.getByLabel("Section name").fill("Machined");
    await action("Create");
    await button(manager,"Rename").click();
    await modal.getByLabel("Section name").fill("Bar stock");
    await action("Rename");
    await button(manager,"Steel").click();
    await button(manager,"S235").click();
    await button(manager,"Copy to collection…").click();
    await modal.getByLabel("Destination section").selectOption({label:"Bar stock"});
    await action("Copy");
    await button(manager,"Workshop").click();
    assert.equal(await manager.locator(".material-list h4").count(),2);
    await button(manager,"Collapse Common materials").click();
    await capture(manager,"collections");
    await button(manager,"Save library").click();
    await manager.waitFor({state:"hidden"});
    assert.match(await properties.innerText(),/Orange sample/);
    await button(properties,"Close").click();
    await page.locator("#toggle-output").click();
    await js.fill(`
      const lib=await core.materials.collections();
      const shop=lib.user.find(g=>g.name==="Workshop");
      const renamed=await core.materials.edit([{type:"renameSection",collection:shop.name,section:"Bar stock",name:"Script section"}],{revision:lib.revision});
      return shop.sections.map(s=>s.materials[0].name).join("/")+" -> "+renamed.user[0].sections[1].name;
    `);
    await js.press("Enter");
    await page.waitForFunction(()=>document.querySelector("#console-output > :last-child")?.textContent==="Orange sample/S235 -> Script section" && !document.querySelector("#js").disabled);
    await page.locator("#toggle-output").click();
    await button(page.locator("#browser-content"),"Body 1").click({button:"right"});
    await openMenu();
    await button(properties,"Material").click();
    await button(manager,"Script section").click();
    await button(manager,"Delete").click();
    assert.ok(await button(modal,"Cancel").evaluate(el=>el===document.activeElement));
    assert.equal(await button(modal,"Delete").getAttribute("class"),"destructive");
    await action("Delete");
    await button(manager,"Cancel").click();
    await button(properties,"Material").click();
    await button(manager,"Script section").waitFor();
    await button(manager,"Glass").click();
    await button(manager,"Clear glass").click();
    await button(manager,"Apply").click();
    await manager.waitFor({state:"hidden"});
    assert.match(await properties.innerText(),/Clear glass/);
    await capture(page,"glass");
    await button(properties,"Close").click();
    // A worker restart must load the committed library through the SDK.
    const readLibrary=async()=>{
      await page.reload();
      await page.waitForFunction(()=>document.querySelector("#loading-screen").hidden);
      if(await page.locator("#output-dock").isHidden()) await page.locator("#toggle-output").click();
      await js.fill('return "library="+JSON.stringify((await core.materials.collections()).user)');
      await js.press("Enter");
      await page.waitForFunction(()=>document.querySelector("#console-output > :last-child")?.textContent?.startsWith("library="));
      return JSON.parse((await page.locator("#console-output > :last-child").textContent()).slice(8));
    };
    const [shop]=await readLibrary();
    assert.equal(shop.sections[1].name,"Script section");
    assert.equal(shop.sections[1].materials[0].name,"S235");
    await page.locator('[aria-controls="file-menu-items"]').click();
    await page.locator("#menu-settings").click();
    await page.locator(".settings-dialog [aria-controls=settings-solid]").click();
    const choice=page.locator('[name="default-material"]');
    await choice.selectOption({label:"Orange sample"});
    await page.locator(".settings-save").click();
    await page.locator(".settings-dialog").waitFor({state:"hidden"});
    assert.equal(await page.evaluate(()=>localStorage.getItem("pamatcad.settings.defaultMaterial")),shop.sections[0].materials[0].id);
    // Install a pre-sections library in this isolated browser context.
    const old={...shop.sections[0].materials[0],id:"original-copy"};
    await page.evaluate(item=>localStorage.setItem("pamatcad.materials.collections",
      JSON.stringify([{name:item.collection,items:[item]}])),old);
    const migrated=await readLibrary();
    assert.deepEqual(migrated,[{name:"Workshop",sections:[{name:"General",materials:[old]}]}]);
    assert.deepEqual(await readLibrary(),migrated);
    assert.deepEqual(failures,[]);
  } catch(error) {
    console.error(failures,await page.locator("#status").textContent(),await page.locator("dialog[open] [role=alert]").allTextContents());
    await capture(page,"failure");
    throw error;
  } finally {await page.close();}
}

// Sample the actual WebGL framebuffer, away from edges, axes and overlays.
export async function testMaterialLighting(browser) {
  const {createServer}=await import("vite");
  const server=await createServer({
    root:resolve("apps/editor"),configFile:resolve("apps/editor/vite.config.ts"),mode:"web",
    server:{host:"127.0.0.1",port:0,watch:null,hmr:false},logLevel:"error",
  });
  await server.listen();
  const page=await browser.newPage({viewport:{width:720,height:540}});
  try {
    await page.goto("http://127.0.0.1:"+server.httpServer.address().port);
    await page.waitForFunction(()=>document.querySelector("#loading-screen").hidden);
    await page.evaluate(async()=>{
      const {Viewport}=await import("/src/viewport.ts");
      const original=Viewport.prototype.setBodies;
      Viewport.prototype.setBodies=function(...args) {
        window.materialView=this;
        return original.apply(this,args);
      };
    });
    if(await page.locator("#output-dock").isHidden()) await page.locator("#toggle-output").click();
    const js=page.locator("#js");
    await js.fill(`
      const s=await scene.sketches.create(scene.construction.builtin.planes.xy);
      await s.primitives.add("rectangle",{from:[-5,-5],to:[5,5]});
      await s.complete();
      await core.solid.extrude(await s.regions.only(),{length1:10});
      return JSON.stringify((await scene.materials.list()).filter(m=>
        m.name.startsWith("Stainless steel 304") || ["Copper C11000","Gold 24K","PLA White"].includes(m.name)));
    `);
    await js.press("Enter");
    await page.waitForFunction(()=>window.materialView?.bodies.children.length && !document.querySelector("#js").disabled);
    const presets=JSON.parse(await page.locator("#console-output > :last-child").textContent());
    assert.equal(presets.length,7);
    await page.locator("#toggle-output").click();
    const samples=[];
    for(const preset of presets) {
      const result=await page.evaluate(m=>{
        const v=window.materialView, solid=v.bodies.children[0];
        const id=solid.proxy.body.id;
        v.setBodies(new Map([[id,solid.proxy]]),new Map([[id,m]]));
        v.axes.visible=false;
        const gl=v.renderer.getContext(), pixels=[];
        for(const position of [[30,-30,35],[-20,35,28],[30,50,85]]) {
          v.restoreView({...v.captureView(),mode:"orthographic",position,target:[0,0,5],span:22,zoom:1});
          v.renderFrame(false);
          const p=v.camera.position.clone().set(1,1,10).project(v.camera);
          const color=new Uint8Array(4);
          gl.readPixels((p.x+1)*gl.drawingBufferWidth/2,(p.y+1)*gl.drawingBufferHeight/2,1,1,gl.RGBA,gl.UNSIGNED_BYTE,color);
          pixels.push(Array.from(color.slice(0,3)));
        }
        return {name:m.name,pixels};
      },preset);
      samples.push(result);
      if(process.env.PAMATCAD_TEST_REPORT_DIR) {
        const image=await page.evaluate(()=>{
          window.materialView.renderFrame(false);
          return window.materialView.renderer.domElement.toDataURL();
        });
        const {writeFile}=await import("node:fs/promises");
        await writeFile(resolve(process.env.PAMATCAD_TEST_REPORT_DIR,preset.name+".png"),Buffer.from(image.split(",")[1],"base64"));
      }
    }
    for(const {name,pixels} of samples) for(const [r,g,b] of pixels) {
      assert.ok(Math.max(r,g,b)<250 && Math.min(r,g,b)>0,JSON.stringify(samples));
      if(name.startsWith("Copper") || name.startsWith("Gold")) assert.ok(r>b+20,JSON.stringify(samples));
    }
  } finally {await page.close(); await server.close();}
}
