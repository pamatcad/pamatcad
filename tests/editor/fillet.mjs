import assert from "node:assert/strict";
import { holePlate, slotPlate } from "../support/fillet.ts";
import { createRequire } from "node:module";
import { resolve } from "node:path";
const require = createRequire(resolve("apps/editor/package.json"));
const {createServer} = await import(require.resolve("vite"));

export async function testFilletEditor(browser) {
  const server=await createServer({root:resolve("apps/editor"),configFile:resolve("apps/editor/vite.config.ts"),mode:"web",server:{host:"127.0.0.1",port:0,watch:null,hmr:false},logLevel:"error"});
  await server.listen();
  const context=await browser.newContext({viewport:{width:1440,height:1000}}),page=await context.newPage();
  const errors=[];page.on("pageerror",error=>errors.push(String(error)));
  try {
    await page.goto("http://127.0.0.1:"+server.httpServer.address().port);
    await page.waitForFunction(()=>document.querySelector("#new-sketch")&&!document.querySelector("#new-sketch").disabled);
    await page.evaluate(async()=>{
      const {Viewport}=await import("/src/viewport.ts"),original=Viewport.prototype.setSketches;
      Viewport.prototype.setSketches=function(...args){window.filletViewport=this;return original.apply(this,args);};
    });
    let serial=0;
    const idle=()=>page.waitForFunction(()=>document.querySelector("#progress").hidden);
    const ready=async()=>{try{await page.waitForFunction(()=>document.querySelector("#apply")&&!document.querySelector("#apply").disabled&&document.querySelector("#progress").hidden);}catch(e){throw Error("Fillet: "+await page.locator("#fillet-error").textContent(),{cause:e});}};
    const run=async source=>{
      if(await page.locator("#output-dock").isHidden())await page.locator("#toggle-output").click();
      const marker="fillet-"+(++serial);await page.locator("#js").fill(`return {marker:${JSON.stringify(marker)},value:await(async()=>{${source}})()}`);await page.locator("#js").press("Enter");
      await page.waitForFunction(marker=>!document.querySelector("#js").disabled&&document.querySelector("#console-output").lastElementChild?.textContent.includes(marker),marker);
      return JSON.parse(await page.locator("#console-output > :last-child").textContent()).value;
    };
    const point=world=>page.evaluate(async world=>{
      await new Promise(requestAnimationFrame);
      await new Promise(requestAnimationFrame);
      const v=window.filletViewport,r=document.querySelector("#model-canvas").getBoundingClientRect();v.camera.updateMatrixWorld();
      const p=v.camera.position.clone().set(...world).project(v.camera);return {x:r.x+(p.x+1)*r.width/2,y:r.y+(1-p.y)*r.height/2};
    },world);
    const click=async world=>{const p=await point(world);await page.mouse.move(p.x,p.y);await page.mouse.click(p.x,p.y);await idle();};
    await run('await scene.parameters.add({name:"gridfinity_rounding",unit:"mm",formula:"2"});const s=await scene.sketches.create(scene.construction.builtin.planes.xy);await s.primitives.add("rectangle",{from:[0,0],to:[10,10]});await s.complete();await core.solid.extrude(await s.regions.only(),{length1:10});');
    await page.locator("#toggle-output").click();
    await page.evaluate(()=>{const v=window.filletViewport;v.restoreView({...v.captureView(),position:[24,-32,23],target:[5,5,5],span:30,zoom:1});});
    assert.equal(await page.locator('#solid-ribbon [aria-label="Edit"] #fillet').count(),1);
    await page.locator("#fillet").click();await idle();assert.ok(await page.locator("#apply").isDisabled());
    // The far vertical edge is occluded by the cube, but can be hovered and picked.
    const hidden=[0,10,5],p=await point(hidden);await page.mouse.move(p.x,p.y);
    await page.waitForFunction(()=>window.filletViewport.hover?.kind==="edge");
    const hover=await page.evaluate(()=>{
      const v=window.filletViewport,b=v.bodies.children[0];
      const faces=v.ray.intersectObject(b,false);
      return {kind:v.hover?.kind,id:v.hover?.ref.edgeId,depthTest:b.edgeHover?.material.depthTest,
        front:faces[0]?.distance,edgeDistance:v.camera.position.clone().set(0,10,5).distanceTo(v.ray.ray.origin)};
    });
    assert.equal(hover.kind,"edge");assert.equal(hover.depthTest,false);assert.ok(hover.front<hover.edgeDistance-1);
    await page.mouse.click(p.x,p.y);await ready();
    assert.equal(await page.evaluate(()=>window.filletViewport.selection.length),1);
    assert.ok(await page.evaluate(()=>{const b=window.filletViewport.bodies.children[0];return b.visible&&!b.material[0].visible&&b.edgeHighlight.visible&&!b.edgeHighlight.material.depthTest;}));
    // The same original edge is still pickable after the preview replaced its surfaces.
    await click(hidden);assert.equal(await page.evaluate(()=>window.filletViewport.selection.length),0);
    await page.locator("#clear-edges").click({force:true});
    await click([5,5,10]);await ready();
    assert.equal(await page.evaluate(()=>window.filletViewport.selection.length),4);
    await click([5,5,10]);await ready();assert.equal(await page.evaluate(()=>window.filletViewport.selection.length),4);
    await page.locator("#fillet-radius").fill("ro");
    await page.waitForFunction(()=>document.querySelector('#fillet-radius').getAttribute('aria-invalid')==='true'&&document.querySelector('#progress').hidden);
    assert.match(await page.locator("#fillet-radius-error").textContent(),/Unknown document dimension ro/);
    assert.equal(await page.locator("#fillet-error").textContent(),"");assert.ok(await page.locator("#apply").isDisabled());
    await page.getByRole("listbox",{name:"Parameter suggestions"}).getByRole("option").filter({hasText:"gridfinity_rounding"}).click();await ready();
    assert.equal(await page.locator("#fillet-radius").inputValue(),"gridfinity_rounding");
    assert.ok(await page.locator("#fillet-radius-error").isHidden());assert.equal(await page.locator("#fillet-error").textContent(),"");
    await page.locator("#fillet-radius").fill("100 mm");await idle();assert.ok(await page.locator("#apply").isDisabled());
    assert.ok((await page.locator("#fillet-error").textContent()).length>0,"Geometry failures retain the footer message");
    await page.locator("#fillet-radius").fill("2 mm");await ready();
    await page.evaluate(()=>{
      const input=document.querySelector("#fillet-radius");
      for(const value of ["1 mm","2 mm"]){input.value=value;input.dispatchEvent(new Event("input",{bubbles:true}));}
      document.querySelector("#cancel").click();
    });await idle();
    assert.ok(Math.abs(await run('return(await(await scene.bodies.get((await scene.bodies.all())[0].id)).properties()).volume.value;')-1000)<1e-6);
    await page.locator("#toggle-output").click();
    // Face preselection seeds the tool; its expansion remains explicit edge selection.
    await click([5,5,10]);
    assert.equal(await page.evaluate(()=>window.filletViewport.selection[0]?.kind),"face",JSON.stringify(await page.evaluate(()=>({view:window.filletViewport.captureView(),selection:window.filletViewport.selection}))));
    await page.locator("#fillet").click();await ready();
    assert.equal(await page.evaluate(()=>window.filletViewport.selection.length),4);
    const chainingHint=page.locator("#fillet-chaining-hint");
    await page.locator("#fillet-radius-type").selectOption("variable");await ready();
    assert.equal(await page.locator("#fillet-chaining option:checked").textContent(),"Tangent chain");
    assert.ok(await chainingHint.isVisible());
    assert.match(await chainingHint.textContent(),/None of the 4 selected edges meet tangentially/);
    await page.locator("#clear-edges").click();await idle();
    assert.ok(await chainingHint.isHidden());
    await page.locator("#fillet-radius-type").selectOption("constant");await idle();
    // When front/back edges overlap in projection, the visible front edge wins.
    await page.evaluate(()=>{const v=window.filletViewport;v.restoreView({...v.captureView(),position:[30,5,5],target:[5,5,5],span:30,zoom:1});});
    const front=await point([10,0,5]);await page.mouse.move(front.x,front.y);
    assert.ok(await page.evaluate(()=>{const v=window.filletViewport,b=v.bodies.children[0].proxy,e=b.edges.find(e=>e.edge.edgeId===v.hover?.ref.edgeId);return e&&Array.from(b.edgePoints.slice(e.firstPoint*3,(e.firstPoint+e.pointCount)*3)).every((n,i)=>i%3===2||Math.abs(n-(i%3===0?10:0))<1e-6);}));
    await page.locator("#bodies-tab").click();
    await page.locator("#object-list").getByRole("button",{name:"Hide Body 1",exact:true}).click();
    await page.mouse.move(front.x+20,front.y);await page.mouse.move(front.x,front.y);
    assert.equal(await page.evaluate(()=>window.filletViewport.hover?.kind),undefined);
    await page.locator("#object-list").getByRole("button",{name:"Show Body 1",exact:true}).click();
    await page.evaluate(()=>{const v=window.filletViewport;v.restoreView({...v.captureView(),position:[24,-32,23],target:[5,5,5],span:30,zoom:1});});
    await click([10,0,5]);await ready();
    await page.evaluate(()=>{
      const input=document.querySelector("#fillet-radius");
      for(const value of ["3 mm","100 mm","1 mm","2 mm"]){input.value=value;input.dispatchEvent(new Event("input",{bubbles:true}));}
    });await ready();
    const original=await page.locator('#document-tabs [aria-selected="true"]').getAttribute("data-document");
    await page.getByText("File",{exact:true}).click();await page.getByRole("button",{name:"New",exact:true}).click();await idle();
    assert.ok(await page.locator("#tool-panel").isHidden());
    assert.equal(await page.evaluate(()=>window.filletViewport.preview.children.length),0);
    await page.locator(`#document-tabs [data-document="${original}"]`).click();await ready();
    assert.equal(await page.locator("#fillet-radius").inputValue(),"2 mm");
    assert.equal(await page.evaluate(()=>window.filletViewport.selection.length),1);
    const grips=page.locator(".edge-grip:not(.fillet-position)");
    const [base,tip]=await grips.locator(".edge-axis").evaluate(async axis=>{
      await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
      return [0,-24].map(y=>{
        const p=new DOMPoint(0,y).matrixTransform(axis.getScreenCTM());return [p.x,p.y];
      });
    });
    await page.mouse.move(...base);await page.mouse.down();await page.mouse.move(...tip,{steps:4});await page.mouse.up();await ready();
    assert.ok(parseFloat(await page.locator("#fillet-radius").inputValue())>2);
    assert.equal(await page.locator("#fillet-canvas-radius").inputValue(),await page.locator("#fillet-radius").inputValue());
    // Panel and viewport inputs edit the same formula in every radius type.
    await page.locator("#fillet-canvas-radius").fill("1.5 mm");await ready();
    assert.equal(await page.locator("#fillet-radius").inputValue(),"1.5 mm");
    await page.locator("#fillet-radius-type").selectOption("perEdge");await ready();
    assert.equal(await grips.count(),1);
    assert.equal(await page.locator("#fillet-edge-radii textarea").count(),1);
    await page.locator("#fillet-edge-radii textarea").fill("1.25 mm");await ready();
    assert.equal(await page.locator('textarea[id^="fillet-canvas-"]').inputValue(),"1.25 mm");
    await page.locator("#fillet-connection").selectOption("smooth");await page.locator("#fillet-transition-size").fill("2 mm");await ready();
    assert.match(await page.locator("#fillet-connection-hint").textContent(),/No transition/);
    await page.locator("#fillet-radius-type").selectOption("startEnd");await page.locator("#fillet-end-radius").fill("2 mm");await ready();
    assert.equal(await page.locator('textarea[id^="fillet-canvas-"]').count(),2);
    assert.equal(await grips.count(),2);
    assert.equal(await page.locator("#fillet-chaining").inputValue(),"chain");
    await page.locator("#fillet-chaining").selectOption("everyEdge");await ready();
    await page.locator("#fillet-radius-type").selectOption("variable");await ready();
    assert.equal(await page.locator("#fillet-smoothing").inputValue(),"0.5");
    await page.locator("#fillet-add-point").click();await ready();
    assert.equal(await page.locator(".fillet-stop").count(),3);
    await page.locator(".fillet-point-row:visible textarea").fill("2.5 mm");await ready();
    await page.locator("#fillet-point-position").fill("60");await ready();
    assert.equal(await page.locator('textarea[id^="fillet-canvas-"]').count(),3);
    assert.equal(await grips.count(),3);
    const diamond=page.locator(".fillet-position");
    const [pin,target]=await diamond.evaluate(async el=>{
      await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
      const rect=el.getBoundingClientRect(),x=rect.x+rect.width/2,y=rect.y+rect.height/2;
      const start=document.querySelector(".edge-grip .edge-station").getScreenCTM();
      return [[x,y],[(x+start.e)/2,(y+start.f)/2]];
    });
    await page.mouse.move(...pin);await page.mouse.down();await page.mouse.move(...target,{steps:5});await page.mouse.up();await ready();
    assert.ok(Math.abs(Number(await page.locator("#fillet-point-position").inputValue())-30)<1);
    assert.deepEqual(await page.locator('.fillet-stop[aria-pressed="false"]').evaluateAll(items=>items.map(item=>item.style.left)),["0%","100%"]);
    const stop=page.locator('.fillet-stop[aria-pressed="true"]'),bounds=await stop.boundingBox(),track=await page.locator("#fillet-profile-track").boundingBox();
    await page.mouse.move(bounds.x+bounds.width/2,bounds.y+bounds.height/2);await page.mouse.down();
    await page.mouse.move(track.x+track.width*.45,bounds.y+bounds.height/2,{steps:5});await page.mouse.up();await ready();
    assert.ok(Math.abs(Number(await page.locator("#fillet-point-position").inputValue())-45)<1);
    await page.locator("#fillet-smoothing").fill("2");await idle();assert.ok(await page.locator("#apply").isDisabled());
    await page.locator("#fillet-smoothing").fill("0.5");await ready();
    await page.screenshot({path:"/tmp/pamatcad-fillet-variable-tool.png"});
    await page.locator("#fillet-delete-point").click();await ready();assert.equal(await page.locator(".fillet-stop").count(),2);
    await diamond.waitFor({state:"detached"});
    await page.locator("#fillet-radius-type").selectOption("constant");await page.locator("#fillet-radius").fill("2 mm");await ready();
    await page.mouse.move(900,800);
    await page.screenshot({path:"/tmp/pamatcad-fillet-tool.png"});
    await page.locator("#apply").click();await idle();
    const result=await run('const b=await scene.bodies.get((await scene.bodies.all())[0].id);return {volume:(await b.properties()).volume.value,feature:(await scene.features.get((await scene.timeline.list()).at(-1).id)).operation.type};');
    assert.equal(result.feature,"fillet");assert.ok(Math.abs(result.volume-(1000-40*(1-Math.PI/4)))<1e-6);
    await page.locator(".timeline-feature").last().click();
    await page.waitForFunction(() => window.filletViewport.bodies.children[0]?.geometry.groups.some(group => group.materialIndex === 1));
    assert.ok(await page.evaluate(() => window.filletViewport.bodies.children[0].geometry.groups.some(group => group.materialIndex === 0)));
    await page.locator("#status").click();
    await page.locator("#toggle-output").click();
    await page.locator(".timeline-feature").last().click({button:"right"});await page.getByRole("menuitem",{name:"Edit",exact:true}).click();await ready();
    assert.match(await page.locator("#fillet-radius").inputValue(),/2/);
    await page.locator("#fillet-radius").fill("1 mm");await ready();await page.locator("#apply").click();await idle();
    assert.equal(await page.evaluate(()=>window.filletViewport.filter),"all");
    assert.ok(await page.evaluate(()=>window.filletViewport.bodies.children.every(b=>b.material.every(m=>m.visible))));
    // Roll back one operation and insert a fillet through the actual ribbon.
    await page.getByText("File",{exact:true}).click();await page.getByRole("button",{name:"New",exact:true}).click();await idle();
    await run('const s=await scene.sketches.create(scene.construction.builtin.planes.xy);await s.primitives.add("rectangle",{from:[0,0],to:[10,10]});await s.complete();await core.solid.extrude(await s.regions.only(),{length1:10});await scene.construction.create({type:"offsetPlane",support:scene.construction.builtin.planes.xy,offset:12});');
    await page.locator("#toggle-output").click();
    await page.evaluate(()=>{const v=window.filletViewport;v.restoreView({...v.captureView(),position:[24,-32,23],target:[5,5,5],span:30,zoom:1});});
    await page.locator('.timeline-boundary[data-after="2"]').click();await idle();
    assert.ok(await page.locator("#fillet").isEnabled());assert.ok(await page.locator("#new-sketch").isEnabled());
    await page.locator("#fillet").click();await idle();
    await page.locator("#fillet-radius").fill("0.5 mm");await click(hidden);await ready();
    await page.locator("#cancel").click();await idle();
    assert.equal(await page.locator('.timeline-boundary[aria-current="true"]').getAttribute("data-after"),"2");
    assert.equal(await page.locator(".timeline-feature").count(),3);
    await page.locator("#fillet").click();await idle();
    await ready();assert.equal(await page.evaluate(()=>window.filletViewport.selection.length),1);
    await page.locator("#apply").click();await idle();
    assert.equal(await page.locator('.timeline-boundary[aria-current="true"]').getAttribute("data-after"),"3");
    assert.equal(await page.locator(".timeline-feature").count(),4);
    assert.ok(await page.locator("#fillet").isEnabled(),"Stale successors leave the current prefix editable");
    await page.screenshot({path:"/tmp/pamatcad-timeline-insertion.png"});
    await page.locator('.timeline-boundary[data-after="4"]').click();await idle();
    assert.equal(await page.locator('.timeline-boundary[aria-current="true"]').getAttribute("data-after"),"4");
    assert.equal(await page.locator(".timeline-feature").count(),4);
    // Build the scenario through public commands, then exercise the real file/tool flow.
    const holeArchive = await run(`const fixture=await (${holePlate.toString()})(core);const file=(await fixture.scene.save()).file.base64;await fixture.scene.close();return file;`);
    await page.locator("#toggle-output").click();
    const chooser=page.waitForEvent("filechooser");
    await page.evaluate(()=>document.getElementById("menu-upload").click());
    await(await chooser).setFiles({name:"hole-contact.pamatcad",mimeType:"application/octet-stream",buffer:Buffer.from(holeArchive,"base64")});
    await page.waitForFunction(()=>window.filletViewport.bodies.children[0]?.proxy.edges.length===24&&document.querySelector("#progress").hidden);
    await page.evaluate(()=>{const v=window.filletViewport;v.restoreView({...v.captureView(),position:[65,-80,70],target:[0,0,2.5],span:64,zoom:1});});
    await page.locator("#fillet").click();await idle();
    await page.locator("#fillet-radius").fill("1.1 mm");await idle();
    await click([0,0,5]);await ready();
    assert.equal(await page.evaluate(()=>window.filletViewport.selection.length),8);
    for(const world of [[20,-10,2.5],[20,10,2.5],[-20,-10,2.5],[-20,10,2.5]])await click(world);
    await ready();assert.equal(await page.evaluate(()=>window.filletViewport.selection.length),12);
    await page.mouse.move(900,800);
    await page.screenshot({path:"/tmp/pamatcad-fillet-overlap-tool.png"});
    await page.locator("#apply").click();await idle();
    assert.ok(Math.abs(await run('return(await(await scene.bodies.get((await scene.bodies.all())[0].id)).properties()).volume.value;')-3379.33859)<.001);
    await page.locator("#toggle-output").click();
    await page.locator(".timeline-feature").last().click({button:"right"});await page.getByRole("menuitem",{name:"Edit",exact:true}).click();await ready();
    await page.locator("#clear-edges").click();await idle();
    await page.locator("#fillet-radius").fill("1 mm");await idle();
    for(const world of [[20,0,5],[0,-10,5],[-20,0,5],[0,10,5],[20,-10,2.5],[20,10,2.5],[-20,-10,2.5],[-20,10,2.5]])await click(world);
    await ready();assert.equal(await page.evaluate(()=>window.filletViewport.selection.length),8);
    await page.locator("#apply").click();await idle();
    assert.ok(Math.abs(await run('return(await(await scene.bodies.get((await scene.bodies.all())[0].id)).properties()).volume.value;')-3405.13868237)<.0001);
    await page.locator("#toggle-output").click();
    const slotArchive = await run(`const fixture=await (${slotPlate.toString()})(core);const file=(await fixture.scene.save()).file.base64;await fixture.scene.close();return file;`);
    await page.locator("#toggle-output").click();
    const slotChooser=page.waitForEvent("filechooser");
    await page.evaluate(()=>document.getElementById("menu-upload").click());
    await(await slotChooser).setFiles({name:"slot-contact.pamatcad",mimeType:"application/octet-stream",buffer:Buffer.from(slotArchive,"base64")});
    await page.waitForFunction(()=>window.filletViewport.bodies.children[0]?.proxy.edges.length===24&&
      !window.filletViewport.bodies.children[0].proxy.edges.some(e=>e.closed)&&document.querySelector("#progress").hidden);
    await page.evaluate(()=>{const v=window.filletViewport;v.restoreView({...v.captureView(),position:[-45,-60,55],target:[0,0,2.5],span:55,zoom:1});});
    await page.locator("#fillet").click();await idle();
    await page.locator("#fillet-radius").fill("3 mm");await idle();
    await click([-10.949952036,-1.050294261,5]);await ready();
    assert.equal(await page.evaluate(()=>window.filletViewport.selection.length),1);
    await page.mouse.move(900,800);
    await page.screenshot({path:"/tmp/pamatcad-fillet-slot-sharp-stop.png"});
    await page.locator("#apply").click();await idle();
    assert.ok(Math.abs(await run('return(await(await scene.bodies.get((await scene.bodies.all())[0].id)).properties()).volume.value;')-2283.27615177)<.0001);
    await page.locator("#toggle-output").click();
    await page.locator(".timeline-feature").last().click({button:"right"});await page.getByRole("menuitem",{name:"Edit",exact:true}).click();await ready();
    // Two tangent-connected picks share one profile, or get one profile each.
    await page.locator("#fillet-radius").fill("0.5 mm");await ready();
    await click([-7.949952036,4.054273483,5]);await ready();
    assert.equal(await page.evaluate(()=>window.filletViewport.selection.length),2);
    await page.locator("#fillet-radius-type").selectOption("startEnd");
    await page.locator("#fillet-end-radius").fill("1 mm");await ready();
    await page.locator("#fillet-chaining").selectOption("chain");await ready();
    assert.equal(await chainingHint.textContent(),"2 selected edges form 1 tangent chain.");
    assert.equal(await page.locator('textarea[id^="fillet-canvas-"]').count(),2);
    await page.locator("#fillet-chaining").selectOption("everyEdge");await ready();
    assert.equal(await chainingHint.textContent(),"The profile restarts on each selected edge.");
    assert.equal(await page.locator('textarea[id^="fillet-canvas-"]').count(),4);
    await page.locator("#fillet-radius-type").selectOption("variable");await ready();
    assert.equal(await page.locator('textarea[id^="fillet-canvas-"]').count(),4);
    await page.locator("#fillet-chaining").selectOption("chain");await ready();
    assert.equal(await chainingHint.textContent(),"2 selected edges form 1 tangent chain.");
    assert.equal(await page.locator('textarea[id^="fillet-canvas-"]').count(),2);
    await page.locator("#fillet-radius-type").selectOption("perEdge");await ready();
    assert.ok(await chainingHint.isHidden());
    for(const input of await page.locator("#fillet-edge-radii textarea").all()){await input.fill("0.5 mm");await ready();}
    await page.locator("#fillet-connection").selectOption("smooth");await ready();
    assert.match(await page.locator("#fillet-connection-hint").textContent(),/No transition/);
    await page.locator("#fillet-edge-radii textarea").nth(1).fill("1 mm");await ready();
    assert.match(await page.locator("#fillet-connection-hint").textContent(),/Smooth transitions at 1 tangent junction/);
    await page.screenshot({path:"/tmp/pamatcad-fillet-smooth-connection.png"});
    await page.locator("#clear-edges").click();await idle();
    assert.match(await page.locator("#fillet-connection-hint").textContent(),/Select tangent-connected edges/);
    await page.locator("#fillet-radius-type").selectOption("constant");await idle();
    await page.locator("#fillet-radius").fill("3 mm");await idle();
    await click([5,0,5]);await ready();
    assert.equal(await page.evaluate(()=>window.filletViewport.selection.length),8);
    await page.mouse.move(900,800);
    await page.screenshot({path:"/tmp/pamatcad-fillet-slot-r3.png"});
    await page.locator("#apply").click();await idle();
    assert.ok(Math.abs(await run('return(await(await scene.bodies.get((await scene.bodies.all())[0].id)).properties()).volume.value;')-2062.92943)<.0001);
    await page.locator("#toggle-output").click();
    // Persist and restore a variable profile through the actual timeline tool.
    await page.locator(".timeline-feature").last().click({button:"right"});await page.getByRole("menuitem",{name:"Edit",exact:true}).click();await ready();
    await page.locator("#fillet-radius-type").selectOption("variable");await ready();
    await page.evaluate(()=>{
      for(const field of document.querySelectorAll("#fillet-point-radii textarea")){field.value="1 mm";field.dispatchEvent(new Event("input",{bubbles:true}));}
    });await ready();
    await page.locator("#fillet-add-point").click();await ready();
    await page.locator(".fillet-point-row:visible textarea").fill("1.2 mm");await ready();
    await page.screenshot({path:"/tmp/pamatcad-fillet-variable-slot.png"});
    await page.locator("#apply").click();await idle();
    assert.equal(await page.locator('textarea[id^="fillet-canvas-"]').count(),0);
    await page.locator(".timeline-feature").last().click({button:"right"});await page.getByRole("menuitem",{name:"Edit",exact:true}).click();await ready();
    assert.equal(await page.locator("#fillet-radius-type").inputValue(),"variable");assert.equal(await page.locator(".fillet-stop").count(),3);
    assert.equal(await page.locator("#fillet-chaining").inputValue(),"chain");
    assert.equal(await page.locator("#fillet-smoothing").inputValue(),"0.5");
    await page.locator("#cancel").click();await idle();assert.equal(await page.locator('textarea[id^="fillet-canvas-"]').count(),0);
    assert.equal(await page.locator(".edge-grip,.edge-field").count(),0);
    assert.deepEqual(errors,[]);
    await page.screenshot({path:"/tmp/pamatcad-fillet-editor.png"});
    console.log("Fillet picking, preview, Apply/Cancel, timeline Edit, hole/slot intersections and selected-edge sharp stops passed");
  } finally {await context.close();await server.close();}
}
