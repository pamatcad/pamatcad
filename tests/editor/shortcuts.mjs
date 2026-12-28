import assert from "node:assert/strict";

export async function testShortcuts(browser, url) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 840 } });
  try {
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    const canvas = page.locator("#model-canvas");
    const commandSearch = page.getByRole("combobox", { name: "Search ribbon commands" });
    const results = page.locator("#ribbon-results [role=option]");
    const doubleTap = async key => {
      await page.keyboard.press(key);
      await page.keyboard.press(key);
    };
    const searchCommands = async query => {
      await doubleTap("Shift");
      assert.equal(await commandSearch.isVisible(), true, "Search opens for " + query);
      assert.equal(await commandSearch.evaluate(field => field === document.activeElement), true);
      await page.keyboard.type(query);
      assert.ok(await results.evaluateAll(rows => rows.every(row => {
        const icon = row.querySelector("svg, img");
        return icon?.getAttribute("aria-hidden") === "true" && !icon.querySelector("[id]") && icon.getBoundingClientRect().width > 0;
      })), "Every result has a decorative icon");
      return results.allInnerTexts();
    };
    const ready = () => page.locator("#new-sketch:enabled").waitFor({ state: "attached" });
    const settings = page.getByRole("dialog", { name: "Settings" });
    const expand = async title => settings.locator(`#settings-shortcuts summary:text-is("${title}")`).click();
    const open = async (...sections) => {
      await page.locator('[aria-controls="file-menu-items"]').click();
      await page.locator("#menu-settings").click();
      await settings.getByRole("button", { name: "Keyboard shortcuts" }).click();
      for (const section of sections) await expand(section);
    };
    const close = async action => {
      await settings.locator(".settings-" + action).click();
      await settings.waitFor({ state: "hidden" });
    };
    const shortcut = name => settings.getByRole("button", { name: name + " shortcut", exact: true });
    const send = (target, code, key, extras = {}) => target.evaluate((element, init) =>
      !element.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init })),
      { code, key, ...extras });
    const cancelTool = async () => {
      await page.locator("#cancel").click();
      await page.locator("#tool-panel").waitFor({ state: "hidden" });
      await ready();
    };
    await page.goto(url);
    await ready();
    await canvas.focus();
    await page.keyboard.down("Shift");
    await page.keyboard.down("Shift");
    await page.keyboard.up("Shift");
    await page.keyboard.press("Shift");
    assert.equal(await commandSearch.isVisible(), false);
    await page.keyboard.press("Shift+a");
    await page.keyboard.press("Shift");
    assert.equal(await commandSearch.isVisible(), false);
    await page.keyboard.down("Shift");
    await page.mouse.click(650, 400);
    await page.keyboard.up("Shift");
    await page.keyboard.press("Shift");
    assert.equal(await commandSearch.isVisible(), false);
    await page.keyboard.press("Escape");
    assert.deepEqual(await searchCommands("fillet"), [], "Fillet requires a body");
    await page.getByText("No matching commands", { exact: true }).waitFor();
    await page.keyboard.press("Enter");
    assert.equal(await commandSearch.isVisible(), true);
    await page.keyboard.press("Escape");
    const primary = await page.evaluate(() => /Mac/.test(navigator.platform) ? "Cmd" : "Ctrl");
    const searchBinding = shortcut("Command search");
    await open();
    assert.equal(await searchBinding.textContent(), "Double Shift");
    await shortcut("Measure").click();
    await doubleTap("Shift");
    await settings.getByText("Conflicts with Global → Command search").waitFor();
    await shortcut("Clear Command search").click();
    await close("save");
    await doubleTap("Shift");
    assert.equal(await commandSearch.isVisible(), false);
    const gestures = [["Control", "Double Ctrl"], ["Alt", primary === "Cmd" ? "Double Option" : "Double Alt"], ["Space", "Double Space"]];
    if (primary === "Cmd") gestures.push(["Meta", "Double Cmd"]);
    for (const [key, label] of gestures) {
      await open();
      await searchBinding.click();
      await doubleTap(key);
      assert.equal(await searchBinding.textContent(), label);
      await close("save");
      await page.reload();
      await ready();
      await doubleTap("Shift");
      assert.equal(await commandSearch.isVisible(), false);
      if (key === "Meta") {
        await doubleTap("Control");
        assert.equal(await commandSearch.isVisible(), false, "Double Ctrl and Double Cmd are distinct");
      }
      await doubleTap(key);
      assert.equal(await commandSearch.isVisible(), true, label);
      await page.keyboard.press("Escape");
      if (key === "Space") {
        await page.locator("#home").focus();
        await doubleTap(key);
        assert.equal(await commandSearch.isVisible(), false, "Space activates a focused button");
        await page.locator("#toggle-output").click();
        const text = page.locator("#js");
        await text.focus();
        await doubleTap(key);
        assert.equal(await text.inputValue(), "  ");
        assert.equal(await commandSearch.isVisible(), false);
      }
    }
    await open();
    await searchBinding.click();
    await page.keyboard.press("j");
    await close("save");
    await page.keyboard.press("j");
    assert.equal(await commandSearch.isVisible(), true);
    await page.keyboard.press("Escape");
    await open("Solid");
    assert.equal(await searchBinding.textContent(), "J");
    await settings.locator(".settings-reset").click();
    assert.equal(await searchBinding.textContent(), "Double Shift");
    await close("cancel");
    await open("Solid");
    assert.equal(await searchBinding.textContent(), "J");
    await searchBinding.click();
    await doubleTap("Shift");
    await shortcut("Import Mesh").click();
    await doubleTap("Shift");
    await settings.getByText("Overrides Global → Command search").waitFor();
    await settings.getByText("Conflicts with Solid → Import Mesh").waitFor();
    await close("save");
    await doubleTap("Shift");
    await page.locator("#mesh-file").waitFor({ state: "attached" });
    await cancelTool();
    await open();
    await settings.locator(".settings-reset").click();
    await close("save");
    await page.keyboard.press("Shift");
    await page.waitForTimeout(400);
    await page.keyboard.press("Shift");
    assert.equal(await commandSearch.isVisible(), false);
    const autocomplete = shortcut("Formula autocomplete");
    const parameters = page.locator("#parameters-dialog");
    const suggestions = parameters.getByRole("listbox", { name: "Parameter suggestions" });
    for (const binding of ["Ctrl + Space", primary + " + J", "Double Ctrl", "Unassigned"]) {
      await open();
      if (binding === "Ctrl + Space") {
        assert.equal(await autocomplete.textContent(), binding);
        await autocomplete.click();
        await page.keyboard.press("a");
        await settings.getByText(/so you can still type formulas/).waitFor();
        await shortcut("Clear Formula autocomplete").click();
        await autocomplete.click();
        await page.keyboard.press("Control+Space");
      } else if (binding === "Double Ctrl") {
        await autocomplete.click();
        await doubleTap("Space");
        await settings.getByText(/so you can still type formulas/).waitFor();
        await autocomplete.click();
        await doubleTap("Control");
      } else if (binding === "Unassigned") {
        await shortcut("Clear Formula autocomplete").click();
      } else {
        await autocomplete.click();
        await send(autocomplete, "KeyJ", "о", { ctrlKey: true });
      }
      assert.equal(await autocomplete.textContent(), binding);
      await close("save");
      await page.reload();
      await ready();
      assert.equal(await send(canvas, "Space", " ", { ctrlKey: true }), false);
      assert.equal(await send(canvas, "KeyJ", "о", { ctrlKey: true }), false);
      await page.locator("#parameters").click();
      const add = parameters.getByRole("button", { name: "Add parameter" });
      await add.click();
      await add.click();
      const formula = parameters.getByLabel("Parameter 2 formula", { exact: true });
      await formula.fill("");
      assert.equal(await send(formula, "Space", " ", { metaKey: true }), false);
      assert.equal(await send(formula, "Space", " ", { ctrlKey: true }), binding === "Ctrl + Space");
      assert.equal(await send(formula, "KeyJ", "о", { ctrlKey: true }), binding === primary + " + J");
      if (binding === "Double Ctrl") await doubleTap("Control");
      if (binding !== "Unassigned") {
        await suggestions.waitFor();
        await formula.press("Escape");
      }
      assert.equal(await suggestions.count(), 0);
      await formula.pressSequentially("par");
      await suggestions.waitFor();
      await formula.press("Enter");
      assert.equal(await formula.inputValue(), "parameter1");
      await parameters.getByRole("button", { name: "Cancel", exact: true }).click();
    }
    await page.setViewportSize({ width: 760, height: 530 });
    await open("Solid", "Sketch");
    assert.deepEqual(await settings.locator("#settings-shortcuts summary").allTextContents(),
      ["Global", "Solid", "Surface", "Sketch", "Solid, Surface, Sketch & Sheet Metal", "Mesh", "3D", "Sheet Metal", "CAM"]);
    assert.equal(await shortcut("Close document").textContent(), primary + " + W");
    assert.equal(await shortcut("Redo").textContent(), primary + " + Shift + Z");
    const workspaceRows = settings.locator('#settings-shortcuts fieldset:not([aria-label="Global"]) .shortcut-row');
    const workspaceLabels = await workspaceRows.locator("span").allTextContents();
    const ribbonLabels = await page.locator(".ribbon .tools button:not(#measure)").evaluateAll(buttons =>
      buttons.map(button => button.id === "new-sketch" ? "Sketch" : button.dataset.tooltip));
    assert.deepEqual(workspaceLabels.sort(), ribbonLabels.sort());
    const assignments = await workspaceRows.locator("[aria-pressed]").allTextContents();
    assert.equal(assignments.filter(key => key === "Unassigned").length, ribbonLabels.length - 16);
    assert.deepEqual(assignments.filter(key => key !== "Unassigned").sort(),
      "S E R W L F O R C T P V H E L D".split(" ").sort());
    const conflict = settings.getByText("Conflicts with Sketch → Horizontal", { exact: true });
    const override = settings.getByText("Overrides Global → Home", { exact: true });
    assert.equal((await settings.boundingBox()).width, 660);
    for (const [hint, red] of [[conflict, true], [override, false]]) {
      assert.deepEqual(await hint.evaluate(element => {
        const row = element.parentElement;
        const [label, key, clear, message] = Array.from(row.children, child => child.getBoundingClientRect());
        return [element.classList.contains("conflict"), getComputedStyle(element).fontSize,
          label.right <= key.left && key.right <= clear.left && key.top === clear.top,
          message.left === label.left && message.right === clear.right,
          message.top - Math.max(label.bottom, key.bottom, clear.bottom),
          row.scrollWidth <= row.clientWidth];
      }), [red, "11px", true, true, 1, true]);
    }
    const search = settings.getByRole("searchbox");
    await search.fill("solid create imp");
    assert.equal(await shortcut("Import Mesh").isVisible(), true);
    assert.equal(await shortcut("Circle").isVisible(), false);
    await search.clear();
    const mesh = shortcut("Import Mesh");
    assert.equal(await mesh.textContent(), "Unassigned");
    await mesh.click();
    await page.keyboard.press("m");
    await settings.getByText("Overrides Global → Measure").waitFor();
    await settings.getByText("Conflicts with Solid → Import Mesh").waitFor();
    await shortcut("Horizontal").click();
    await page.keyboard.press("m");
    await settings.getByText("Conflicts with Solid → Import Mesh, Sketch → Horizontal").waitFor();
    assert.equal(await conflict.count(), 0);
    await shortcut("Clear Horizontal").click();
    await settings.getByText("Conflicts with Solid → Import Mesh", { exact: true }).waitFor();
    await mesh.click();
    await page.keyboard.press("Shift");
    assert.equal(await commandSearch.isVisible(), false);
    assert.equal(await mesh.textContent(), "Press keys…");
    await page.keyboard.press("Escape");
    assert.equal(await mesh.textContent(), "M");
    await mesh.click();
    await page.keyboard.press("e");
    await settings.getByText("Conflicts with Solid → Extrude").waitFor();
    assert.equal(await mesh.textContent(), "M");
    await mesh.click();
    await page.keyboard.press("Control+c");
    await settings.getByText("Conflicts with Copy").waitFor();
    await shortcut("Clear Import Mesh").click();
    assert.equal(await mesh.textContent(), "Unassigned");
    assert.equal(await settings.getByText("Conflicts with Solid → Import Mesh").count(), 0);
    assert.equal(await settings.getByText("Overrides Global → Measure").count(), 0);
    await close("cancel");
    await page.setViewportSize({ width: 1280, height: 840 });

    await canvas.focus();
    await page.keyboard.press("m");
    await page.locator("#measure-selection").waitFor({ state: "attached" });
    await cancelTool();
    assert.equal(await send(canvas, "KeyF", "а"), false, "Fillet requires a body");
    assert.equal(await send(canvas, "KeyS", "ы", { repeat: true }), true);
    assert.equal(await page.locator("#tool-panel").isHidden(), true);
    await open("Solid");
    await mesh.click();
    await send(mesh, "KeyG", "П", { shiftKey: true });
    assert.equal(await mesh.textContent(), "Shift + G");
    await shortcut("Open").click();
    await send(shortcut("Open"), "KeyB", "и", { ctrlKey: true });
    assert.equal(await shortcut("Open").textContent(), primary + " + B");
    await shortcut("Clear Sweep").click();
    await expand("Solid, Surface, Sketch & Sheet Metal");
    await shortcut("Parameters").click();
    await page.keyboard.press("r");
    await settings.getByText("Conflicts with Solid → Revolve").waitFor();
    await shortcut("Parameters").click();
    await page.keyboard.press("c");
    await settings.getByText("Conflicts with Sketch → Circle").waitFor();
    await shortcut("Parameters").click();
    await page.keyboard.press("m");
    await settings.getByText("Conflicts with Solid, Surface, Sketch & Sheet Metal → Parameters", { exact: true }).waitFor();
    await settings.getByText("Overrides Global → Measure").waitFor();
    await shortcut("Parameters").click();
    await page.keyboard.press("u");
    await shortcut("New Part").click();
    await page.keyboard.press("u");
    await settings.getByText("Conflicts with Solid, Surface, Sketch & Sheet Metal → Parameters").waitFor();
    for (const [section, label] of [["Solid", "New Part"], ["Sketch", "Arc"],
      ["Mesh", "Import Mesh"], ["3D", "Cut with Pins"], ["CAM", "Machines"]]) {
      if (section !== "Solid") await expand(section);
      const field = settings.getByRole("group", { name: section, exact: true })
        .getByRole("button", { name: label + " shortcut", exact: true });
      assert.equal(await field.textContent(), "Unassigned");
      await field.click();
      await page.keyboard.press("k");
      assert.equal(await field.textContent(), "K");
    }
    await close("save");
    await page.reload();
    await ready();
    await open("Solid");
    assert.equal(await mesh.textContent(), "Shift + G");
    assert.equal(await shortcut("Sweep").textContent(), "Unassigned");
    await settings.locator(".settings-reset").click();
    assert.equal(await mesh.textContent(), "Unassigned");
    await close("cancel");
    assert.equal(await send(canvas, "KeyO", "щ", { ctrlKey: true }), false);
    await send(canvas, "KeyB", "и", { metaKey: true });
    await page.getByRole("dialog", { name: "Open document" }).waitFor();
    await page.locator(".store-dialog-close").click();
    assert.equal(await send(canvas, "KeyW", "ц"), false);
    assert.equal(await send(canvas, "KeyG", "п"), false);
    await page.setViewportSize({ width: 760, height: 720 });
    await page.locator("#solid-meshImport").waitFor({ state: "hidden", timeout: 3000 });
    await canvas.focus();
    assert.deepEqual(await searchCommands("imp"), ["Import Mesh"]);
    await page.keyboard.press("Enter");
    await page.locator("#mesh-file").waitFor({ state: "attached" });
    await cancelTool();
    await send(canvas, "KeyG", "П", { shiftKey: true });
    await page.locator("#mesh-file").waitFor({ state: "attached" });
    await cancelTool();
    await page.setViewportSize({ width: 1280, height: 840 });
    await send(canvas, "KeyM", "ь");
    await page.locator("#measure-selection").waitFor({ state: "attached" });
    await cancelTool();

    const switchTo = async name => {
      await page.locator("#workbench").click();
      await page.getByRole("menuitemradio", { name, exact: true }).click();
      await canvas.focus();
    };
    await canvas.press("k");
    await page.locator("#tool-panel").waitFor();
    await cancelTool();
    await canvas.press("u");
    await parameters.getByRole("button", { name: "Cancel", exact: true }).click();
    await switchTo("Mesh");
    assert.deepEqual(await searchCommands("new sk"), ["New sketch"]);
    await page.keyboard.press("Escape");
    assert.deepEqual(await searchCommands("revolve"), ["Revolve — Solid", "Revolve — Surface"]);
    await page.keyboard.press("Escape");
    assert.deepEqual(await searchCommands("extrude"), ["Extrude — Solid", "Extrude — Surface"]);
    await page.locator("#ribbon-search").screenshot({ path: "/private/tmp/pamatcad-command-search-extrude.png" });
    await page.keyboard.press("Enter");
    await page.locator("#extrude-mode").waitFor();
    assert.equal(await page.locator("#workbench").getAttribute("value"), "mesh");
    await cancelTool();
    await searchCommands("extrude");
    await results.last().click();
    await page.locator('[data-extrude-type="oneSide"]').waitFor();
    assert.ok(await page.locator("#extrude-mode").isHidden());
    assert.equal(await page.locator("#workbench").getAttribute("value"), "mesh");
    await cancelTool();
    assert.equal(await send(canvas, "KeyU", "г"), false, "Shared tools only apply to Solid and Sketch");
    await canvas.press("k");
    await page.locator("#mesh-file").waitFor({ state: "attached" });
    await cancelTool();
    await switchTo("Surface");
    assert.deepEqual(await searchCommands("extrude"), ["Extrude — Surface", "Extrude — Solid"]);
    await page.keyboard.press("Escape");
    await switchTo("3D");
    assert.deepEqual(await searchCommands("extrude"), ["Extrude — Solid", "Extrude — Surface"]);
    await page.keyboard.press("Escape");
    assert.deepEqual(await searchCommands("machines"), []);
    await page.keyboard.press("Escape");
    assert.equal(await send(canvas, "KeyK", "л"), false, "Cut with Pins needs a body");
    // Trigger the shortcut synchronously while CAM is still loading its setups.
    await page.locator("#workbench").click();
    assert.equal(await page.getByRole("menuitemradio", { name: "CAM", exact: true }).evaluate(item => {
      item.click();
      return !document.querySelector("#model-canvas").dispatchEvent(new KeyboardEvent("keydown", {
        code: "KeyK", key: "л", bubbles: true, cancelable: true,
      }));
    }), true);
    await page.locator('#cam-panel[aria-label="Machines"]').waitFor();
    await page.getByRole("button", { name: "Close CAM window" }).click();
    await canvas.focus();
    assert.deepEqual(await searchCommands("machines"), ["Machines"]);
    await page.keyboard.press("Escape");
    assert.deepEqual(await searchCommands("extrude"), []);
    await page.keyboard.press("Escape");
    await switchTo("Sketch");
    assert.deepEqual(await searchCommands("extrude"), []);
    await page.keyboard.press("Escape");
    assert.deepEqual(await searchCommands("new sk"), ["New sketch"]);
    await page.keyboard.press("Escape");
    await switchTo("Solid");
    await page.addScriptTag({ path: "tests/editor/rectangle.js" });
    await canvas.press("s");
    await page.locator("#sketch-support").waitFor({ state: "attached" });
    await page.evaluate(() => chooseSketchPlane("XY"));
    await page.locator('[data-tool="arc"]:enabled').waitFor({ state: "attached" });
    await canvas.press("k");
    assert.equal(await page.locator('[data-tool="arc"]').getAttribute("aria-pressed"), "true");
    await canvas.press("u");
    await parameters.getByRole("button", { name: "Cancel", exact: true }).click();
    await page.reload();
    await ready();
    await open();
    await settings.locator(".settings-reset").click();
    await close("save");
    await page.reload();
    await ready();
    await open("Solid");
    assert.equal(await mesh.textContent(), "Unassigned");
    assert.equal(await autocomplete.textContent(), "Ctrl + Space");
    await close("cancel");
    assert.equal(await send(canvas, "KeyK", "л"), false, "Reset clears new workspace shortcuts");
    await send(canvas, "KeyS", "ы", { ctrlKey: true });
    await page.locator('.store-dialog input[aria-label="Filename"]').waitFor();
    await page.locator(".store-dialog-close").click();
    await page.locator("#toggle-output").click();
    const input = page.locator("#js");
    await input.pressSequentially("serwlof");
    await doubleTap("Shift");
    assert.equal(await commandSearch.isVisible(), false);
    assert.equal(await input.inputValue(), "serwlof");
    for (const code of ["KeyC", "KeyX", "KeyV", "KeyZ"]) {
      assert.equal(await send(input, code, "я", { ctrlKey: true }), false);
    }

    await page.locator("#home").evaluate(button => button.addEventListener("click", () => button.dataset.clicked = "yes"));
    await send(canvas, "KeyH", "р");
    assert.equal(await page.locator("#home").getAttribute("data-clicked"), "yes");
    await page.locator("#home").evaluate(button => delete button.dataset.clicked);
    await page.addScriptTag({ path: "tests/editor/rectangle.js" });
    await send(canvas, "KeyS", "ы");
    await page.locator("#sketch-support").waitFor({ state: "attached" });
    await page.evaluate(() => chooseSketchPlane("XY"));
    await page.locator('#sketch-ribbon [data-tool="rectangle"]:enabled').waitFor();
    await canvas.focus();
    const popup = page.locator("#ribbon-search");
    await page.mouse.move(400, 300);
    await doubleTap("Shift");
    assert.equal(await commandSearch.isVisible(), true);
    await page.mouse.move(380, 300);
    assert.equal(await commandSearch.isVisible(), false, "Leaving before typing also dismisses search");
    await page.mouse.move(500, 300);
    assert.deepEqual(await searchCommands("Re"), [
      "Rectangle — Two corners", "Rectangle — Three points", "Rectangle — Centered", "Remove",
    ]);
    const bounds = await popup.boundingBox();
    assert.deepEqual([bounds.x, bounds.y], [490, 290]);
    assert.equal(await results.first().getAttribute("aria-selected"), "true");
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Enter");
    const variant = page.locator('.sketch-variants [aria-pressed="true"]');
    assert.equal(await variant.getAttribute("aria-label"), "Three points");
    assert.deepEqual(await searchCommands("rect"), [
      "Rectangle — Two corners", "Rectangle — Three points", "Rectangle — Centered",
    ]);
    await page.keyboard.press("ArrowUp");
    await page.keyboard.press("Enter");
    assert.equal(await variant.getAttribute("aria-label"), "Centered");
    assert.deepEqual(await searchCommands("circle"), [
      "Circle — Center and diameter", "Circle — Two points and radius", "Circle — Three points",
      "Circle — Two tangents and radius", "Circle — Three tangents",
    ]);
    assert.equal(new Set(await results.locator("svg").evaluateAll(icons => icons.map(icon => icon.innerHTML))).size, 5);
    await popup.screenshot({ path: "/private/tmp/pamatcad-command-search-circle.png" });
    await page.keyboard.press("Escape");
    assert.equal(await commandSearch.isVisible(), false);
    assert.equal(await canvas.evaluate(element => document.activeElement === element), true);
    assert.equal(await variant.getAttribute("aria-label"), "Centered");
    assert.deepEqual(await searchCommands("ar"), ["Arc — Center, point and angle", "Arc — Three points"]);
    const arcBounds = await popup.boundingBox();
    await results.last().hover();
    assert.equal(await results.last().getAttribute("aria-selected"), "true");
    assert.deepEqual(await popup.boundingBox(), arcBounds, "Moving within search keeps it stationary");
    await page.mouse.move(arcBounds.x - 1, arcBounds.y + 20);
    assert.equal(await commandSearch.isVisible(), false);
    assert.equal(await variant.getAttribute("aria-label"), "Centered");
    await page.mouse.move(1275, 835);
    await searchCommands("circle");
    const edge = await popup.boundingBox();
    assert.ok(edge.x + edge.width <= 1280 && edge.y + edge.height <= 840);
    assert.ok(edge.x + edge.width > 1275 && edge.y + edge.height > 835);
    await results.nth(3).click();
    assert.equal(await commandSearch.isVisible(), false);
    assert.equal(await variant.getAttribute("aria-label"), "Two tangents and radius");
    await page.mouse.move(5, 5);
    await searchCommands("ar");
    const topLeft = await popup.boundingBox();
    assert.deepEqual([topLeft.x, topLeft.y], [0, 0]);
    await page.keyboard.press("Enter");
    assert.equal(await variant.getAttribute("aria-label"), "Center, point and angle");
    for (const [code, key, tool] of [["KeyR", "к", "rectangle"], ["KeyC", "с", "circle"],
      ["KeyL", "д", "line"], ["KeyD", "в", "dimension"], ["KeyH", "р", "horizontal"]]) {
      assert.equal(await send(canvas, code, key), true, tool);
      assert.equal(await page.locator(`[data-tool="${tool}"], [data-constraint="${tool}"]`).getAttribute("aria-pressed"), "true", tool);
    }
    assert.equal(await page.locator("#home").getAttribute("data-clicked"), null);

    await page.locator('[aria-controls="file-menu-items"]').click();
    await page.locator("#menu-new").click();
    await page.waitForFunction(() => document.querySelectorAll('#document-tabs [role="tab"]').length === 2);
    await ready();
    await send(canvas, "KeyW", "ц", { metaKey: true });
    await page.waitForFunction(() => document.querySelectorAll('#document-tabs [role="tab"]').length === 1);
    assert.deepEqual(errors, []);
    console.log("Ribbon search, shortcut defaults, physical keys, workspace precedence, recording, persistence and close passed");
  } finally {
    await page.close();
  }
}
