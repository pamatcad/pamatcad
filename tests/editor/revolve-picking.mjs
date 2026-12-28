import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { resolve } from "node:path";

const require = createRequire(resolve("apps/editor/package.json"));
const { createServer } = await import(require.resolve("vite"));

// Development-server integration test: observe the camera to target actual canvas
// picks, while all selection and edits still go through the normal pointer UI.
export async function testRevolvePicking(browser,url) {
  const server=url?undefined:await createServer({root:resolve("apps/editor"),configFile:resolve("apps/editor/vite.config.ts"),mode:"web",server:{host:"127.0.0.1",port:0,watch:null,hmr:false},logLevel:"error"});
  await server?.listen();
  url??="http://127.0.0.1:"+server.httpServer.address().port;
  const context=await browser.newContext({viewport:{width:1440,height:1000}}),page=await context.newPage();
  try {
    await page.goto(url);await page.waitForFunction(()=>document.querySelector("#revolve")&&!document.querySelector("#revolve").disabled);
    await page.evaluate(async()=>{
      const {Viewport}=await import("/src/viewport.ts"),original=Viewport.prototype.setSketches;
      Viewport.prototype.setSketches=function(...args){window.revolveViewport=this;return original.apply(this,args);};
      window.restoreRevolvePicking=()=>{Viewport.prototype.setSketches=original;};
    });
    await page.locator("#toggle-output").click();let serial=0;
    const run=async source=>{
      const marker="pick-check-"+(++serial);await page.locator("#js").fill(`return {marker:${JSON.stringify(marker)},value:await(async()=>{${source}})()};`);await page.locator("#js").press("Enter");
      await page.waitForFunction(marker=>!document.querySelector("#js").disabled&&document.querySelector("#console-output").lastElementChild?.textContent.includes(marker),marker);
      return JSON.parse(await page.locator("#console-output > :last-child").textContent()).value;
    };
    const idle=()=>page.waitForFunction(()=>document.querySelector("#progress").hidden);
    const ready=async()=>{try{await page.waitForFunction(()=>document.querySelector("#apply")&&!document.querySelector("#apply").disabled&&document.querySelector("#progress").hidden);}catch(error){throw new Error(await page.locator("#status").textContent(),{cause:error});}};
    const pick=async point=>{
      const p=await page.evaluate(async point=>{const viewport=window.revolveViewport;viewport.camera.updateMatrixWorld();const p=viewport.camera.position.clone().set(...point).project(viewport.camera),r=document.querySelector("#model-canvas").getBoundingClientRect();return {x:r.x+(p.x+1)*r.width/2,y:r.y+(1-p.y)*r.height/2};},point);
      await page.mouse.move(p.x,p.y);await page.mouse.click(p.x,p.y);
    };
    await run('const s=await scene.sketches.create(scene.construction.builtin.planes.xy);await s.primitives.add("rectangle",{from:[2,0],to:[5,10]});const a=await s.primitives.add("line",{from:[0,-5],to:[0,18]});await s.construction(a.curves,true);await s.primitives.add("line",{from:[-5,15],to:[-2,18]});await s.complete();');
    const curves = await page.evaluate(() => {
      const v=window.revolveViewport;
      return {filter:v.filter,visible:v.sketchCurves.visible,curves:v.sketchCurves.children.map(line=>({visible:line.visible,dashed:line.material.isLineDashedMaterial})),outlines:v.sketches.children.flatMap(profile=>profile.children.map(line=>line.visible))};
    });
    assert.equal(curves.filter,"all");assert.ok(curves.visible);
    assert.equal(curves.curves.length,6);assert.ok(curves.curves.every(line=>line.visible));
    assert.equal(curves.curves.filter(line=>line.dashed).length,1);
    assert.ok(curves.outlines.every(visible=>!visible),"Unselected region outlines must not duplicate sketch curves");
    await page.locator("#sketches-tab").click();
    await page.locator("#object-list").getByRole("button",{name:"Hide Sketch 1",exact:true}).click();
    assert.ok(await page.evaluate(()=>window.revolveViewport.sketchCurves.children.every(line=>!line.visible)));
    await page.locator("#object-list").getByRole("button",{name:"Show Sketch 1",exact:true}).click();
    assert.ok(await page.evaluate(()=>window.revolveViewport.sketchCurves.children.every(line=>line.visible)));
    await page.locator(".timeline-feature").last().click({button:"right"});
    await page.getByRole("menuitem",{name:"Edit",exact:true}).click();await idle();
    assert.ok(await page.evaluate(()=>window.revolveViewport.sketchCurves.children.every(line=>!line.visible)),"The active sketch must not draw a second copy of its curves");
    await page.locator("#cancel").click();await idle();
    assert.ok(await page.evaluate(()=>window.revolveViewport.sketchCurves.children.every(line=>line.visible)));
    await page.locator("#object-list").getByRole("button",{name:"Sketch 1",exact:true}).click();await page.locator("#revolve").click();await idle();
    assert.ok(await page.locator("#apply").isDisabled());await page.locator("#pick-axis").click();await idle();await pick([0,15,0]);await ready();
    assert.match(await page.locator("#pick-axis").textContent(),/Line/);
    await page.locator("#clear-axis").click();await idle();assert.ok(await page.locator("#apply").isDisabled());
    await pick([0,15,0]);await ready();
    await page.locator(".revolve-origin").waitFor();
    assert.equal(await page.locator(".move-ring-grip").count(),0,"Full circle has no angle control");
    assert.ok(await page.evaluate(()=>window.revolveViewport.handles.group.children.some(g=>g.userData.handle.outline?.length)));
    await page.locator('[data-revolve-extent="partial"]').click();await ready();
    // Observe the shared grip and project a real pointer path through a full turn.
    await page.locator("#angle1").fill("10deg");await ready();
    const angleTrack=()=>page.evaluate(()=>{
      const v=window.revolveViewport,g=v.handles.group.children.find(g=>g.userData.handle.id==="revolve-angle-1");
      const r=document.querySelector("#model-canvas").getBoundingClientRect();
      const turn=g.userData.turn, radius=turn.sweep.geometry.attributes.instanceStart.getX(0);
      const point=a=>{
        const p=g.localToWorld(g.position.clone().set(radius*Math.cos(a),radius*Math.sin(a),0)).project(v.camera);
        return {x:r.x+(p.x+1)*r.width/2,y:r.y+(1-p.y)*r.height/2};
      };
      return {shared:!!turn.ray&&!!turn.outline&&!!turn.sweep,points:Array.from({length:36},(_,i)=>point((10+i*10)*Math.PI/180)),negative:Array.from({length:10},(_,i)=>point(-i*10*Math.PI/180))};
    });
    const track=await angleTrack();
    assert.ok(track.shared,"Revolve uses the shared graduated ring and sweep");
    const grip=await page.locator('[data-handle="revolve-angle-1"]').boundingBox();
    await page.mouse.move(grip.x+grip.width/2,grip.y+grip.height/2);await page.mouse.down();
    for (const p of track.points.slice(1)) await page.mouse.move(p.x,p.y);
    await page.mouse.up();await ready();
    assert.equal(parseFloat(await page.locator("#angle1").inputValue()),360,"Angular dragging must not wrap at 180 degrees");
    await page.locator("#angle1").fill("10deg");await ready();
    const signedGrip=await page.locator('[data-handle="revolve-angle-1"]').boundingBox();
    await page.mouse.move(signedGrip.x+signedGrip.width/2,signedGrip.y+signedGrip.height/2);await page.mouse.down();
    for(const p of track.negative)await page.mouse.move(p.x,p.y);
    await page.mouse.up();await ready();
    assert.equal(parseFloat(await page.locator("#angle1").inputValue()),-90,"Dragging must cross zero into negative angles");
    assert.ok(await page.evaluate(()=>window.revolveViewport.preview.children[0].proxy.positions.every((n,i)=>i%3!==2||n>=-1e-6)),"A negative sweep must appear on the positive-Z side of the profile");
    const reverseGrip=await page.locator('[data-handle="revolve-angle-1"]').boundingBox();
    await page.mouse.move(reverseGrip.x+reverseGrip.width/2,reverseGrip.y+reverseGrip.height/2);await page.mouse.down();
    for(const p of [...track.negative].reverse().concat(track.points.slice(0,9)))await page.mouse.move(p.x,p.y);
    await page.mouse.up();await ready();
    assert.equal(parseFloat(await page.locator("#angle1").inputValue()),90,"Dragging back across zero must keep the original axis direction");
    await page.locator('[data-revolve-sides="symmetric"]').click();await page.locator("#angle1").fill("90deg");await ready();
    const sweeps=()=>page.evaluate(()=>window.revolveViewport.handles.group.children.filter(g=>g.userData.turn)
      .map(g=>({value:g.userData.handle.value,tangent:g.userData.handle.tangent,mirror:g.userData.turn.otherSweep?.visible})));
    assert.deepEqual((await sweeps()).map(s=>[s.value,s.mirror]),[[45,true]]);
    await page.locator(".move-ring-grip.mirrored").waitFor();
    assert.equal(await page.locator('[data-handle="revolve-angle-2"]').count(),0);
    assert.equal(await page.locator('#revolve-canvas-angle1-side2, #revolve-canvas-angle2').count(),0);
    await page.locator("#symmetric-angle").selectOption("half");await ready();
    assert.deepEqual((await sweeps()).map(s=>s.value),[90]);
    await page.locator('[data-revolve-sides="twoSides"]').click();await page.locator("#angle1").fill("30deg");await page.locator("#angle2").fill("60deg");await ready();
    assert.deepEqual((await sweeps()).map(s=>s.value),[30,60]);
    assert.equal(await page.locator(".move-ring-grip.mirrored").count(),0);
    const tangents=(await sweeps()).map(s=>s.tangent);
    await page.locator("#angle1").fill("-30deg");await page.locator("#angle2").fill("-60deg");await ready();
    const flipped=(await sweeps()).map(s=>s.tangent);
    assert.deepEqual(flipped,tangents,"Signed handles must keep the picked axis orientation");
    assert.deepEqual((await sweeps()).map(s=>s.value),[-30,-60]);
    await page.locator("#angle1").fill("-300deg");await ready();
    const secondGrip = page.locator('[data-handle="revolve-angle-2"]');
    await page.locator(".sweep-extended").waitFor();
    for (const id of [1,2]) {
      const control = page.locator('[data-handle="revolve-angle-'+id+'"]');
      assert.ok(await control.evaluate(el=>{
        const r=el.getBoundingClientRect();
        return el.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2));
      }),"Both endpoints are pickable at 360 degrees");
    }
    await secondGrip.press("ArrowUp");await ready();
    assert.equal(parseFloat(await page.locator("#angle1").inputValue()),-300);
    assert.equal(parseFloat(await page.locator("#angle2").inputValue()),-55);
    const inline = page.locator("#revolve-canvas-angle2");
    await inline.fill("-");
    await page.waitForFunction(()=>document.querySelector("#revolve-error").textContent.length>0);
    assert.equal(await inline.evaluate(el=>document.activeElement===el),true);
    await inline.fill("-25 deg * 2");await ready();
    assert.equal(parseFloat(await page.locator("#angle2").inputValue()),-50);
    const other=await secondGrip.boundingBox();
    await page.mouse.move(other.x+other.width/2,other.y+other.height/2);await page.mouse.down();
    await page.mouse.move(other.x+other.width/2+40,other.y+other.height/2-30,{steps:5});
    await page.evaluate(()=>document.querySelector("#model-canvas").dispatchEvent(
      new PointerEvent("pointercancel",{pointerId:window.revolveViewport.handles.drag.pointer,bubbles:true})));
    await page.mouse.up();await ready();await inline.focus();
    assert.equal(await inline.inputValue(),"-25 deg * 2");
    await page.locator('[data-revolve-sides="oneSide"]').click();
    await page.locator("#angle1").fill("90 deg");await ready();
    const savedView=await page.evaluate(()=>{
      const v=window.revolveViewport, saved=v.captureView();
      v.restoreView({mode:"orthographic",position:[0,5,75],target:[0,5,0],up:[0,1,0],span:60,zoom:1});
      return saved;
    });
    await page.waitForFunction(()=>{
      const g=document.querySelector(".move-ring-grip").getBoundingClientRect();
      const o=document.querySelector(".revolve-origin").getBoundingClientRect();
      return Math.abs(g.x+g.width/2-o.x-o.width/2)<1 && o.y-g.y>100;
    });
    const edgeOnGrip=await page.locator(".move-ring-grip").boundingBox();
    const origin=await page.locator(".revolve-origin").boundingBox();
    const cx=origin.x+origin.width/2,cy=origin.y+origin.height/2;
    const radius=cy-edgeOnGrip.y-edgeOnGrip.height/2;
    await page.mouse.move(cx,cy-radius);await page.mouse.down();
    for(let d=80;d>=-40;d-=10)await page.mouse.move(cx+radius*Math.cos(d*Math.PI/180),cy-radius*Math.sin(d*Math.PI/180));
    await page.mouse.up();await ready();
    assert.equal(parseFloat(await page.locator("#angle1").inputValue()),-40);
    await page.evaluate(saved=>window.revolveViewport.restoreView(saved),savedView);
    await page.locator('[data-revolve-extent="fullCircle"]').click();await ready();
    assert.equal(await page.locator(".move-ring-grip, .sweep-field").count(),0);
    await page.locator("#apply").click();await idle();
    assert.equal(await run('return (await scene.features.get((await scene.timeline.list()).at(-1).id)).operation.inputs.axis.type;'),"sketchLine");
    await page.evaluate(()=>document.querySelector("#menu-new").click());await idle();
    await run('const s=await scene.sketches.create(scene.construction.builtin.planes.xz);await s.primitives.add("rectangle",{from:[-1,-5],to:[0,-2]});await s.complete();await core.solid.extrude(await s.regions.only(),{length1:-10});const p=await scene.sketches.create(scene.construction.builtin.planes.xy);await p.primitives.add("rectangle",{from:[2,0],to:[5,10]});const a=await p.primitives.add("line",{from:[0,-5],to:[0,18]});await p.construction(a.curves,true);await p.complete();');
    await page.locator("#sketches-tab").click();await page.locator("#object-list").getByRole("button",{name:"Sketch 2",exact:true}).click();await page.locator("#revolve").click();await idle();
    await page.locator("#pick-axis").click();await pick([0,15,0]);await ready();
    await page.locator('[data-revolve-extent="toObject"]').click();await idle();await page.locator("#limit-kind").selectOption("face");await page.locator("#pick-limit").click();await pick([0,5,-3.5]);await ready();
    assert.match(await page.locator("#pick-limit").textContent(),/Face/);
    await page.locator("#revolve-mode").selectOption("newBody");await ready();await page.locator("#apply").click();await idle();
    const extent=await run('return (await scene.features.get((await scene.timeline.list()).at(-1).id)).operation.parameters.extent;');assert.equal(extent.type,"toObject");assert.ok("bodyId" in extent.object);
    await page.evaluate(()=>document.querySelector("#menu-new").click());await idle();
    const axes=await run('const s=await scene.sketches.create(scene.construction.builtin.planes.xy);await s.primitives.add("rectangle",{from:[2,0],to:[5,10]});await s.complete();return scene.construction.axes;');
    await page.locator("#construction-tab").click();
    for (const [index,point] of [[0,[10,0,0]],[1,[0,10,0]],[2,[0,0,10]]]) {
      const axis=axes[index],row=page.locator("#object-list").getByRole("button",{name:axis.name,exact:true});
      await row.click();
      assert.equal(await row.getAttribute("aria-pressed"),"true");
      const selectedColor=await page.evaluate(id=>window.revolveViewport.axes.children.find(node=>node.userData.axis.id===id).material.color.getHex(),axis.reference.id);
      await pick([30,30,30]);
      const baseColor=await page.evaluate(id=>window.revolveViewport.axes.children.find(node=>node.userData.axis.id===id).material.color.getHex(),axis.reference.id);
      assert.notEqual(selectedColor,baseColor,"Tree selection must highlight the axis");
      await pick(point);
      assert.equal(await row.getAttribute("aria-pressed"),"true","Canvas picks select the corresponding axis row");
      await page.locator("#object-list").getByRole("button",{name:"Hide "+axis.name,exact:true}).click();
      await pick(point);assert.equal(await row.getAttribute("aria-pressed"),"false","Hidden axes must not be pickable");
      await page.locator("#object-list").getByRole("button",{name:"Show "+axis.name,exact:true}).click();
    }
    await page.locator("#object-list").getByRole("button",{name:"Hide Origin",exact:true}).click();
    assert.ok(await page.evaluate(()=>window.revolveViewport.axes.children.every(axis=>!axis.visible)));
    await page.locator("#object-list").getByRole("button",{name:"Show Origin",exact:true}).click();
    assert.ok(await page.evaluate(()=>window.revolveViewport.axes.children.every(axis=>axis.visible)));
    // Hide the planes again so their patches cannot obscure the axis pick.
    for(const name of ["XY plane","XZ plane","YZ plane"]) await page.locator("#object-list").getByRole("button",{name:"Hide "+name,exact:true}).click();
    await page.locator("#revolve").click();await idle();
    await pick([0,10,0]);assert.ok(await page.locator("#apply").isDisabled());
    assert.ok(await page.locator("#clear-profiles").isDisabled(),"Profile picking must ignore construction axes");
    await page.locator("#sketches-tab").click();await page.locator("#object-list").getByRole("button",{name:"Sketch 1",exact:true}).click();await idle();
    await page.locator("#pick-axis").click();await pick([0,10,0]);await ready();
    assert.match(await page.locator("#pick-axis").textContent(),/Y axis/);
    await page.locator("#cancel").click();await idle();
    await page.locator("#sketches-tab").click();await page.locator("#object-list").getByRole("button",{name:"Sketch 1",exact:true}).click();
    await page.locator("#construction-tab").click();
    await page.locator("#object-list").getByRole("button",{name:"Y axis",exact:true}).click({modifiers:["Shift"]});
    await page.locator("#revolve").click();await ready();
    assert.match(await page.locator("#pick-axis").textContent(),/Y axis/,"Revolve retains a preselected construction axis");
    console.log("Revolve viewport and preselected construction axes passed");
    await page.locator('[data-revolve-extent="partial"]').click();await page.locator('[data-revolve-sides="symmetric"]').click();await ready();
    await page.locator('[data-handle="revolve-angle-1"]').waitFor({state:"visible"});
    assert.equal(await page.locator('[data-handle^="revolve-angle-"]').count(),1);
    const doc=await page.locator('#document-tabs [aria-selected="true"]').getAttribute("data-document");
    await page.evaluate(()=>document.querySelector("#menu-new").click());await idle();
    await page.locator(`#document-tabs [data-document="${doc}"]`).click();await ready();
    assert.match(await page.locator("#pick-axis").textContent(),/Y axis/);
    await page.locator('[data-handle="revolve-angle-1"]').waitFor({state:"visible"});
    assert.equal(await page.locator('[data-handle^="revolve-angle-"]').count(),1);
    await page.locator("#apply").click();await idle();
    assert.deepEqual(await run('return (await scene.features.get((await scene.timeline.list()).at(-1).id)).operation.inputs.axis;'),{type:"construction",axis:axes[1].reference});
    await page.locator(".timeline-feature").last().click({button:"right"});await page.getByRole("menuitem",{name:"Edit",exact:true}).click();await ready();
    assert.match(await page.locator("#pick-axis").textContent(),/Y axis/);
    await page.locator('[data-handle="revolve-angle-1"]').waitFor({state:"visible"});
    assert.equal(await page.locator('[data-handle^="revolve-angle-"]').count(),1);
    await page.locator("#cancel").click();await idle();
    await page.evaluate(()=>document.querySelector("#menu-new").click());await idle();
    await run('const s=await scene.sketches.create(scene.construction.builtin.planes.xy);await s.primitives.add("rectangle",{from:[2,0],to:[8,10]});await s.primitives.add("line",{from:[5,-3],to:[5,13]});await s.complete();');
    await page.locator("#revolve").click();await idle();await pick([3,5,0]);
    await page.locator("#pick-axis").click();await pick([5,12,0]);await ready();
    assert.match(await page.locator("#pick-axis").textContent(),/Line/);
    await page.locator("#apply").click();await idle();
    const dividerResult=await run('const f=await scene.features.get((await scene.timeline.list()).at(-1).id);return {inputs:f.operation.inputs,volume:(await(await scene.bodies.get(f.newSolids[0].id)).properties()).volume.value};');
    assert.equal(dividerResult.inputs.profile.length,1);assert.equal(dividerResult.inputs.axis.type,"sketchLine");
    assert.ok(Math.abs(dividerResult.volume-90*Math.PI)<1e-6,"A selected region cut by the axis line must revolve without a false self-crossing error");
    // Reopen a face-profile feature, then exercise the actual canvas selection
    // and timeline editing paths using its restored semantic face key.
    await page.evaluate(()=>document.querySelector("#menu-new").click());await idle();
    const savedFace=await run(`const s=await scene.sketches.create(scene.construction.builtin.planes.xy);
      await s.primitives.add("rectangle",{from:[0,0],to:[10,10]});await s.complete();const profile=await s.regions.only();
      const base=await core.solid.extrude(profile,{length1:5});const start=await base.faces.endCap1({profile}).only();
      const extension=await core.solid.extrude(start,{length1:2,mode:"join"});return {cap:await extension.faces.endCap1({profile:start}).only(),feature:extension.id};`);
    const savedName=(await page.locator('#document-tabs [aria-selected="true"]').textContent()).trim().replace(/\*$/, "");
    await page.getByRole("button",{name:"Home",exact:true}).click();
    await page.locator("#document-home-panel").getByRole("tab", {name:"Autosave", exact:true}).click();
    const savedCard=page.locator('.recent-document[data-kind="autosave"]').filter({has:page.locator("strong",{hasText:savedName})}).first();
    await savedCard.locator(".recent-open").click();await idle();
    await page.waitForFunction(()=>document.querySelector("#document-home-panel").hidden&&!document.querySelector("#js").disabled);
    await page.evaluate(()=>window.revolveViewport.restoreView({mode:"orthographic",position:[5,5,60],target:[5,5,3.5],span:24,zoom:1,up:[0,1,0]}));
    await pick([5,5,7]);
    const restoredPick=await page.evaluate(()=>{
      const v=window.revolveViewport,item=v.selection.find(i=>i.kind==="face");
      return {item,selection:v.selection,filter:v.filter,highlighted:v.bodies.children.some(b=>b.geometry.groups.some(g=>g.materialIndex===1))};
    });
    assert.equal(restoredPick.item?.ref.faceKey,savedFace.cap.faceKey,JSON.stringify(restoredPick));
    assert.ok(restoredPick.highlighted,"The restored face pick must highlight its current mesh");
    await run(`const f=await scene.features.get(${JSON.stringify(savedFace.feature)});await core.solid.extrude(f.operation.inputs.profile,{...f.operation.parameters,length1:2.5},{editFeature:f.id});return "Updated selected face";`);
    assert.ok(await page.evaluate(key=>window.revolveViewport.selection.some(i=>i.kind==="face"&&i.ref.faceKey===key)&&window.revolveViewport.bodies.children.some(b=>b.geometry.groups.some(g=>g.materialIndex===1)),savedFace.cap.faceKey),"A semantic face stays selected and highlighted after its body revision changes");
    await page.locator("#extrude").click();await ready();
    assert.match(await page.locator("#pick-profiles").textContent(),/Face \d+, Body 1/);
    await page.locator("#cancel").click();await idle();
    await page.locator(".timeline-feature").last().click({button:"right"});await page.getByRole("menuitem",{name:"Edit",exact:true}).click();await ready();
    assert.match(await page.locator("#pick-profiles").textContent(),/Face \d+, Body 1/);
    await page.locator("#length").fill("3");await ready();await page.locator("#apply").click();await idle();
    const editedVolume=await run('return (await(await scene.bodies.get((await scene.bodies.all())[0].id)).properties()).volume.value;');
    assert.ok(Math.abs(editedVolume-800)<1e-6,"A restored face-profile extrusion remains editable");
    const parity=await page.evaluate(async sdk=>{
      const {Core}=await import(sdk),{editorTransport}=await import("/src/runtime/transport.ts");
      const {ExtrudeTool}=await import("/src/tools/extrude.ts"),{RevolveTool}=await import("/src/tools/revolve.ts");
      const transport=editorTransport(()=>{}),core=new Core(transport),scene=await core.scene.create("Selector parity");
      const panels=[],tools=[],results=[];
      try {
        const sketch=await scene.sketches.create(scene.construction.builtin.planes.xy);
        await sketch.primitives.add("rectangle",{from:[0,0],to:[2,2]});await sketch.complete();
        const profile=await sketch.regions.only();
        const a=(await core.solid.extrude(profile,{length1:2})).newSolids[0];
        const b=(await core.solid.extrude(profile,{start:{type:"offset",offset:4},length1:2,mode:"newBody"})).newSolids[0];
        const bodies=new Map(await Promise.all([a,b].map(async b=>[b.id,await scene.getProxyFor(b)])));
        for(const [name,Tool] of [["extrude",ExtrudeTool],["revolve",RevolveTool]]) {
          const panel=document.createElement("div");panel.hidden=true;panel.append(document.querySelector("#"+name+"-fields").content.cloneNode(true));document.body.append(panel);panels.push(panel);
          const tool=new Tool(panel,scene,transport,new Map(),bodies,{changed(){},preview(){},handles(){},status(){}});tools.push(tool);tool.suspend();
          const click=id=>panel.querySelector("#"+id).click();
          const choose=(id,value)=>{const input=panel.querySelector("#"+id);input.value=value;input.dispatchEvent(new Event("change"));};
          choose("target-scope","selected");click("pick-targets");
          const first={kind:"body",id:a.id},second={kind:"body",id:b.id};
          await tool.select(first,false);await tool.select(second,true);
          const multi=panel.querySelector("#pick-targets .extrude-pick-label").textContent;
          await tool.select(first,true);const toggled=tool.selection.map(i=>i.id);
          click("clear-targets");const cleared=tool.selection.length;
          if(name==="extrude")choose("extent1","toObject");else panel.querySelector('[data-revolve-extent="toObject"]').click();
          const slot=name==="extrude"?"limit1":"limit";click("pick-"+slot);
          await tool.select(first,false);await tool.select(second,true);
          const replaced=tool.selection.map(i=>i.id),label=panel.querySelector("#pick-"+slot+" .extrude-pick-label").textContent;
          await tool.select({kind:"sketch",id:sketch.id},false);const rejected=tool.selection.map(i=>i.id);
          await tool.select(undefined,false);const empty=tool.selection.length;
          results.push({multi,toggled,cleared,replaced,label,rejected,empty});
        }
        return {results,second:b.id};
      } finally {for(const tool of tools)tool.close(false);for(const panel of panels)panel.remove();await scene.close();core.close();}
    },"/@fs"+resolve("sdk/javascript/dist/index.js"));
    assert.deepEqual(parity.results[0],parity.results[1]);
    assert.deepEqual(parity.results[0],{multi:"2 bodies selected",toggled:[parity.second],cleared:0,replaced:[parity.second],label:"Body 2",rejected:[parity.second],empty:0});
    await page.evaluate(()=>document.querySelector("#menu-new").click());await idle();
    await run(`
      const s=await scene.sketches.create(scene.construction.builtin.planes.xy);
      await s.primitives.add("rectangle",{from:[2,0],to:[8,10]});await s.complete();
      await core.solid.extrude(await s.regions.only(),{length1:5});
      return true;`);
    await page.locator("#toggle-output").click();
    await page.evaluate(()=>window.revolveViewport.restoreView({mode:"orthographic",position:[5,5,60],target:[5,5,2],span:32,zoom:1,up:[0,1,0]}));
    await page.locator("#revolve").click();await idle();
    await pick([5,5,5]);await idle();
    assert.match(await page.locator("#pick-profiles").textContent(),/Face/);
    await page.locator("#revolve-mode").selectOption("newBody");
    await page.locator('[data-revolve-extent="partial"]').click();
    await page.locator("#pick-axis").click();await pick([2,5,5]);await ready();
    await page.locator('[data-handle="revolve-angle-1"]').waitFor({state:"visible"});
    await page.locator("#apply").click();await idle();
    await page.locator(".timeline-feature").last().click({button:"right"});
    await page.getByRole("menuitem",{name:"Edit",exact:true}).click();await ready();
    assert.match(await page.locator("#pick-profiles").textContent(),/Face/);
    await page.locator("#cancel").click();await idle();
    await page.locator("#toggle-output").click();
    console.log("Solid Revolve picks a planar face and restores its axis and angle handle");
    // Pick both a loose sketch line and a tapered face. The straight lateral
    // edge is a degree-one Bezier in the kernel, with only one supporting face.
    await page.evaluate(()=>document.querySelector("#menu-new").click());await idle();
    await run(`
      const s=await scene.sketches.create(scene.construction.builtin.planes.xy);
      const base=await s.primitives.add("line",{from:[0,0],to:[30,0]});
      await s.primitives.add("line",{from:[-14,-6],to:[-6,-6]});
      await s.complete();
      await core.surface.extrude({sceneId:scene.id,profile:{curves:[{type:"sketch",curve:base.curves[0]}]},parameters:{length1:20,taperAngle1:8}});
      return true;
    `);
    await page.locator("#toggle-output").click();
    await page.locator("#workbench").click();
    await page.locator('#workbench-menu button[value="surface"]').click();
    await page.evaluate(()=>window.revolveViewport.restoreView({mode:"orthographic",position:[11,-70,59],target:[11,0,9],span:88,zoom:1,up:[0,0,1]}));
    await page.locator("#surfaceRevolve").click();await idle();
    assert.ok(await page.locator("#revolve-mode").isHidden());
    await pick([-10,-6,0]);await idle();
    assert.match(await page.locator("#pick-profiles").textContent(),/Line/i);
    const mid=-10*Math.tan(8*Math.PI/180);
    await pick([15,mid,10]);await idle();
    assert.match(await page.locator("#pick-profiles").textContent(),/2 items selected/);
    await page.locator('[data-revolve-extent="partial"]').click();
    await page.locator('[data-revolve-sides="twoSides"]').click();
    await page.locator("#angle1").fill("45deg");await page.locator("#angle2").fill("15deg");
    await page.locator("#pick-axis").click();await pick([30,mid,10]);await ready();
    assert.match(await page.locator("#pick-axis").textContent(),/Surface 1, edge/);
    assert.equal(await page.locator(".move-ring-grip").count(),2);
    assert.equal(await page.evaluate(()=>window.revolveViewport.preview.children.length),2);
    const surfaceTrack=await angleTrack(),surfaceGrip=await page.locator('[data-handle="revolve-angle-1"]').boundingBox();
    await page.mouse.move(surfaceGrip.x+surfaceGrip.width/2,surfaceGrip.y+surfaceGrip.height/2);await page.mouse.down();
    for(const p of surfaceTrack.points.slice(4,7))await page.mouse.move(p.x,p.y);
    await page.mouse.up();await ready();
    assert.equal(parseFloat(await page.locator("#angle1").inputValue()),70);
    assert.equal(parseFloat(await page.locator("#angle2").inputValue()),15);
    await page.locator("#angle1").fill("45deg");await ready();
    if(process.env.PAMATCAD_SURFACE_SCREENSHOTS){
      await page.locator("#angle1").blur();await page.mouse.move(360,250);await ready();
      await page.screenshot({path:process.env.PAMATCAD_SURFACE_SCREENSHOTS+"/revolve.png"});
    }
    await page.locator("#apply").click();await idle();
    await page.locator("#toggle-output").click();
    const turn=await run('return (await scene.features.get((await scene.timeline.list()).at(-1).id)).operation;');
    assert.equal(turn.type,"surfaceRevolve");
    assert.equal(turn.inputs.profile.curves.length,1);assert.equal(turn.inputs.faces.length,1);
    assert.equal(turn.resolvedAngle,60);assert.ok(turn.inputs.axis.edge.boundary);
    await page.locator(".timeline-feature").last().click({button:"right"});
    await page.getByRole("menuitem",{name:"Edit",exact:true}).click();await ready();
    assert.match(await page.locator("#pick-profiles").textContent(),/2 items selected/);
    assert.match(await page.locator("#pick-axis").textContent(),/Surface 1, edge/);
    assert.equal(parseFloat(await page.locator("#angle2").inputValue()),15);
    await page.locator('[data-revolve-sides="symmetric"]').click();await ready();
    await page.locator("#symmetric-angle").selectOption("half");await ready();
    assert.equal(await page.locator(".move-ring-grip").count(),1);
    await page.locator("#apply").click();await idle();
    assert.equal(await run('return (await scene.features.get((await scene.timeline.list()).at(-1).id)).operation.resolvedAngle;'),90);
    console.log("Surface Revolve picks mixed curves and faces, uses a tapered edge and reopens both angles for editing");
    await page.evaluate(()=>document.querySelector("#menu-new").click());await idle();
    await run(`
      const xy=scene.construction.builtin.planes.xy;
      const s=await scene.sketches.create(xy);
      await s.primitives.add("rectangle",{from:[2,0],to:[8,10]});await s.complete();
      await core.solid.extrude(await s.regions.only(),{length1:5});
      const t=await scene.sketches.create(xy);
      await t.primitives.add("rectangle",{from:[12,0],to:[18,10]});await t.complete();
      return true;`);
    await page.locator("#toggle-output").click();
    if(await page.locator("#surfaceExtrude").isHidden()){
      await page.locator("#workbench").click();
      await page.locator('#workbench-menu button[value="surface"]').click();
    }
    await page.evaluate(()=>window.revolveViewport.restoreView({mode:"orthographic",position:[10,5,60],target:[10,5,2],span:42,zoom:1,up:[0,1,0]}));
    await page.locator("#surfaceExtrude").click();await idle();
    await pick([5,5,5]);await ready();
    assert.match(await page.locator("#pick-profiles").textContent(),/Face/);
    await pick([15,5,0]);await ready();
    assert.match(await page.locator("#pick-profiles").textContent(),/2 items selected/);
    await page.locator('[data-handle="length"]').waitFor({state:"visible"});
    await page.locator("#apply").click();await idle();
    await page.locator(".timeline-feature").last().click({button:"right"});
    await page.getByRole("menuitem",{name:"Edit",exact:true}).click();await ready();
    assert.match(await page.locator("#pick-profiles").textContent(),/2 items selected/);
    await page.locator("#cancel").click();await idle();
    console.log("Surface Extrude accepts a face and sketch region together through Apply and edit");
    console.log("Revolve viewport: visible/hidden/editing curves, real axis/face picks, shared angles through 360°, construction-axis selection/visibility/history, single symmetric handle, and Extrude selector parity passed");
  }catch(error){await page.screenshot({path:"/private/tmp/pamat-revolve-picking-failure.png"});throw error;}finally{await page.evaluate(()=>window.restoreRevolvePicking?.()).catch(()=>{});await context.close();await server?.close();}
}
