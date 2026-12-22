import { clickSketchCommand } from "./ribbon.mjs";
import assert from "node:assert/strict";

export async function testSketchPanel(page) {
  await page.getByText("File", { exact: true }).click();
  await page.locator("#menu-new").click();
  await page.waitForFunction(() => !document.querySelector("#new-sketch").disabled && !document.querySelector("#features").children.length);
  await page.evaluate(async () => {
    const { SketchTool } = await import("/src/tools/sketch.ts");
    const start = SketchTool.prototype.start;
    SketchTool.prototype.start = function (...args) {
      window.panelCheck = { tool: this, viewport: this.viewport, view: this.viewport.captureView() };
      return start.apply(this, args);
    };
    try { document.querySelector("#new-sketch").click(); }
    finally { SketchTool.prototype.start = start; }
  });
  const idle = () => page.waitForFunction(() => {
    const { tool, viewport } = window.panelCheck;
    return !viewport.renderPending && !tool.pending && !tool.updateRunning && !tool.creating;
  });
  const screen = point => page.evaluate(point => {
    const v = window.panelCheck.viewport, rect = document.querySelector("#model-canvas").getBoundingClientRect();
    const p = v.camera.position.clone().fromArray(point).project(v.camera);
    return [rect.x + (p.x + 1) * rect.width / 2, rect.y + (1 - p.y) * rect.height / 2];
  }, point);
  const planeInfo = () => page.evaluate(() => {
    const v = window.panelCheck.viewport;
    return v.construction.children.map(p => ({ id: p.userData.plane,
      center: p.getWorldPosition(p.position.clone()).toArray(), size: v.construction.scale.x,
      vertices: Array.from({ length: p.geometry.attributes.position.count }, (_, i) =>
        p.localToWorld(p.position.clone().fromBufferAttribute(p.geometry.attributes.position, i)).toArray()),
      label: p.children.find(c => c.isSprite).userData.planeLabel,
      fill: p.material.color.getHexString(), opacity: p.material.opacity,
      labelColor: p.children.find(c => c.isSprite).material.color.getHexString(),
      edge: p.children.find(c => c.isLineSegments2).material.color.getHexString(), hovered: p.userData.hovered,
      pattern: p.children.filter(c => c.isLineSegments2 && c.material.dashed)
        .map(c => [c.material.linewidth, c.material.dashSize, c.material.gapSize]),
    }));
  });
  try {
    await idle();
    assert.equal(await page.locator("#sketch-support").innerText(), "Choose a construction plane or a planar solid face");
    assert.equal(await page.locator("#sketch-name, #sketch-planes, #sketch-hint, #sketch-convert").count(), 0);
    assert.equal(await page.locator("#sketch-workspace").isVisible(), false);
    assert.equal(await page.evaluate(() => window.panelCheck.viewport.filter), "support");
    let planes = await planeInfo();
    assert.deepEqual(planes.map(p => p.label).sort(), ["XY", "XZ", "YZ"]);
    // Check the oblique origin borders in isolation, including the vertical edges.
    await page.evaluate(() => {
      const v = window.panelCheck.viewport, renderer = v.renderer, ratio = renderer.getPixelRatio();
      const gl = renderer.getContext();
      try {
        renderer.setClearColor(0xffffff);
        for (const dpi of [1, 1.25, 1.5, 2]) {
          renderer.setPixelRatio(dpi);
          const w = gl.drawingBufferWidth, h = gl.drawingBufferHeight;
          const pixels = new Uint8Array(w*h*4);
          for (const plane of v.construction.children) {
            const border = plane.children.find(c => c.isLineSegments2);
            renderer.clear();
            renderer.render(border, v.camera);
            gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
            const { instanceStart, instanceEnd } = border.geometry.attributes;
            for (let i = 0; i < instanceStart.count; i++) {
              const [a,b] = [instanceStart, instanceEnd].map(attr =>
                border.localToWorld(border.position.clone().fromBufferAttribute(attr, i)).project(v.camera));
              const dx = (b.x-a.x)*w/2, dy = (b.y-a.y)*h/2, length = Math.hypot(dx,dy);
              for (let d = 7; d < length/dpi-6; d += 3) {
                const x = Math.floor((1+a.x)*w/2 + dx*d*dpi/length);
                const y = Math.floor((1+a.y)*h/2 + dy*d*dpi/length);
                let ink = 0;
                for (let j = y-1; j <= y+1; j++) for (let k = x-1; k <= x+1; k++) {
                  ink += 255 - pixels[4*(j*w+k)];
                }
                if ((d%6 === 1) !== (ink > 65)) throw new Error(`${dpi}x ${plane.userData.plane} edge ${i} at ${d}px, ink ${ink}`);
              }
            }
          }
        }
      } finally { renderer.setPixelRatio(ratio); v.renderFrame(); }
    });
    for (const plane of planes) {
      assert.deepEqual(plane.pattern, [[1, 2, 4]]);
      const axes = plane.label === "XY" ? [0, 1] : plane.label === "XZ" ? [0, 2] : [1, 2];
      for (const axis of axes) {
        assert.ok(Math.abs(Math.min(...plane.vertices.map(p => p[axis])) - 2) < 1e-9);
        assert.ok(Math.abs(Math.max(...plane.vertices.map(p => p[axis])) - 18) < 1e-9);
      }
      await page.mouse.move(...await screen(plane.center)); await idle();
      const hovered = (await planeInfo()).filter(p => p.hovered);
      assert.deepEqual(hovered.map(p => p.id), [plane.id], plane.label + " is pickable at its visible center");
      assert.notEqual(hovered[0].fill, plane.fill);
      assert.notEqual(hovered[0].opacity, plane.opacity);
    }
    await page.screenshot({ path: "/private/tmp/pamatcad-sketch-planes.png" });
    await page.evaluate(async () => {
      const { editorTheme } = await import("/src/theme.ts");
      window.panelCheck.theme = editorTheme.definition;
      editorTheme.set({ ...editorTheme.definition, colors: { ...editorTheme.definition.colors,
        construction: "#123456", constructionEdge: "#234567", selection: "#345678", highlight: "#456789", foreground: "#56789a" } });
    });
    await idle();
    planes = await planeInfo();
    assert.ok(planes.every(p => p.fill === (p.hovered ? "345678" : "123456")));
    assert.ok(planes.every(p => p.edge === (p.hovered ? "456789" : "234567")));
    assert.ok(planes.every(p => p.labelColor === (p.hovered ? "456789" : "56789a")));
    await page.mouse.move(5, 5); await idle();
    assert.ok((await planeInfo()).every(p => !p.hovered));
    await page.evaluate(async () => (await import("/src/theme.ts")).editorTheme.set(window.panelCheck.theme));

    // Measure projected corners, independently of the world-to-pixel sizing implementation.
    for (const mode of ["orthographic", "perspective"]) {
      for (const [width, height, zoom] of [[1280, 840, 1], [960, 1000, 2], [1440, 900, 0.5]]) {
        await page.setViewportSize({ width, height });
        await page.evaluate(({ mode, zoom }) => window.panelCheck.viewport.restoreView({
          mode, zoom, span: 60, position: [0, 0, 100], target: [0, 0, 0], up: [0, 1, 0],
        }), { mode, zoom });
        await idle();
        const plane = (await planeInfo()).find(p => p.label === "XY"), rect = await page.locator("#model-canvas").boundingBox();
        const corners = await Promise.all(plane.vertices.map(screen));
        const side = Math.max(...corners.map(p => p[0])) - Math.min(...corners.map(p => p[0]));
        assert.ok(side>0, mode+" plane remains visible");
        assert.equal(plane.size,1,"Saved plane bounds remain in world units when zoom changes");
        assert.ok(Math.abs(Math.max(...plane.vertices.map(p=>p[0]))-Math.min(...plane.vertices.map(p=>p[0]))-16)<1e-8);
      }
    }
    await page.setViewportSize({ width: 1280, height: 840 });
    await page.evaluate(() => window.panelCheck.viewport.restoreView(window.panelCheck.view)); await idle();
    await page.mouse.click(...await screen((await planeInfo()).find(p => p.label === "XY").center));
    await page.waitForFunction(() => !!window.panelCheck.tool.sketch && !document.querySelector("#apply").disabled);
    assert.equal(await page.locator("#sketch-recompute").isVisible(), false);
    assert.equal(await page.getByText("References", { exact: true }).count(), 0);
    assert.equal(await page.getByText("Sketch state", { exact: true }).count(), 0);
    assert.equal(await page.getByText("View & snapping", { exact: true }).count(), 0);
    const toolChoices = {
      point: [], line: [], rectangle: ["Two corners", "Three points", "Centered"],
      circle: ["Center and diameter", "Two points and radius", "Three points", "Two tangents and radius", "Three tangents"],
      arc: ["Center, point and angle", "Three points"], ellipse: ["Center, width and height", "Rectangle", "Center, side point and radius"],
      slot: ["Three points", "Center and line", "Center to center"], spline: ["Fit points", "Control points"], text: [],
    };
    for (const [tool, choices] of Object.entries(toolChoices)) {
      await clickSketchCommand(page, tool); await idle();
      assert.equal(await page.locator("#sketch-tool-title").textContent(), tool[0].toUpperCase() + tool.slice(1));
      assert.ok(await page.locator("#sketch-tool-icon svg").isVisible(), tool + " has an icon");
      assert.equal(await page.locator("#sketch-tool-empty").isVisible(), ["point", "line", "spline"].includes(tool));
      if (choices.length) {
        assert.deepEqual(await page.locator(".sketch-variants button").allInnerTexts(), choices);
        assert.equal(await page.locator(".sketch-variants button svg").count(), choices.length, tool + " has an icon for every drawing mode");
        for (const [index, name] of choices.entries()) {
          await page.getByRole("group", { name: "Tool variants" }).getByRole("button", { name, exact: true }).click();
          assert.equal(await page.evaluate(() => window.panelCheck.tool.variant), index);
          assert.equal(await page.locator('.sketch-variants [aria-pressed="true"]').getAttribute("aria-label"), name);
        }
      } else assert.ok(await page.locator(".sketch-variants").isHidden());
      if (tool === "spline") assert.equal(await page.getByLabel("Closed", { exact: true }).count(), 0);
    }
    assert.equal(await page.locator("#sketch-tool-empty").textContent(), "This tool has no configuration.");
    await clickSketchCommand(page, "text");
    assert.ok(await page.locator("#sketch-config").isHidden(), "Selection mode has no active tool section");
    assert.deepEqual(await page.evaluate(() => [getComputedStyle(document.querySelector(".sketch-state")).borderBottomWidth,
      getComputedStyle(document.querySelector(".sketch-view-options")).borderTopWidth]), ["0px", "0px"], "Selection mode joins the shared groups without a separator");
    await page.locator(".sketch-option-section > summary", { hasText: "Highlight" }).click();
    await page.locator(".sketch-option-section > summary", { hasText: "Display" }).click();
    for (const [name, count] of [["Line type", 2], ["Display", 6], ["Snap", 2], ["Highlight", 4]]) {
      const controls = page.getByRole("group", { name, exact: true }).getByRole("button");
      assert.equal(await controls.count(), count);
      const bounds = await controls.evaluateAll(buttons => buttons.map(b => ({ top: b.getBoundingClientRect().top, title: b.dataset.tooltip, mask: getComputedStyle(b.firstElementChild).maskImage })));
      assert.ok(bounds.every(b => b.top === bounds[0].top && b.title && b.mask !== "none"), name + " icons have tooltips and occupy one row");
    }
    const normal = page.getByRole("button", { name: "Normal geometry", exact: true });
    const construction = page.getByRole("button", { name: "Construction geometry", exact: true });
    await construction.click();
    assert.equal(await construction.getAttribute("aria-pressed"), "true");
    await page.locator('#sketch-ribbon [data-tool="line"]').click();
    assert.deepEqual(await page.evaluate(() => [getComputedStyle(document.querySelector(".sketch-state")).borderBottomWidth,
      getComputedStyle(document.querySelector(".sketch-view-options")).borderTopWidth]), ["1px", "1px"], "An active tool restores the section boundaries");
    await page.mouse.click(...await screen([-15, -10, 0]));
    await page.mouse.click(...await screen([-5, -10, 0])); await idle();
    assert.ok(await page.evaluate(() => window.panelCheck.tool.state.entities.some(e => e.geometry.type === "line" && e.construction)));
    await normal.click(); await idle();
    await page.evaluate(async () => {
      const t = window.panelCheck.tool;
      await t.sketch.primitives.add("line", { from: [-15, -15], to: [-5, -15] });
      await t.reload();
      t.selected.clear();
      for (const e of t.state.entities.filter(e => e.geometry.type === "line")) t.selected.add(e.reference.id);
      t.selectionChanged();
    });
    assert.equal(await normal.getAttribute("aria-pressed"), "false");
    assert.equal(await construction.getAttribute("aria-pressed"), "false", "Mixed geometry has no single mode");
    await construction.click(); await idle();
    assert.ok(await page.evaluate(() => window.panelCheck.tool.state.entities.filter(e => e.geometry.type === "line").every(e => e.construction)));
    await normal.click(); await idle();
    assert.ok(await page.evaluate(() => window.panelCheck.tool.state.entities.filter(e => e.geometry.type === "line").every(e => !e.construction)));
    await page.getByLabel("Recompute automatically").uncheck(); await idle();
    assert.equal(await page.locator("#sketch-recompute").isVisible(), true);
    await page.locator("#sketch-recompute").click(); await idle();
    await page.getByLabel("Recompute automatically").check(); await idle();
    assert.equal(await page.locator("#sketch-recompute").isVisible(), false);
    for (const name of ["Show lines", "Show points", "Show constraints", "Show dimensions", "Show construction", "Show projections", "Snap to geometry", "Snap to grid"]) {
      const button = page.getByRole("button", { name, exact: true }), before = await button.getAttribute("aria-pressed");
      await button.click(); assert.notEqual(await button.getAttribute("aria-pressed"), before);
    }
    await page.getByRole("button", { name: "Partially constrained geometry", exact: true }).click();
    assert.equal(await page.evaluate(() => window.panelCheck.tool.options.highlight), "partial");
    const controls = await page.locator(".sketch-icon-options button").evaluateAll(buttons => buttons.map(b => b.getAttribute("aria-pressed")));
    await clickSketchCommand(page, "text");
    await page.locator("#sketch-text").fill("Unfinished text"); await idle();
    const geometry = await page.evaluate(() => JSON.stringify(window.panelCheck.tool.state));
    await page.locator("#tool-panel h2").press("ArrowLeft");
    const windowBefore = await page.locator("#tool-panel").boundingBox();
    const grip = await page.locator('.tool-window-resize[data-edge="w"]').boundingBox();
    await page.mouse.move(grip.x + 2, grip.y + 10); await page.mouse.down();
    await page.mouse.move(grip.x - 158, grip.y + 10, { steps: 5 }); await page.mouse.up();
    const windowResized = await page.locator("#tool-panel").boundingBox();
    assert.ok(Math.abs(windowResized.width - windowBefore.width - 160) < 1);
    await page.getByRole("button", { name: "Collapse tool window", exact: true }).click();
    assert.ok((await page.locator("#tool-panel").boundingBox()).height < 60);
    const documentId = await page.locator('#document-tabs [aria-selected="true"]').getAttribute("data-document");
    await page.getByText("File", { exact: true }).click(); await page.locator("#menu-new").click();
    await page.waitForFunction(id => document.querySelector('#document-tabs [aria-selected="true"]').getAttribute("data-document") !== id && !document.querySelector("#menu-new").disabled, documentId);
    await page.locator(`#document-tabs [data-document="${documentId}"]`).click(); await idle();
    assert.equal(await page.locator(".tool-window-toggle").getAttribute("aria-expanded"), "false");
    await page.getByRole("button", { name: "Expand tool window", exact: true }).click();
    assert.deepEqual(await page.locator("#tool-panel").boundingBox(), windowResized);
    assert.equal(await page.locator("#sketch-text").inputValue(), "Unfinished text");
    assert.equal(await page.evaluate(() => JSON.stringify(window.panelCheck.tool.state)), geometry, "Window changes preserve sketch geometry");
    assert.deepEqual(await page.locator(".sketch-icon-options button").evaluateAll(buttons => buttons.map(b => b.getAttribute("aria-pressed"))), controls);
    await page.screenshot({ path: "/private/tmp/pamatcad-sketch-panel.png" });
    const corner = await page.locator('.tool-window-resize[data-edge="se"]').boundingBox();
    await page.mouse.move(corner.x + 5, corner.y + 5); await page.mouse.down();
    await page.mouse.move(1, 1, { steps: 5 }); await page.mouse.up();
    const minimum = await page.locator("#tool-panel").boundingBox();
    assert.equal(minimum.width, 280); assert.equal(minimum.height, 140);
    const actions = await page.locator("#tool-window-actions").boundingBox();
    assert.ok(actions.y + actions.height <= minimum.y + minimum.height, "Actions remain inside the minimum window");
    await page.locator("#cancel").click();
    await page.waitForFunction(() => !document.querySelector("#new-sketch").disabled);
    await page.locator("#new-sketch").click();
    await page.waitForFunction(() => !document.querySelector("#cancel").disabled);
    assert.deepEqual(await page.locator("#tool-panel").boundingBox(), minimum, "Reopening retains the document layout");
    assert.equal(await page.locator(".tool-window-header").count(), 1);
    await page.locator("#cancel").click();
    await page.waitForFunction(() => !document.querySelector("#new-sketch").disabled);
    console.log("Sketch panel: plane hover, quadrant offsets, responsive sizing, palette, viewport selection, compact controls, construction conversion, recompute and tab preservation passed");
  } finally {
    await page.evaluate(async () => {
      if (window.panelCheck.theme) (await import("/src/theme.ts")).editorTheme.set(window.panelCheck.theme);
      delete window.panelCheck;
    });
  }
}
