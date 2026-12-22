import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { resolve } from "node:path";
const require=createRequire(resolve("apps/editor/package.json"));
const {createServer}=await import(require.resolve("vite"));

export async function testConstructionEditor(browser) {
  const server=await createServer({root:resolve("apps/editor"),configFile:resolve("apps/editor/vite.config.ts"),mode:"web",server:{host:"127.0.0.1",port:0,watch:null,hmr:false},logLevel:"error"});await server.listen();
  const context=await browser.newContext({viewport:{width:1440,height:1000}}),page=await context.newPage(),errors=[];
  context.setDefaultTimeout(30000);page.on("pageerror",e=>errors.push(e.message));
  const phase=name=>console.log("Construction:",name);
  try{
    await page.goto("http://127.0.0.1:"+server.httpServer.address().port);
    await page.waitForFunction(()=>document.querySelector('[data-construction="offsetPlane"]')&&!document.querySelector('[data-construction="offsetPlane"]').disabled);
    await page.evaluate(async()=>{const {Viewport}=await import("/src/viewport.ts"),original=Viewport.prototype.setSketches;Viewport.prototype.setSketches=function(...args){window.constructionViewport=this;return original.apply(this,args);};});
    await page.locator("#toggle-output").click();let serial=0;
    const run=async source=>{const marker="construction-"+(++serial);await page.locator("#js").fill(`return {marker:${JSON.stringify(marker)},value:await(async()=>{${source}})()};`);await page.locator("#js").press("Enter");await page.waitForFunction(marker=>!document.querySelector("#js").disabled&&document.querySelector("#console-output").lastElementChild?.textContent.includes(marker),marker);return JSON.parse(await page.locator("#console-output > :last-child").textContent()).value;};
    const idle=()=>page.waitForFunction(()=>document.querySelector("#progress").hidden);
    const ready=async()=>{try{await page.waitForFunction(()=>document.querySelector("#apply")&&!document.querySelector("#apply").disabled&&document.querySelector("#progress").hidden);}catch(e){throw Error("Construction: "+await page.locator("#construction-error").textContent(),{cause:e});}};
    const screen=point=>page.evaluate(point=>{const v=window.constructionViewport,r=document.querySelector("#model-canvas").getBoundingClientRect();const p=v.camera.position.clone().set(...point).project(v.camera);return [r.x+(p.x+1)*r.width/2,r.y+(1-p.y)*r.height/2];},point);
    const pick=async(point,shift=false)=>{const [x,y]=await screen(point);if(shift)await page.keyboard.down("Shift");await page.mouse.click(x,y);if(shift)await page.keyboard.up("Shift");await idle();};
    const start=async kind=>{await page.locator(`[data-construction="${kind}"]`).click();await idle();};
    const dragAngle=async delta=>{
      await page.waitForFunction(()=>!!document.querySelector('[data-handle="construction-angle"]'));
      const gesture=await page.evaluate(delta=>{
        const v=window.constructionViewport,group=v.handles.group.children.find(g=>g.userData.handle?.id==="construction-angle"),r=document.querySelector("#model-canvas").getBoundingClientRect();
        const value=group.userData.handle.value,steps=Math.ceil(Math.abs(delta)/15);
        group.updateMatrixWorld(true);
        const radius=group.userData.turn.ray.geometry.attributes.instanceEnd.getX(0);
        const points=Array.from({length:steps+1},(_,i)=>{const a=(value+delta*i/steps)*Math.PI/180,p=group.position.clone().set(Math.cos(a)*radius,Math.sin(a)*radius,0);group.localToWorld(p);p.project(v.camera);return [r.x+(p.x+1)*r.width/2,r.y+(1-p.y)*r.height/2];});
        return {points,value:value+delta};
      },delta);
      await page.mouse.move(...gesture.points[0]);await page.mouse.down();
      for(const point of gesture.points.slice(1))await page.mouse.move(...point);
      await page.mouse.up();await ready();
      const value=await page.evaluate(()=>window.constructionViewport.handles.group.children.find(g=>g.userData.handle?.id==="construction-angle").userData.handle.value);
      assert.ok(Math.abs(value-gesture.value)<1e-6,`Angle drag expected ${gesture.value}, got ${value}`);
    };
    const row=name=>page.locator("#object-list").getByRole("button",{name,exact:true});
    const commands=await page.locator('#construction-ribbon [data-construction]').evaluateAll(buttons=>buttons.map(b=>({kind:b.dataset.construction,name:b.getAttribute("aria-label"),tooltip:b.dataset.tooltip,icon:b.querySelector("svg").innerHTML})));
    assert.equal(commands.length,11);assert.equal(new Set(commands.map(c=>c.icon)).size,11);
    for(const command of commands){
      assert.equal(command.tooltip,command.name);
      await page.locator(`[data-construction="${command.kind}"]`).hover();
      await page.waitForFunction(name=>!document.querySelector("#ui-tooltip").hidden&&document.querySelector(".ui-tooltip-name").textContent===name,command.name);
      await start(command.kind);await page.locator("#tool-panel h2").filter({hasText:command.name}).waitFor();
      await page.locator("#cancel").click();await idle();
    }
    phase("create source sketch");
    await run(`const s=await scene.sketches.create(scene.construction.builtin.planes.xy);await s.primitives.add("line",{from:[0,0],to:[20,0]});await s.primitives.add("line",{from:[20,0],to:[20,10]});await s.complete();`);
    await page.locator("#toggle-output").click();
    await page.locator("#construction-tab").click();await row("Show XY plane").click();await row("XY plane").click();
    // Each border is draggable independently, and Escape restores the original bounds.
    const edges=[{key:"minU",a:[2,10,0],b:[0,10,0]},{key:"maxU",a:[18,10,0],b:[22,10,0]},{key:"minV",a:[10,2,0],b:[10,-2,0]},{key:"maxV",a:[10,18,0],b:[10,23,0]}];
    phase("resize four borders");
    const size=page.locator(".plane-size");
    await size.waitFor();
    assert.equal(await size.textContent(),"16 × 16 mm");
    assert.equal(await page.locator(".plane-resize:visible").count(),4);
    for(const edge of edges){
      const [x,y]=await screen(edge.a),box=await page.locator('[data-border="'+edge.key+'"]').boundingBox();
      assert.ok(Math.hypot(box.x+box.width/2-x,box.y+box.height/2-y)<1);
    }
    for(const edge of edges){const a=await screen(edge.a),b=await screen(edge.b);await page.mouse.move(...a);await page.mouse.down();await page.mouse.move(...b,{steps:5});await page.mouse.up();await idle();await page.waitForFunction(()=>document.querySelector("#status").textContent==="Plane display resized");}
    const resized=await page.evaluate(()=>window.constructionViewport.constructionObjects.planes[0].display);
    assert.ok(Math.abs(resized.minU)<1e-5);assert.ok(Math.abs(resized.maxU-22)<1e-5);assert.ok(Math.abs(resized.minV+2)<1e-5);assert.ok(Math.abs(resized.maxV-23)<1e-5);
    const a=await screen([22,10,0]),b=await screen([27,10,0]);await page.mouse.move(...a);await page.mouse.down();await page.mouse.move(...b,{steps:3});
    await page.waitForFunction(()=>document.querySelector(".plane-size").textContent==="27 × 25 mm"&&document.querySelector(".plane-resize.active")?.dataset.border==="maxU");
    await page.keyboard.press("Escape");await page.mouse.up();
    await page.waitForFunction(()=>document.querySelector(".plane-size").textContent==="22 × 25 mm");
    assert.deepEqual(await page.evaluate(()=>window.constructionViewport.constructionObjects.planes[0].display),resized);
    phase("offset plane");
    await start("offsetPlane");await ready();
    assert.equal(await page.locator(".plane-resize").count(),0);
    const arrow=page.locator('[data-handle="construction-offset"] svg'),inline=page.locator("#construction-canvas-value");
    const axis=await arrow.evaluate(svg=>svg.getScreenCTM().d);
    await inline.fill("-5mm");await ready();
    assert.ok(await arrow.evaluate((svg,d)=>svg.getScreenCTM().d*d<0,axis));
    assert.equal(parseFloat(await page.locator("#construction-value").inputValue()),-5);
    await page.locator("#construction-value").press("Enter");await idle();assert.ok(await row("Offset plane 1").isVisible());
    await page.locator(".timeline-feature").last().click({button:"right"});await page.getByRole("menuitem",{name:"Edit",exact:true}).click();await ready();await page.locator("#construction-value").fill("-8");await ready();await page.locator("#cancel").click();await idle();
    await row("Hide Offset plane 1").click();await row("Hide XY plane").click();
    const offsetFeature = page.locator(".timeline-feature").last();
    const offsetId = await offsetFeature.getAttribute("data-feature");
    await offsetFeature.click();
    assert.ok(await page.evaluate(id => window.constructionViewport.construction.children.some(node => node.userData.plane === id && node.visible && node.userData.selected), offsetId));
    assert.ok(await row("Show Offset plane 1").isVisible());
    await page.locator("#status").click();
    assert.ok(await page.evaluate(id => window.constructionViewport.construction.children.some(node => node.userData.plane === id && !node.visible), offsetId));
    phase("path plane and path point");
    const diamond=page.locator('[data-handle="construction-position"]');
    const dragPosition=async(point,percentage)=>{
      const box=await diamond.boundingBox();
      await page.mouse.move(box.x+box.width/2,box.y+box.height/2);await page.mouse.down();
      await page.mouse.move(...await screen(point),{steps:8});await page.mouse.up();await ready();
      assert.ok(Math.abs(parseFloat(await inline.inputValue())-percentage)<.6);
      assert.equal(parseFloat(await inline.inputValue()),parseFloat(await page.locator("#construction-value").inputValue()));
    };
    await start("pathPlane");await pick([10,0,0]);await ready();
    await dragPosition([5,0,0],25);
    await page.locator("#construction-reverse").click();await ready();
    const [x,y]=await screen([15,0,0]),grip=await diamond.boundingBox();
    assert.ok(Math.hypot(x-grip.x-grip.width/2,y-grip.y-grip.height/2)<2);
    await dragPosition([0,0,0],100);
    await page.locator("#construction-reverse").click();await ready();
    await pick([20,5,0],true);await ready();
    await inline.fill(String(200/3));
    await page.waitForFunction(()=>document.querySelector("#apply").disabled && document.querySelector("#construction-error").textContent.includes("tangent"));
    await inline.fill("50");await ready();
    await page.locator("#cancel").click();await idle();
    assert.equal(await diamond.count(),0);
    await start("pathPoint");await pick([10,0,0]);await ready();assert.match(await page.locator("#pick-source").textContent(),/Line/);
    await pick([20,5,0]);await ready();assert.match(await page.locator("#pick-source").textContent(),/Line/);assert.doesNotMatch(await page.locator("#pick-source").textContent(),/2 items/);
    await pick([10,0,0],true);await ready();assert.match(await page.locator("#pick-source").textContent(),/2 items/);
    assert.ok(await page.evaluate(()=>window.constructionViewport.constructionPoints.children.some(p=>p.userData.item.ref.id==="construction-path-start")));
    await dragPosition([20,4,0],80);
    await inline.fill(String(200/3));await ready();
    await inline.fill("50");await ready();
    await page.locator("#apply").click();await idle();
    assert.equal(await page.locator(".sweep-path-guide,.path-position").count(),0);
    await page.locator(".timeline-feature").last().click({button:"right"});await page.getByRole("menuitem",{name:"Edit",exact:true}).click();await ready();
    await diamond.press("ArrowRight");await ready();
    assert.equal(parseFloat(await inline.inputValue()),51);
    await page.locator("#cancel").click();await idle();
    const pickedColors=()=>page.evaluate(()=>{
      const v=window.constructionViewport;
      return [...v.sourcePoints.children,...v.constructionPoints.children]
        .filter(p=>p.visible && "#"+p.material.color.getHexString()===v.theme.colors.measureSelection)
        .map(p=>p.userData.item.kind);
    });
    await start("twoPointAxis");await pick([0,0,0]);
    await page.mouse.move(...await screen([20,10,0]));
    assert.equal((await pickedColors()).length,1);
    await pick([20,10,0]);await ready();
    assert.equal((await pickedColors()).length,2);
    await page.locator("#apply").click();await idle();
    assert.deepEqual(await pickedColors(),[]);
    await start("twoPointAxis");await pick([15,0,0]);
    assert.deepEqual(await pickedColors(),["point"]);
    await page.locator("#cancel").click();await idle();
    assert.deepEqual(await pickedColors(),[]);
    phase("temporary origin visibility");
    await row("Hide Origin").click();
    await row("Hide Axis through two points 1").click();
    const referenceVisibility = () => page.evaluate(() => {
      const v = window.constructionViewport;
      return { planes: v.construction.children.filter(n => n.userData.plane !== "construction-preview").map(n => [n.userData.plane, n.visible]),
        axes: v.axes.children.filter(n => n.userData.axis.id !== "construction-preview").map(n => [n.userData.axis.id, n.visible]) };
    });
    const verifyReferences = async originVisible => {
      const refs = await referenceVisibility();
      for (const [id, visible] of [...refs.planes, ...refs.axes]) assert.equal(visible, id.includes(":origin:") && originVisible, id);
    };
    await verifyReferences(false);
    await page.locator("#new-sketch").click();await idle();
    await verifyReferences(true);
    await page.locator("#cancel").click();await idle();
    await verifyReferences(false);
    await start("offsetPlane");
    await verifyReferences(true);
    await page.locator("#cancel").click();await idle();
    await verifyReferences(false);
    await row("Show Origin").click();
    await row("Show Axis through two points 1").click();
    await start("threePointPlane");await pick([0,0,0]);await pick([20,0,0]);await pick([20,10,0]);await ready();await page.locator("#apply").click();await idle();
    await row("Plane through three points 1").click();await page.locator("#new-sketch").click();await page.waitForFunction(()=>document.querySelector("#sketch-workspace")&&!document.querySelector("#sketch-workspace").hidden);await page.locator("#cancel").click();await idle();
    await start("anglePlane");await pick([10,0,0]);await ready();
    assert.match(await page.locator("#pick-reference").textContent(),/Automatic/);
    await page.locator("#construction-value").fill("-45deg");await ready();assert.ok(await page.locator('[data-handle="construction-angle"]').isVisible());
    await dragAngle(495);await dragAngle(-720);
    await page.screenshot({path:"/private/tmp/pamatcad-construction-angle.png"});
    await page.locator("#pick-reference").click();await page.locator("#construction-tab").click();await row("XY plane").click();await ready();
    assert.doesNotMatch(await page.locator("#pick-reference").textContent(),/Automatic/);
    await page.locator("#clear-reference").click();await ready();assert.match(await page.locator("#pick-reference").textContent(),/Automatic/);
    await page.locator("#cancel").click();await idle();
    await page.screenshot({path:"/private/tmp/pamatcad-construction.png"});
    await page.locator("#toggle-output").click();const objects=await run("return await scene.construction.list();");
    assert.equal(objects.planes.length,5);assert.equal(objects.axes.length,4);assert.equal(objects.points.length,1);
    assert.ok(Math.abs(objects.planes.find(p=>p.reference.id!==objects.builtin.planes.xy.id&&p.frame.origin[2]===-5).frame.origin[2]+5)<1e-8);
    const bounds=await run("const opened=await core.scene.open((await scene.save()).file.base64);const objects=await opened.scene.construction.list();const d=objects.planes.find(p=>p.reference.id===objects.builtin.planes.xy.id).display;await opened.scene.close();return d;");
    for(const key of Object.keys(resized))assert.ok(Math.abs(bounds[key]-resized[key])<1e-10,"Saved "+key+" retains its position");
    await page.evaluate(()=>document.querySelector("#menu-new").click());await idle();
    await run('const s=await scene.sketches.create(scene.construction.builtin.planes.xy);await s.primitives.add("circle",{center:[0,0],diameter:20});await s.complete();await core.solid.extrude(await s.regions.only(),{length1:15});');
    await page.locator("#toggle-output").click();
    phase("closed solid rim orientation");
    for(const kind of ["pathPoint","pathPlane"]){
      await start(kind);await pick([7.0710678,-7.0710678,15]);await ready();
      for(const reverse of [false,true]){
        if(reverse){await page.locator("#construction-reverse").click();await ready();}
        await inline.fill("25");await ready();
        const q=await diamond.boundingBox();
        const [px,py]=await screen([0,reverse?10:-10,15]);
        assert.ok(Math.hypot(px-q.x-q.width/2,py-q.y-q.height/2)<2);
        await dragPosition([-Math.SQRT1_2*10,(reverse?1:-1)*Math.SQRT1_2*10,15],37.5);
      }
      await page.locator("#cancel").click();await idle();
    }
    await start("tangentPlane");await pick([7.0710678,-7.0710678,7.5]);await ready();
    await page.locator("#construction-value").fill("90deg");await ready();assert.ok(await page.locator('[data-handle="construction-angle"]').isVisible());
    assert.ok(await page.locator(".plane-contact").evaluate(path=>path.getTotalLength()>0));
    await dragAngle(180);await dragAngle(-450);
    await page.locator("#apply").click();await idle();assert.ok(await row("Tangent plane 1").isVisible());
    phase("cylinder wall, cap and rim axes");
    await row("Hide Tangent plane 1").click();
    for(const [index,point] of [[7.0710678,-7.0710678,7.5],[3,-2,15],[7.0710678,-7.0710678,15],[3,-2,15]].entries()) {
      if(index===3){await page.getByRole("button",{name:"Camera mode"}).click();await page.getByRole("radio",{name:"Perspective",exact:true}).click();}
      await start("circleAxis");await pick(point);await ready();
      const preview=await page.evaluate(()=>{
        const v=window.constructionViewport,axis=v.axes.children.find(a=>a.userData.axis.id==="construction-preview"),positions=[...axis.geometry.attributes.position.array];
        const w=v.host.clientWidth,h=v.host.clientHeight,a=axis.position.clone().fromArray(positions).project(v.camera),b=axis.position.clone().fromArray(positions,3).project(v.camera);
        const dx=(b.x-a.x)*w/2,dy=(b.y-a.y)*h/2,length=Math.hypot(dx,dy),body=v.bodies.children[0].proxy.positions;
        let min=Infinity,max=-Infinity;
        for(let i=0;i<body.length;i+=3){const p=axis.position.clone().fromArray(body,i).project(v.camera),t=((p.x-a.x)*w/2*dx+(p.y-a.y)*h/2*dy)/length;min=Math.min(min,t);max=Math.max(max,t);}
        return {positions,overlay:axis.children[0].material.depthTest===false,clearance:[min,length-max]};
      });
      assert.ok(preview.overlay);const p=preview.positions;
      assert.ok(Math.abs(p[0])<1e-5&&Math.abs(p[1])<1e-5&&Math.abs(p[3])<1e-5&&Math.abs(p[4])<1e-5,"Preview lies on the cylinder centerline");
      assert.ok(Math.min(p[2],p[5])<=-3+1e-5&&Math.max(p[2],p[5])>=18-1e-5,"Preview extends 20% past both ends");
      assert.ok(preview.clearance.every(v=>v>=12-1e-3),"Preview visibly extends beyond the body silhouette");
      await page.screenshot({path:"/private/tmp/pamatcad-construction-axis-preview.png"});
      await page.locator("#cancel").click();await idle();
    }
    await start("circleAxis");await pick([7.0710678,-7.0710678,7.5]);await ready();await page.locator("#apply").click();await idle();
    assert.ok(await row("Axis through circle / cylinder 1").isVisible());
    const committed=await page.evaluate(()=>{
      const axis=window.constructionViewport.axes.children.find(a=>!a.userData.axis.id.includes(":origin:"));
      return {id:axis.userData.axis.id,positions:[...axis.geometry.attributes.position.array],overlay:!axis.children[0].material.depthTest};
    });
    assert.ok(committed.overlay&&Math.min(committed.positions[2],committed.positions[5])<0&&Math.max(committed.positions[2],committed.positions[5])>15);
    await pick([0,0,8]);
    assert.ok(await page.evaluate(id=>window.constructionViewport.selection.some(s=>s.kind==="axis"&&s.ref.id===id),committed.id),"Completed axis remains pickable through the cylinder");
    await row("Hide Axis through circle / cylinder 1").click();
    phase("visible sketch points through bodies and plane captions");
    await page.locator("#toggle-output").click();
    const source=await run('const s=await scene.sketches.create(scene.construction.builtin.planes.xy);const a=await s.primitives.add("line",{from:[-4,-3],to:[4,-3]});await s.primitives.add("line",{from:[4,-3],to:[0,4]});await s.complete();return {id:s.id,line:a.curves[0]};');
    await page.locator("#toggle-output").click();
    assert.ok(await page.evaluate(id=>window.constructionViewport.sourcePoints.children.some(p=>p.visible&&p.userData.item.ref.sketchId===id),source.id));
    await start("threePointPlane");
    for(const point of [[-4,-3,0],[4,-3,0],[0,4,0]])await pick(point);
    await ready();assert.match(await page.locator("#pick-source").textContent(),/3 items/);
    assert.ok(await page.evaluate(id=>window.constructionViewport.selection.every(s=>s.kind==="sketchPoint"&&s.ref.sketchId===id),source.id));
    assert.deepEqual(await pickedColors(),["sketchPoint","sketchPoint","sketchPoint"]);
    assert.equal(await page.locator(".construction-pivot").evaluate(el=>getComputedStyle(el).color),"rgb(213, 94, 0)");
    await page.emulateMedia({colorScheme:"dark"});
    await page.waitForFunction(()=>window.constructionViewport.theme.colors.measureSelection==="#ffae6b");
    assert.equal((await pickedColors()).length,3);
    assert.equal(await page.locator(".construction-pivot").evaluate(el=>getComputedStyle(el).color),"rgb(255, 174, 107)");
    await page.emulateMedia({colorScheme:"light"});
    await page.waitForFunction(()=>window.constructionViewport.theme.colors.measureSelection==="#d55e00");
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
    await page.screenshot({path:"/private/tmp/pamatcad-construction-points.png"});
    await page.locator("#apply").click();await idle();
    await page.locator("#toggle-output").click();
    await run(`await scene.construction.create({type:"midplane",line:{type:"sketch",curve:${JSON.stringify(source.line)}}});await scene.construction.create({type:"pathPlane",path:{curves:[{type:"sketch",curve:${JSON.stringify(source.line)}}]},percentage:25});`);
    await page.locator("#toggle-output").click();
    const labels=await page.evaluate(()=>window.constructionViewport.construction.children.flatMap(p=>p.children.filter(c=>c.userData.planeLabel).map(c=>({name:c.userData.planeLabel,depth:c.material.depthTest,order:c.renderOrder}))));
    for(const name of ["Midplane 1","Plane at path 1"]){const label=labels.find(l=>l.name===name);assert.ok(label&&!label.depth&&label.order>0);}
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
    await page.screenshot({path:"/private/tmp/pamatcad-construction-captions.png"});
    await page.locator("#sketches-tab").click();
    await row("Hide Sketch 2").click();
    assert.ok(await page.evaluate(id=>window.constructionViewport.sourcePoints.children.filter(p=>p.userData.item.ref.sketchId===id).every(p=>!p.visible),source.id));
    await page.locator(`.timeline-feature[data-feature="${source.id}"]`).click();
    assert.ok(await page.evaluate(id => window.constructionViewport.sketchCurves.children.some(curve => curve.userData.sketch === id && curve.visible), source.id));
    assert.ok(await row("Show Sketch 2").isVisible());
    await page.locator("#status").click();
    assert.ok(await page.evaluate(id => !window.constructionViewport.sketchCurves.children.some(curve => curve.userData.sketch === id && curve.visible), source.id));
    await row("Show Sketch 2").click();
    assert.ok(await page.evaluate(id=>window.constructionViewport.sourcePoints.children.filter(p=>p.userData.item.ref.sketchId===id).every(p=>p.visible),source.id));
    assert.deepEqual(errors,[]);
    console.log("Construction buttons, numbered names, resize/Escape, edit/cancel, Shift paths, unrestricted angle drags, point picking through bodies, readable captions, centered extended axis previews and saved bounds passed");
  }catch(error){await page.screenshot({path:"/private/tmp/pamatcad-construction-failure.png"});console.error(await page.locator("#status").textContent(),errors);throw error;}finally{await context.close();await server.close();}
}
