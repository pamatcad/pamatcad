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
  console.log("Mesh surface, flat shading, adaptive outlines, selection, theme and shared vertex pivot passed");
}

export async function testMesh(browser,url) {
  const page=await browser.newPage({viewport:{width:1440,height:900}});
  const errors=[];
  page.on("pageerror",error=>errors.push(error.message));
  try{
    await page.goto(url);
    await page.locator("#loading-screen").waitFor({state:"hidden"});
    await page.locator("#workbench").click();
    await page.getByRole("menuitemradio",{name:"Mesh",exact:true}).click();
    assert.deepEqual(await page.locator('#mesh-ribbon [role=toolbar]').evaluateAll(nodes=>nodes.map(n=>n.getAttribute("aria-label"))),["Create","Edit"]);
    const importButton=page.locator("#pattern-meshImport");
    const file={name:"sheet.obj",mimeType:"text/plain",buffer:Buffer.from("o Panel\nv 30 10 5\nv 40 10 5\nv 30 20 5\nf 1 2 3")};
    const ready=()=>page.waitForFunction(()=>document.querySelector("#apply")?.disabled===false);
    const closed=()=>page.locator("#tool-panel").waitFor({state:"hidden"});
    const open=async()=>{await importButton.click();await page.locator("#mesh-file").setInputFiles(file);await ready();};
    const entry=page.getByRole("button",{name:"Import Mesh 1 timeline feature"});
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
    const tooltip = page.getByRole("tooltip");
    const illustrations = new Set();
    for (const [command, name, description] of [
      ["import", "Import Mesh", /STL, OBJ or 3MF.*Center, move or rotate/],
      ["move", "Move", /mesh bodies around a pivot.*Create copy/],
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
    assert.equal(illustrations.size, 3, "Each Mesh command has its own illustration");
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
    assert.deepEqual(errors,[]);
    console.log("Mesh workspace, cancel, centered import, mesh body navigator icon, independent Move and timeline editing passed");
  }finally{await page.close();}
}
