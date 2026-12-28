import assert from "node:assert/strict";
import {createRequire} from "node:module";
import {resolve} from "node:path";

export async function testAlign(browser){
  const require=createRequire(resolve("apps/editor/package.json"));
  const {createServer}=await import(require.resolve("vite"));
  const server=await createServer({root:resolve("apps/editor"),configFile:resolve("apps/editor/vite.config.ts"),
    mode:"web",server:{host:"127.0.0.1",port:0,watch:null,hmr:false},logLevel:"error"});
  await server.listen();
  const page=await browser.newPage({viewport:{width:1600,height:950}});
  const errors=[];
  page.on("pageerror",error=>errors.push(error.message));
  const ready=async()=>{
    await page.waitForFunction(()=>document.querySelector("#align-error")?.textContent||
      document.querySelector("#apply")?.disabled===false&&document.querySelector("#progress").hidden);
    assert.equal(await page.locator("#align-error").textContent(),"");
  };
  const pick=async p=>{
    const [x,y]=await page.evaluate(p=>window.alignViewport.projectToClient(p),p);
    await page.mouse.move(x,y);
    await page.evaluate(()=>new Promise(requestAnimationFrame));
    await page.mouse.click(x,y);
  };
  const drag=async(id,dx,dy)=>{
    const r=await page.locator('[data-handle="align-'+id+'"]').boundingBox();
    assert.ok(r);
    const x=r.x+r.width/2,y=r.y+r.height/2;
    await page.mouse.move(x,y);await page.mouse.down();
    await page.mouse.move(x+dx,y+dy,{steps:5});await page.mouse.up();await ready();
  };
  try{
    await page.goto("http://127.0.0.1:"+server.httpServer.address().port);
    await page.waitForFunction(()=>document.querySelector("#extrude")?.disabled===false);
    await page.evaluate(async()=>{
      const {Viewport}=await import("/src/viewport.ts");
      const original=Viewport.prototype.setBodies;
      Viewport.prototype.setBodies=function(...args){window.alignViewport=this;return original.apply(this,args)};
    });
    if(await page.locator("#output-dock").isHidden())await page.locator("#toggle-output").click();
    await page.locator("#js").fill('for(const x of [-14,4]){const s=await scene.sketches.create(scene.construction.builtin.planes.xy);await s.primitives.add("rectangle",{from:[x,-5],to:[x+10,5]});await s.complete();await core.solid.extrude(await s.regions.only(),{length1:6});}');
    await page.locator("#js").press("Enter");
    await page.waitForFunction(()=>document.querySelectorAll(".timeline-feature").length===4&&!document.querySelector("#js").disabled);
    await page.locator("#toggle-output").click();
    await page.evaluate(()=>window.alignViewport.restoreView({mode:"orthographic",position:[0,-30,65],target:[0,0,3],up:[0,0,1],span:48,zoom:1}));
    await page.locator("#align").click();
    await pick([-9,-5,6]);await pick([9,-5,6]);await ready();
    assert.equal(await page.locator("#align-from .align-snap").inputValue(),"midpoint");
    assert.equal(await page.locator("#align-to .align-snap").inputValue(),"midpoint");
    assert.equal(await page.locator("#align-angle").isVisible(),false);
    assert.equal(await page.locator("#align-flip").isVisible(),false);
    await page.locator("#pick-align-rotationAxis").click();
    await pick([-9,5,6]);await ready();
    assert.ok(await page.locator("#align-angle").isVisible());
    assert.equal(await page.locator("#align-flip").isVisible(),false);
    await page.locator("#align-mode").selectOption("pointAndDirection");await ready();
    assert.equal(await page.locator("#align-from .align-snap").inputValue(),"midpoint");
    await page.locator("#align-angle").fill("-30 deg");await ready();
    await page.locator("#align-offset").fill("-2 mm");await ready();
    await page.locator("#align-flip").click();await ready();
    await page.locator("#align-copy").check();await ready();
    assert.ok(await page.locator("#align-angle-grip").isVisible());
    assert.ok(await page.locator("#align-offset-grip").isVisible());
    await drag("distance",-42,0);
    assert.notEqual(parseFloat(await page.locator("#align-offset").inputValue()),-2);
    await drag("rotation",-42,-32);
    assert.notEqual(parseFloat(await page.locator("#align-angle").inputValue()),-30);
    await page.locator("#align-angle").fill("-30 deg");await ready();
    await page.locator("#align-offset").fill("-2 mm");await ready();
    await page.locator("#apply").click();
    await page.waitForFunction(()=>document.querySelector("#tool-panel").hidden);
    const feature=page.getByRole("button",{name:"Align 1 timeline feature",exact:true});
    await feature.click({button:"right"});await page.getByRole("menuitem",{name:"Edit",exact:true}).click();
    await ready();
    assert.equal(await page.locator("#align-copy").isChecked(),true);
    assert.equal(await page.locator("#align-flip").getAttribute("aria-pressed"),"true");
    assert.equal(await page.locator("#align-from .align-snap").inputValue(),"midpoint");
    await page.locator("#cancel").click();
    await page.waitForFunction(()=>document.querySelector("#tool-panel").hidden);
    assert.equal(await page.locator(".align-marker").count(),0);
    await page.locator("#align").click();
    await pick([-9,0,6]);await pick([9,0,6]);await ready();
    assert.equal(await page.locator("#align-from .align-snap").isVisible(),false);
    assert.equal(await page.locator("#align-flip").isVisible(),true);
    await page.locator("#cancel").click();
    await page.waitForFunction(()=>document.querySelector("#tool-panel").hidden);
    await page.locator("#toggle-output").click();
    await page.locator("#js").fill(`const s=await scene.sketches.create(scene.construction.builtin.planes.xy);
      await s.primitives.add("circle",{center:[-12,11],diameter:6});await s.complete();
      const pin=await core.solid.extrude(await s.regions.only(),{length1:6});
      const a=await scene.parts.apply({type:"create",name:"Pin",parent:null,objects:[pin.newSolids[0].id]});
      const b=await scene.parts.apply({type:"instance",part:a.id,parent:null});
      await scene.parts.apply({type:"place",instances:[b.id],copy:false,transform:{type:"move",rotation:[0,0,0],translation:[12,11,3]}});`.replaceAll("\n"," "));
    await page.locator("#js").press("Enter");
    await page.waitForFunction(()=>document.querySelectorAll(".timeline-feature").length===10&&!document.querySelector("#js").disabled);
    await page.locator("#toggle-output").click();
    await page.evaluate(()=>window.alignViewport.restoreView({mode:"orthographic",position:[0,-30,65],target:[0,0,3],up:[0,0,1],span:48,zoom:1}));
    await pick([-19,-12,0]);
    await page.locator("#align").click();
    for(const x of [-12,12]){
      const [a,b]=await page.evaluate(x=>window.alignViewport.projectToClient([x,8,6]),x);
      await page.mouse.move(a,b);
      await page.locator('.align-marker[data-origin="center"]:not(.chosen)').first().waitFor({state:"attached",timeout:3000});
      await pick([x,11,6]);
    }
    await ready();
    assert.equal(await page.locator("#align-type").inputValue(),"instances");
    assert.notEqual(await page.locator("#pick-align-from").textContent(),await page.locator("#pick-align-to").textContent());
    assert.equal(await page.locator("#align-from .align-snap").inputValue(),"center");
    assert.equal(await page.locator("#align-to .align-snap").inputValue(),"center");
    await page.locator("#align-copy").check();await ready();
    await page.locator("#apply").click();
    await page.waitForFunction(()=>document.querySelector("#tool-panel").hidden);
    const linked=page.getByRole("button",{name:"Align 2 timeline feature",exact:true});
    await linked.click({button:"right"});await page.getByRole("menuitem",{name:"Edit",exact:true}).click();
    await ready();
    assert.equal(await page.locator("#align-type").inputValue(),"instances");
    assert.equal(await page.locator("#align-copy").isChecked(),true);
    await page.locator("#align-offset").fill("-4 mm");await ready();
    await page.locator("#apply").click();
    await page.waitForFunction(()=>document.querySelector("#tool-panel").hidden);
    assert.equal(await page.locator(".timeline-feature").count(),11);
    assert.deepEqual(errors,[]);
    console.log("Align markers, signed grips, timeline edit, cancel, planes, circular centers and linked Part copy passed");
  }catch(e){
    console.error(errors,await page.locator("#tool-panel").innerText(),await page.locator("#status").allTextContents());
    throw e;
  }finally{await page.close();await server.close()}
}
