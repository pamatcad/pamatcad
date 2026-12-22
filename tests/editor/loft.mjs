import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { resolve } from "node:path";

const require = createRequire(resolve("apps/editor/package.json"));
const { createServer } = await import(require.resolve("vite"));

export async function testLoftEditor(browser) {
  const server = await createServer({root:resolve("apps/editor"),configFile:resolve("apps/editor/vite.config.ts"),mode:"web",
    server:{host:"127.0.0.1",port:0,watch:null,hmr:false},logLevel:"error"});
  await server.listen();
  const page = await browser.newPage({viewport:{width:1440,height:1000}});
  const errors = [];
  page.on("pageerror",error=>errors.push(String(error)));
  try {
    await page.goto("http://127.0.0.1:"+server.httpServer.address().port);
    await page.waitForFunction(()=>document.querySelector("#loft") && !document.querySelector("#loft").disabled);
    await page.locator("#loft").hover();
    await page.waitForFunction(()=>{
      const image=document.querySelector("#ui-tooltip .ui-tooltip-illustration");
      return image && !image.hidden && image.complete && image.naturalWidth===512;
    });
    assert.match(await page.locator("#ui-tooltip .ui-tooltip-description").textContent(),/closed planar profiles/);
    assert.equal(await page.locator("#loft svg .icon-handle-fill").count(),1);
    await page.evaluate(async()=>{
      const {Viewport}=await import("/src/viewport.ts");
      const original=Viewport.prototype.setSketches;
      Viewport.prototype.setSketches=function(...args){window.loftViewport=this;return original.apply(this,args);};
    });
    if(await page.locator("#output-dock").isHidden())await page.locator("#toggle-output").click();
    await page.locator("#js").fill(`
      const xy=scene.construction.builtin.planes.xy;
      for(const z of [0,20,40]){
        const support=z?{sceneId:scene.id,id:(await scene.construction.create({type:"offsetPlane",support:xy,offset:z})).id}:xy;
        const s=await scene.sketches.create(support);
        if(z)await s.primitives.add("rectangle",{from:[-10,-10],to:[10,10]});
        else await s.primitives.add("circle",{center:[0,0],diameter:20});
        await s.complete();
      }
      const guide=await scene.sketches.create(scene.construction.builtin.planes.xz);
      await guide.primitives.add("line",{from:[10,0],to:[10,40]});
      await guide.complete();
      return "loft fixture ready";
    `);
    await page.locator("#js").press("Enter");
    await page.waitForFunction(()=>!document.querySelector("#js").disabled && document.querySelector("#console-output").lastElementChild?.textContent.includes("loft fixture ready"));
    await page.locator("#toggle-output").click();
    await page.locator("#home").click();
    await page.locator("#loft").click();
    const hintAligned=await page.evaluate(()=>{
      const panel=document.querySelector("#tool-panel");
      const x=panel.querySelector("#loft-profiles").getBoundingClientRect().left;
      return Math.abs(panel.querySelector("#selection-hint").getBoundingClientRect().left-x)<1;
    });
    assert.ok(hintAligned,"Loft selection hint aligns with profile controls");
    await page.locator("#sketches-tab").click();
    const ready=async()=>{
      await page.waitForFunction(()=>document.querySelector("#apply") && !document.querySelector("#apply").disabled);
      // The viewport projects new markers on the next frame after a preview or view change.
      await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(resolve)));
    };
    const pick=await page.evaluate(()=>{
      const view=window.loftViewport, camera=view.camera;
      camera.updateMatrixWorld();
      const mesh=view.sketches.children.find(m=>m.visible);
      const bounds=document.querySelector("#model-canvas").getBoundingClientRect();
      // Find a visible point in this profile outside the floating tool windows.
      const positions=mesh.geometry.attributes.position;
      for(let i=0;i<positions.count;i++){
        const point=camera.position.clone().fromBufferAttribute(positions,i).multiplyScalar(0.65);
        const p=mesh.localToWorld(point).project(camera);
        const x=bounds.x+(p.x+1)*bounds.width/2,y=bounds.y+(1-p.y)*bounds.height/2;
        if(document.elementFromPoint(x,y)?.id!=="model-canvas")continue;
        const hit=view.pick(new PointerEvent("pointermove",{clientX:x,clientY:y}));
        if(hit?.kind==="region" && hit.ref.sketchId===mesh.userData.sketch)return [x,y];
      }
      throw new Error("Cannot locate first profile on the canvas");
    });
    await page.mouse.click(...pick);
    await page.waitForFunction(()=>document.querySelectorAll("#loft-profiles button").length===1);
    await page.locator("#object-list").getByRole("button",{name:"Sketch 2",exact:true}).click();await ready();
    await page.locator("#object-list").getByRole("button",{name:"Sketch 3",exact:true}).click();await ready();
    const continuity=i=>page.getByRole("combobox",{name:"Continuity for profile "+i,exact:true});
    assert.equal(await page.locator("#loft-profiles select").count(),3);
    for(const i of [1,2,3]){await continuity(i).selectOption("g2");await ready();}
    for(const i of [1,2,3]){await continuity(i).selectOption("g0");await ready();}
    const markers=page.locator(".loft-connection");
    const centers=()=>markers.evaluateAll(items=>items.map(item=>{
      const r=item.getBoundingClientRect();return [r.x+r.width/2,r.y+r.height/2];
    }));
    const initial=await centers();
    assert.equal(initial.length,4);
    assert.deepEqual(await page.locator(".loft-pin").allTextContents(),Array(3).fill(["1","2","3","4"]).flat());
    const checkMatch=async number=>{
      const active=page.locator('.loft-pin[aria-pressed="true"]');
      assert.equal(await active.textContent(),String(number));
      const aligned=await page.locator("#loft-match").evaluate((line,number)=>{
        const pins=[...document.querySelectorAll(".loft-pin")].filter(pin=>pin.textContent===String(number));
        return line.points.length===pins.length && pins.every((pin,i)=>{
          const r=pin.getBoundingClientRect(),p=line.points.getItem(i).matrixTransform(line.getScreenCTM());
          return Math.hypot(p.x-r.x-r.width/2,p.y-r.y-r.height/2)<1;
        });
      },number);
      assert.ok(aligned,"The selected line joins the matching marker on every profile");
    };
    await checkMatch(1);
    await page.getByRole("button",{name:"Drag connection point 2 on profile 1",exact:true}).click();
    await ready();
    assert.equal(await page.locator("#loft-profiles button").first().getAttribute("aria-pressed"),"true");
    await checkMatch(2);
    const onProfile=await page.locator("#loft-arrows").evaluate(arrows=>{
      const outline=document.querySelector("#loft-profiles-outline .selected");
      const length=arrows.getTotalLength();
      return length>40 && [0,.25,.5,.75,1].every(t=>outline.isPointInStroke(arrows.getPointAtLength(t*length)));
    });
    assert.ok(onProfile,"Both grip arrows follow the circular profile");
    const view=await page.evaluate(()=>window.loftViewport.captureView());
    await page.evaluate(view=>window.loftViewport.restoreView({...view,zoom:view.zoom*1.2}),view);
    await ready();
    await checkMatch(2);
    await page.evaluate(view=>window.loftViewport.restoreView(view),view);
    await ready();
    const start=initial[3], end=initial[0];
    const mid=start.map((v,i)=>(v+end[i])/2);
    const near=(a,b)=>Math.hypot(a[0]-b[0],a[1]-b[1])<2;
    const drag=async(from,to,group=false)=>{
      if(group)await page.keyboard.down("Shift");
      await page.mouse.move(...from);await page.mouse.down();await page.mouse.move(...to,{steps:5});
    };
    await drag(start,mid);
    await ready();
    assert.equal(await page.locator("#loft-profiles button").last().getAttribute("aria-pressed"),"true");
    assert.ok(near((await centers())[3],mid),"Drag a reference pin in one gesture to switch profiles and move it");
    await checkMatch(4);
    await page.keyboard.press("Escape");await page.mouse.up();await ready();
    await checkMatch(4);
    assert.ok((await centers()).every((p,i)=>near(p,initial[i])));
    await drag(start,mid);await page.mouse.up();await ready();
    const moved=await centers();
    assert.ok(near(moved[3],mid));
    assert.ok(moved.slice(0,3).every((p,i)=>near(p,initial[i])));
    await page.locator("#loft-auto").click();await ready();
    await drag(start,end,true);await page.mouse.up();await page.keyboard.up("Shift");await ready();
    const shifted=await centers();
    assert.ok(shifted.every((p,i)=>near(p,initial[(i+1)%4])));
    await checkMatch(4);
    await page.locator("#loft-up").click();
    await page.waitForFunction(()=>document.querySelector("#loft-error").textContent.includes("Order Loft profiles"));
    assert.ok(await page.locator("#apply").isDisabled());
    await page.locator("#loft-down").click();await ready();
    await page.locator("#loft-add-rail").click();
    assert.ok(await page.locator("#apply").isDisabled());
    await page.locator("#loft-remove-rail").click();await ready();
    await page.locator("#apply").click();
    await page.waitForFunction(()=>document.querySelector("#tool-panel").hidden);
    await page.getByRole("button",{name:"Loft 1 timeline feature",exact:true}).click({button:"right"});
    await page.getByRole("menuitem",{name:"Edit",exact:true}).click();await ready();
    assert.ok((await centers()).every((p,i)=>near(p,shifted[i])));
    await page.locator("#loft-add-rail").click();
    const railPoint=await page.evaluate(()=>{
      const view=window.loftViewport,rect=document.querySelector("#model-canvas").getBoundingClientRect();
      for(let z=2;z<39;z++){
        const p=view.camera.position.clone().set(10,0,z).project(view.camera);
        const x=rect.x+(p.x+1)*rect.width/2,y=rect.y+(1-p.y)*rect.height/2;
        if(document.elementFromPoint(x,y)?.id!=="model-canvas")continue;
        if(view.pick(new PointerEvent("pointermove",{clientX:x,clientY:y}))?.kind==="sketchCurve")return [x,y];
      }
      throw new Error("Cannot locate rail on the canvas");
    });
    await page.mouse.click(...railPoint);
    await page.waitForFunction(()=>!document.querySelector("#loft-use-rails").hidden);
    await page.locator("#loft-use-rails").click();await ready();
    assert.ok(await page.locator("#loft-auto").isDisabled());
    assert.equal(await page.locator(".loft-connection:disabled").count(),1);
    assert.equal(await page.locator(".loft-pin:disabled").count(),3);
    await page.locator("#cancel").click();
    await page.waitForFunction(()=>document.querySelector("#tool-panel").hidden);
    assert.equal(await page.locator(".loft-pin, .loft-guides").count(),0);
    await page.locator("#toggle-output").click();
    await page.locator("#js").fill(`
      const xy=scene.construction.builtin.planes.xy;
      const s=await scene.sketches.create(xy);
      const rim=await s.primitives.add("circle",{center:[50,0],diameter:20});
      await s.complete();
      const profile=await s.regions.only(),base=await core.solid.extrude(profile,{length1:8});
      const cap=await base.faces.endCap1({profile}).only();
      const wall=await base.faces.sideFaces1({profile,edge:rim.curves[0]}).only();
      const plane=await scene.construction.create({type:"offsetPlane",support:xy,offset:24});
      const top=await scene.sketches.create({sceneId:scene.id,id:plane.id});
      await top.primitives.add("circle",{center:[50,0],diameter:12});await top.complete();
      await core.solid.loft({sections:[{profile:cap},{profile:await top.regions.only()}],start:{type:"tangent",faces:[wall]}});
      return "wall blend ready";
    `);
    await page.locator("#js").press("Enter");
    await page.waitForFunction(()=>document.querySelector("#console-output").lastElementChild?.textContent.includes("wall blend ready") && !document.querySelector("#js").disabled);
    await page.locator("#toggle-output").click();
    const editBlend=async()=>{
      await page.getByRole("button",{name:"Loft 2 timeline feature",exact:true}).click({button:"right"});
      await page.getByRole("menuitem",{name:"Edit",exact:true}).click();await ready();
    };
    await editBlend();
    assert.equal(await continuity(1).inputValue(),"saved");
    assert.equal(await page.locator("#pick-start").count(),0);
    await continuity(1).selectOption("g2");await ready();
    await page.locator("#apply").click();
    await page.waitForFunction(()=>document.querySelector("#tool-panel").hidden);
    await editBlend();
    assert.equal(await continuity(1).inputValue(),"g2");
    await page.locator("#cancel").click();
    assert.deepEqual(errors,[]);
    console.log("Loft viewport picking, connection handles, validation, apply and timeline editing passed");
  } finally {await page.close();await server.close();}
}
