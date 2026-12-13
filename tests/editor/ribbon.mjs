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
      await page.locator("#new-sketch").click();
      await page.evaluate(() => chooseSketchPlane("XY"));
      await page.waitForFunction(() => !document.querySelector("#apply").disabled);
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
          hidden: group.hidden,
          commands: [...group.querySelectorAll(".tools button")].map(button => ({
            name: button.dataset.tooltip, visible: !button.hidden, disabled: button.disabled,
            left: button.getBoundingClientRect().left, right: button.getBoundingClientRect().right,
          })),
        }));
        return { right: ribbon.getBoundingClientRect().right, safeRight, sections,
          more: !document.querySelector("#ribbon-more").hidden,
          bottom: ribbon.getBoundingClientRect().bottom,
          navigatorTop: document.querySelector("#scene-browser").getBoundingClientRect().top };
      });
      const checkLayout = async () => {
        const state = await snapshot();
        assert.ok(state.right <= state.safeRight + 0.5, "Ribbon keeps 32px clear of the cube and both view controls");
        assert.ok(state.navigatorTop >= state.bottom + 12, "Navigator starts below the floating ribbon");
        for (const section of state.sections.filter(section => !section.hidden)) {
          const visible = section.commands.filter(command => command.visible);
          if (["Geometry", "Constraints", "Tools"].includes(section.name)) {
            assert.ok(new Set(visible.map(command => command.left)).size >= 3, section.name + " keeps at least three columns");
          }
          assert.ok(visible.every(command => command.right <= state.right), "Commands fit inside the card");
        }
        return state;
      };
      const checkPopup = async () => {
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
      await settle();
      const full = await checkLayout();
      assert.equal(full.more, false);
      assert.deepEqual(full.sections.map(section => section.commands.length), [9, 13, 12, 11, 1]);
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
      assert.equal(await popup.locator("button").count(), 24);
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
      console.log(`Floating ribbon: two-stage overflow, 3-column minimum, boundaries, gizmo clearance, original actions, keyboard, navigator changes and restoration passed at ${deviceScaleFactor}x`);
    } finally { await context.close(); }
  }
}
