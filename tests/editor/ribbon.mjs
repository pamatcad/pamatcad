import assert from "node:assert/strict";

export async function clickSketchCommand(page, name, kind = "tool") {
  const selector = `[data-${kind}="${name}"]`;
  const button = page.locator("#sketch-ribbon " + selector);
  if (await button.isVisible()) {
    await button.click();
    return;
  }
  const section = button.locator("xpath=ancestor::div[contains(@class, 'tool-group')][1]");
  const caption = section.locator(".section-caption");
  await (await caption.isVisible() ? caption : page.locator("#ribbon-more")).click();
  await page.locator("#ribbon-overflow-menu " + selector).click();
}

export async function testFloatingRibbon(browser, url) {
  for (const deviceScaleFactor of [1, 2]) {
    const context = await browser.newContext({ viewport: { width: 1600, height: 900 }, deviceScaleFactor });
    try {
      const page = await context.newPage();
      const errors = [];
      page.on("pageerror", error => errors.push(error.message));
      await page.goto(url);
      await page.addScriptTag({ path: "tests/editor/rectangle.js" });
      await page.waitForFunction(() => !document.querySelector("#new-sketch").disabled);
      await page.locator("#loading-screen").waitFor({ state: "hidden" });
      const ribbon = page.locator(".ribbon");
      const bounds = await ribbon.boundingBox();
      const main = await page.locator("main").boundingBox();
      assert.deepEqual([bounds.x - main.x, bounds.y - main.y], [12, 12], "Ribbon is inset over the scene");
      assert.equal(bounds.x, (await page.locator("#scene-browser").boundingBox()).x);
      const settle = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(resolve)))));
      const resize = async (width, height = 840) => { await page.setViewportSize({ width, height }); await settle(); };
      const snapshot = () => page.evaluate(() => {
        const ribbon = document.querySelector(".ribbon");
        const view = document.querySelector("#viewport");
        const controls = document.querySelector(".view-top").getBoundingClientRect();
        const size = parseFloat(getComputedStyle(view).getPropertyValue("--gizmo-size"));
        const safeRight = Math.min(view.getBoundingClientRect().right - size, controls.left) - 32;
        const sections = [...ribbon.querySelectorAll(".tool-group")].filter(group => !group.parentElement.hidden).map(group => ({
          name: group.querySelector(".section-caption").textContent,
          captionTop: group.querySelector(".section-caption").getBoundingClientRect().top,
          hidden: group.hidden,
          commands: [...group.querySelectorAll(".tools button")].map(button => {
            const { top, bottom, left, right } = button.getBoundingClientRect();
            const { width, height } = button.querySelector("img, svg").getBoundingClientRect();
            return {
              name: button.dataset.tooltip, visible: !button.hidden, disabled: button.disabled,
              top, bottom, left, right, icon: [width, height],
              label: !!button.querySelector(".ribbon-command-label")?.getClientRects().length,
            };
          }),
        }));
        return { right: ribbon.getBoundingClientRect().right, safeRight, sections,
          more: !document.querySelector("#ribbon-more").hidden,
          bottom: ribbon.getBoundingClientRect().bottom,
          navigatorTop: document.querySelector("#scene-browser").getBoundingClientRect().top };
      });
      const checkLayout = async () => {
        const state = await snapshot();
        assert.ok(state.right <= state.safeRight + 0.5, "Ribbon keeps 32px clear of the cube and both view controls");
        assert.ok(state.navigatorTop >= state.bottom + 12, "Navigator starts below the ribbon");
        for (const section of state.sections.filter(section => !section.hidden)) {
          const visible = section.commands.filter(command => command.visible);
          assert.equal(new Set(visible.map(command => command.top)).size, Math.min(2, visible.length), section.name + " uses both rows when possible");
          for (const command of visible) {
            assert.deepEqual(command.icon, [32, 32], command.name);
            assert.equal(command.label, false, "No label below " + command.name);
            assert.ok(section.captionTop >= command.bottom + 6, section.name + " leaves space above its caption");
          }
          if (["Geometry", "Constraints", "Tools"].includes(section.name) && section.commands.length > 1) {
            assert.ok(new Set(visible.map(command => command.left)).size >= 3, section.name + " keeps at least three columns");
          }
          assert.ok(visible.every(command => command.right <= state.right), "Commands fit inside the card");
        }
        return state;
      };
      const checkPopup = async () => {
        assert.ok(await page.locator("#ribbon-overflow-menu button").evaluateAll(buttons => buttons.every(button => {
          const icon = button.querySelector("img, svg").getBoundingClientRect();
          return icon.width === 32 && icon.height === 32 && button.innerText.trim();
        })), "Overflow retains full-size icons and readable command names");
        const bounds = await page.locator("#ribbon-overflow-menu").boundingBox();
        const safe = await page.evaluate(() => {
          const view = document.querySelector("#viewport").getBoundingClientRect();
          const controls = document.querySelector(".view-top").getBoundingClientRect();
          return { left: Math.min(view.right - 120, controls.left) - 32, bottom: Math.max(view.top + 120, controls.bottom) + 32 };
        });
        const ribbonBottom=await page.locator(".ribbon").evaluate(r=>r.getBoundingClientRect().bottom);
        assert.ok(Math.abs(bounds.y-ribbonBottom-6)<0.5,"All overflow popups keep the same 6px gap below the ribbon");
        assert.ok(bounds.x >= 8 && bounds.x + bounds.width <= page.viewportSize().width - 8);
        assert.ok(bounds.y + bounds.height <= page.viewportSize().height - 8 + 0.5, "Popup fits a short desktop window");
        assert.ok(bounds.x + bounds.width <= safe.left || bounds.y >= safe.bottom, "Popup avoids the protected gizmo area");
        assert.ok(await page.locator("#ribbon-overflow-menu").evaluate(menu => {
          const b = menu.getBoundingClientRect();
          return menu.contains(document.elementFromPoint(b.left + 10, b.top + 10));
        }), "Popup is visible outside the clipped ribbon card");
      };
      for (const workbench of ["mesh", "sheetMetal", "cam", "solid"]) {
        await page.locator("#workbench").click();
        await page.locator('#workbench-menu button[value="' + workbench + '"]').click();
        assert.equal(await page.locator("#development-notice").isVisible(), ["cam","sheetMetal"].includes(workbench));
        if (workbench === "sheetMetal") {
          await resize(1600, 1000);
          await page.locator("#sheet-sheetMetalRules").click();
          const rules = page.locator(".sheet-tool");
          const preset = rules.getByLabel("Rule", {exact:true});
          await rules.waitFor();
          assert.equal(await preset.inputValue(),"steel-mm-v1-1");
          await preset.selectOption("steel-in-v1-598");
          assert.equal(await rules.getByLabel("Thickness").getAttribute("placeholder"),"0.0598 in");
          await preset.selectOption("ss304-in-v1-625");
          assert.equal(await rules.getByLabel("Thickness").getAttribute("placeholder"),"0.0625 in");
          await rules.getByLabel("Thickness").fill("0.075");
          await rules.getByLabel("Corner relief × T").fill("0.75");
          await rules.getByLabel("Save copy as").fill("Custom stainless");
          await page.locator("#apply").click();
          await rules.waitFor({state:"detached"});
          await page.locator("#sheet-sheetMetalRules").click();
          await rules.waitFor();
          assert.equal(await rules.getByLabel("Thickness").getAttribute("placeholder"),"0.075 in");
          assert.equal(await rules.getByLabel("Corner relief × T").getAttribute("placeholder"),"0.75");
          await preset.selectOption("steel-mm-v1-1");
          await page.locator("#apply").click();
          await page.locator("#sheet-bendTables").click();
          await rules.getByRole("button",{name:"Copy example"}).click();
          assert.match(await rules.getByLabel("Bend table CSV").inputValue(),/Rule estimate/);
          await page.locator("#tool-panel #cancel").click();
          await page.locator("#sheetMetal-new-sketch").click();
          await page.locator("#sketch-support").waitFor();
          await page.evaluate(async () => {await chooseSketchPlane();beginRectangleDraft();});
          for(const field of ["width","height"])await page.locator("#"+field).fill("50");
          await page.locator("#height").press("Enter");
          await page.locator("#apply").click();
          await page.locator("#sheet-baseFlange").click();
          const tool=page.locator("#tool-panel:has(.sheet-tool)");
          const ready = tool.locator("#apply:enabled");
          await ready.waitFor({timeout:5000});
          assert.equal(await tool.getByRole("button",{name:"Preview"}).count(),0);
          assert.equal(await page.locator("dialog:modal").count(),0);
          const toggle = tool.locator(".tool-window-toggle");
          await toggle.click();
          assert.equal(await ready.isVisible(),false);
          await toggle.click();
          assert.notEqual(await ready.evaluate(button=>getComputedStyle(button).cursor),"wait");
          const canvas = page.locator("#model-canvas");
          const originalPreview = await canvas.screenshot();
          const thickness = tool.getByLabel("Thickness");
          await thickness.fill("-1 mm");
          await tool.locator('[role="alert"]:not(:empty)').waitFor({timeout:5000});
          assert.equal(await ready.count(),0);
          await thickness.fill("2 mm");
          await ready.waitFor({timeout:5000});
          await settle();
          const editedPreview = await canvas.screenshot();
          assert.ok(!editedPreview.equals(originalPreview), "Thickness updates the preview");
          const bounds = await canvas.boundingBox();
          await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
          await settle();
          const beforeZoom = await canvas.screenshot();
          await page.mouse.wheel(0, -100);
          await settle();
          assert.ok(!beforeZoom.equals(await canvas.screenshot()), "Viewport zoom works during Base Flange");
          await page.keyboard.press("Escape");
          await tool.waitFor({state:"detached"});
          await page.locator("#sheet-baseFlange").click();
          await tool.getByRole("button",{name:"Apply"}).click();
          await tool.waitFor({state:"detached",timeout:5000});
          await page.locator("#sheet-bend").click();
          await tool.locator("#pick-bend-line").waitFor();
          assert.ok(await tool.locator("#clear-bend-line").isDisabled());
          assert.ok(await tool.locator("#apply").isDisabled());
          assert.equal(await tool.getByLabel("Line position").inputValue(),"1");
          assert.equal(await tool.getByLabel("Stationary side").inputValue(),"0");
          await tool.getByText("Bend relief",{exact:true}).click();
          await tool.getByLabel("Type",{exact:true}).selectOption({label:"Round"});
          await tool.getByLabel("Width",{exact:true}).waitFor();
          await tool.getByLabel("Type",{exact:true}).selectOption({label:"Tear"});
          assert.ok(await tool.getByLabel("Width",{exact:true}).isHidden());
          await page.keyboard.press("Escape");
          await tool.waitFor({state:"detached"});
          await page.locator("#sheet-edgeFlange").click();
          await tool.locator("#pick-edges").waitFor();
          assert.equal(await tool.locator("select[multiple]").count(),0);
          const clearEdges = tool.locator("#clear-edges");
          // The two adjacent edges run at ±30 degrees from the sketch origin.
          const pickEdge = (side = 1) => page.mouse.click(
            bounds.x + bounds.width/2 + 120,
            bounds.y + bounds.height/2 + side*120/Math.sqrt(3));
          await pickEdge();
          await ready.waitFor({timeout:5000});
          await pickEdge(-1);
          await tool.locator("#pick-edges").getByText("2 items selected").waitFor({timeout:5000});
          await ready.waitFor({timeout:5000});
          const settings = tool.getByText("Corner and relief settings",{exact:true});
          await settings.click();
          const relief = tool.getByLabel("Corner relief",{exact:true});
          assert.equal(await relief.inputValue(),"0");
          await relief.selectOption({label:"Tangent"});
          await ready.waitFor({timeout:5000});
          await relief.selectOption({label:"Round"});
          await tool.getByLabel("Extension",{exact:true}).fill("0.8 mm");
          await ready.waitFor({timeout:5000});
          await relief.selectOption({label:"From rule"});
          await ready.waitFor({timeout:5000});
          await settings.click();
          await clearEdges.click();
          assert.ok(await tool.locator("#apply").isDisabled());
          await pickEdge();
          await ready.waitFor({timeout:5000});
          await resize(760);
          const header = await tool.locator(".tool-window-header").boundingBox();
          await page.mouse.move(header.x + 40,header.y + 12);
          await page.mouse.down();
          await page.mouse.move(50,header.y + 12,{steps:5});
          await page.mouse.up();
          assert.ok((await tool.boundingBox()).x < header.x);
          const canvasLength = page.locator("#flange-canvas-length");
          const dragGrip = async (selector, points) => {
            await settle();
            const [from,to] = await page.locator(selector).evaluate((element,points) =>
              points.map(([x,y]) => {
                const p = new DOMPoint(x,y).matrixTransform(element.getScreenCTM());
                return [p.x,p.y];
              }),points);
            await page.mouse.move(...from);
            await page.mouse.down();
            await page.mouse.move(...to,{steps:5});
            await page.mouse.up();
            await ready.waitFor({timeout:5000});
          };
          await dragGrip('[data-handle="flange-length"] .edge-axis',[[0,0],[0,-21]]);
          assert.ok(parseFloat(await canvasLength.inputValue()) > 20,await canvasLength.inputValue());
          await dragGrip('[data-handle="flange-angle"] .chamfer-arc',
            [90,60].map(angle => [78*Math.cos(angle*Math.PI/180),78*Math.sin(angle*Math.PI/180)]));
          assert.equal(parseFloat(await tool.locator("#flange-angle").inputValue()),60);
          await canvasLength.fill("25 mm");
          await ready.waitFor({timeout:5000});
          assert.match(await tool.locator("#flange-length").inputValue(),/25/);
          await tool.locator("#flange-angle").fill("75 deg");
          await ready.waitFor({timeout:5000});
          assert.match(await page.locator("#flange-canvas-angle").inputValue(),/75/);
          await resize(1600, 1000);
          const moved = await tool.locator(".tool-window-header").boundingBox();
          await page.mouse.move(moved.x + 40,moved.y + 12);
          await page.mouse.down();
          await page.mouse.move(1300,moved.y + 12,{steps:5});
          await page.mouse.up();
          await tool.getByRole("button",{name:"Apply"}).click();
          await tool.waitFor({state:"detached",timeout:5000});
          await page.locator('.timeline-feature[data-icon="edgeFlange"]').click({button:"right"});
          await page.getByRole("menuitem",{name:"Edit",exact:true}).click();
          await ready.waitFor({timeout:5000});
          assert.match(await tool.locator("#flange-length").inputValue(),/25/);
          await tool.locator("#cancel").click();
          await tool.waitFor({state:"detached"});
          for(const name of ["unfold","refold"]){
            if(name==="refold")await page.locator("#sheet-open-status").click();
            else await page.locator("#sheet-"+name).click();
            await ready.waitFor({timeout:15000});
            assert.equal(await tool.locator("select").count(),0);
            await tool.locator("#pick-sheet-body").waitFor();
            if(name==="unfold"){
              await tool.locator("#pick-stationary").waitFor();
              assert.ok(await tool.getByLabel("All bends").isChecked());
              await tool.getByLabel("All bends").uncheck();
              await tool.locator("#pick-unfold-bends").waitFor();
              assert.ok(await tool.locator("#apply").isDisabled());
              await tool.getByLabel("All bends").check();
              await ready.waitFor();
            }
            await tool.locator("#apply").click();
            await tool.waitFor({state:"detached",timeout:15000});
            await page.locator('.timeline-feature[data-icon="'+name+'"]').waitFor();
          }
          await page.locator("#sheet-open-status").waitFor({state:"hidden"});
          await page.locator("#sheet-sheetHole").click();
          await tool.getByLabel("X",{exact:true}).fill("10");
          await tool.getByLabel("Y",{exact:true}).fill("10");
          await ready.waitFor({timeout:5000});
          await tool.locator("#apply").click();
          await tool.waitFor({state:"detached"});
          await page.locator('.timeline-feature[data-icon="sheetHole"]').waitFor();
          await page.locator("#sheet-sheetRectangularPattern").click();
          await ready.waitFor({timeout:5000});
          await tool.locator("#cancel").click();
          await tool.waitFor({state:"detached"});
          for(const name of ["cutout","convertToSolid"]){
            await page.locator("#sheet-"+name).click();
            await tool.locator("#clear-sheet-body").click();
            assert.ok(await tool.locator("#apply").isDisabled());
            await page.locator("#browser-tabs").getByRole("tab",{name:"Bodies",exact:true}).click();
            await page.locator("#object-list .object-row").first().click();
            await tool.locator("#pick-sheet-body.has-selection").waitFor();
            if(name==="cutout"){
              await tool.locator("#pick-cutout-profiles").waitFor();
              await page.locator("#browser-tabs").getByRole("tab",{name:"Sketches",exact:true}).click();
              const sketch=page.locator("#object-list > .scene-tree-item").filter({hasText:"Region 1"}).first();
              for(const label of ["Sketch","Region 1"]){
                await sketch.locator(".object-row").filter({hasText:label}).first().click();
                await tool.locator("#pick-cutout-profiles.has-selection").waitFor({timeout:4000});
                await tool.locator("#clear-cutout-profiles").click();
              }
              assert.ok(await tool.locator("#apply").isDisabled());
            }else await ready.waitFor();
            await tool.locator("#cancel").click();
            await tool.waitFor({state:"detached"});
          }
          await page.locator("#sheet-flatPattern").click();
          await tool.locator("svg path").first().waitFor();
          assert.ok((await tool.innerText()).includes("allowance"));
          await page.keyboard.press("Escape");
        }
        if (workbench === "mesh") {
          const create = page.locator('#mesh-ribbon [aria-label="Create"] button').first();
          assert.equal(await create.getAttribute("aria-label"), "New sketch");
          assert.equal(await create.getAttribute("data-tooltip-command"), "sketch.create");
          assert.equal(await create.locator("svg").innerHTML(), await page.locator("#new-sketch svg").innerHTML());
          await create.click();
          await page.locator("#sketch-support").waitFor();
          assert.equal(await page.locator("#workbench").getAttribute("value"), "sketch");
          await page.evaluate(() => chooseSketchPlane("XY"));
          await page.locator("#apply").click();
          await page.locator("#tool-panel").waitFor({ state: "hidden" });
          assert.equal(await page.locator("#workbench").getAttribute("value"), "mesh");
        }
        for (const width of [1600, 1280, 960, 760]) {
          await resize(width);
          const state = await checkLayout();
          if (width >= 1280) {
            assert.ok(state.sections.every(s => !s.hidden && s.commands.every(c => c.visible)), workbench + " fits all commands");
          }
        }
      }
      await resize(760, 530);
      const tip = page.locator("#ui-tooltip");
      const header = () => tip.evaluate(card => {
        const title = card.querySelector(".ui-tooltip-name");
        const { x, y, width, height } = title.getBoundingClientRect();
        return { x, y, width, height, font: getComputedStyle(title).font, cardWidth: card.offsetWidth };
      });
      for (const command of ["#sweep", "#ribbon-overflow-menu [data-construction=anglePlane]"]) {
        if (command !== "#sweep") {
          await page.locator("#ribbon-more").click();
          await checkPopup();
          assert.equal(await page.locator("#ribbon-overflow-menu [data-construction]").count(), 11);
        }
        await page.locator(command).hover();
        await tip.locator(".ui-tooltip-description").waitFor({ state: "hidden" });
        await page.locator(".ribbon-tooltip-caption").waitFor();
        const caption = await header();
        await tip.locator(".ui-tooltip-description").waitFor();
        await tip.locator("img").evaluate(image => image.decode());
        assert.deepEqual(await header(), caption, command + " keeps its caption still as help expands");
        await page.mouse.move(8, 50);
        await tip.waitFor({ state: "hidden" });
      }
      await page.keyboard.press("Escape");
      await resize(1600);
      await page.locator("#workbench").click();
      await page.getByRole("menuitemradio", { name: "Sketch", exact: true }).click();
      const newSketch = page.locator('#sketch-ribbon [aria-label="Geometry"] button').first();
      assert.equal(await newSketch.getAttribute("aria-label"), "New sketch");
      await newSketch.click();
      await page.locator("#sketch-support").waitFor();
      assert.ok(await newSketch.isDisabled(), "A new sketch cannot start inside another sketch");
      await page.locator("#cancel").click();
      await page.locator("#tool-panel").waitFor({ state: "hidden" });
      await page.locator("#new-sketch:enabled").waitFor({ state: "attached" });
      assert.equal(await page.locator("#workbench").getAttribute("value"), "sketch");
      assert.ok(await newSketch.isEnabled());
      await page.locator("#workbench").click();
      await page.getByRole("menuitemradio", { name: "Solid", exact: true }).click();
      await page.locator("#new-sketch").click();
      await page.evaluate(() => chooseSketchPlane("XY"));
      await page.waitForFunction(() => !document.querySelector("#apply").disabled);
      await settle();
      const full = await checkLayout();
      assert.equal(full.more, false);
      assert.deepEqual(full.sections.map(section => section.commands.length), [10, 13, 13, 12, 1]);
      assert.ok(full.sections[0].commands[0].disabled);
      assert.ok(full.sections[2].commands.some(command => command.name === "Fit Geometry" && !command.disabled),
        "Fit Geometry belongs to the active sketch Tools group");
      assert.ok(full.sections[2].commands.some(command => command.name === "Intersect Sketch" && command.disabled),
        "Intersect Sketch requires completed sketches outside the planar editor");
      // Resizing must retain the actual command nodes, rather than stale cloned controls.
      await page.evaluate(() => window.ribbonCommands = [...document.querySelectorAll(".tool-group .tools button")]);
      const states = [];
      for (const width of [1600, 1280, 1100, 1000, 960, 900, 840, 800, 760]) {
        await resize(width);
        states.push({ width, ...await checkLayout() });
      }
      assert.ok(states.some(state => !state.more && state.sections.some(section => section.commands.some(command => !command.visible))), "Trailing commands collapse before whole sections");
      assert.ok(states.some(state => state.more && state.sections.filter(section => section.hidden).length >= 2), "Narrow desktop widths collapse sections from the right");
      for (const state of states) {
        const firstHidden = state.sections.findIndex(section => section.hidden);
        if (firstHidden >= 0) assert.ok(state.sections.slice(firstHidden).every(section => section.hidden), "Collapsed sections form a rightmost suffix");
      }
      // Locate an actual collapse boundary, then exercise its exact neighbouring widths.
      let low = 760, high = 1600;
      while (high - low > 1) {
        const width = Math.floor((low + high) / 2);
        await resize(width);
        if ((await checkLayout()).more) low = width; else high = width;
      }
      for (const width of [low - 1, low, high, high + 1, low, high]) { await resize(width); await checkLayout(); }

      await resize(960, 600);
      const geometry = page.locator(".section-caption", { hasText: /^Geometry$/ });
      const constraints = page.locator(".section-caption", { hasText: /^Constraints$/ });
      const popup = page.locator("#ribbon-overflow-menu");
      const before = (await snapshot()).sections.find(section => section.name === "Constraints").commands;
      await constraints.click();
      await checkPopup();
      const hiddenConstraints = before.filter(command => !command.visible);
      assert.deepEqual(await popup.locator("button").evaluateAll(buttons => buttons.map(button => ({ name: button.dataset.tooltip, disabled: button.disabled }))), hiddenConstraints.map(({ name, disabled }) => ({ name, disabled })), "Overflow preserves trailing order and disabled states");
      await page.keyboard.press("Escape");
      assert.ok(await page.locator("#sketch-workspace").isVisible(), "Menu Escape does not cancel the sketch");
      assert.equal(await constraints.evaluate(button => button === document.activeElement), true);
      await geometry.press("ArrowDown");
      await checkPopup();
      await page.keyboard.press("End");
      assert.equal(await page.locator(":focus").getAttribute("data-tool"), "text");
      await page.keyboard.press("Enter");
      assert.equal(await popup.isVisible(), false);
      assert.equal(await page.locator('[data-tool="text"]').getAttribute("aria-pressed"), "true", "Hidden command runs its original action");
      assert.ok(await geometry.evaluate(button => button.classList.contains("has-active-command")), "Section marks its active hidden tool");
      await geometry.click();
      await popup.getByRole("button", { name: "Text", exact: true }).click();
      assert.equal(await page.locator('[data-tool="text"]').getAttribute("aria-pressed"), "false", "Hidden command toggles off normally");
      await geometry.click();
      await page.locator("#status").click();
      assert.equal(await popup.isVisible(), false, "Outside click closes section menu");
      await geometry.click();
      await page.keyboard.press("Tab");
      assert.equal(await popup.isVisible(), false, "Tab leaves the menu");
      await geometry.click();
      await resize(800, 600);
      assert.equal(await popup.isVisible(), false, "Resize closes an open menu");

      await resize(760, 530);
      await page.locator("#ribbon-more").click();
      await checkPopup();
      assert.deepEqual(await popup.locator("h3").allTextContents(), ["Tools", "Construction", "Configuration"]);
      assert.equal(await popup.locator("button").count(), full.sections.slice(2).reduce((n, section) => n + section.commands.length, 0));
      assert.equal(await popup.getByRole("button", {name:"Fit Geometry", exact:true}).count(), 1);
      assert.deepEqual(await popup.locator(".icon-geometry-highlight").evaluateAll(paths => paths.map(path => getComputedStyle(path).stroke)),
        Array(3).fill("rgb(56, 94, 136)"), "Sketch pattern icons retain the highlighted edge color in More");
      await page.screenshot({ path: `/private/tmp/pamatcad-ribbon-overflow-${deviceScaleFactor}x.png` });
      await popup.getByRole("button", { name: "Move", exact: true }).click();
      assert.equal(await page.locator('[data-tool="move"]').getAttribute("aria-pressed"), "true");
      assert.ok(await page.locator("#ribbon-more").evaluate(button => button.classList.contains("has-active-command")));
      await resize(1600);
      assert.ok(await page.locator('[data-tool="move"]').isVisible());
      assert.equal(await page.locator('[data-tool="move"]').getAttribute("aria-pressed"), "true", "Growing preserves the active command");
      await resize(760, 530);
      await page.locator("#ribbon-more").click();
      await page.keyboard.press("Escape");
      assert.equal(await page.locator('[data-tool="move"]').getAttribute("aria-pressed"), "true", "Menu dismissal preserves the active tool in a collapsed section");
      await page.locator("#ribbon-more").click();
      await popup.getByRole("button", { name: "Move", exact: true }).click();
      await page.locator("#ribbon-more").click();
      await popup.getByRole("button", { name: "Parameters", exact: true }).click();
      await page.locator("#parameters-dialog").waitFor();
      assert.equal(await popup.isVisible(), false, "Collapsed section command opens its normal dialog");
      await page.getByRole("button", { name: "Close parameters", exact: true }).click();
      await page.locator("#toggle-browser").click();
      await settle();
      await checkLayout();
      await page.locator("#toggle-browser").click();
      await page.locator("#browser-resize").focus();
      await page.keyboard.press("ArrowRight");
      await settle();
      await checkLayout();
      await resize(960, 600);
      await page.screenshot({ path: `/private/tmp/pamatcad-ribbon-compact-${deviceScaleFactor}x.png` });
      await resize(1600);
      const restored = await checkLayout();
      assert.deepEqual(restored.sections.map(section => [section.name, section.hidden, section.commands.map(command => [command.name, command.visible])]), full.sections.map(section => [section.name, section.hidden, section.commands.map(command => [command.name, command.visible])]));
      assert.ok(await page.evaluate(() => window.ribbonCommands.every(button => document.querySelector(".tool-group .tools").closest(".ribbon").contains(button))), "All original command nodes return after growing");
      await page.screenshot({ path: `/private/tmp/pamatcad-ribbon-wide-${deviceScaleFactor}x.png` });
      assert.deepEqual(errors, []);
      console.log(`Ribbon: placement, icon sizes, two-stage overflow, 3-column minimum, boundaries, gizmo clearance, original actions, keyboard, navigator changes and restoration passed at ${deviceScaleFactor}x`);
    } finally { await context.close(); }
  }
}
