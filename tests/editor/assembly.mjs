import assert from "node:assert/strict";
import {createRequire} from "node:module";
import {resolve} from "node:path";

export async function testAssembly(browser) {
  const require=createRequire(resolve("apps/editor/package.json"));
  const {createServer}=await import(require.resolve("vite"));
  const server=await createServer({root:resolve("apps/editor"),configFile:resolve("apps/editor/vite.config.ts"),
    mode:"web",server:{host:"127.0.0.1",port:0,watch:null,hmr:false},logLevel:"error"});
  await server.listen();
  const page=await browser.newPage({viewport:{width:1800,height:1000}});
  const errors=[];
  page.on("pageerror",error=>errors.push(error.message));
  const field=id=>page.locator("#assembly-"+id);
  const start=kind=>page.locator("#assembly"+kind).click();
  const closed=()=>page.waitForFunction(()=>document.querySelector("#tool-panel").hidden&&document.querySelector("#progress").hidden);
  const ready=async()=>{
    await page.waitForFunction(()=>document.querySelector("#progress").hidden&&
      (document.querySelector("#assembly-error")?.textContent||document.querySelector("#apply")?.disabled===false));
    assert.equal(await field("error").textContent(),"");
  };
  const cancel=async()=>{await page.locator("#cancel").click();await closed()};
  const finish=async()=>{await ready();await page.locator("#apply").click();await closed()};
  const edit=async kind=>{
    await page.locator('.timeline-feature[data-icon="assembly'+kind+'"]').last().click({button:"right"});
    await page.getByRole("menuitem",{name:"Edit",exact:true}).click();await ready();
  };
  const tree=page.locator("#object-list");
  const part=n=>tree.locator(':scope > li[data-node-id^="|"] > .scene-tree-row .tree-label').nth(n);
  const root=tree.getByRole("button",{name:"Assembly origin",exact:true});
  const pick=async point=>{
    const [x,y]=await page.evaluate(p=>window.assemblyView.projectToClient(p),point);
    await page.mouse.click(x,y);
  };
  const relationship=async(name,command)=>{
    const expand=tree.getByRole("button",{name:"Expand Relationships",exact:true});
    if(await expand.isVisible())await expand.click();
    await tree.locator(".tree-label").filter({hasText:name}).click({button:"right"});
    await page.getByRole("menuitem",{name:command,exact:true}).click();
  };
  const height=()=>page.evaluate(()=>{
    const solid=window.assemblyView.bodies.children.find(b=>b.userData.partPath===window.assemblyView.occurrences[0].path);
    solid.updateMatrixWorld(true);
    return solid.matrixWorld.elements[14];
  });
  const count=()=>page.locator(".timeline-feature").count();
  try{
    await page.goto("http://127.0.0.1:"+server.httpServer.address().port);
    await page.waitForFunction(()=>document.querySelector("#extrude")?.disabled===false);
    assert.ok(await page.locator("#assemblyJoint").isDisabled());
    await page.evaluate(async()=>{
      const {Viewport}=await import("/src/viewport.ts");
      const original=Viewport.prototype.setBodies;
      Viewport.prototype.setBodies=function(...args){window.assemblyView=this;return original.apply(this,args)};
    });
    if(await page.locator("#output-dock").isHidden())await page.locator("#toggle-output").click();
    await page.locator("#js").fill(`
      const s=await scene.sketches.create(scene.construction.builtin.planes.xy);
      await s.primitives.add("rectangle",{from:[-5,-5],to:[5,5]});await s.complete();
      const f=await core.solid.extrude(await s.regions.only(),{length1:10});
      const a=await scene.parts.apply({type:"create",name:"Slide",parent:null,frame:{type:"parent"},objects:[f.newSolids[0].id,s.id]});
      await scene.parts.apply({type:"create",name:"Follower",parent:a.id,frame:{type:"parent"},objects:[s.id]});
      const b=await scene.parts.apply({type:"instance",part:a.id,parent:null});
      await scene.parts.apply({type:"place",instances:[b.id],copy:false,transform:{type:"move",rotation:[0,0,0],translation:[20,0,0]}});`.replaceAll("\n"," "));
    await page.locator("#js").press("Enter");
    await page.waitForFunction(()=>document.querySelectorAll(".timeline-feature").length===6&&!document.querySelector("#js").disabled);
    await page.locator("#toggle-output").click();
    await page.getByRole("tab",{name:"Parts",exact:true}).click();
    await page.evaluate(()=>window.assemblyView.restoreView({mode:"orthographic",position:[50,-65,50],target:[10,0,5],up:[0,0,1],span:60,zoom:1}));
    await start("Constraint");
    const controls={
      coincident:[],coaxial:["flip","lock"],mate:["flip","offset"],flush:["flip","offset"],
      parallel:["flip"],perpendicular:[],distance:["mode","offset"],angle:["mode","angle"],
      pointOnLine:[],pointOnPlane:["offset"],lineInPlane:["offset"],insert:["c","d","flip","offset","lock"],
      orientation:["flip"],midpoint:["c"],symmetry:["c"],width:["c","d","offset"],profileCenter:["flip","offset","lock"],
    };
    assert.equal(await field("type").locator("option").count(),Object.keys(controls).length);
    for(const [type,expected] of Object.entries(controls)){
      await field("type").selectOption(type);
      const visible=await page.evaluate(()=>["c","d","flip","mode","offset","angle","lock"]
        .filter(id=>document.querySelector("#assembly-"+id).getClientRects().length));
      assert.deepEqual(visible,expected,type+" exposes the applicable controls");
    }
    await field("type").selectOption("insert");
    assert.ok(await field("d").getByRole("button",{name:"Seat B (optional)",exact:true}).isVisible());
    await field("type").selectOption("angle");
    await field("mode").selectOption("limits");
    assert.ok(await field("maxAngle").isVisible());
    assert.ok(await field("angle").isHidden());
    await cancel();
    await start("Constraint");await field("type").selectOption("flush");
    await pick([2,2,10]);await pick([22,2,10]);await ready();
    assert.match(await field("a").textContent(),/Slide .*1, Body 1, Plane/);
    assert.match(await field("b").textContent(),/Slide .*2, Body 1, Plane/);
    await cancel();
    await start("RigidGroup");await part(0).click();await part(1).click({modifiers:["Shift"]});
    await ready();await cancel();
    await start("Interference");
    await field("clearance").fill("11 mm");
    await field("report").getByRole("button").click();
    assert.match(await field("report").textContent(),/10 mm gap/);
    await cancel();
    assert.equal(await count(),6);
    await start("Move");await part(1).click();await field("translateX").fill("-15 mm");await ready();
    assert.match(await field("report").textContent(),/Stopped by contact/);
    await cancel();
    await start("Flexibility");await part(0).click();await finish();
    await edit("Flexibility");assert.ok(await field("flexible").isChecked());await cancel();
    await start("Connector");
    await root.click();
    await field("name").fill("Rail origin");
    await finish();
    await part(0).click();
    await start("Joint");
    for(const [type,axes] of Object.entries({rigid:[],revolute:["rz"],slider:["z"],cylindrical:["z","rz"],
      planar:["x","y","rz"],pinSlot:["x","rz"],ball:["rx","ry","rz"]})){
      await field("type").selectOption(type);
      assert.deepEqual(await page.locator('[id^="assembly-axis-"]:visible').evaluateAll(nodes=>nodes.map(n=>n.id.slice(14))),axes);
    }
    await field("type").selectOption("ball");
    assert.ok(await field("maxSwing").isVisible());
    assert.ok(await field("ry-home").isVisible());
    assert.ok(await field("z-lock").isHidden());
    await field("placement").selectOption("asBuilt");
    assert.ok(await field("offset").isHidden());
    await field("placement").selectOption("place");
    await field("type").selectOption("slider");
    assert.ok(await field("maxSwing").isHidden());
    await field("b").locator('select:not(.align-snap)').selectOption({label:"Rail origin"});
    await field("z-min").fill("0 mm");
    await field("z-max").fill("4 mm + 8 mm");
    await field("z-home").fill("2 mm");
    await finish();
    await tree.getByRole("button",{name:"Relationships",exact:true}).waitFor();
    await relationship("Joint 1","Suppress");
    await tree.locator(".tree-label").filter({hasText:"(suppressed)"}).waitFor();
    assert.ok(await page.locator("#assemblyDrive").isDisabled());
    await relationship("Joint 1","Resume");
    await page.locator("#assemblyDrive:enabled").waitFor();
    await edit("Joint");
    assert.equal(await field("type").inputValue(),"slider");
    await field("z-max").focus();
    assert.match(await field("z-max").inputValue(),/4 mm/);
    await cancel();
    await relationship("Joint 1","Drive");
    await field("home").check();
    await ready();
    assert.ok(await field("z").isHidden());
    assert.ok(Math.abs((await height())-2)<1e-5);
    await page.evaluate(()=>{
      const v=window.assemblyView;
      const path=v.occurrences[0].path;
      window.driveNodes=[v.bodies,v.sketchCurves,v.sourcePoints].map(group=>{
        const node=group.children.find(n=>n.userData.partPath===path||n.userData.partPath?.startsWith(path+"|"));
        return {group,node,z:node.position.z};
      });
    });
    await field("home").uncheck();
    await field("z").fill("20 mm");await ready();
    assert.match(await field("report").textContent(),/Achieved 12 mm/);
    assert.ok(Math.abs((await height())-12)<1e-5);
    assert.ok(await page.evaluate(()=>window.driveNodes.every(({group,node,z})=>
      node.parent===group&&Math.abs(node.position.z-z-10)<1e-5)),
      "Drive should move the solid, sketch and pick points together without recreating them");
    await field("reach").selectOption("exact");
    await page.waitForFunction(()=>document.querySelector("#assembly-error").textContent.length>0);
    assert.ok(await page.locator("#apply").isDisabled());
    await cancel();assert.ok(Math.abs(await height())<1e-5);
    await start("Drive");await field("z").fill("6 mm");await finish();
    assert.ok(Math.abs((await height())-6)<1e-5);
    const commands=await page.locator("#log .command-name").allTextContents();
    const commit=commands.slice(commands.lastIndexOf("assembly.drive"));
    assert.equal(commit.filter(method=>method==="scene.save").length,1);
    assert.ok(commit.includes("scene.parts.list")&&commit.indexOf("scene.parts.list")<commit.indexOf("scene.save"),
      "Refresh the committed pose before autosave can occupy the worker");
    await start("Inspect");
    const slider=field("report").getByRole("button",{name:/Slider/});
    await slider.click();
    assert.equal(await slider.getAttribute("aria-pressed"),"true");
    assert.match(await slider.textContent(),/Travel Z 6 mm/);
    assert.match(await field("report").textContent(),/degrees of freedom/);
    await cancel();
    await start("Position");await field("name").fill("Halfway");await finish();
    await part(0).click();
    await start("Move");await ready();
    await page.locator('[data-handle="translateZ"]').click();
    await field("translateZ").fill("3 mm");await ready();
    assert.ok(Math.abs((await height())-9)<1e-5);
    await cancel();
    assert.ok(Math.abs((await height())-6)<1e-5);
    assert.equal(await count(),11);
    await part(0).click();await start("Move");await field("translateZ").fill("-3 mm");await finish();
    const motion=page.locator('.timeline-feature[data-icon="assemblyMove"]');
    await motion.waitFor();
    assert.ok(Math.abs((await height())-3)<1e-5);
    await page.locator(".timeline-toolbar").getByRole("button",{name:"Undo",exact:true}).click();
    await motion.waitFor({state:"hidden"});await closed();
    assert.ok(Math.abs((await height())-6)<1e-5);
    await page.locator(".timeline-toolbar").getByRole("button",{name:"Redo",exact:true}).click();
    await motion.waitFor();await closed();
    assert.ok(Math.abs((await height())-3)<1e-5);
    await start("Position");await field("restore").selectOption({label:"Halfway"});await ready();
    assert.ok(Math.abs((await height())-6)<1e-5);
    await finish();
    await start("Constraint");
    await field("type").selectOption("distance");
    await part(0).click();await root.click();
    await field("mode").selectOption("limits");
    await page.waitForFunction(()=>document.querySelector("#assembly-error").textContent.includes("minimum"));
    await field("maxDistance").fill("5 mm");await ready();
    assert.ok(Math.abs((await height())-5)<1e-5);
    await field("mode").selectOption("exact");await field("offset").fill("8 mm");
    await ready();assert.ok(Math.abs((await height())-8)<1e-5);
    await cancel();assert.ok(Math.abs((await height())-6)<1e-5);
    await start("Joint");await field("name").fill("Swivel");
    await field("type").selectOption("ball");await field("placement").selectOption("asBuilt");
    await field("a").getByRole("button",{name:"Moving",exact:true}).click();
    await part(1).click();await root.click();
    await field("maxSwing").fill("30 deg");await field("rx-home").fill("40 deg");
    await page.waitForFunction(()=>document.querySelector("#assembly-error").textContent.length>0);
    assert.match(await field("error").textContent(),/cone/);
    await field("rx-home").fill("0 deg");await finish();
    await relationship("Swivel","Drive");
    await field("axis").selectOption("rx");
    await field("collision").selectOption("off");assert.ok(await field("clearance").isHidden());
    await field("rx").fill("360 deg");await ready();
    assert.match(await field("report").textContent(),/Achieved 30/);
    await cancel();
    await part(1).click();await start("Move");
    await field("collision").selectOption("off");
    await field("rotateX").fill("360 deg");await ready();
    assert.match(await field("report").textContent(),/Stopped by constraint/);
    const sine=await page.evaluate(()=>{
      const view=window.assemblyView;
      const path=view.occurrences.filter(o=>!o.parentPath)[1].path;
      const solid=view.bodies.children.find(b=>b.userData.partPath===path);
      solid.updateMatrixWorld(true);
      return solid.matrixWorld.elements[6];
    });
    assert.ok(Math.abs(sine-0.5)<1e-5,"Move stops the rendered Part at 30 degrees on a full turn");
    await cancel();
    await page.getByText("File",{exact:true}).click();
    await page.getByRole("button",{name:"New",exact:true}).click();
    await page.waitForFunction(()=>document.querySelector("#features").children.length===0);
    assert.ok(await page.locator("#assemblyMotionLink").isDisabled());
    assert.ok(await page.locator("#assemblyGuidedChain").isDisabled());
    if(await page.locator("#output-dock").isHidden())await page.locator("#toggle-output").click();
    await page.locator("#js").fill(`
      const xy=scene.construction.builtin.planes.xy;
      const geometry={type:"datum",datum:"frame"};
      for(const [name,x] of [["Sprocket",48],["Idler",0]]){
        const datum=await scene.construction.create({type:"offsetPlane",support:xy,offset:0});
        const mount=await scene.parts.apply({type:"create",name:name+" mount",parent:null,objects:[datum.id],frame:{type:"parent"}});
        if(x)await scene.parts.apply({type:"place",instances:[mount.id],copy:false,transform:{type:"move",rotation:[0,0,0],translation:[x,0,0]}});
        await scene.parts.apply({type:"ground",instance:mount.id,grounded:true});
        const wheel=await scene.parts.apply({type:"instance",part:mount.id,parent:null});
        await scene.assembly.joint({name,type:"revolute",a:{path:[wheel.id],geometry},b:{path:[mount.id],geometry}});
      }
      const profile=await scene.sketches.create(xy);
      await profile.primitives.add("rectangle",{from:[-4,-2],to:[4,2]});await profile.complete();
      const shape=await core.solid.extrude(await profile.regions.only(),{length1:2});
      const shoe=await scene.parts.apply({type:"create",name:"Shoe",parent:null,frame:{type:"parent"},objects:[shape.newSolids[0].id,profile.id]});
      for(let i=1;i<20;i++)await scene.parts.apply({type:"instance",part:shoe.id,parent:null});`.replaceAll("\n"," "));
    await page.locator("#js").press("Enter");
    await page.waitForFunction(()=>!document.querySelector("#assemblyGuidedChain").disabled&&!document.querySelector("#js").disabled);
    await page.locator("#toggle-output").click();
    await page.getByRole("tab",{name:"Parts",exact:true}).click();
    await start("MotionLink");
    assert.equal(await field("driver").locator("option").count(),2);
    const driver=await field("driver").inputValue(),idler=await field("follower").inputValue();
    assert.notEqual(driver,idler);
    await field("driver").selectOption(idler);
    assert.equal(await field("follower").inputValue(),driver);
    await field("driver").selectOption(driver);
    await field("ratio").fill("0");
    await page.waitForFunction(()=>document.querySelector("#assembly-error").textContent.length>0);
    assert.ok(await page.locator("#apply").isDisabled());
    await field("ratio").fill("2 / 2");await finish();
    await edit("MotionLink");
    await field("ratio").focus();
    assert.match(await field("ratio").inputValue(),/2\s*\/\s*2/);
    await cancel();
    await relationship("Motion Link 1","Suppress");
    await tree.locator(".tree-label").filter({hasText:"(suppressed)"}).waitFor();
    await relationship("Motion Link 1","Resume");
    await tree.locator(".tree-label").filter({hasText:"(suppressed)"}).waitFor({state:"hidden"});
    await part(4).click();
    await part(23).click({modifiers:["Shift"]});
    await start("GuidedChain");
    assert.match(await field("paths").textContent(),/2 links, first Shoe .*1/);
    await field("range").click();
    await ready();
    assert.match(await field("paths").textContent(),/20 links, first Shoe .*1/);
    await field("reverse").click();await ready();
    assert.match(await field("paths").textContent(),/20 links, first Shoe .*20/);
    await field("reverse").click();await ready();
    await field("teeth").fill("11");
    await page.waitForFunction(()=>document.querySelector("#assembly-error").textContent.length>0);
    assert.ok(await page.locator("#apply").isDisabled());
    await field("teeth").fill("6 * 2");await field("offset").fill("4 mm");await finish();
    await edit("GuidedChain");
    assert.equal(await field("driver").inputValue(),driver);
    assert.equal(await field("idler").inputValue(),idler);
    assert.match(await field("paths").textContent(),/20 links, first Shoe .*1/);
    await field("teeth").focus();
    assert.match(await field("teeth").inputValue(),/6\s*\*\s*2/);
    await cancel();
    await relationship("Guided Chain 1","Suppress");
    await tree.locator(".tree-label").filter({hasText:"(suppressed)"}).waitFor();
    await relationship("Guided Chain 1","Resume");
    await tree.locator(".tree-label").filter({hasText:"(suppressed)"}).waitFor({state:"hidden"});
    const shoePosition=()=>page.evaluate(()=>{
      const view=window.assemblyView;
      const path=view.occurrences.filter(o=>!o.parentPath)[4].path;
      const solid=view.bodies.children.find(b=>b.userData.partPath===path);
      solid.updateMatrixWorld(true);
      return solid.matrixWorld.elements.slice(12,15);
    });
    const first=await shoePosition();
    assert.ok(Math.abs(first[2]-4)<1e-6);
    await relationship("Guided Chain 1","Drive");
    assert.equal(await field("joint").inputValue(),driver);
    await field("rz").fill("30 deg");await ready();
    assert.ok(Math.abs((await shoePosition())[0]-first[0]-12)<1e-6);
    await cancel();
    assert.deepEqual(await shoePosition(),first);
    await start("Drive");
    await field("joint").selectOption(driver);
    await field("rz").fill("30 deg");await finish();
    await start("Inspect");
    await field("report").getByRole("button",{name:/^Idler .*Rotate Z 30/}).waitFor();
    await field("report").getByRole("button",{name:/^Guided Chain .*20 links/}).click();
    await cancel();
    assert.deepEqual(errors,[]);
    console.log("Assembly picks, origins, rigid groups, flexibility, clearance, contact stop, inspection, suppression, timeline edit, Drive, limits, cone stop, positions, Move cancellation, Motion Link and Guided Chain passed");
  }catch(error){
    console.error(await page.evaluate(()=>["#tool-panel","#status","#object-list","#console-output"].map(selector=>document.querySelector(selector)?.innerText.slice(-500))),errors);
    throw error;
  }finally{await page.close();await server.close()}
}
