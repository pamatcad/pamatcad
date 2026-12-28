import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { unzipSync, zipSync } from "fflate";

function gridPanel() {
  const panel = ["o Grid"];
  for (let y = 0; y <= 16; y++) for (let x = 0; x <= 16; x++) {
    panel.push(`v ${22 + x} ${22 + y} 30`);
    if (x && y) {
      const i = y * 17 + x + 1;
      panel.push(`f ${i-18} ${i-17} ${i}`, `f ${i-18} ${i} ${i-1}`);
    }
  }
  return panel;
}

// Run in the theme suite's source editor, alongside its existing solid.
export async function testMeshAppearance(page) {
  await page.evaluate(async () => {
    const { Viewport } = await import("/src/viewport.ts");
    const original = Viewport.prototype.setBodies;
    Viewport.prototype.setBodies = function (...args) {
      window.meshViewport = this;
      Viewport.prototype.setBodies = original;
      return original.apply(this, args);
    };
  });
  const panel = gridPanel();
  await page.locator("#workbench").click();
  await page.getByRole("menuitemradio", { name: "Mesh" }).click();
  await page.locator("#pattern-meshImport").click();
  await page.locator("#mesh-file").setInputFiles({
    name: "grid.obj", mimeType: "text/plain", buffer: Buffer.from(panel.join("\n")),
  });
  await page.locator("#apply").click();
  await page.waitForFunction(() => window.meshViewport?.bodies.children.some(b => b.proxy.meshName === "Grid"));
  await page.mouse.move(2, 2);
  const result = await page.evaluate(async () => {
    const { editorTheme, lightTheme } = await import("/src/theme.ts");
    const viewport = window.meshViewport;
    const mesh = viewport.bodies.children.find(b => b.proxy.meshName === "Grid");
    const solid = viewport.bodies.children.find(b => !b.proxy.meshName);
    viewport.setSelection([], "all", []);
    // Sample a coplanar diagonal. Only an outline can give this patch contrast.
    const sample = span => {
      viewport.restoreView({ mode: "orthographic", position: [30.5,30.5,90],
        target: [30.5,30.5,30], up: [0,1,0], zoom: 1, span });
      const canvas = viewport.captureScreenshot({ includeUi: false });
      const pixels = canvas.getContext("2d").getImageData(canvas.width/2-3, canvas.height/2-3, 6, 6).data;
      const red = pixels.filter((_, i) => i % 4 === 0);
      return Math.max(...red) - Math.min(...red);
    };
    const near = sample(24);
    const far = sample(600);
    editorTheme.set({ ...lightTheme, colors: { ...lightTheme.colors, meshSurface: "#ff0000" } });
    const themed = mesh.material[0].color.getHexString();
    editorTheme.set(lightTheme);
    viewport.setSelection([{ kind: "body", id: mesh.proxy.body.id }]);
    const selected = sample(24);
    viewport.setSelection([]);
    return { near, far, selected, themed, pivot: viewport.projectToClient([31,31,30]),
      distinct: !mesh.material[0].color.equals(solid.material[0].color),
      flat: mesh.material.every(m => m.flatShading) && !solid.material[0].flatShading };
  });
  assert.ok(result.distinct && result.flat);
  assert.equal(result.themed, "ff0000");
  assert.ok(result.near > 8 && result.selected > 8 && result.far < 3, JSON.stringify(result));
  await page.locator("#bodies-tab").click();
  await page.locator("#object-list").getByRole("button", { name: "Grid", exact: true }).click();
  await page.locator("#pattern-meshMove").click();
  const [x, y] = result.pivot;
  await page.waitForFunction(() => window.meshViewport.preview.children.length === 1);
  assert.ok(await page.evaluate(() => {
    const viewport = window.meshViewport;
    const preview = viewport.preview.children[0];
    return preview.material[0].flatShading &&
      preview.material[0].color.getHexString() === viewport.theme.colors.preview.slice(1);
  }), "Move preview keeps flat shading and the preview color");
  await page.locator("#pick-pivot").click();
  await page.mouse.click(x + 1, y + 1);
  await page.waitForFunction(() => window.meshViewport.handles.group.children.some(
    g => g.userData.handle?.origin.join(",") === "31,31,30"));
  await page.locator("#cancel").click();
  await page.locator("#tool-panel").waitFor({state:"hidden"});
  const grid = page.locator("#object-list").getByRole("button", { name: "Grid", exact: true });
  const ready = () => page.waitForFunction(()=> document.querySelector("#apply")?.disabled === false);
  await grid.click();
  await page.locator("#meshGenerateRegions").click();
  await ready();
  await page.locator("#apply").click();
  await page.locator("#tool-panel").waitFor({state:"hidden"});
  await page.waitForFunction(()=>!document.documentElement.hasAttribute("data-waiting") && window.meshViewport.bodies.children.some(
    b=>b.proxy.meshName==="Grid" && b.proxy.regions?.items.length===1));
  const pick = await page.evaluate(() => {
    const v = window.meshViewport;
    const mesh = v.bodies.children.find(b=>b.proxy.meshName==="Grid");
    if (!mesh.material[0].vertexColors || !mesh.geometry.getAttribute("color")) throw Error("Missing region colors");
    return v.projectToClient([29.3,30.7,30]);
  });
  await page.mouse.move(pick[0],pick[1]);
  await page.waitForFunction(()=>window.meshViewport.hover?.region===1);
  await page.mouse.click(pick[0],pick[1]);
  await page.waitForFunction(()=>window.meshViewport.selection[0]?.region===1);
  await page.locator("#meshSplitRegion").click();
  await page.waitForFunction(()=>window.meshViewport.filter==="paintTriangles");
  await page.mouse.click(pick[0],pick[1]);
  await ready();
  assert.match(await page.locator("#region-summary").innerText(),/2 regions/);
  const brush=page.locator("#region-brush"), clear=page.locator("#region-reset");
  assert.equal(await brush.getAttribute("aria-pressed"),"true");
  assert.ok(await clear.isEnabled());
  await clear.click();
  assert.ok(await clear.isDisabled());
  await brush.click();
  await page.mouse.click(pick[0],pick[1]);
  await ready();
  await page.locator("#region-erase").check();
  await page.mouse.click(pick[0],pick[1]);
  await page.waitForFunction(()=>document.querySelector("#apply").disabled);
  await page.locator("#region-erase").uncheck();
  await page.mouse.click(pick[0],pick[1]);
  await ready();
  await page.locator("#apply").click();
  await page.locator("#tool-panel").waitFor({state:"hidden"});
  await page.waitForFunction(()=>!document.documentElement.hasAttribute("data-waiting") && window.meshViewport.bodies.children.some(
    b=>b.proxy.meshName==="Grid" && b.proxy.regions?.items.length===2));
  console.log("Region colors, hover, selection, split, painting and erasing passed");
  await page.mouse.move(pick[0],pick[1]);
  await page.waitForFunction(()=>window.meshViewport.hover?.region !== undefined);
  await page.mouse.click(pick[0],pick[1]);
  await page.waitForFunction(()=>window.meshViewport.selection[0]?.region !== undefined);
  await page.locator("#meshRemoveRegions").click();
  await ready();
  assert.match(await page.locator("#selection-hint").innerText(),/2 regions will be removed/);
  await page.waitForFunction(()=>{
    const mesh=window.meshViewport.bodies.children.find(b=>b.proxy.meshName==="Grid");
    return !mesh.material[0].vertexColors && mesh.proxy.regions?.items.length===2;
  });
  await page.locator("#cancel").click();
  await page.waitForFunction(()=>window.meshViewport.bodies.children.find(b=>b.proxy.meshName==="Grid").material[0].vertexColors);
  console.log("Remove Regions previews the entire preselected body and restores its colors on cancel");
  console.log("Mesh surface, flat shading, adaptive outlines, selection, theme and shared vertex pivot passed");

  const samples = await page.evaluate(async () => {
    const { boundarySegments } = await import("/src/tools/mesh-surface-boundary.ts");
    const { suggestGuides } = await import("/src/tools/mesh-guide-suggestions.ts");
    const rims = [0,2].map(y=>[[[0,y,0],[10,y,0]]]);
    const guides = suggestGuides(rims,[],{intersections:[[[3,1,0]],[[5,1,0]]],collapsePoints:[]});
    if (guides.length!==1 || guides[0].ends.some((a,i)=>a.boundaryIndex!==i || Math.abs(a.parameter-.425)>1e-8))
      throw Error("Fold traces in one panel should suggest a single guide between rims");

    const { MeshFitCurvedSurfaceTool } = await import("/src/tools/mesh-fit-curved-surface.ts");
    const panel=document.createElement("section");
    panel.append(document.querySelector("#meshFitCurvedSurface-fields").content.cloneNode(true));
    const fit=new MeshFitCurvedSurfaceTool(panel,{setHandles(){},setDraftLines(){}},()=>{},new Map());
    const anchor=segment=>({type:"boundary",segment,parameter:.5});
    const pick=position=>({type:"point",position});
    fit.loadNetwork({boundary:[[0,0,0],[40,0,0],[40,20,0],[0,20,0]].map(position=>({position,sharp:true})),
      nodes:[anchor(3),pick([10,9,1]),pick([20,11,2]),anchor(1),anchor(0),anchor(2)],
      lines:[[0,1,2,3],[4,2,5]],method:"curveNetwork"});
    const before=JSON.stringify(fit.inputs());
    panel.querySelector("#guide-lines button").click();
    panel.querySelector("#straighten-line").click();
    const moved=[[0,10,0],[10,10,1],[20,10,1.98],[40,10,0]];
    fit.showAdjustedSpans(moved.slice(1).map((end,segment)=>({line:0,segment,positions:[moved[segment],end]})));
    fit.previewFinished(true);
    panel.querySelector("#keep-guides").click();
    const accepted=fit.inputs();
    if (accepted.straighten || accepted.nodes[2].position[1]!==10 ||
        JSON.stringify(accepted.slideOrigins)!=="[[1,1,[20,11,2]]]") throw Error("Keep the crossing source");
    fit.undo();
    if (JSON.stringify(fit.inputs())!==before) throw Error("Undo the entire adjustment");
    fit.previewFinished(false,{intersections:[[[5,4,0]]],collapsePoints:[]});
    panel.querySelector("#find-guides").click();
    if (!fit.reviewing || fit.inputs().lines.length!==3) throw Error("Preview suggested guide");
    fit.previewFinished(true);
    panel.querySelector("#keep-guides").click();
    if (fit.reviewing || fit.inputs().lines.length!==3) throw Error("Accept suggested guide");
    fit.undo();
    if (JSON.stringify(fit.inputs())!==before) throw Error("Undo suggested guide");
    const points = [[0,0,0],[4,0,1],[4,4,0],[0,4,3]].map(position => ({position,sharp:false}));
    const path = boundarySegments(points);
    const closes = path.every((s,i) => s[0] === points[i].position && s.at(-1) === points[(i+1)%4].position);
    points[3].sharp = true;
    const one = boundarySegments(points);
    points[0].sharp = true;
    const mixed = boundarySegments(points);
    const guide = boundarySegments(points, false);
    points[1].sharp = true;
    const corner = boundarySegments(points, false);
    return {closes, smooth: path.every(s => s.length > 2), one: one.every(s => s.length > 2),
      adjacent: mixed[3], curved: mixed[1].length > 2, open: boundarySegments(points.slice(0,2)),
      guide: guide.length === 3 && guide.every((span,i) =>
        span.length > 2 && span[0] === points[i].position && span.at(-1) === points[i+1].position),
      corner: corner[0].length === 2 && corner[1].length > 2};
  });
  assert.deepEqual(samples, {closes:true,smooth:true,one:true,adjacent:[[0,4,3],[0,0,0]],curved:true,open:[[[0,0,0],[4,0,1]]],guide:true,corner:true});

  await page.locator("#meshFitFlatSurface").click();
  const [start, target, outside] = await page.evaluate(() => {
    const v = window.meshViewport;
    v.restoreView({mode:"orthographic",position:[30,-10,70],target:[30,30,30],up:[0,1,1],zoom:1,span:36});
    return [[27,29,30],[32,33,30],[32,42,30]].map(p=>v.projectToClient(p).slice(0,2));
  });
  await page.mouse.click(...start);
  const position = () => page.evaluate(() => window.meshViewport.handles.items[0].origin);
  const initial = await position();
  await page.mouse.move(...start);
  await page.mouse.down();
  await page.mouse.move(...target,{steps:5});
  const moved = await position();
  assert.ok(Math.hypot(moved[0]-32,moved[1]-33)<.15 && Math.abs(moved[2]-30)<1e-6, JSON.stringify(moved));
  await page.mouse.move(...outside);
  await page.mouse.up();
  assert.deepEqual(await position(), moved, "Going off the mesh holds the last hit");
  await page.keyboard.press("Control+z");
  assert.deepEqual(await position(), initial, "One undo restores the entire drag");
  await page.mouse.move(...start);
  await page.mouse.down();
  await page.mouse.move(...target);
  await page.keyboard.press("Escape");
  await page.mouse.up();
  assert.deepEqual(await position(), initial, "Escape cancels just the drag");
  // Wait for the restored marker to leave the next pick's screen position.
  await page.waitForFunction(([x,y]) => {
    const rect = document.querySelector(".boundary-point").getBoundingClientRect();
    return Math.hypot(rect.x+rect.width/2-x, rect.y+rect.height/2-y)<1;
  },start);
  for (const pt of [[32,29,30],[32,33,30],[27,33,30]]) {
    await page.mouse.click(...await page.evaluate(pt => window.meshViewport.projectToClient(pt).slice(0,2), pt));
  }
  await page.waitForFunction(()=>document.querySelector("#apply")?.disabled===false);
  assert.ok(await page.evaluate(() => {
    const m = window.meshViewport.preview.children[0].material[0];
    return m.transparent && m.opacity > 0 && m.opacity < 1 && !m.depthTest && !m.depthWrite;
  }), "The fitted sheet must remain translucent and visible on the source mesh");
  await page.locator("#cancel").click();
  assert.equal(await page.evaluate(()=>window.meshViewport.draft.children.length),0);
  const measurements = await page.evaluate(async () => {
    const {meshSurfaceGuide} = await import("/src/tools/mesh-surface-guide.ts");
    const mesh = window.meshViewport.bodies.children.find(b => b.proxy.meshName === "Grid");
    const positions = mesh.proxy.positions.slice();
    for (let i=0; i<positions.length; i+=3) {
      const dx = positions[i]-30;
      positions[i+2] += .25*dx + .02*dx*dx;
    }
    const guide = (proxy) => meshSurfaceGuide(proxy, 2*(8*16+8), mesh.matrixWorld, [30,30,30]);
    const bent = guide({...mesh.proxy,positions});
    // Tilt the picked triangle away from its neighbors.
    positions[3*mesh.proxy.triangles[6*(8*16+8)+1]+2] += .4;
    return [guide(mesh.proxy),bent,guide({...mesh.proxy,positions})];
  });
  const [flatGuide,bentGuide,noisyGuide] = measurements;
  assert.ok(flatGuide.confidence > .5 && Math.abs(flatGuide.normal[2]) > .9999);
  assert.ok(bentGuide.confidence > .5 && Math.abs(bentGuide.normal[0]/bentGuide.normal[2]+.25)<.01);
  assert.ok(Math.abs(noisyGuide.normal[0]/noisyGuide.normal[2]+.25)<.04);
  assert.ok(noisyGuide.confidence < bentGuide.confidence);
  console.log("Boundary interpolation, sharp closing edge, mesh dragging and local scan measurements passed");
}

export async function testMesh(browser,url) {
  const page=await browser.newPage({viewport:{width:1440,height:900}});
  const errors=[];
  page.on("pageerror",error=>errors.push(error.message));
  try{
    await page.goto(url);
    await page.locator("#loading-screen").waitFor({state:"hidden"});
    const importButton=page.locator("#pattern-meshImport");
    const file={name:"sheet.obj",mimeType:"text/plain",buffer:Buffer.from("o Panel\nv 30 10 5\nv 40 10 5\nv 30 20 5\nf 1 2 3")};
    const ready=()=>page.waitForFunction(()=>document.querySelector("#apply")?.disabled===false);
    const closed=()=>page.locator("#tool-panel").waitFor({state:"hidden"});
    const open=async()=>{await importButton.click();await page.locator("#mesh-file").setInputFiles(file);await ready();};
    const entry=page.getByRole("button",{name:"Import Mesh 1 timeline feature"});
    const solidImport=page.locator('#solid-ribbon [aria-label="Create"]').getByRole("button",{name:"Import Mesh",exact:true});
    assert.equal(await solidImport.locator("img").getAttribute("src"),await importButton.locator("img").getAttribute("src"));
    for (const source of ["ribbon","menu","overflow"]) {
      if (source==="ribbon") await solidImport.click();
      else if (source==="overflow") {
        await page.setViewportSize({width:760,height:700});
        await page.locator("#solid-ribbon .section-caption").filter({hasText:/^Create$/}).click();
        await page.locator("#ribbon-overflow-menu #solid-meshImport").click();
      }
      else {
        await page.locator('[aria-controls="edit-menu-items"]').click();
        await page.locator('[aria-controls="import-menu-items"]').click();
        await page.locator("#import-menu-items").getByRole("button",{name:"Mesh…",exact:true}).click();
      }
      await page.locator("#mesh-file").setInputFiles(file);
      await ready();
      assert.equal(await page.locator("#workbench").getAttribute("aria-label"),"Workbench: Solid");
      assert.ok(await page.locator("#mesh-center").isVisible());
      assert.ok(await page.locator("#menu-import-mesh").isDisabled());
      assert.equal(await page.locator("#solid-meshImport").getAttribute("aria-pressed"),"true");
      await page.locator("#cancel").click();await closed();assert.equal(await entry.count(),0);
    }
    await page.setViewportSize({width:1440,height:900});
    await page.locator("#workbench").click();
    await page.getByRole("menuitemradio",{name:"Mesh",exact:true}).click();
    assert.deepEqual(await page.locator('#mesh-ribbon [role=toolbar]').evaluateAll(nodes=>nodes.map(n=>n.getAttribute("aria-label"))),["Create","Edit","Regions","Reconstruction"]);
    await open();
    await page.locator("#cancel").click();await closed();assert.equal(await entry.count(),0);
    await open();await page.locator("#mesh-center").click();
    await page.locator("#pattern-translateZ").fill("3");await ready();
    assert.equal(await entry.count(),0);
    await page.locator("#apply").click();await closed();await entry.waitFor();
    await page.getByRole("tab",{name:"Bodies",exact:true}).click();
    const row=page.locator('#object-list li[data-node-id^="mesh-"]').first();
    await row.waitFor();assert.match(await row.textContent(),/Panel/);
    const meshIcon=await row.locator("img").getAttribute("src");
    assert.equal(meshIcon, await page.locator("#workbench-icon").getAttribute("src"), "Bodies tab uses the mesh icon");
    await row.getByRole("button",{name:"Panel",exact:true}).click();
    await page.locator("#pattern-meshMove").click();
    assert.equal(await page.locator("#pick-source .extrude-pick-label").textContent(), "Panel");
    assert.ok(await page.locator("#pattern-error").isHidden());
    const copy = await page.locator("#pattern-duplicate").boundingBox();
    assert.ok(copy.width <= 18 && copy.height <= 18);
    await page.locator("#pattern-translateX").fill("4");await ready();await page.locator("#apply").click();await closed();
    const move=page.getByRole("button",{name:"Mesh Move 1 timeline feature"});
    await move.click({button:"right"});await page.getByRole("menuitem",{name:"Edit",exact:true}).click();await ready();
    assert.match(await page.locator("#pattern-translateX").inputValue(),/4/);
    await page.locator("#cancel").click();await closed();
    await entry.click({button:"right"});await page.getByRole("menuitem",{name:"Edit",exact:true}).click();await ready();
    assert.match(await page.locator("#pattern-translateZ").inputValue(),/3/);
    await page.locator("#pattern-translateZ").fill("7");await ready();await page.locator("#apply").click();await closed();
    await move.waitFor();
    await row.getByRole("button",{name:"Panel",exact:true}).click({button:"right"});
    await page.getByRole("menuitem",{name:"Remove",exact:true}).click();
    await row.waitFor({state:"detached"});
    await page.locator('.timeline-feature[data-icon="remove"]').waitFor();
    await entry.waitFor();
    const simplify = page.locator("#meshSimplify");
    assert.equal(await simplify.isDisabled(), true);
    await importButton.click();
    await page.locator("#mesh-file").setInputFiles({
      name: "grid.obj", mimeType: "text/plain", buffer: Buffer.from(gridPanel().join("\n")),
    });
    await ready();
    await page.locator("#apply").click();
    await closed();
    const grid = page.locator("#object-list").getByRole("button", { name: "Grid", exact: true });
    const tessellate = page.locator("#meshTessellate");
    assert.ok(await tessellate.isDisabled(), "Tessellate requires a solid");
    if (await page.locator("#output-dock").isHidden()) await page.locator("#toggle-output").click();
    const js = page.locator("#js");
    await js.fill(`
      const sketch = await scene.sketches.create(scene.construction.builtin.planes.xy);
      await sketch.primitives.add("circle", {center:[0,0], diameter:20});
      await sketch.complete();
      await core.solid.extrude(await sketch.regions.only(), {length1:11, mode:"newBody"});
      const box = await scene.sketches.create(scene.construction.builtin.planes.xy);
      await box.primitives.add("rectangle", {from:[20,0], to:[30,10]});
      await box.complete();
      await core.solid.extrude(await box.regions.only(), {length1:5, mode:"newBody"});
      return "Cylinder ready";
    `);
    await js.press("Enter");
    await page.locator("#console-output").getByText("Cylinder ready").waitFor();
    await page.locator("#toggle-output").click();
    await page.locator("#bodies-tab").click();
    const tooltip = page.getByRole("tooltip");
    const illustrations = new Set();
    for (const [command, name, description] of [
      ["import", "Import Mesh", /STL, OBJ or 3MF.*Center, move or rotate/],
      ["tessellate", "Tessellate", /solid bodies into triangle meshes.*original solids/],
      ["move", "Move", /mesh bodies around a pivot.*Create copy/],
      ["pointsToParallelPlane", "Points to Parallel Plane", /parallel to a reference plane/],
      ["pointsToPerpendicularPlane", "Points to Perpendicular Plane", /perpendicular to one or two/],
      ["pointsToPlane", "Points to Plane", /independent construction plane.*one or more meshes/],
      ["parallelPlanes", "Parallel Planes", /parallel construction planes.*Every point has equal weight/],
      ["generateRegions", "Generate Regions", /Detect regions on a mesh/],
      ["regenerateRegions", "Regenerate Selected", /selected regions/],
      ["combineRegions", "Combine Regions", /adjacent regions/],
      ["splitRegion", "Split Region", /Paint part of a region/],
      ["createRegion", "Create Region", /Paint triangles/],
      ["reassignTriangles", "Reassign Triangles", /Move painted triangles/],
      ["assignSurface", "Assign Surface", /plane, cylinder or cone/],
      ["refitRegions", "Refit Regions", /without changing their boundaries/],
      ["removeRegions", "Remove Regions", /Remove all regions from one mesh body/],
      ["scale", "Scale", /Scale one mesh/],
      ["calibrate", "Calibrate", /Calibrate a mesh/],
      ["orient", "Orient", /Orient a mesh/],
      ["simplify", "Simplify Mesh", /one mesh body.*Adaptive.*Uniform/],
    ]) {
      await page.locator(`#mesh-ribbon [data-tooltip-command="mesh.${command}"]`).hover();
      const image = tooltip.getByRole("img", { name: name + " illustration", exact: true });
      await image.waitFor({ state: "visible" });
      const src = await image.evaluate(async img => {
        await img.decode();
        return img.currentSrc;
      });
      illustrations.add(src);
      assert.equal(await tooltip.locator(".ui-tooltip-name").textContent(), name);
      assert.match(await tooltip.locator(".ui-tooltip-description").innerText(), description);
    }
    assert.equal(illustrations.size, 20, "Each Mesh command has its own illustration");
    const removeRegions = page.locator("#meshRemoveRegions");
    assert.ok(await removeRegions.isDisabled(), "No bodies with regions yet");
    await page.mouse.move(720, 450);
    await tooltip.waitFor({ state: "hidden" });
    await grid.click();
    await simplify.click();
    await ready();
    const tool = page.locator("#tool-panel");
    const slider = tool.locator("#simplify-slider");
    const target = tool.locator("#simplify-target");
    assert.equal(await tool.locator("#simplify-current").textContent(), "512");
    assert.equal(await target.inputValue(), "256");
    assert.equal(await slider.getAttribute("min"), "100");
    assert.equal(await slider.getAttribute("max"), "512");
    assert.doesNotMatch(await tool.textContent(), /result polygons|reduction|estimated error/i);
    await tool.getByText("Mesh diagnostics", {exact:true}).click();
    assert.deepEqual(await tool.locator("tbody td").allTextContents(), ["64","64","0","0","1","1"]);
    await tool.locator("#cancel").click();
    await closed();
    const simplified = page.locator('.timeline-feature[data-icon="meshSimplify"]');
    assert.equal(await simplified.count(), 0);
    await simplify.click();
    await grid.click();
    await ready();
    await target.fill("99");
    await tool.locator("#simplify-error").getByText(/between 100 and 512/).waitFor();
    assert.equal(await tool.locator("#apply").isDisabled(), true);
    await slider.fill("310");
    assert.equal(await target.inputValue(), "310");
    await tool.locator("#simplify-mode").selectOption("uniform");
    await tool.getByText("Advanced", {exact:true}).click();
    await tool.locator("#simplify-optimize").check();
    await ready();
    await tool.locator("#apply").click();
    await closed();
    await simplified.click({button:"right"});
    await page.getByRole("menuitem", {name:"Edit",exact:true}).click();
    await ready();
    assert.equal(await target.inputValue(), "310");
    assert.equal(await slider.inputValue(), "310");
    assert.equal(await tool.locator("#simplify-mode").inputValue(), "uniform");
    assert.equal(await tool.locator("#simplify-optimize").isChecked(), true);
    assert.equal(await tool.locator("#simplify-current").textContent(), "512");
    await target.fill("360");
    await ready();
    await tool.locator("#apply").click();
    await closed();
    await simplified.waitFor();
    assert.equal(await simplified.count(), 1);
    console.log("Simplify Mesh selection, controls, diagnostics, cancel, apply and edit passed");
    const objects = page.locator("#object-list");
    const solid = objects.getByRole("button", {name: /^Body \d+$/});
    const solidNames = await solid.allInnerTexts();
    assert.equal(solidNames.length, 2);
    const converted = page.locator('.timeline-feature[data-icon="meshTessellate"]');
    const preset = tool.locator("#tessellate-preset");
    const linear = tool.locator("#tessellate-linear");
    const angular = tool.locator("#tessellate-angular");
    const keep = tool.locator("#tessellate-keep");
    await tessellate.click();
    await solid.first().click();
    await solid.last().click();
    await ready();
    assert.equal(await tool.locator("#pick-tessellate .extrude-pick-label").textContent(), "2 bodies selected");
    assert.equal(await preset.inputValue(), "medium");
    assert.ok(await keep.isChecked());
    await preset.selectOption("low");
    assert.equal(await linear.inputValue(), "0.5 mm");
    await angular.fill("181");
    await tool.locator("#tessellate-error").getByText(/180/).waitFor();
    assert.ok(await tool.locator("#apply").isDisabled());
    await tool.locator("#cancel").click();
    await closed();
    assert.equal(await converted.count(), 0);
    await solid.first().click();
    await tessellate.click();
    await solid.last().click();
    await preset.selectOption("high");
    assert.equal(await linear.inputValue(), "0.02 mm");
    await angular.fill("16 deg / 2");
    await ready();
    await tool.locator("#apply").click();
    await closed();
    for (const name of solidNames) await objects.getByRole("button", {name: "Show " + name, exact:true}).waitFor();
    await objects.getByRole("button", {name: "Mesh 2", exact:true}).waitFor();
    const generated = objects.getByRole("button", {name: "Mesh 1", exact:true});
    await generated.waitFor();
    const editTessellate = async () => {
      await converted.click({button:"right"});
      await page.getByRole("menuitem", {name:"Edit",exact:true}).click();
      await ready();
    };
    await objects.getByRole("button", {name:"Show " + solidNames[0], exact:true}).click();
    await editTessellate();
    await tool.locator("#cancel").click();
    await closed();
    await objects.getByRole("button", {name:"Hide " + solidNames[0], exact:true}).waitFor();
    await objects.getByRole("button", {name:"Show " + solidNames[1], exact:true}).waitFor();
    await editTessellate();
    assert.equal(await preset.inputValue(), "custom");
    assert.equal(await angular.inputValue(), "8 deg");
    await angular.focus();
    assert.equal(await angular.inputValue(), "16 deg / 2");
    assert.ok(await keep.isChecked());
    await keep.uncheck();
    await ready();
    await tool.locator("#apply").click();
    await closed();
    await generated.waitFor();
    assert.equal(await solid.count(), 0);
    assert.equal(await converted.count(), 1);
    console.log("Tessellate precision, cancel, preselection, source visibility and timeline editing passed");
    const generateRegions = page.locator("#meshGenerateRegions");
    const display = page.locator("#meshRegionDisplay");
    const regionFeature = page.locator('.timeline-feature[data-icon="meshGenerateRegions"]');
    assert.ok(await display.isEnabled(), "Tessellate inherited regions");
    for (const name of ["Solid", "Mesh"]) {
      await page.locator("#workbench").click();
      await page.getByRole("menuitemradio", { name, exact: true }).click();
      await page.keyboard.press("Shift");
      await page.keyboard.press("Shift");
      const search = page.getByRole("combobox", { name: "Search ribbon commands" });
      await search.fill("region display");
      assert.equal(await page.locator("#ribbon-results [role=option]").count(), name === "Mesh" ? 1 : 0);
      await search.fill("generate regions");
      assert.equal(await page.locator("#ribbon-results [role=option]").count(), 1);
      await page.keyboard.press("Escape");
    }
    const icons = new Set();
    for (const [id, title] of [
      ["meshGenerateRegions", "Generate Regions"],
      ["meshRegenerateRegions", "Regenerate Selected"],
      ["meshCombineRegions", "Combine Regions"],
      ["meshSplitRegion", "Split Region"],
      ["meshCreateRegion", "Create Region"],
      ["meshReassignTriangles", "Reassign Triangles"],
      ["meshAssignSurface", "Assign Surface"],
      ["meshRefitRegions", "Refit Regions"],
      ["meshRemoveRegions", "Remove Regions"],
    ]) {
      const command = page.locator("#" + id);
      icons.add(await command.locator("svg").innerHTML());
      await command.click();
      await tool.getByRole("heading", { name: title, exact: true }).waitFor();
      assert.equal(await command.getAttribute("aria-pressed"),"true");
      assert.equal(await tool.locator("#region-source").isVisible(), !["meshGenerateRegions","meshCreateRegion","meshRemoveRegions"].includes(id));
      assert.equal(await tool.locator("#region-advanced").isVisible(), id!=="meshRemoveRegions");
      assert.equal(await tool.locator("#region-view").isVisible(), id!=="meshRemoveRegions");
      assert.equal(await tool.locator("#region-curves").isVisible(), ["meshGenerateRegions","meshRegenerateRegions"].includes(id));
      assert.equal(await tool.locator("#region-surface").isVisible(), id==="meshAssignSurface");
      if (id==="meshAssignSurface") {
        const surface=await tool.locator("#region-surface").boundingBox();
        const fit=await tool.locator("#region-advanced").boundingBox();
        const picker=await tool.locator("#pick-regions").boundingBox();
        assert.ok(surface.y - (picker.y+picker.height) >= 7 && fit.y - (surface.y+surface.height) >= 7);
      }
      const paint = ["meshSplitRegion","meshReassignTriangles","meshCreateRegion"].includes(id);
      assert.equal(await tool.locator("#region-paint").isVisible(), paint);
      if (paint) {
        for (const button of ["#region-brush","#region-reset"]) {
          assert.ok(await tool.locator(button).evaluate(el=>parseFloat(getComputedStyle(el).borderWidth)>0 && getComputedStyle(el).borderColor!=="rgba(0, 0, 0, 0)" && el.offsetHeight>=28));
        }
      }
      await tool.locator("#cancel").click();
      await closed();
    }
    assert.equal(icons.size,9);
    const displayImage = tooltip.getByRole("img", { name: "Region Display illustration", exact: true });
    for (const [label, mode] of [["Region colors", "region colors"], ["Surface types", "surface types"], ["Normal", "normal shading"]]) {
      await display.click();
      assert.equal(await display.locator(".ribbon-command-label").textContent(), label);
      await page.mouse.move(720, 450);
      await display.hover();
      await displayImage.waitFor({ state: "visible" });
      assert.equal(await tooltip.locator(".ui-tooltip-name").textContent(), "Region Display");
      assert.ok((await tooltip.locator(".ui-tooltip-description").innerText()).includes("Now showing " + mode));
    }
    assert.match(await tooltip.locator(".ui-tooltip-description").innerText(), /normal shading.*region colors.*surface type colors/);
    const displaySrc = await displayImage.evaluate(async img => {
      await img.decode();
      return img.currentSrc;
    });
    assert.ok(!illustrations.has(displaySrc), "Display has a distinct illustration");
    await page.mouse.move(720, 450);
    await tooltip.waitFor({ state: "hidden" });
    await generated.click();
    await generateRegions.click();
    await ready();
    if (await tool.locator("#region-inspect option").count() === 6) {
      await objects.getByRole("button",{name:"Mesh 2", exact:true}).click();
      await ready();
    }
    assert.match(await tool.locator("#region-summary").innerText(),/3 regions, 100.0%/);
    const cylinder = tool.locator("#region-inspect option").filter({hasText:"cylinder"});
    await tool.locator("#region-inspect").selectOption(await cylinder.getAttribute("value"));
    assert.match(await tool.locator("#region-stats").innerText(), /20 mm/);
    const caption = tool.locator("#region-curves summary");
    const curved=tool.getByRole("checkbox",{name:"Enable detection",exact:true});
    assert.ok(await curved.isHidden());
    await caption.click();
    const curveFields=tool.locator("#region-curve-fields");
    const smoothness=tool.locator("#region-smoothness");
    const curvature=tool.locator("#region-curvature");
    const merge=tool.locator("#region-merge");
    assert.equal(await curved.isChecked(),false);
    assert.equal(await curveFields.isVisible(),false);
    await curved.check();
    await ready();
    assert.ok(await curveFields.isVisible());
    await caption.click();
    assert.ok(await curveFields.isHidden());
    await caption.click();
    assert.ok(await curved.isChecked());
    assert.equal(await smoothness.getAttribute("placeholder"),"Auto (20 deg)");
    await curvature.fill("101");
    await tool.locator("#region-error").waitFor({state:"visible"});
    assert.equal(await tool.locator("#apply").isEnabled(),false);
    await curvature.fill("");
    await ready();
    await merge.fill("0");
    await ready();
    await curved.uncheck();
    await ready();
    assert.equal(await curveFields.isVisible(),false);
    await curved.check();
    await ready();
    assert.equal(await merge.inputValue(),"0");
    await tool.locator("#region-method").selectOption("angular");
    assert.equal(await tool.locator("#region-curved").isVisible(),false);
    assert.equal(await curveFields.isVisible(),false);
    await tool.locator("#region-angle").fill("100");
    await ready();
    await tool.locator("#cancel").click();
    await closed();
    assert.equal(await regionFeature.count(),0);
    await generateRegions.click();
    await generated.click();
    await ready();
    await caption.click();
    assert.equal(await curved.isChecked(),false);
    await curved.check();
    await smoothness.fill("25");
    await curvature.fill("30");
    await merge.fill("65");
    await ready();
    await tool.locator("#apply").click();
    await closed();
    const history=page.locator(".timeline-toolbar");
    await history.locator('[data-tooltip="Undo Generate Regions"]').click();
    await regionFeature.waitFor({state:"detached"});
    await history.locator('[data-tooltip="Redo Generate Regions"]').click();
    await regionFeature.waitFor();
    await regionFeature.click({button:"right"});
    await page.getByRole("menuitem", {name:"Edit",exact:true}).click();
    await ready();
    assert.equal(await tool.locator("#region-method").inputValue(),"geometric");
    assert.equal(await curved.isChecked(),true);
    assert.equal(await smoothness.inputValue(),"25 deg");
    assert.equal(await curvature.inputValue(),"30");
    assert.equal(await merge.inputValue(),"65");
    await tool.locator("#cancel").click();
    await closed();
    console.log("Regions inheritance, inspection, display, generation, cancel and edit passed");
    const removal = page.locator('.timeline-feature[data-icon="meshRemoveRegions"]');
    await removeRegions.click();
    await grid.click();
    assert.match(await tool.locator("#selection-hint").innerText(), /no regions/);
    assert.ok(await tool.locator("#apply").isDisabled());
    await generated.click();
    await ready();
    const removalHint = await tool.locator("#selection-hint").innerText();
    assert.match(removalHint, /^(3|6) regions will be removed/);
    await tool.locator("#apply").click();
    await closed();
    await removal.waitFor();
    assert.ok(await display.isEnabled(), "Other meshes with regions remain available");
    await history.locator('[data-tooltip="Undo Remove Regions"]').click();
    await removal.waitFor({state:"detached"});
    await history.locator('[data-tooltip="Redo Remove Regions"]').click();
    await removal.click({button:"right"});
    await page.getByRole("menuitem", {name:"Edit",exact:true}).click();
    await ready();
    assert.equal(await tool.locator("#selection-hint").innerText(),removalHint);
    await tool.locator("#cancel").click();
    await closed();
    console.log("Remove Regions body selection, region count, apply, undo, redo and edit passed");
    for (const name of ["Mesh 1","Mesh 2","Grid"]) {
      await objects.getByRole("button",{name:"Hide " + name, exact:true}).click();
    }
    // The projected triangles meet along the centerline, at two different heights.
    await importButton.click();
    await page.locator("#mesh-file").setInputFiles({
      name:"samples.obj", mimeType:"text/plain",
      buffer:Buffer.from(["v -100 -100 0","v 100 -100 0","v -100 100 0",
        "v 100 -100 2","v 100 100 2","v -100 100 2","o Left","f 1 2 3","o Right","f 4 5 6"].join("\n")),
    });
    await ready();
    await page.locator("#apply").click();
    await closed();
    // The import panel closes before the refreshed timeline reaches the editor.
    await page.waitForFunction(() => !document.querySelector("#meshFitFlatSurface").disabled);
    const canvas = await page.locator("#model-canvas").boundingBox();
    const pick = (dx,dy) => page.mouse.click(canvas.x+canvas.width/2+dx,canvas.y+canvas.height/2+dy);
    const count = n => page.waitForFunction(n => document.querySelector("#sample-count")?.value === String(n), n);
    const boundaryCount = n => page.waitForFunction(n => document.querySelectorAll(".boundary-point:not(.surface-point)").length === n, n);
    const outline = page.locator("#meshFitFlatSurface");
    const pins = page.locator(".boundary-point");
    const features = await page.locator(".timeline-feature").count();
    await outline.click();
    await boundaryCount(0);
    for (const [x,y] of [[-65,-45],[-65,45],[65,45],[65,-45]]) await pick(x,y);
    await boundaryCount(4);
    await pins.first().dblclick();
    await pins.nth(1).dblclick();
    assert.equal(await pins.evaluateAll(ns=>ns.map(n=>n.dataset.sharp).join()),"true,true,false,false");
    await pick(-65,0);
    await boundaryCount(5);
    assert.deepEqual(await pins.evaluateAll(ns=>ns.map(n=>n.dataset.sharp)),["true","false","true","false","false"]);
    await page.keyboard.press("Control+z");
    await boundaryCount(4);
    await pins.first().dblclick();
    assert.equal(await pins.first().getAttribute("data-sharp"),"false");
    await page.keyboard.press("Control+z");
    assert.equal(await pins.first().getAttribute("data-sharp"),"true");
    await pins.first().click();
    await boundaryCount(3);
    await pins.last().click();
    await boundaryCount(2);
    await page.keyboard.press("Control+z");
    await boundaryCount(3);
    await tool.locator("#clear-boundary").click();
    await boundaryCount(0);
    await page.keyboard.press("Control+z");
    await boundaryCount(3);
    const documentId = await page.locator('#document-tabs [aria-selected="true"]').getAttribute("data-document");
    await page.getByText("File", {exact:true}).click();
    await page.getByRole("button", {name:"New",exact:true}).click();
    await closed();
    assert.equal(await pins.count(),0);
    await page.locator('#document-tabs [data-document="'+documentId+'"]').click();
    await boundaryCount(3);
    assert.equal(await pins.count(),3);
    await tool.locator("#cancel").click();
    await closed();
    assert.equal(await pins.count(),0);
    assert.equal(await page.locator(".timeline-feature").count(),features);
    await outline.click();
    await boundaryCount(0);
    await page.keyboard.press("Escape");
    await closed();
    console.log("Boundary point types, insertion, removal, local undo and document switching passed");

    const fit = page.locator("#meshPointsToPlane");
    await fit.click();
    await page.waitForFunction(() => document.querySelector("#sample-count") && !document.documentElement.hasAttribute("data-waiting"));
    const fitted = page.locator('.timeline-feature[data-icon="meshPointsToPlane"]');
    await pick(-65,-45);
    await pick(-65,45);
    await count(2);
    assert.ok(await tool.locator("#apply").isDisabled());
    await pick(65,45);
    await ready();
    await pick(65,-45);
    await count(4);
    await ready();
    await pick(-65,45);
    await count(3);
    await page.keyboard.press("Control+z");
    await count(2);
    assert.ok(await tool.locator("#apply").isDisabled());
    const clearSamples = tool.getByRole("button", {name:"Remove all points"});
    for (const disabled of [false, true]) {
      assert.equal(await clearSamples.isDisabled(), disabled);
      assert.ok(await clearSamples.evaluate(button => {
        const style = getComputedStyle(button);
        return style.borderStyle === "solid" && parseFloat(style.borderWidth) > 0 &&
          style.borderColor !== style.backgroundColor &&
          style.borderColor !== "rgba(0, 0, 0, 0)";
      }), "Remove all points keeps a visible frame");
      if (!disabled) {
        await clearSamples.click();
        await count(0);
      }
    }
    await tool.locator("#cancel").click();
    await closed();
    assert.equal(await fitted.count(), 0);
    await fit.click();
    await page.waitForFunction(() => document.querySelector("#sample-count") && !document.documentElement.hasAttribute("data-waiting"));
    await pick(-65,-45);
    await pick(-65,45);
    await pick(65,45);
    await ready();
    await pick(65,-45);
    await ready();
    await tool.locator("#apply").click();
    await closed();
    await fitted.click({button:"right"});
    await page.getByRole("menuitem", {name:"Edit",exact:true}).click();
    await count(4);
    await ready();
    await pick(-65,45);
    await count(3);
    await ready();
    await tool.locator("#apply").click();
    await closed();
    assert.equal(await fitted.count(), 1);
    await page.getByRole("tab",{name:"Construction",exact:true}).click();
    await objects.getByRole("button",{name:"Points to Plane 1",exact:true}).waitFor();
    if (await page.locator("#output-dock").isHidden()) await page.locator("#toggle-output").click();
    await js.fill(`
      const fit = (await scene.timeline.list()).find(entry => entry.type === "meshPointsToPlane");
      const samples = (await scene.features.get(fit.id)).operation.inputs.points;
      return "Picked heights " + samples.map(p => Math.round(p[2])).join(",");
    `);
    await js.press("Enter");
    await page.locator("#console-output").getByText(/Picked heights 0,2,2/).waitFor();
    console.log("Points to Plane multi-mesh picking, removal, undo, clear, cancel and editing passed");
    await page.locator("#toggle-output").click();
    await objects.getByRole("button",{name:"Points to Plane 1",exact:true}).click();
    await page.locator("#meshPointsToParallelPlane").click();
    await count(0);
    await pick(-65,45);
    await count(1);
    await ready();
    await tool.locator("#apply").click();
    await closed();
    await objects.getByRole("button",{name:"Points to Parallel Plane 1",exact:true}).waitFor();
    const parallel = page.locator("#meshParallelPlanes");
    const addPlane = tool.getByRole("button", {name:"Add new plane"});
    const planes = tool.locator("#sample-planes");
    const rowButton = n => planes.getByRole("button", {name:new RegExp("^Plane " + n + " ·")});
    const parallelEntry = page.locator('.timeline-feature[data-icon="meshParallelPlanes"]');
    await parallel.click();
    await addPlane.waitFor();
    assert.ok(await addPlane.evaluate(b => getComputedStyle(b).borderStyle === "solid"));
    await addPlane.click();
    assert.equal(await rowButton(2).getAttribute("aria-pressed"), "true");
    await tool.locator("#cancel").click();
    await closed();
    assert.equal(await parallelEntry.count(), 0);

    await parallel.click();
    await page.waitForFunction(() => document.querySelector("#sample-planes") && !document.documentElement.hasAttribute("data-waiting"));
    await pick(-65,-45);
    await pick(-65,45);
    await pick(-105,10);
    await count(3);
    assert.ok(await tool.locator("#apply").isDisabled());
    await addPlane.click();
    await count(0);
    assert.equal(await rowButton(2).getAttribute("aria-pressed"), "true");
    await pick(65,45);
    await ready();
    // A dimmed marker on the first plane must not remove its point.
    await pick(-65,45);
    await count(2);
    assert.match(await rowButton(1).innerText(), /3 points/);
    await page.keyboard.press("Control+z");
    await count(1);
    await ready();
    await pick(65,45);
    await count(0);
    assert.ok(await tool.locator("#apply").isDisabled());
    await pick(65,-45);
    await ready();
    await rowButton(1).click();
    await count(3);
    await clearSamples.click();
    await count(0);
    assert.match(await rowButton(2).innerText(), /1 point/);
    await pick(-65,-45);
    await pick(-65,45);
    await pick(-105,10);
    await ready();
    await addPlane.click();
    assert.ok(await tool.locator("#apply").isDisabled());
    await pick(95,-30);
    await ready();
    await tool.locator("#apply").click();
    await closed();
    await parallelEntry.click({button:"right"});
    await page.getByRole("menuitem", {name:"Edit",exact:true}).click();
    await ready();
    await planes.getByRole("button", {name:"Remove Plane 2"}).click();
    await ready();
    assert.match(await rowButton(3).innerText(), /1 point/);
    await tool.locator("#apply").click();
    await closed();
    assert.equal(await parallelEntry.count(), 1);
    for (const n of [1,3]) await objects.getByRole("button",{name:"Parallel Plane " + n, exact:true}).waitFor();
    assert.equal(await objects.getByRole("button",{name:"Parallel Plane 2", exact:true}).count(), 0);
    console.log("Parallel Planes selection, point isolation, multi-mesh preview and stable rows passed");

    const objectButton = name => objects.getByRole("button",{name,exact:true});
    const commit = async () => { await ready(); await tool.locator("#apply").click(); await closed(); };
    await page.locator("#meshPointsToPerpendicularPlane").click();
    await objectButton("XZ plane").click();
    await tool.locator("#pick-sample-second").click();
    await objectButton("XZ plane").click();
    await tool.getByText("Select two mutually perpendicular reference planes.").waitFor();
    assert.ok(await tool.locator("#apply").isDisabled());
    await objectButton("YZ plane").click();
    await pick(-65,45);
    await count(1);
    await commit();
    const referenceName = "Points to Perpendicular Plane 1";
    await objectButton(referenceName).waitFor();
    console.log("Constrained plane picks, rejected duplicate and single-point offset passed");

    await page.locator("#bodies-tab").click();
    await objectButton("Left").click();
    await page.locator("#meshScale").click();
    await ready();
    assert.match(await tool.locator("#mesh-transform-warning").innerText(),/stays in place/);
    const scaleGrips = page.locator('.edge-grip[data-handle^="mesh-scale"]');
    const scaleMode = tool.locator("#mesh-scale-mode");
    const scaleFrame = tool.locator("#mesh-scale-coordinates");
    const factor = tool.locator("#mesh-factor");
    const dragScale = async suffix => {
      const grip = page.locator('[data-handle="mesh-scale'+suffix+'"]');
      const [x,y,dx,dy] = await grip.evaluate(node=>{
        const r=node.getBoundingClientRect();
        const rotation=node.querySelector(".edge-axis").transform.baseVal.consolidate().matrix;
        return [r.x+r.width/2,r.y+r.height/2,-rotation.c*24,-rotation.d*24];
      });
      const field=tool.locator("#mesh-factor"+suffix);
      const old=Number(await field.inputValue());
      await page.mouse.move(x,y);
      await page.mouse.down();
      await page.mouse.move(x+dx,y+dy,{steps:4});
      await page.mouse.up();
      await ready();
      assert.ok(Number(await field.inputValue())>old,"drag out increases multiplier "+suffix);
      assert.equal(await field.inputValue(),await page.locator("#mesh-scale-value"+suffix).inputValue());
    };
    await scaleGrips.waitFor();
    assert.equal(await scaleMode.inputValue(),"proportional");
    assert.ok(await scaleFrame.isHidden());
    await dragScale("");
    await factor.fill("1.15");
    await ready();
    await scaleMode.selectOption("independent");
    await ready();
    await page.locator('[data-handle="mesh-scale-z"]').waitFor();
    assert.equal(await scaleGrips.count(),3);
    assert.equal(await scaleFrame.inputValue(),"world");
    for (const axis of ["x","y","z"]) {
      assert.equal(await tool.locator("#mesh-factor-"+axis).inputValue(),"1.15");
      await dragScale("-"+axis);
    }
    await scaleFrame.selectOption("mesh");
    await ready();
    const scaleY=page.locator("#mesh-scale-value-y");
    await scaleY.fill("0.85");
    await scaleY.press("Tab");
    await ready();
    assert.equal(await tool.locator("#mesh-factor-y").inputValue(),"0.85");
    await scaleMode.selectOption("proportional");
    await ready();
    assert.equal(await factor.inputValue(),"1.15");
    await scaleMode.selectOption("independent");
    await ready();
    assert.equal(await scaleY.inputValue(),"0.85");
    await commit();
    assert.equal(await scaleGrips.count(),0);
    const scaleFeature = page.locator('.timeline-feature[data-icon="meshScale"]');
    await scaleFeature.click({button:"right"});
    await page.getByRole("menuitem", {name:"Edit",exact:true}).click();
    await ready();
    assert.equal(await scaleFrame.inputValue(),"mesh");
    assert.equal(await scaleY.inputValue(),"0.85");
    await scaleMode.selectOption("proportional");
    await factor.fill("1.15");
    await commit();
    assert.equal(await scaleGrips.count(),0);
    console.log("Scale modes, axis dragging, synchronized formulas and coordinate system editing passed");
    await objectButton("Left").click();
    await page.locator("#meshCalibrate").click();
    await page.waitForFunction(()=>document.querySelector("#calibration-hint")?.textContent?.startsWith("Pick") && !document.documentElement.hasAttribute("data-waiting"));
    await pick(-105,-45);
    await pick(-65,45);
    await ready();
    const first = tool.locator("#distance-list textarea").first();
    const inView = page.locator('[aria-label="Distance 1 in 3D"]');
    assert.equal(await first.inputValue(),await inView.inputValue());
    assert.match(await tool.locator("#calibration-mean").innerText(),/×1\.0000/);
    const measured = parseFloat(await first.inputValue());
    await inView.fill(measured*1.5+" mm");
    await inView.press("Tab");
    await ready();
    assert.ok(Math.abs(parseFloat(await first.inputValue())-measured*1.5)<0.001);
    await pick(-140,75);
    await pick(-95,75);
    await tool.locator("#distance-list textarea").nth(1).waitFor();
    await ready();
    const ratios = tool.locator("#distance-list output");
    assert.equal(await ratios.nth(1).innerText(),"×1.0000");
    assert.match(await tool.locator("#calibration-mean").innerText(),/×1\.2500/);
    await first.fill("10 mm");
    await first.press("Tab");
    await ready();
    assert.equal(parseFloat(await inView.inputValue()),10);
    await tool.getByRole("button",{name:"Remove Distance 2"}).click();
    await commit();
    assert.equal(await inView.count(),0);
    await page.locator('.timeline-feature[data-icon="meshCalibrate"]').click({button:"right"});
    await page.getByRole("menuitem", {name:"Edit",exact:true}).click();
    await ready();
    assert.equal(parseFloat(await inView.inputValue()),10);
    await tool.locator("#cancel").click();
    await closed();
    assert.equal(await inView.count(),0);
    console.log("Mesh scale, calibration in both views, mean ratios, removal, edit and cancel passed");

    await page.locator("#meshOrient").click();
    await objectButton("Left").click();
    await page.getByRole("tab",{name:"Construction",exact:true}).click();
    for (const name of [referenceName,"XZ plane","YZ plane"]) await objectButton(name).click();
    await tool.locator("#orient-moveToOrigin").check();
    await tool.locator("#orient-copyConstruction").check();
    await commit();
    await page.getByRole("tab",{name:"Construction",exact:true}).click();
    for (const axis of ["XY","XZ","YZ"]) await objectButton("Oriented "+axis).waitFor();
    await objectButton("Show "+referenceName).waitFor();
    await history.locator('[data-tooltip="Undo Orient"]').click();
    await objectButton("Hide "+referenceName).waitFor();
    assert.equal(await objectButton("Oriented XY").count(),0);
    console.log("Orient reference mapping, copied planes and source visibility on undo passed");

    await page.getByText("File", {exact:true}).click();
    await page.getByRole("button", {name:"New",exact:true}).click();
    await page.locator("#workbench").click();
    await page.getByRole("menuitemradio",{name:"Mesh",exact:true}).click();
    await importButton.click();
    await page.locator("#mesh-file").setInputFiles({
      // Two independent scans separated by a narrow gap across the loop.
      name:"Sheet.obj", mimeType:"text/plain",
      buffer:Buffer.from(["v -100 -100 0","v 95 -100 0","v -100 95 0",
        "v 97 -100 0","v 100 -100 0","v 100 100 0","v -100 100 0","v -100 97 0",
        "o ScanA","f 1 2 3","o ScanB","f 4 5 6","f 4 6 8","f 8 6 7"].join("\n")),
    });
    await commit();
    await objectButton("ScanA").waitFor();
    await objectButton("ScanB").waitFor();
    // A guide across the two scans has its own local undo until Apply.
    const guideTool = page.locator("#meshFitCurvedSurface");
    assert.equal(await page.locator('#mesh-ribbon [data-tooltip-command^="mesh.fitCurvedSurface"]').count(),1);
    assert.equal(await guideTool.getAttribute("aria-label"),"Fit Curved Surface");
    const line = tool.locator("#pick-line");
    const guides = tool.locator("#guide-lines .extrude-pick");
    const removeGuide = tool.locator("#guide-lines .extrude-clear");
    const ends = page.locator(".guide-endpoint");
    const fitPoints = page.locator(".surface-point:not(.guide-endpoint)");
    const method = tool.locator("#guide-method");
    const continuity = tool.locator("#guide-continuity");
    const beforeGuide = await page.locator(".timeline-feature").count();
    await guideTool.click();
    assert.ok(await line.isDisabled());
    for (const [x,y] of [[-90,-70],[-90,70],[90,70],[90,-70]]) await pick(x,y);
    await boundaryCount(4);
    for (let i=0; i<4; i++) await pins.nth(i).dblclick();
    await line.click();
    await pick(0,0);
    assert.equal(await ends.count(),0);
    await pick(-90,0);
    await pick(90,0);
    await ends.nth(1).waitFor();
    assert.match(await guides.first().innerText(),/straight/);
    await pick(-35,0);
    assert.equal(await guides.first().getAttribute("aria-pressed"),"true","Select the guide over the scan gap");
    await pick(-35,-20);
    assert.equal(await fitPoints.count(),0,"A fit point requires a mesh hit");
    const dragPin = async (pin,dx,dy) => {
      const box = await pin.boundingBox();
      const x = box.x+box.width/2, y = box.y+box.height/2;
      await page.mouse.move(x,y);
      await page.mouse.down();
      await page.mouse.move(x+dx,y+dy,{steps:5});
      await page.mouse.up();
    };
    assert.equal(await method.inputValue(),"curveNetwork");
    assert.equal(await continuity.inputValue(),"g1");
    await tool.locator("#guide-preview").check();
    await ready();
    await continuity.selectOption("g0");
    await ready();
    await method.selectOption("pointFitting");
    await ready();
    assert.ok(await continuity.isHidden());
    await method.selectOption("curveNetwork");
    assert.equal(await continuity.inputValue(),"g0");
    await continuity.selectOption("g1");
    await ready();
    // This planar pick beyond the rim forces a local collapse. The rejected
    // sheet stays editable, and changing the pick clears the error.
    await pick(0,115);
    await fitPoints.first().waitFor();
    await page.waitForFunction(()=>document.querySelector("#fit-error")?.textContent.includes("collapses"));
    assert.ok(await tool.locator("#apply").isDisabled());
    assert.equal(await page.locator(".timeline-feature").count(),beforeGuide);
    await tool.locator("#guide-suggestions summary").click();
    await tool.locator("#find-guides").click();
    await tool.locator("#suggested-lines:not(:empty)").waitFor();
    if (await tool.locator("#discard-guides").isVisible()) await tool.locator("#discard-guides").click();
    await tool.locator("#guide-preview").uncheck();
    assert.equal(await tool.locator("#fit-error").innerText(),"");
    await tool.locator("#guide-preview").check();
    await page.waitForFunction(()=>document.querySelector("#fit-error")?.textContent.includes("collapses"));
    await dragPin(fitPoints.first(),0,-95);
    await ready();
    assert.equal(await tool.locator("#fit-error").innerText(),"");
    assert.equal(await tool.locator("#fit-warning").innerText(),"");
    await fitPoints.first().click();
    await fitPoints.first().waitFor({state:"detached"});
    await tool.locator("#guide-preview").uncheck();
    for (const [x,y] of [[40,-18],[-65,-20],[0,-37]]) await pick(x,y);
    await fitPoints.nth(2).waitFor();
    await page.waitForFunction(() => {
      const xs = [...document.querySelectorAll(".surface-point")].map(b=>parseFloat(b.style.left));
      return xs.length === 5 && xs.every((x,i) => !i || x > xs[i-1]);
    });
    await fitPoints.nth(1).dblclick();
    assert.equal(await fitPoints.nth(1).getAttribute("data-sharp"),"true");
    await fitPoints.nth(1).click();
    await fitPoints.nth(2).waitFor({state:"detached"});
    await page.keyboard.press("Control+z");
    await fitPoints.nth(2).waitFor();
    assert.equal(await fitPoints.nth(1).getAttribute("data-sharp"),"true");

    await tool.locator("#straighten-line").click();
    await tool.locator("#straighten-amount").fill("50");
    assert.equal(await tool.locator("#straighten-value").innerText(),"50%");
    assert.ok(await tool.locator("#apply").isDisabled());
    await tool.locator("#straighten-original").uncheck();
    await tool.locator("#discard-guides").click();
    await tool.locator("#guide-preview").uncheck();
    assert.equal(await fitPoints.count(),3);
    const startEnd = await ends.first().boundingBox();
    await dragPin(ends.first(),16,26);
    await page.waitForFunction(y=>document.querySelector(".guide-endpoint").getBoundingClientRect().y>y+24,startEnd.y);
    assert.ok(Math.abs((await ends.first().boundingBox()).x-startEnd.x)<1,"Endpoint stays on its span");
    await dragPin(fitPoints.first(),8,28);
    await page.waitForFunction(y=>document.querySelector(".surface-point:not(.guide-endpoint)").getBoundingClientRect().y>y,startEnd.y);
    await tool.locator("#pick-boundary").click();
    await dragPin(pins.first(),-24,-10);
    await page.waitForFunction(x=>document.querySelector(".guide-endpoint").getBoundingClientRect().x<x-4,startEnd.x);
    await page.keyboard.press("Control+z");
    await page.waitForFunction(x=>Math.abs(document.querySelector(".guide-endpoint").getBoundingClientRect().x-x)<1,startEnd.x);
    // Splitting the supporting boundary span keeps its endpoint in place.
    await pick(-90,-32);
    await boundaryCount(5);
    await page.waitForFunction(([x,y])=>{
      const end = document.querySelector(".guide-endpoint").getBoundingClientRect();
      return Math.hypot(end.x-x,end.y-y)<1;
    },[startEnd.x,startEnd.y+26]);
    await page.keyboard.press("Control+z");
    await boundaryCount(4);
    await removeGuide.first().click();
    assert.equal(await ends.count(),0);
    assert.equal(await pins.count(),4);
    await line.click();
    await pick(-90,-70);
    await pick(0,-70);
    await ends.nth(1).waitFor();
    assert.equal(await pins.count(),6,"Marker and closing span both accept endpoints");
    await tool.locator("#clear-boundary").click();
    assert.equal(await pins.count(),0);
    await page.keyboard.press("Control+z");
    await ends.nth(1).waitFor();

    const guideDoc = await page.locator('#document-tabs [aria-selected="true"]').getAttribute("data-document");
    await page.locator('#document-tabs [data-document="'+documentId+'"]').click();
    await closed();
    assert.equal(await pins.count(),0);
    await page.locator('#document-tabs [data-document="'+guideDoc+'"]').click();
    await ends.nth(1).waitFor();
    await tool.locator("#cancel").click();
    await closed();
    assert.equal(await pins.count(),0);
    assert.equal(await page.locator(".timeline-feature").count(),beforeGuide);
    await guideTool.click();
    assert.equal(await pins.count(),0);
    for (const [x,y] of [[-90,-70],[-90,70],[90,70],[90,-70]]) await pick(x,y);
    await boundaryCount(4);
    for (let i=0; i<4; i++) await pins.nth(i).dblclick();
    await line.click();
    await pick(-90,0);
    await pick(90,0);
    await guides.first().click();
    await pick(0,20);
    await fitPoints.first().waitFor();
    await tool.locator("#guide-preview").check();
    await tool.locator("#guide-settings summary").click();
    assert.ok(await tool.locator("#guide-preserve").isHidden());
    await tool.locator("#guide-smoothing").fill("80");
    await commit();
    await page.locator('.timeline-feature[data-icon="meshFitCurvedSurface"]').click({button:"right"});
    await page.getByRole("menuitem", {name:"Edit",exact:true}).click();
    await ready();
    assert.equal(await method.inputValue(),"curveNetwork");
    assert.equal(await continuity.inputValue(),"g1");
    assert.equal(await tool.locator("#guide-smoothing").inputValue(),"80");
    await tool.locator("#cancel").click();
    await closed();
    await history.locator('[data-tooltip="Undo Fit Curved Surface"]').click();
    await guideTool.click();
    await page.keyboard.press("Escape");
    await closed();
    console.log("Guide across separate meshes, ordering, endpoints, edits, undo and cancel passed");

    await guideTool.click();
    const addBoundary=tool.locator("#add-boundary");
    const outer=[[-90,-70],[-90,70],[90,70],[90,-70]];
    const inner=[[-45,-27],[-45,27],[45,27],[45,-27]];
    assert.ok(await addBoundary.isDisabled());
    for (const [i,loop] of [outer,inner].entries()) {
      if (i) await addBoundary.click();
      assert.ok(await line.isDisabled());
      for (const [x,y] of loop) await pick(x,y);
      await boundaryCount(4*(i+1));
      for (let j=0; j<4; ++j) await pins.nth(4*i+j).dblclick();
    }
    assert.ok(await method.isDisabled());
    await tool.getByRole("button",{name:"Select boundary 1"}).click();
    await pick(-90,10);
    await boundaryCount(9);
    await page.keyboard.press("Control+z");
    await boundaryCount(8);
    for (let i=0; i<4; ++i) {
      await line.click();
      await pick(...outer[i]);
      await pick(...inner[i]);
      assert.equal(await guides.count(),i+1);
    }
    await tool.locator("#guide-preview").check();
    await ready();
    await addBoundary.click();
    assert.ok(await line.isDisabled());
    await tool.getByRole("button",{name:"Remove boundary 3"}).click();
    await ready();
    assert.equal(await guides.count(),4);
    await tool.getByRole("button",{name:"Remove boundary 1"}).click();
    await boundaryCount(4);
    assert.equal(await guides.count(),0);
    await page.keyboard.press("Control+z");
    await boundaryCount(8);
    assert.equal(await guides.count(),4);
    await commit();
    await page.locator('.timeline-feature[data-icon="meshFitCurvedSurface"]').click({button:"right"});
    await page.getByRole("menuitem", {name:"Edit",exact:true}).click();
    await ready();
    await boundaryCount(8);
    assert.equal(await ends.count(),8);
    await tool.getByRole("button",{name:"Select boundary 2"}).click();
    await pick(45,0);
    await boundaryCount(9);
    await page.keyboard.press("Control+z");
    await ready();
    await tool.locator("#cancel").click();
    await closed();
    await history.locator('[data-tooltip="Undo Fit Curved Surface"]').click();
    console.log("Multiple boundaries, cross-loop guides, local undo and timeline editing passed");

    await guideTool.click();
    for (const [x,y] of [[-90,-70],[-90,70],[90,70],[90,-70]]) await pick(x,y);
    await boundaryCount(4);
    for (let i=0; i<4; i++) await pins.nth(i).dblclick();
    for (const [i,y] of [-44,0,44].entries()) {
      await line.click();
      await pick(-90,y);
      await pick(90,y);
      assert.equal(await method.inputValue(),"curveNetwork");
      assert.equal(await continuity.inputValue(),"g1");
      assert.ok(await continuity.isVisible());
      await guides.nth(i).click();
      for (const x of [0,60,-60]) await pick(x,y);
      assert.match(await guides.nth(i).innerText(),/3 fit points/);
    }
    // Hold the first validation while editing. A stale response must
    // never enable Apply or replace the current draft with a whole proxy.
    await page.evaluate(()=>{
      const post = Worker.prototype.postMessage;
      window.guideRequests = [];
      Worker.prototype.postMessage = function(data,...args) {
        const request = data.request;
        if (request?.method==="mesh.fitCurvedSurface" && request.params.draft) {
          window.guideRequests.push(request.params.draft);
          if (request.params.draft.validate && !window.releaseGuide) {
            window.releaseGuide = ()=>post.call(this,data,...args);
            return;
          }
        }
        return post.call(this,data,...args);
      };
      window.restoreGuide = ()=>{ Worker.prototype.postMessage = post; };
    });
    await tool.locator("#guide-preview").check();
    await page.waitForFunction(()=>!!window.releaseGuide);
    assert.ok(await tool.locator("#apply").isDisabled());
    assert.match(await tool.locator("#fit-deviation").innerText(),/Checking/);
    const updates = await page.evaluate(()=>window.guideRequests);
    assert.deepEqual(updates.map(d=>d.validate),[false,true]);
    assert.ok(updates[1].baseRevision);
    // A crossing without a shared node must stay in Curve network and
    // block Apply. Removing it restores the three side-by-side guides.
    await line.click();
    await pick(24,-70);
    await pick(24,70);
    await page.evaluate(()=>{window.restoreGuide();window.releaseGuide();});
    await page.waitForFunction(()=>document.querySelector("#fit-error")?.textContent.includes("shared fit point"));
    assert.equal(await method.inputValue(),"curveNetwork");
    assert.ok(await tool.locator("#apply").isDisabled());
    await removeGuide.last().click();
    await ready();
    assert.equal(await tool.locator("#fit-error").innerText(),"");
    await line.click();
    await pick(0,-70);
    await pick(18,-44);
    assert.ok(await tool.locator("#finish-line").isDisabled(),"Only existing points can join a guide");
    await page.keyboard.press("Escape");
    assert.equal(await guides.count(),3);
    await line.click();
    for (const y of [-70,-44,0,44,70]) await pick(0,y);
    assert.equal(await guides.count(),4);
    const junctions = page.locator(".guide-junction");
    assert.equal(await junctions.count(),3);
    await ready();
    assert.equal(await method.inputValue(),"curveNetwork");
    assert.equal(await continuity.inputValue(),"g1");
    await tool.locator("#guide-preview").uncheck();
    await line.click();
    for (const y of [-44,0,44,70]) await pick(60,y);
    assert.equal(await guides.count(),5);
    assert.equal(await method.inputValue(),"curveNetwork");
    assert.equal(await continuity.inputValue(),"g1");
    assert.ok(await continuity.isVisible());
    await line.click();
    for (const y of [-44,0,44]) await pick(-60,y);
    await page.keyboard.press("Enter");
    assert.equal(await guides.count(),6);
    assert.equal(await junctions.count(),9);
    assert.equal(await fitPoints.count(),9,"Crossings share a single handle");
    await guides.last().click();
    await dragPin(junctions.first(),8,4);
    await page.keyboard.press("Control+z");
    assert.equal(await junctions.count(),9);
    await junctions.first().click();
    await junctions.nth(8).waitFor({state:"detached"});
    assert.equal(await fitPoints.count(),9,"Removing one connection leaves the other guide intact");
    assert.match(await guides.last().innerText(),/straight/);
    await page.keyboard.press("Control+z");
    assert.equal(await junctions.count(),9);
    await removeGuide.last().click();
    assert.equal(await junctions.count(),6);
    assert.equal(await fitPoints.count(),9);
    await page.keyboard.press("Control+z");
    assert.equal(await guides.count(),6);
    await tool.locator("#guide-preview").check();
    await ready();
    assert.equal(await method.inputValue(),"curveNetwork");
    await method.selectOption("pointFitting");
    await ready();
    assert.ok(await continuity.isHidden());
    await tool.locator("#guide-settings summary").click();
    await tool.locator("#guide-smoothing").fill("101");
    assert.ok(await tool.locator("#apply").isDisabled());
    await tool.locator("#guide-smoothing").fill("65");
    await tool.locator("#guide-preserve").uncheck();
    await tool.locator("#guide-offset-mode").selectOption("radial");
    await tool.locator("#fit-offset").fill("0.1 mm");
    await commit();
    await page.locator('.timeline-feature[data-icon="meshFitCurvedSurface"]').click({button:"right"});
    await page.getByRole("menuitem", {name:"Edit",exact:true}).click();
    await ready();
    assert.equal(await guides.count(),6);
    assert.equal(await junctions.count(),9);
    await tool.locator("#guide-settings summary").click();
    assert.equal(await tool.locator("#guide-smoothing").inputValue(),"65");
    assert.equal(await tool.locator("#guide-preserve").isChecked(),false);
    assert.equal(await tool.locator("#guide-offset-mode").inputValue(),"radial");
    await tool.locator("#guide-offset-mode").selectOption("normal");
    await commit();
    assert.equal(await page.locator(".timeline-feature").count(),beforeGuide+1);
    await history.locator('[data-tooltip="Undo Edit Fit Curved Surface"]').click();
    await history.locator('[data-tooltip="Undo Fit Curved Surface"]').click();
    console.log("Crossing guides, shared junctions, Enter, Escape, preview, smoothing, offset and timeline editing passed");

    // Three distinct edges on one straight side, picked outwards from
    // the middle. The guide divides the middle edge during trial sewing.
    await outline.click();
    for (const [x,y] of [[-90,-50],[-90,0],[-60,0],[30,0],[90,0],[90,-50]]) await pick(x,y);
    await boundaryCount(6);
    for (let i=0; i<6; ++i) await pins.nth(i).dblclick();
    // Leave the scan off the support plane so the transverse guide must bend.
    await tool.locator("#fit-offset").fill("0.3 mm");
    await commit();
    await guideTool.click();
    const useEdges=tool.locator("#pick-surface-edges");
    const chain=tool.locator("#rim-chains select");
    // The closing edge replaces the final free span without a duplicate
    // point. Removing a different loop must keep this chain intact.
    for (const [x,y] of inner) await pick(x,y);
    await boundaryCount(4);
    await addBoundary.click();
    await useEdges.click();
    for (const [x,y] of [[15,0],[60,0],[-75,0],[-90,-25],[0,-50],[90,-25]]) await pick(x,y);
    await page.keyboard.press("Enter");
    await boundaryCount(10);
    assert.equal(await page.locator(".linked-edge").count(),6);
    assert.ok(await useEdges.isDisabled());
    await chain.selectOption("g0");
    await tool.getByRole("button",{name:"Remove boundary 1"}).click();
    await boundaryCount(6);
    assert.equal(await chain.inputValue(),"g0");
    await page.keyboard.press("Control+z");
    await boundaryCount(10);
    await tool.locator("#cancel").click();
    await closed();
    await guideTool.click();
    await useEdges.click();
    for (const x of [15,60,-75]) await pick(x,0);
    await boundaryCount(4);
    assert.equal(await chain.inputValue(),"g1");
    assert.equal(await page.locator(".linked-edge").count(),4);
    await page.keyboard.press("Enter");
    await tool.getByRole("button",{name:"Remove chain 1"}).click();
    await boundaryCount(0);
    await page.keyboard.press("Control+z");
    await boundaryCount(4);
    await chain.selectOption("g2");
    assert.equal(await continuity.inputValue(),"g1");
    await pins.first().click();
    assert.equal(await pins.first().getAttribute("aria-pressed"),"true");
    await pick(90,60);
    await boundaryCount(5);
    await page.keyboard.press("Control+z");
    await boundaryCount(4);
    if (await pins.first().getAttribute("aria-pressed")==="true") await pins.first().click();
    await pick(-90,60);
    await pick(90,60);
    await boundaryCount(6);
    await page.waitForFunction(()=>{
      const points=document.querySelectorAll(".linked-edge");
      return points[3]?.getBoundingClientRect().x < points[0]?.getBoundingClientRect().x;
    });
    for (const i of [4,5]) await pins.nth(i).dblclick();
    await line.click();
    await pick(0,0);
    await pick(0,60);
    await tool.locator("#guide-preview").check();
    await ready();
    assert.match(await guides.first().innerText(),/curved/);
    await continuity.selectOption("g0");
    await chain.selectOption("g0");
    await tool.locator("#guide-preview").uncheck();
    await tool.locator("#guide-preview").check();
    await ready();
    assert.equal(await tool.locator("#fit-error").innerText(),"");
    assert.match(await guides.first().innerText(),/straight/);
    await chain.selectOption("g1");
    await ready();
    assert.match(await guides.first().innerText(),/curved/);
    await chain.selectOption("g2");
    await commit();
    await page.locator('.timeline-feature[data-icon="meshFitCurvedSurface"]').click({button:"right"});
    await page.getByRole("menuitem", {name:"Edit",exact:true}).click();
    await ready();
    assert.equal(await chain.inputValue(),"g2");
    assert.equal(await page.locator(".linked-edge").count(),4);
    await tool.locator("#cancel").click();
    await closed();
    await history.locator('[data-tooltip="Undo Fit Curved Surface"]').click();
    await history.locator('[data-tooltip="Undo Fit Flat Surface"]').click();
    console.log("Linked surface edges, chain direction, guide anchors and continuity editing passed");

    for (const kind of ["meshFitFlatSurface","meshFitCurvedSurface"]) {
      const interior = page.locator(".surface-point");
      const flat = kind === "meshFitFlatSurface";
      if (flat) {
        await page.locator("#"+kind).click();
        await tool.locator("#pick-boundary").waitFor();
        for (const [x,y] of [[-90,-70],[-90,70],[90,70],[90,-70]]) await pick(x,y);
        await boundaryCount(4);
        await ready();
        await tool.locator("#pick-parallel").click();
        await page.getByRole("tab",{name:"Construction",exact:true}).click();
        await objectButton("XY plane").click();
        await tool.locator("#fit-offset").fill("-1 mm");
      } else {
        // Recreate a point-only document using the same two scans and boundary.
        // Its editor is only reachable by editing a saved feature.
        const download = page.waitForEvent("download");
        await page.evaluate(()=>document.getElementById("menu-download").click());
        const files = unzipSync(await readFile(await (await download).path()));
        const doc = JSON.parse(Buffer.from(files["document.json"]).toString(),(_,entry)=>{
          if (entry?.type==="meshFitFlatSurface") {
            entry.type="meshFitCurvedSurface";
            if (entry.inputs) {
              const {sceneId,boundary} = entry.inputs;
              const center = [0,1,2].map(i=>boundary.reduce((sum,p)=>sum+p.position[i],0)/boundary.length);
              entry.inputs = {sceneId,boundary,points:[center]};
            }
          }
          return entry;
        });
        files["document.json"] = Buffer.from(JSON.stringify(doc));
        const chooser = page.waitForEvent("filechooser");
        await page.evaluate(()=>document.getElementById("menu-upload").click());
        await (await chooser).setFiles({name:"Point fit.pamatcad",mimeType:"application/octet-stream",buffer:Buffer.from(zipSync(files))});
        await page.locator('.timeline-feature[data-icon="meshFitCurvedSurface"]').click({button:"right"});
        await page.getByRole("menuitem", {name:"Edit",exact:true}).click();
        await ready();
        await boundaryCount(4);
        await tool.locator("#pick-interior").click();
        assert.equal(await interior.count(),1);
        await pick(40,-30);
        await interior.nth(1).waitFor();
        await ready();
        assert.match(await tool.locator("#fit-deviation").innerText(),/Maximum deviation/);
        await interior.first().click();
        await interior.nth(1).waitFor({state:"detached"});
        await page.keyboard.press("Control+z");
        await interior.nth(1).waitFor();
        await tool.locator("#fit-tangency-settings summary").click();
        const follow = tool.getByRole("checkbox",{name:"Follow mesh tangency"});
        const influence = tool.getByRole("spinbutton",{name:"Tangency influence (%)"});
        assert.ok(await follow.isChecked());
        assert.equal(await influence.inputValue(), "50");
        await influence.fill("101");
        assert.ok(await tool.locator("#apply").isDisabled());
        await influence.fill("75");
        await ready();
        await follow.uncheck();
        assert.ok(await influence.isDisabled());
        await ready();
        await tool.locator("#fit-tolerance").fill("0.005 mm");
      }
      await commit();
      assert.equal(await pins.count(),0);
      await page.locator('.timeline-feature[data-icon="'+kind+'"]').click({button:"right"});
      await page.getByRole("menuitem", {name:"Edit",exact:true}).click();
      await ready();
      await boundaryCount(4);
      if (flat) {
        assert.equal(await tool.locator("#pick-parallel .extrude-pick-label").innerText(),"XY");
        assert.equal(parseFloat(await tool.locator("#fit-offset").inputValue()),-1);
      } else {
        assert.equal(await interior.count(),2);
        assert.equal(parseFloat(await tool.locator("#fit-tolerance").inputValue()),0.005);
        await tool.locator("#fit-tangency-settings summary").click();
        assert.equal(await tool.locator("#fit-follow-tangency").isChecked(), false);
        assert.equal(await tool.locator("#fit-tangency-influence").inputValue(),"75");
        await tool.locator("#fit-follow-tangency").check();
        await ready();
      }
      await tool.locator("#cancel").click();
      await closed();
    }
    console.log("Fitting across detached scans, tangency settings, parallel reference, preview picks, undo and timeline editing passed");
    assert.deepEqual(errors,[]);
    console.log("Mesh workspace, cancel, centered import, mesh body navigator icon, independent Move and timeline editing passed");
  }finally{await page.close();}
}
