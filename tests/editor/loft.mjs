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
    const idle=()=>page.waitForFunction(()=>document.querySelector("#progress").hidden);
    const screenPoint=point=>page.evaluate(point=>{
      const v=window.loftViewport;v.camera.updateMatrixWorld();
      const p=v.camera.position.clone().set(...point).project(v.camera);
      const r=document.querySelector("#model-canvas").getBoundingClientRect();
      return [r.x+(1+p.x)*r.width/2,r.y+(1-p.y)*r.height/2];
    },point);
    const clickAt=async(point,shift=false)=>{
      const [x,y]=await screenPoint(point);
      if(shift)await page.keyboard.down("Shift");
      await page.mouse.move(x,y);await page.mouse.click(x,y);
      if(shift)await page.keyboard.up("Shift");
      await idle();
    };
    await editBlend();
    assert.equal(await continuity(1).inputValue(),"tangent");
    const walls=page.locator("#pick-loft-walls-0");
    assert.match(await walls.textContent(),/Face/i);
    await continuity(1).selectOption("curvature");await ready();
    assert.match(await walls.textContent(),/Face/i);
    await page.locator("#apply").click();
    await page.waitForFunction(()=>document.querySelector("#tool-panel").hidden);
    await editBlend();
    assert.equal(await continuity(1).inputValue(),"curvature");
    await page.locator("#clear-loft-walls-0").click();
    await page.waitForFunction(()=>document.querySelector("#loft-error").textContent.includes("adjoining walls"));
    assert.ok(await page.locator("#apply").isDisabled());
    await page.evaluate(()=>window.loftViewport.restoreView({mode:"orthographic",position:[50,-70,12],target:[50,0,12],span:44,zoom:1,up:[0,0,1]}));
    await clickAt([50,-10,4]);await ready();
    assert.match(await walls.textContent(),/Face/i);
    await continuity(1).selectOption("g2");await ready();
    assert.equal(await walls.count(),0);
    await page.locator("#apply").click();
    await page.waitForFunction(()=>document.querySelector("#tool-panel").hidden);
    await editBlend();
    assert.equal(await continuity(1).inputValue(),"g2");
    await page.locator("#cancel").click();
    const freshSurface=async source=>{
      await page.waitForFunction(()=>document.querySelector("#tool-panel").hidden && !document.querySelector("#menu-new").disabled && document.querySelector("#progress").hidden);
      await page.evaluate(()=>document.querySelector("#menu-new").click());
      await page.waitForFunction(()=>!document.querySelector(".timeline-feature") && document.querySelector("#progress").hidden);
      if(await page.evaluate(()=>document.querySelector("#workbench").value)!=="surface"){
        await page.locator("#workbench").click();
        await page.locator('#workbench-menu button[value="surface"]').click();
      }
      if(await page.locator("#output-dock").isHidden())await page.locator("#toggle-output").click();
      await page.locator("#js").fill(source+'\nreturn "surface scene ready";');
      await page.locator("#js").press("Enter");
      await page.waitForFunction(()=>!document.querySelector("#js").disabled && document.querySelector("#console-output").lastElementChild?.textContent.includes("surface scene ready"));
      await page.locator("#toggle-output").click();await idle();
      await page.evaluate(()=>window.loftViewport.restoreView({mode:"orthographic",position:[4,-62,43],target:[4,0,12],span:55,zoom:1,up:[0,0,1]}));
    };
    const editLast=async()=>{
      await page.locator(".timeline-feature").last().click({button:"right"});
      await page.getByRole("menuitem",{name:"Edit",exact:true}).click();
      await ready();
    };
    await freshSurface(`
      const xy=scene.construction.builtin.planes.xy;
      for(const z of [0,12,24]){
        const support=z?{sceneId:scene.id,id:(await scene.construction.create({type:"offsetPlane",support:xy,offset:z})).id}:xy;
        const s=await scene.sketches.create(support);
        const mid=z===12?4:0;
        await s.primitives.add("line",{from:[-10,0],to:[0,mid]});
        await s.primitives.add("line",{from:[0,mid],to:[12,0]});
        await s.complete();
      }`);
    await page.locator("#surfaceLoft").click();await idle();
    assert.ok(await page.locator("#loft-mode").isHidden());
    await clickAt([-5,0,0]);await clickAt([6,0,0],true);
    assert.match(await page.locator("#loft-profiles").textContent(),/Sketch 1, 2 curves/);
    await clickAt([6,0,0],true);
    await page.keyboard.down("Shift");
    await page.mouse.dblclick(...await screenPoint([-5,0,0]));
    await page.keyboard.up("Shift"); await idle();
    assert.match(await page.locator("#loft-profiles").textContent(),/Sketch 1, 2 curves/);
    await page.mouse.dblclick(...await screenPoint([-5,0,0])); await idle();
    assert.equal(await page.locator("#loft-profiles select").count(),1);
    assert.match(await page.locator("#loft-profiles").textContent(),/Sketch 1, 2 curves/);
    await page.locator("#sketches-tab").click();
    for(const n of [2,3]){
      await page.locator("#object-list").getByRole("button",{name:"Sketch "+n,exact:true}).click();
      await ready();
    }
    assert.equal(await page.locator("#loft-profiles select").count(),3);
    await continuity(2).selectOption("g2");await ready();
    assert.equal(await page.locator("#loft-profiles-outline polyline").count(),3);
    assert.equal(await page.locator(".loft-connection:disabled").count(),2);
    const free=page.locator(".loft-connection:enabled").first();
    const box=await free.boundingBox();
    await page.mouse.move(box.x+box.width/2,box.y+box.height/2);await page.mouse.down();
    await page.mouse.move(...await screenPoint([3,3,12]),{steps:6});await page.mouse.up();
    await ready();
    assert.ok(await page.locator("#loft-auto").isEnabled());
    if(process.env.PAMATCAD_SURFACE_SCREENSHOTS)await page.screenshot({path:process.env.PAMATCAD_SURFACE_SCREENSHOTS+"/loft.png"});
    await page.locator("#apply").click();await idle();
    await editLast();
    assert.equal(await continuity(2).inputValue(),"g2");
    await page.locator("#loft-profiles button").nth(1).click();
    assert.ok(await page.locator("#loft-auto").isEnabled());
    await page.locator("#loft-auto").click();await ready();
    await page.locator("#apply").click();await idle();
    await freshSurface(`
      const plane=scene.construction.builtin.planes.xy;
      for(const offset of [0,6,12,18,24])await core.surface.patch({sceneId:scene.id,grid:{plane,width:10,height:5,offset}});`);
    const labels=()=>page.locator("#object-list .object-row").evaluateAll(rows=>rows.map(r=>r.textContent.trim()));
    assert.deepEqual(await labels(),[1,2,3,4,5].map(n=>"Surface "+n));
    await clickAt([5,2.5,6]);await clickAt([5,2.5,18],true);
    assert.deepEqual(await page.evaluate(()=>window.loftViewport.selection.map(i=>i.kind)),["face","face"]);
    await page.locator("#surfaceMoveFaces").click();await ready();
    assert.match(await page.locator("#pick-source").textContent(),/2 items/);
    await page.locator("#pattern-translateX").fill("3 mm");await ready();
    // Hit the moved sheet outside its original footprint, then select it again.
    await clickAt([12,2.5,18],true);await ready();
    assert.match(await page.locator("#pick-source").textContent(),/Surface 2, face/);
    await clickAt([5,2.5,18],true);await ready();
    assert.match(await page.locator("#pick-source").textContent(),/2 items/);
    await page.locator("#cancel").click();await idle();
    assert.deepEqual(await labels(),[1,2,3,4,5].map(n=>"Surface "+n));
    await page.keyboard.press("Backspace");await idle();
    await page.waitForFunction(()=>document.querySelectorAll(".timeline-feature").length===6);
    assert.deepEqual(await labels(),["Surface 1","Surface 3","Surface 5"]);
    await editLast();
    assert.match(await page.locator("#pick-surface-faces").textContent(),/2 items/);
    await page.locator("#cancel").click();await idle();
    await clickAt([5,2.5,12]);
    await page.locator("#surfaceDeleteFaces").click();await ready();
    await page.locator("#cancel").click();await idle();
    assert.equal((await labels()).length,3);
    await page.keyboard.press("Delete");await idle();
    assert.deepEqual(await labels(),["Surface 1","Surface 5"]);
    console.log("Surface Loft curves, open handles, G2, timeline editing, grouped deletion and stable surface numbers passed");
    await freshSurface(`
      const sceneId=scene.id;
      const xy=scene.construction.builtin.planes.xy;
      const sketch=await scene.sketches.create(xy);
      const a=await sketch.primitives.add("line",{from:[0,12],to:[0,0]});
      const b=await sketch.primitives.add("line",{from:[0,0],to:[12,0]});
      await sketch.complete();
      const src=await core.surface.extrude({sceneId,profile:{curves:[...a.curves,...b.curves].map(curve=>({type:"sketch",curve}))},distance:15});
      const xz=await scene.construction.create({type:"offsetPlane",support:scene.construction.builtin.planes.xz,offset:10});
      const target=await scene.sketches.create({sceneId,id:xz.id});
      const line=await target.primitives.add("line",{from:[-10,15],to:[-10,0]});
      await target.complete();`);
    await page.evaluate(()=>window.loftViewport.restoreView({mode:"orthographic",position:[-45,-85,45],target:[0,0,7],span:44,zoom:1,up:[0,0,1]}));
    await page.locator("#surfaceLoft").click();await idle();
    await clickAt([0,0,7]);await clickAt([-10,-10,7]);await ready();
    assert.match(await page.locator("#loft-profiles").textContent(),/Surface 1, edge/);
    const support=page.locator("#pick-loft-support-0-0");
    assert.equal(await support.count(),0);
    await continuity(1).selectOption("g2");
    await support.waitFor();
    assert.equal(await support.getAttribute("aria-pressed"),"true");
    assert.ok(await page.locator("#apply").isDisabled());
    await clickAt([0,6,7]);await ready();
    const firstSupport=await support.textContent();
    assert.match(firstSupport,/Surface 1, face/);
    await support.click();
    await clickAt([6,0,7]);await ready();
    const secondSupport=await support.textContent();
    assert.notEqual(firstSupport,secondSupport);
    if(process.env.PAMATCAD_SURFACE_SCREENSHOTS)await page.screenshot({path:process.env.PAMATCAD_SURFACE_SCREENSHOTS+"/loft-support.png"});
    await page.locator("#apply").click();await idle();
    await editLast();
    assert.equal(await support.textContent(),secondSupport);
    await page.locator("#clear-loft-support-0-0").click();
    assert.ok(await page.locator("#apply").isDisabled());
    await continuity(1).selectOption("g0");await ready();
    assert.equal(await support.count(),0);
    await page.locator("#cancel").click();await idle();

    await freshSurface(`
      const sceneId=scene.id;
      const s=await scene.sketches.create(scene.construction.builtin.planes.xy);
      await s.primitives.add("rectangle",{from:[0,0],to:[10,10]});
      await s.complete();
      const cube=await core.solid.extrude(await s.regions.only(),{length1:10});
      const body=await scene.bodies.get(cube.newSolids[0].id);
      const faces=await Promise.all([[1,0,0],[0,-1,0],[0,0,1]].map(normal=>body.faces.query({normal}).only()));
      const split=await core.surface.unstitch({sceneId,faces});
      const parts=await Promise.all(split.newSurfaces.map(ref=>scene.getProxyFor(ref)));
      await core.surface.deleteFaces({sceneId,faces:[parts[0].faces[0].face,parts[2].faces[0].face]});`);
    await page.evaluate(()=>window.loftViewport.restoreView({mode:"orthographic",position:[50,-25,32],target:[6,5,5],span:25,zoom:1,up:[0,0,1]}));
    await page.locator("#surfaceLoft").click();await idle();
    await clickAt([10,10,5]);await clickAt([10,0,5]);await ready();
    const reverse=page.locator("#loft-reverse");
    assert.equal(await reverse.getAttribute("aria-pressed"),"true");
    await reverse.click();
    await page.waitForFunction(()=>document.querySelector("#loft-error").textContent.length>0);
    assert.ok(await page.locator("#apply").isDisabled());
    await reverse.click();await ready();
    for(const mode of ["g1","g2"]){
      for(const n of [1,2]){await continuity(n).selectOption(mode);await ready();}
      if(process.env.PAMATCAD_SURFACE_SCREENSHOTS)await page.screenshot({path:process.env.PAMATCAD_SURFACE_SCREENSHOTS+"/loft-cube-"+mode+".png"});
    }
    await page.locator("#apply").click();await idle();
    await editLast();
    assert.equal(await reverse.getAttribute("aria-pressed"),"true");
    for(const n of [1,2])assert.equal(await continuity(n).inputValue(),"g2");
    await page.locator("#cancel").click();await idle();
    console.log("Surface Loft pairs unstitched cube edges, honors reversal and reopens the rounded blend");

    await freshSurface(`
      const s=await scene.sketches.create(scene.construction.builtin.planes.xy);
      const arc=await s.primitives.add("arc",{center:[0,0],radius:20,start:45,end:315});
      await s.complete();
      await core.surface.extrude({sceneId:scene.id,profile:{curves:arc.curves.map(curve=>({type:"sketch",curve}))},distance:10});`);
    await page.evaluate(()=>window.loftViewport.restoreView({mode:"orthographic",position:[90,14,66],target:[0,0,4],span:55,zoom:1,up:[0,0,1]}));
    await page.locator("#surfaceLoft").click();await idle();
    const r=Math.sqrt(200);
    await clickAt([r,r,5]);await clickAt([r,-r,5]);await ready();
    assert.equal(await reverse.getAttribute("aria-pressed"),"true");
    for(const n of [1,2]){
      await continuity(n).selectOption("g2");await ready();
      assert.equal(await page.locator('[id^="pick-loft-support"]').count(),0);
    }
    if(process.env.PAMATCAD_SURFACE_SCREENSHOTS)await page.screenshot({path:process.env.PAMATCAD_SURFACE_SCREENSHOTS+"/loft-g2.png"});
    await page.locator("#apply").click();await idle();
    await editLast();
    for(const n of [1,2])assert.equal(await continuity(n).inputValue(),"g2");
    await page.locator("#cancel").click();
    console.log("Surface Loft free-edge continuity and shared-edge support selection passed");
    for(const solid of [false,true]){
      await freshSurface(`
        const xy=scene.construction.builtin.planes.xy;
        const profile=await scene.sketches.create({sceneId:scene.id,id:(await scene.construction.create({type:"offsetPlane",support:xy,offset:12})).id});
        await profile.primitives.add("circle",{center:[0,0],diameter:19});
        await profile.complete();
        const tips=await scene.sketches.create(scene.construction.builtin.planes.xz);
        for(const position of [[-4,-4],[4,28]])await tips.primitives.add("point",{position});
        await tips.complete();`);
      await page.locator("#construction-tab").click();
      const eye=page.locator('.tree-visibility[aria-controls="object-list"]');
      if(await eye.getAttribute("aria-pressed")==="true")await eye.click();
      await page.locator("#bodies-tab").click();
      await page.evaluate(()=>window.loftViewport.restoreView({mode:"orthographic",position:[40,-85,42],target:[0,0,12],span:48,zoom:1,up:[0,0,1]}));
      if(solid){
        await page.locator("#workbench").click();
        await page.locator('#workbench-menu button[value="solid"]').click();
      }
      await page.locator(solid?"#loft":"#surfaceLoft").click();await idle();
      assert.equal(await page.locator("#loft-mode").isVisible(),solid);
      const prefix=solid?"/solid-loft-":"/loft-";
      const pointButton=page.locator("#loft-pick-point"), influence=page.locator("#loft-strength");
      await pointButton.click();await clickAt([-4,0,-4]);
      await clickAt([1,1,12]);await ready();
      assert.equal(await page.locator("#loft-profiles select").count(),1);
      assert.ok(await influence.isHidden());
      await pointButton.click();await clickAt([4,0,28]);await ready();
      await continuity(2).selectOption("g2");await ready();
      await influence.fill("50 + 50");await ready();
      const arrows=()=>page.evaluate(()=>window.loftViewport.handles.items.filter(h=>h.id.startsWith("loft-influence")).map(h=>({
        origin:h.origin,tip:h.origin.map((x,i)=>x+h.direction[i]*h.value*h.factor),value:h.value
      })));
      const handles=await arrows();
      assert.equal(handles.length,2);
      const [ox,oy]=await screenPoint(handles[0].origin),[tx,ty]=await screenPoint(handles[0].tip);
      const len=Math.hypot(tx-ox,ty-oy),dx=(tx-ox)/len,dy=(ty-oy)/len;
      await page.mouse.move(tx+34*dx,ty+34*dy);await page.mouse.down();
      await page.mouse.move(tx+54*dx,ty+54*dy,{steps:5});await page.mouse.up();await ready();
      const changed=Number(await influence.inputValue());
      assert.ok(changed>100);
      assert.deepEqual((await arrows()).map(h=>h.value),[changed,changed]);
      await influence.fill("75 * 2");await ready();
      await page.locator("#loft-profiles button").nth(1).click();await ready();
      assert.deepEqual((await arrows()).map(h=>h.value),[150,150]);
      if(process.env.PAMATCAD_SURFACE_SCREENSHOTS)await page.screenshot({path:process.env.PAMATCAD_SURFACE_SCREENSHOTS+prefix+"influence.png"});
      await page.locator("#apply").click();await idle();
      await page.waitForFunction(()=>document.querySelector("#tool-panel").hidden);
      if(process.env.PAMATCAD_SURFACE_SCREENSHOTS){
        await page.screenshot({path:process.env.PAMATCAD_SURFACE_SCREENSHOTS+prefix+"tips.png"});
        await page.locator('#web-menu summary[aria-controls="file-menu-items"]').click();
        const [download]=await Promise.all([page.waitForEvent("download"),page.locator("#menu-download").click()]);
        await download.saveAs(process.env.PAMATCAD_SURFACE_SCREENSHOTS+prefix+"tips.pamatcad");
      }
      await editLast();
      assert.equal(await page.locator("#loft-profiles").getByText("Sharp tip").count(),2);
      await page.locator("#loft-profiles button").nth(1).click();
      await influence.focus();
      assert.equal(await influence.inputValue(),"75 * 2");
      await page.locator("#cancel").click();await idle();
      console.log((solid?"Solid":"Surface")+" Loft sharp tips and linked tangent arrows survive Apply and edit");
    }
    assert.deepEqual(errors,[]);
    console.log("Loft viewport picking, connection handles, validation, apply and timeline editing passed");
  } catch (error) {
    if(process.env.PAMATCAD_SURFACE_SCREENSHOTS)await page.screenshot({path:process.env.PAMATCAD_SURFACE_SCREENSHOTS+"/loft-failure.png"});
    console.error(await page.locator("#status").textContent(),errors);
    throw error;
  } finally {await page.close();await server.close();}
}
