import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { unzipSync,zipSync,strFromU8,strToU8 } from "fflate";
const require=createRequire(resolve("apps/editor/package.json"));
const {createServer}=await import(require.resolve("vite"));

export async function testSweepEditor(browser) {
  const server=await createServer({root:resolve("apps/editor"),configFile:resolve("apps/editor/vite.config.ts"),mode:"web",server:{host:"127.0.0.1",port:0,watch:null,hmr:false},logLevel:"error"});await server.listen();
  const context=await browser.newContext({viewport:{width:1440,height:1000}}),page=await context.newPage(),errors=[];page.on("pageerror",error=>errors.push(String(error)));
  try {
    await page.goto("http://127.0.0.1:"+server.httpServer.address().port);
    await page.waitForFunction(()=>document.querySelector("#sweep")&&!document.querySelector("#sweep").disabled);
    const chains = await page.evaluate(async sdk => {
      const { Core } = await import(sdk);
      const { editorTransport } = await import("/src/runtime/transport.ts");
      const { tangentChain } = await import("/src/selection.ts");
      const core = new Core(editorTransport(() => {})), scene = await core.scene.create("Path picking");
      try {
        const s = await scene.sketches.create(scene.construction.builtin.planes.xy);
        const slot = await s.primitives.add("slot", {from: [0, 0], to: [12, 0], radius: 3});
        await s.complete();
        const loop = tangentChain({kind: "sketchCurve", ref: slot.curves[0]}, await s.getProxy());
        const solid = await core.solid.extrude(await s.regions.only(), {length1: 5});
        const body = await scene.getProxyFor(solid.newSolids[0]);
        const edges = body.edges.map(e => tangentChain({kind: "edge", ref: e.edge}, body).length);
        const p = await scene.sketches.create(scene.construction.builtin.planes.xy);
        const seeds = [];
        for (const [y, angles, gap] of [[0, [0.99], 0], [5, [1.01], 0], [10, [0, 0.5], 0], [15, [0], 0.001]]) {
          seeds.push((await p.primitives.add("line", {from: [0, y], to: [5, y]})).curves[0]);
          for (const angle of angles) await p.primitives.add("line", {from: [5 + gap, y], to: [10, y + 5 * Math.tan(angle * Math.PI / 180)]});
        }
        const proxy = await p.getProxy({regions: false});
        return {loop: new Set(loop.map(i => i.ref.id)).size, edges: Math.max(...edges),
          joins: seeds.map(ref => tangentChain({kind: "sketchCurve", ref}, proxy).length)};
      } finally { await scene.close(); core.close(); }
    }, "/@fs" + resolve("sdk/javascript/dist/index.js"));
    assert.deepEqual(chains, {loop: 4, edges: 4, joins: [2, 1, 1, 1]});
    await page.addScriptTag({content:await readFile(new URL("./sweep.js",import.meta.url),"utf8")});
    console.log(await page.evaluate(()=>testSweepEditorControls()));
    await page.evaluate(async()=>{const {Viewport}=await import("/src/viewport.ts"),original=Viewport.prototype.setSketches;Viewport.prototype.setSketches=function(...args){window.sweepViewport=this;return original.apply(this,args);};});
    await page.evaluate(()=>document.querySelector("#menu-new").click());await page.waitForFunction(()=>document.querySelector("#progress").hidden);
    await page.locator("#js").fill('const s=await scene.sketches.create(scene.construction.builtin.planes.xy);await s.primitives.add("rectangle",{from:[-2,-1],to:[2,1]});await s.complete();const p=await scene.sketches.create(scene.construction.builtin.planes.xz);for(const [from,to] of [[[0,6],[0,0]],[[0,6],[0,14]],[[0,14],[0,20]],[[0,20],[5,20]]])await p.primitives.add("line",{from,to});await p.complete();');await page.locator("#js").press("Enter");
    await page.waitForFunction(()=>!document.querySelector("#js").disabled&&document.querySelectorAll(".timeline-feature").length===2);
    await page.locator("#toggle-output").click();await page.locator("#sketches-tab").click();await page.locator("#object-list").getByRole("button",{name:"Sketch 1",exact:true}).click();await page.locator("#sweep").click();
    await page.waitForFunction(()=>document.querySelector("#progress").hidden,undefined,{polling:50});await page.locator("#home").click();
    const p=await page.evaluate(async()=>{await new Promise(requestAnimationFrame);await new Promise(requestAnimationFrame);const v=window.sweepViewport;v.camera.updateMatrixWorld();const r=document.querySelector("#model-canvas").getBoundingClientRect(),p=v.camera.position.clone().set(0,0,10).project(v.camera);return{x:r.x+(p.x+1)*r.width/2,y:r.y+(1-p.y)*r.height/2};});
    await page.mouse.click(p.x,p.y);await page.waitForFunction(()=>document.querySelector("#apply")&&!document.querySelector("#apply").disabled&&document.querySelector("#progress").hidden,undefined,{polling:50});
    assert.match(await page.locator("#pick-path").textContent(),/Sketch 2/);
    const seedLabel = await page.locator("#pick-path").getAttribute("data-tooltip");
    await page.mouse.dblclick(p.x,p.y);
    await page.waitForFunction(()=>!document.querySelector("#apply").disabled && document.querySelector("#progress").hidden);
    assert.match(await page.locator("#pick-path").textContent(),/3 items selected/);
    assert.ok((await page.locator("#pick-path").getAttribute("data-tooltip")).startsWith(seedLabel + ","));
    await page.keyboard.down("Shift"); await page.mouse.dblclick(p.x,p.y); await page.keyboard.up("Shift");
    await page.waitForFunction(()=>!document.querySelector("#apply").disabled && document.querySelector("#progress").hidden);
    assert.match(await page.locator("#pick-path").textContent(),/3 items selected/);
    assert.ok((await page.locator("#pick-path").getAttribute("data-tooltip")).startsWith(seedLabel + ","));
    await page.locator('[data-handle="sweep-rotation"]').press("ArrowLeft");
    await page.waitForFunction(()=>!document.querySelector("#apply").disabled);
    assert.equal(parseFloat(await page.locator("#rotation").inputValue()),-5);
    await page.locator('[data-handle="sweep-rotation"]').press("Enter");
    assert.equal(await page.evaluate(()=>document.activeElement.id),"sweep-canvas-rotation");
    await page.locator("#sweep-canvas-rotation").fill("0 deg");
    await page.locator("#sweep-section").selectOption("scale");await page.locator("#end-percent").fill("50");await page.waitForFunction(()=>!document.querySelector("#apply").disabled&&document.querySelector("#progress").hidden,undefined,{polling:50});
    if(process.env.PAMATCAD_SWEEP_SCREENSHOT)await page.screenshot({path:process.env.PAMATCAD_SWEEP_SCREENSHOT});
    await page.locator("#apply").click();await page.waitForFunction(()=>document.querySelector("#progress").hidden&&document.querySelector("#tool-panel").hidden);assert.equal(await page.locator(".timeline-feature").count(),3);
    assert.deepEqual(errors,[]);console.log("Sweep viewport profile/path selection and percentage preview passed");
    await page.evaluate(()=>document.querySelector("#menu-new").click());
    await page.waitForFunction(()=>document.querySelector("#progress").hidden);
    if(await page.locator("#output-dock").isHidden())await page.locator("#toggle-output").click();
    await page.locator("#js").fill(`
      const rect=async w=>{
        const s=await scene.sketches.create(scene.construction.builtin.planes.xy);
        await s.primitives.add("rectangle",{from:[-w,-3],to:[w,3]});await s.complete();
        return s.regions.only();
      };
      const a=await rect(6),b=await rect(9),c=await rect(5);
      const p=await scene.sketches.create(scene.construction.builtin.planes.xz);
      const l=await p.primitives.add("line",{from:[0,0],to:[0,32]});await p.complete();
      await core.solid.sweep(a,{curves:[{type:"sketch",curve:l.curves[0]}]},
        {section:{type:"sections",sections:[{profile:b,percentage:55},{profile:c,percentage:100}]}});
    `);
    await page.locator("#js").press("Enter");
    await page.waitForFunction(()=>!document.querySelector("#js").disabled);
    await page.locator("#toggle-output").click();await page.locator("#home").click();
    await page.getByRole("button",{name:"Sweep 1 timeline feature",exact:true}).click({button:"right"});
    await page.getByRole("menuitem",{name:"Edit",exact:true}).click();
    const diamond=page.locator(".sweep-position");
    await diamond.waitFor();
    assert.equal(await diamond.count(),1);
    const dragPoints=await page.evaluate(async()=>{
      await new Promise(resolve=>requestAnimationFrame(resolve));
      return [.55,.35].map(t=>window.sweepViewport.projectToClient([0,0,t*32]).slice(0,2));
    });
    await page.mouse.move(...dragPoints[0]);await page.mouse.down();await page.mouse.move(...dragPoints[1],{steps:6});await page.mouse.up();
    await page.waitForFunction(()=>!document.querySelector("#apply").disabled);
    const positions=page.locator(".sweep-station textarea");
    assert.ok(Math.abs(parseFloat(await positions.first().inputValue())-35)<1);
    assert.equal(parseFloat(await positions.last().inputValue()),100);
    await page.locator("#path-reverse").click();
    await page.waitForFunction(()=>!document.querySelector("#apply").disabled);
    assert.ok(await diamond.evaluate(async el=>{
      await new Promise(resolve=>requestAnimationFrame(resolve));
      const p=window.sweepViewport.projectToClient([0,0,32*.65]),r=el.getBoundingClientRect();
      return Math.hypot(p[0]-r.x-r.width/2,p[1]-r.y-r.height/2)<3;
    }));
    await page.locator("#cancel").click();await page.locator("#tool-panel").waitFor({state:"hidden"});
    assert.equal(await page.locator(".sweep-position,.sweep-path-guide,.sweep-pivot,#sweep-canvas-rotation").count(),0);
    await page.evaluate(()=>document.querySelector("#menu-new").click());
    await page.waitForFunction(()=>document.querySelector("#progress").hidden);
    if(await page.locator("#output-dock").isHidden())await page.locator("#toggle-output").click();
    await page.locator("#js").fill(`
      const chain=async (plane,from,to)=>{
        const sketch=await scene.sketches.create(plane);
        const line=await sketch.primitives.add("line",{from,to});
        await sketch.complete();
        return {curves:[{type:"sketch",curve:line.curves[0]}]};
      };
      const {xy,xz}=scene.construction.builtin.planes;
      const profile=await chain(xy,[-4,0],[4,0]),middle=await chain(xy,[-6,0],[6,0]),end=await chain(xy,[-8,0],[8,0]);
      const path=await chain(xz,[0,0],[0,32]);
      await core.surface.sweep({sceneId:scene.id,profile,path,parameters:{placement:{rotation:15},
        section:{type:"sections",sections:[{profile:middle,percentage:55},{profile:end,percentage:100}]}}});
    `);
    await page.locator("#js").press("Enter");
    await page.waitForFunction(()=>document.querySelectorAll(".timeline-feature").length===5 && document.querySelector("#progress").hidden);
    await page.locator("#toggle-output").click();await page.locator("#home").click();
    await page.locator(".timeline-feature").last().click({button:"right"});
    await page.getByRole("menuitem",{name:"Edit",exact:true}).click();
    await page.waitForFunction(()=>document.querySelector("#apply") && !document.querySelector("#apply").disabled);
    assert.ok(await page.locator("#sweep-mode").isHidden());
    assert.equal(await page.locator("#sweep-orientation option").count(),7);
    assert.equal(await page.locator("#sweep-transition option").count(),3);
    assert.equal(await diamond.count(),1);
    assert.equal(parseFloat(await positions.last().inputValue()),100);
    await page.locator('[data-handle="sweep-rotation"]').press("ArrowLeft");
    await page.waitForFunction(()=>parseFloat(document.querySelector("#rotation").value)!==15 && !document.querySelector("#apply").disabled);
    await page.locator("#apply").click();
    await page.waitForFunction(()=>document.querySelector("#tool-panel").hidden);
    assert.equal(await page.locator(".timeline-feature").count(),5);
    assert.deepEqual(errors,[]);console.log("Surface Sweep restores sections and edits rotation without Boolean controls");

    await page.evaluate(()=>document.querySelector("#menu-new").click());
    await page.waitForFunction(()=>document.querySelector("#progress").hidden && !document.querySelector(".timeline-feature"));
    if(await page.locator("#output-dock").isHidden())await page.locator("#toggle-output").click();
    await page.locator("#js").fill(`
      const {xy,xz}=scene.construction.builtin.planes;
      const lines=await scene.sketches.create(xy);
      const a=await lines.primitives.add("line",{from:[-6,0],to:[-4,0]});
      const b=await lines.primitives.add("line",{from:[-3,0],to:[-1,0]});
      await lines.complete();
      const island=await scene.sketches.create(xy);
      await island.primitives.add("rectangle",{from:[2,-1],to:[4,1]});
      await island.complete();
      const spine=await scene.sketches.create(xz);
      const line=await spine.primitives.add("line",{from:[0,0],to:[0,10]});
      await spine.complete();
      const path=(...items)=>({curves:items.map(item=>({type:"sketch",curve:item.curves[0]}))});
      await core.surface.sweep({sceneId:scene.id,profile:path(a,b),additionalProfiles:[await island.regions.only()],
        path:path(line),parameters:{section:{type:"scale",endPercent:75}}});
    `);
    await page.locator("#js").press("Enter");
    await page.waitForFunction(()=>!document.querySelector("#js").disabled && document.querySelectorAll(".timeline-feature").length===4);
    await page.locator("#toggle-output").click();
    for(const rotation of [0,-5]){
      await page.locator(".timeline-feature").last().click({button:"right"});
      await page.getByRole("menuitem",{name:"Edit",exact:true}).click();
      await page.waitForFunction(()=>document.querySelector("#apply")&&!document.querySelector("#apply").disabled);
      assert.match(await page.locator("#pick-profiles").textContent(),/3 items selected/);
      assert.equal(await page.evaluate(()=>window.sweepViewport.preview.children.length),3);
      assert.equal(parseFloat(await page.locator("#end-percent").inputValue()),75);
      assert.equal(parseFloat(await page.locator("#rotation").inputValue()),rotation);
      if(rotation===0){
        await page.locator('[data-handle="sweep-rotation"]').press("ArrowLeft");
        await page.waitForFunction(()=>parseFloat(document.querySelector("#rotation").value)===-5 && !document.querySelector("#apply").disabled);
        await page.locator("#apply").click();
      }else await page.locator("#cancel").click();
      await page.waitForFunction(()=>document.querySelector("#tool-panel").hidden);
      assert.equal(await page.locator(".timeline-feature").count(),4);
    }
    assert.deepEqual(errors,[]);console.log("Surface Sweep retains disconnected curves, a region and rotation in one feature");
    await page.evaluate(()=>document.querySelector("#menu-new").click());await page.waitForFunction(()=>document.querySelector("#progress").hidden);
    if(await page.locator("#output-dock").isHidden())await page.locator("#toggle-output").click();
    await page.locator("#js").fill(`
      const xy = scene.construction.builtin.planes.xy;
      const base = await scene.sketches.create(xy);
      await base.primitives.add("rectangle", {from:[-5,-5], to:[5,5]});
      await base.complete();
      await core.solid.extrude(await base.regions.only(), {length1:10});
      const section = await scene.sketches.create(xy);
      await section.primitives.add("rectangle", {from:[-2,-1], to:[2,1]});
      await section.complete();
      const path = await scene.sketches.create(scene.construction.builtin.planes.xz);
      const line = await path.primitives.add("line", {from:[0,0], to:[0,20]});
      await path.complete();
      const joined = await core.solid.sweep(await section.regions.only(), {curves:[{type:"sketch", curve:line.curves[0]}]}, {mode:"join"});
      return joined.id;
    `);
    await page.locator("#js").press("Enter");
    await page.waitForFunction(() => document.querySelectorAll(".timeline-feature").length === 5 && document.querySelector("#progress").hidden);
    const joined = page.locator(".timeline-feature").last();
    await joined.click();
    await page.waitForFunction(() => {
      const [body] = window.sweepViewport.bodies.children;
      return body?.geometry.groups.some(group => group.materialIndex === 1);
    });
    assert.deepEqual(await page.evaluate(() => {
      const viewport = window.sweepViewport;
      const [body] = viewport.bodies.children;
      return [viewport.bodies.children.length, body.userData.selected, body.geometry.groups.some(group => group.materialIndex === 0), viewport.selection.length];
    }), [1, false, true, 0], "Only the swept faces of the joined body are highlighted");
    await page.locator("#status").click();
    assert.equal(await joined.getAttribute("aria-pressed"), "false");
    assert.equal(await page.locator('.timeline-boundary[aria-current="true"]').getAttribute("data-after"), "5");
    assert.equal(await page.evaluate(() => window.sweepViewport.bodies.children[0].geometry.groups.some(group => group.materialIndex === 1)), false);
    console.log("Joined Sweep timeline highlights only generated faces and clears on click away");

    await page.evaluate(()=>document.querySelector("#menu-new").click());await page.waitForFunction(()=>document.querySelector("#progress").hidden);
    const setup=await page.evaluate(async url=>(await import(url)).reportedSweep.toString(),"/@fs/"+resolve("tests/support/sweep.ts"));
    if(await page.locator("#output-dock").isHidden())await page.locator("#toggle-output").click();
    await page.locator("#js").fill(`const reportedSweep=${setup};const a=await reportedSweep(scene,"roundedCircle");await core.solid.sweep(a.profile,a.spine,{placement:{rotation:90}});return "fold-recovery-ready";`);
    await page.locator("#js").press("Enter");await page.waitForFunction(()=>!document.querySelector("#js").disabled&&document.querySelector("#console-output").lastElementChild?.textContent.includes("fold-recovery-ready"));
    await page.locator(".timeline-feature").last().click({button:"right"});await page.getByRole("menuitem",{name:"Edit",exact:true}).click();
    await page.waitForFunction(()=>document.querySelector("#apply")&&!document.querySelector("#apply").disabled&&document.querySelector("#progress").hidden);
    await page.locator("#rotation").fill("0");await page.waitForFunction(()=>document.querySelector("#sweep-error")?.textContent.includes("section folds back through a bend")&&document.querySelector("#progress").hidden);
    assert.ok(await page.locator("#apply").isDisabled());
    await page.locator("#rotation").fill("90");await page.waitForFunction(()=>!document.querySelector("#apply").disabled&&document.querySelector("#progress").hidden);
    await page.locator("#apply").click();await page.waitForFunction(()=>document.querySelector("#progress").hidden&&document.querySelector("#tool-panel").hidden);
    assert.deepEqual(errors,[]);console.log("Sweep folded-section rejection disables Apply and recovers after rotation");
    await page.locator("#js").fill('return JSON.stringify({file:(await scene.save()).file.base64,volume:(await(await scene.bodies.get((await scene.bodies.all())[0].id)).properties()).volume.value});');
    await page.locator("#js").press("Enter");await page.waitForFunction(()=>!document.querySelector("#js").disabled);
    const saved=JSON.parse(await page.locator("#console-output > :last-child").textContent()),files=unzipSync(Buffer.from(saved.file,"base64"));
    const document=JSON.parse(strFromU8(files["document.json"])),feature=Object.values(document.features).find(f=>f.operation.type==="sweep");
    feature.operation.parameters.placement.rotation=0;document.engineFingerprint="earlier-sweep-engine";
    files["document.json"]=strToU8(JSON.stringify(document));
    const tabs=await page.locator('#document-tabs [role="tab"]').count(),chooser=page.waitForEvent("filechooser");
    await page.evaluate(()=>document.querySelector("#menu-upload").click());
    await(await chooser).setFiles({name:"failed-sweep.pamatcad",mimeType:"application/vnd.pamatcad+zip",buffer:Buffer.from(zipSync(files))});
    await page.waitForFunction(count=>document.querySelectorAll('#document-tabs [role="tab"]').length>count&&document.querySelector("#progress").hidden,tabs);
    const failed=page.locator(`.timeline-feature[data-feature="${feature.id}"]`);
    assert.equal(await failed.getAttribute("data-diagnostic"),"failed");
    assert.match(await failed.getAttribute("aria-label"),/section folds back/);
    assert.equal(await failed.locator(".timeline-diagnostic").count(),1);
    await failed.click({button:"right"});await page.getByRole("menuitem",{name:"Edit",exact:true}).click();
    await page.waitForFunction(()=>document.querySelector("#sweep-error")?.textContent.includes("section folds back")&&document.querySelector("#progress").hidden);
    assert.ok(await page.locator("#apply").isDisabled());
    await page.locator("#rotation").fill("90");await page.waitForFunction(()=>!document.querySelector("#apply").disabled&&document.querySelector("#progress").hidden);
    await page.locator("#apply").click();await page.waitForFunction(()=>document.querySelector("#progress").hidden&&document.querySelector("#tool-panel").hidden);
    assert.equal(await failed.getAttribute("data-diagnostic"),"");
    await page.locator("#js").fill('return (await(await scene.bodies.get((await scene.bodies.all())[0].id)).properties()).volume.value;');
    await page.locator("#js").press("Enter");
    await page.waitForFunction(volume=>!document.querySelector("#js").disabled&&Math.abs(Number(document.querySelector("#console-output").lastElementChild?.textContent)-volume)<1e-6,saved.volume);
    assert.deepEqual(errors,[]);console.log("Sweep archive opens with a failed feature and repairs through the timeline editor");
  } catch(error){await page.screenshot({path:"/private/tmp/pamatcad-sweep-ui-failure.png"});throw error;}finally{await context.close();await server.close();}
}
