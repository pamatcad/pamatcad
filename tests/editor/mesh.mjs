import assert from "node:assert/strict";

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
    assert.equal(illustrations.size, 15, "Each Mesh command has its own illustration");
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
    assert.equal(await linear.inputValue(), "0.5");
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
    assert.equal(await linear.inputValue(), "0.02");
    await angular.fill("8");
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
    assert.equal(await angular.inputValue(), "8");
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
    assert.equal(await smoothness.getAttribute("placeholder"),"Auto (20)");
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
    assert.equal(await smoothness.inputValue(),"25");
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
    const fit = page.locator("#meshPointsToPlane");
    await fit.click();
    await page.waitForFunction(() => document.querySelector("#sample-count") && !document.documentElement.hasAttribute("data-waiting"));
    const canvas = await page.locator("#model-canvas").boundingBox();
    const pick = (dx,dy) => page.mouse.click(canvas.x+canvas.width/2+dx,canvas.y+canvas.height/2+dy);
    const count = n => page.waitForFunction(n => document.querySelector("#sample-count")?.value === String(n), n);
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
    assert.deepEqual(errors,[]);
    console.log("Mesh workspace, cancel, centered import, mesh body navigator icon, independent Move and timeline editing passed");
  }finally{await page.close();}
}
