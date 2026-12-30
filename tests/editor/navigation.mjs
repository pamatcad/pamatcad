import assert from "node:assert/strict";

export async function testNavigation(page) {
  await page.addScriptTag({ path: "tests/editor/rectangle.js" });
  await page.getByText("File", { exact: true }).click();
  await page.locator("#menu-new").click();
  await page.waitForFunction(() => !document.querySelector("#new-sketch").disabled && !document.querySelector("#features").children.length);
  // Inspect the actual editor instance without adding a production test API.
  await page.evaluate(async () => {
    const { SketchTool } = await import("/src/tools/sketch.ts");
    const start = SketchTool.prototype.start;
    SketchTool.prototype.start = function (...args) {
      window.navigationCheck = { tool: this, viewport: this.viewport };
      return start.apply(this, args);
    };
    try {
      document.querySelector("#new-sketch").click();
      while (!window.navigationCheck) await new Promise(resolve => setTimeout(resolve, 10));
    } finally { SketchTool.prototype.start = start; }
  });
  try {
    await page.evaluate(() => chooseSketchPlane("XY"));
    await page.waitForFunction(() => !document.querySelector("#apply").disabled);
    for (const mode of ["orthographic", "perspective"]) {
      for (const gridBase of ["metric", "imperial"]) {
        for (const zoom of [0.2, 1, 5, 50]) {
          const scale = await page.evaluate(({mode, gridBase, zoom}) => {
            const viewport = window.navigationCheck.viewport;
            const previousView = viewport.captureView();
            const previousSettings = viewport.viewportSettings;
            viewport.setViewportSettings({size: 10000, expression: "10 m", gridBase});
            viewport.setCameraMode(mode);
            viewport.orient(viewport.camera.position.clone().sub(viewport.orbit.target), zoom);
            viewport.renderFrame();
            const line = document.querySelector(".grid-scale-line");
            const canvas = viewport.renderer.domElement.getBoundingClientRect();
            const clientY = canvas.top + canvas.height / 2;
            const left = viewport.point({clientX: canvas.left, clientY});
            const right = viewport.point({clientX: canvas.right, clientY});
            const result = {
              spacing: viewport.gridSpacing,
              planeWidth: left && right ? Math.abs(right[0] - left[0]) + Math.abs(right[1] - left[1]) : null,
              width: parseFloat(line.style.width),
              screenWidth: viewport.host.clientWidth,
              label: document.querySelector("#grid-scale").getAttribute("aria-label"),
            };
            viewport.setViewportSettings(previousSettings);
            viewport.restoreView(previousView);
            return result;
          }, {mode, gridBase, zoom});
          assert.ok(scale.planeWidth > 0, "Both viewport edges must intersect the sketch plane");
          const cells = scale.planeWidth / scale.spacing;
          assert.ok(cells >= 6.9 && cells <= 17.5, mode + " uses rounded grid steps near 11 cells: " + JSON.stringify(scale));
          assert.ok(scale.width >= scale.screenWidth / 18 && scale.width <= scale.screenWidth / 8, mode + " scale bar remains compact");
          assert.match(scale.label, gridBase === "imperial" ? / in$/ : / (mm|cm|m)$/, gridBase + " scale uses grid units");
          const value = Number(scale.label.match(/[\d.]+/)[0]);
          const normalized = value / 10 ** Math.floor(Math.log10(value));
          assert.ok([1, 2, 2.5, 5, 7.5].some(choice => Math.abs(choice - normalized) < 1e-6), "Scale label uses a rounded value: " + scale.label);
        }
      }
    }
    await page.evaluate(async () => {
      const { tool } = window.navigationCheck;
      await tool.sketch.primitives.add("rectangle", { from: [0, 0], to: [10, 10] });
      const point = await tool.sketch.primitives.add("point", { position: [-10, 5] });
      window.navigationCheck.point = point.points[0];
      await tool.reload();
      tool.choose("select");
    });

    const read = () => page.evaluate(async () => {
      const { tool, viewport } = window.navigationCheck;
      return {
        view: viewport.captureView(), state: await tool.sketch.state(),
        timeline: await tool.scene.timeline.list(), selected: [...tool.selected],
        fields: [...document.querySelectorAll("#tool-panel input, #tool-panel select, .sketch-live-dimensions input")].map(f => [f.id, f.value, f.checked]),
      };
    });
    const delta = (a, b) => a.map((n, i) => n - b[i]);
    const near = (a, b) => assert.ok(Math.hypot(...delta(a, b)) < 1e-8, `${JSON.stringify(a)} != ${JSON.stringify(b)}`);
    const unchanged = (before, after) => {
      for (const key of ["state", "timeline", "selected", "fields"]) assert.deepEqual(after[key], before[key], key + " must survive navigation");
    };
    const cameraUnchanged = (a, b) => {
      assert.equal(a.mode, b.mode); near(a.position, b.position); near(a.target, b.target); near(a.up, b.up);
      near([a.zoom, a.span], [b.zoom, b.span]);
    };
    const drag = async (button, shift = false, origin) => {
      const canvas = await page.locator("#model-canvas").boundingBox();
      const [x, y] = origin ?? [canvas.x + canvas.width * 0.25, canvas.y + canvas.height * 0.7];
      await page.mouse.move(x, y);
      if (shift) await page.keyboard.down("Shift");
      await page.mouse.down({ button });
      await page.mouse.move(x + 65, y - 35, { steps: 6 });
      await page.mouse.up({ button });
      if (shift) await page.keyboard.up("Shift");
    };
    const reset = mode => page.evaluate(mode => window.navigationCheck.viewport.restoreView({
      mode, position: [30, -40, 50], target: [0, 0, 0], up: [0, 0, 1], span: 60, zoom: 1,
    }), mode);
    const screenPoint = xy => page.evaluate(xy => {
      const { tool, viewport } = window.navigationCheck, frame = tool.state.frame;
      viewport.camera.updateMatrixWorld();
      const p = viewport.camera.position.clone().fromArray(frame.origin)
        .addScaledVector(viewport.camera.position.clone().fromArray(frame.u), xy[0])
        .addScaledVector(viewport.camera.position.clone().fromArray(frame.v), xy[1]).project(viewport.camera);
      const r = document.querySelector("#model-canvas").getBoundingClientRect();
      return [r.x + (p.x + 1) * r.width / 2, r.y + (1 - p.y) * r.height / 2];
    }, xy);

    // Face frames may have downward local Y; camera alignment must leave them unchanged.
    const alignment = await page.evaluate(() => {
      const { tool, viewport } = window.navigationCheck;
      const Vector3 = viewport.camera.position.constructor;
      const originalFrame = tool.state.frame, results = [];
      for (const mode of ["orthographic", "perspective"]) {
        for (const direction of [[0, 1, 0], [0, -1, 0], [1, 0, 0], [-1, 0, 0], [0, 0, 1], [0, 0, -1], [1, 2, 3], [-1, -2, -3]]) {
          const normal = new Vector3(...direction).normalize();
          const u = new Vector3(...(Math.abs(normal.x) > 0.9 ? [0, 1, 0] : [1, 0, 0]));
          u.addScaledVector(normal, -u.dot(normal)).normalize();
          // Above the eye, so the horizontal plane shows opposite sides in the two projections.
          const frame = { origin: [3, 5, 57], normal: normal.toArray(), u: u.toArray(), v: normal.clone().cross(u).toArray() };
          const beforeFrame = JSON.stringify(frame);
          viewport.restoreView({ mode, position: [35, -45, 50], target: [2, 3, 4], up: [0, -1, 0], span: 60, zoom: 1.3 });
          const before = viewport.captureView();
          viewport.setSketchFrame(frame);
          viewport.alignSketch(undefined, before);
          const aligned = viewport.captureView();
          const screenUp = new Vector3(0, 1, 0).applyQuaternion(viewport.camera.quaternion);
          const upright = Math.abs(normal.z) === 1 ? screenUp.y : screenUp.z;
          const entry = mode === "perspective" ? new Vector3(...before.position).sub(new Vector3(...frame.origin)) : new Vector3(33, -48, 46);
          const facing = viewport.camera.position.clone().sub(viewport.orbit.target).normalize().dot(normal) * Math.sign(entry.dot(normal));
          const expected = viewport.camera.position.clone().sub(viewport.orbit.target)
            .applyAxisAngle(viewport.camera.up, -Math.PI / 2).add(viewport.orbit.target);
          viewport.orbit.rotateLeft(Math.PI / 2);
          const orbitError = viewport.camera.position.distanceTo(expected);
          viewport.setCameraMode(mode === "orthographic" ? "perspective" : "orthographic");
          viewport.alignSketch(undefined, before);
          const realigned = viewport.camera.position.clone().sub(viewport.orbit.target).normalize().toArray();
          const realignedUp = new Vector3(0, 1, 0).applyQuaternion(viewport.camera.quaternion).toArray();
          viewport.restoreView(before);
          const restored = viewport.captureView();
          const restoredExpected = viewport.camera.position.clone().sub(viewport.orbit.target)
            .applyAxisAngle(viewport.camera.up, -0.3).add(viewport.orbit.target);
          viewport.orbit.rotateLeft(0.3);
          results.push({ mode, direction, upright, facing, orbitError, realigned, realignedUp, screenUp: screenUp.toArray(),
            restoredOrbitError: viewport.camera.position.distanceTo(restoredExpected), before, restored,
            frameUnchanged: JSON.stringify(frame) === beforeFrame, aligned });
        }
      }
      viewport.setSketchFrame(originalFrame);
      return results;
    });
    for (const result of alignment) {
      const label = `${result.mode} ${result.direction}`;
      assert.ok(result.upright > 0.5, label + " stays upright");
      assert.ok(result.facing > 1 - 1e-10, label + " stays on the viewed side");
      assert.ok(result.orbitError < 1e-8, label + " orbits around the current up axis");
      assert.ok(result.restoredOrbitError < 1e-8, label + " restores the orbit axis across camera modes");
      near(result.realignedUp, result.screenUp);
      const offset = delta(result.aligned.position, result.aligned.target);
      near(result.realigned, offset.map(n => n / Math.hypot(...offset)));
      cameraUnchanged(result.before, result.restored);
      near(result.aligned.target, [3, 5, 57]);
      assert.ok(result.frameUnchanged, label + " preserves the sketch frame");
    }

    for (const mode of ["orthographic", "perspective"]) {
      const fitted = await page.evaluate(mode => {
        const { tool, viewport } = window.navigationCheck;
        viewport.restoreView({ mode, position: [500, -400, 200], target: [300, 200, 0], up: [0, 0, 1], span: 600, zoom: 3 });
        viewport.alignSketch(tool.proxy);
        viewport.camera.updateMatrixWorld();
        const points = tool.proxy.curves.flatMap(curve => curve.points).concat(tool.proxy.points.filter(point => point.entity.id !== "origin").map(point => point.position));
        return points.map(point => viewport.camera.position.clone().fromArray(point).project(viewport.camera).toArray());
      }, mode);
      assert.ok(fitted.length > 0);
      assert.ok(fitted.every(([x, y]) => Math.abs(x) < 0.9 && Math.abs(y) < 0.9), mode + " fits the complete sketch after a distant zoomed view");
      await reset(mode);
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      const box = await page.locator("#model-canvas").boundingBox();
      const cube = [box.x + box.width - 60, box.y + 60];
      // Put an editable point behind the overlay to catch event-routing regressions.
      await page.evaluate(async ([x, y]) => {
        const { tool, viewport } = window.navigationCheck;
        const r = document.querySelector("#model-canvas").getBoundingClientRect(), ray = new viewport.ray.constructor();
        ray.setFromCamera({x:(x-r.x)/r.width*2-1,y:1-(y-r.y)/r.height*2},viewport.camera);
        const p = ray.ray.at(-ray.ray.origin.z/ray.ray.direction.z,viewport.camera.position.clone());
        await tool.sketch.primitives.add("point", { position: [p.x,p.y] }); await tool.reload();
      },cube);
      let before = await read();
      await page.mouse.move(...cube); await page.mouse.down();
      await page.mouse.move(cube[0]-95,cube[1]+75,{steps:8}); await page.mouse.up();
      let after = await read(); unchanged(before,after);
      assert.ok(Math.hypot(...delta(after.view.position,before.view.position))>0.1,mode+" cube drag orbits");
      near(after.view.target,before.view.target); near([after.view.zoom,after.view.span],[before.view.zoom,before.view.span]);
      near([Math.hypot(...delta(after.view.position,after.view.target))],[Math.hypot(...delta(before.view.position,before.view.target))]);
      assert.equal(await page.evaluate(()=>!!window.navigationCheck.viewport.orbitDrag),false,"Release outside cube clears gesture");
      await page.mouse.click(...cube); after=await read(); unchanged(before,after);
      const d=delta(after.view.position,after.view.target), magnitude=Math.hypot(...d);
      assert.ok(Math.max(...d.map(Math.abs))/magnitude>0.9999,"Cube face click still aligns view");
      before=after;
      await page.mouse.move(...cube); await page.mouse.down();
      await page.evaluate(()=>{const v=window.navigationCheck.viewport;document.querySelector("#model-canvas").dispatchEvent(new PointerEvent("pointercancel",{pointerId:v.orbitDrag.pointer,bubbles:true}));});
      await page.mouse.up(); after=await read(); unchanged(before,after); cameraUnchanged(before.view,after.view);
      assert.equal(await page.evaluate(()=>!!window.navigationCheck.viewport.orbitDrag),false);
    }

    for (const mode of ["orthographic", "perspective"]) {
      // Start on Front. Each 60 px of cube travel should turn the camera 90 degrees.
      await page.evaluate(mode => window.navigationCheck.viewport.restoreView({
        mode, position:[3,-55,7], target:[3,5,7], up:[0,0,1], span:60, zoom:1,
      }), mode);
      const canvas = await page.locator("#model-canvas").boundingBox();
      const cx = canvas.x + canvas.width - 60, cy = canvas.y + 60;
      const front = await read();
      const radius = Math.hypot(...delta(front.view.position, front.view.target));
      await page.mouse.move(cx, cy);
      await page.mouse.down();
      for (let quarter = 1; quarter <= 4; quarter++) {
        await page.mouse.move(cx, cy + 60 * quarter, {steps: 6});
        const angle = quarter * Math.PI / 2;
        const view = await page.evaluate(() => window.navigationCheck.viewport.captureView());
        near(view.target, front.view.target);
        near(delta(view.position, view.target), [0, -radius * Math.cos(angle), radius * Math.sin(angle)]);
        near(view.up, [0, Math.sin(angle), Math.cos(angle)]);
      }
      await page.mouse.up();
      const full = await read();
      unchanged(front, full);
      cameraUnchanged(front.view, full.view);

      // Release exactly at Top, then keep going with Shift-middle through the pole.
      await page.mouse.move(cx, cy);
      await page.mouse.down();
      await page.mouse.move(cx, cy + 60, {steps: 4});
      await page.mouse.up();
      const top = await read();
      near(delta(top.view.position, top.view.target), [0,0,radius]);
      near(top.view.up, [0,1,0]);
      const x = canvas.x + canvas.width / 2, y = canvas.y + canvas.height / 2;
      await page.mouse.move(x, y);
      await page.keyboard.down("Shift");
      await page.mouse.down({button:"middle"});
      await page.mouse.move(x, y + canvas.height / 4, {steps: 8});
      await page.mouse.up({button:"middle"});
      await page.keyboard.up("Shift");
      const inverted = await read();
      unchanged(front, inverted);
      near(delta(inverted.view.position, inverted.view.target), [0,radius,0]);
      near(inverted.view.up, [0,0,-1]);

      await drag("middle", false, [x, y]);
      const panned = await read();
      unchanged(inverted, panned);
      const pan = delta(panned.view.target, inverted.view.target);
      assert.ok(pan[0] < 0 && pan[2] > 0, "Inverted pan follows the screen");
      near(delta(panned.view.position, panned.view.target), [0,radius,0]);
      await page.mouse.wheel(0, -120);
      await page.waitForFunction(view => {
        const now = window.navigationCheck.viewport.captureView();
        return now.zoom !== view.zoom || now.position[1] !== view.position[1];
      }, panned.view);
      const zoomed = await read();
      near(zoomed.view.up, inverted.view.up);
      near(zoomed.view.target, panned.view.target);
      await page.evaluate(view => {
        const v = window.navigationCheck.viewport;
        v.setCameraMode(view.mode === "orthographic" ? "perspective" : "orthographic");
        v.setCameraMode(view.mode);
      }, zoomed.view);
      cameraUnchanged(zoomed.view, (await read()).view);
      await reset(mode);
      await page.evaluate(view => window.navigationCheck.viewport.restoreView(view), zoomed.view);
      cameraUnchanged(zoomed.view, (await read()).view);
      // The cube's picking camera follows the restored view on the next render.
      await page.waitForFunction(() => {
        const { viewport } = window.navigationCheck;
        return viewport.gizmoCamera.quaternion.equals(viewport.camera.quaternion);
      });
      await page.mouse.click(cx, cy);
      const snapped = await read();
      near(snapped.view.up, [0,0,1]);
      near(snapped.view.target, zoomed.view.target);
    }

    for (const mode of ["orthographic", "perspective"]) {
      await reset(mode);
      let before = await read();
      await drag("middle");
      let after = await read(); unchanged(before, after);
      assert.ok(Math.hypot(...delta(after.view.target, before.view.target)) > 0.1, mode + " pan moves the target");
      near(delta(after.view.position, after.view.target), delta(before.view.position, before.view.target));
      near([after.view.zoom], [before.view.zoom]);

      before = after; await drag("middle", true); after = await read(); unchanged(before, after);
      near(after.view.target, before.view.target);
      near([Math.hypot(...delta(after.view.position, after.view.target))], [Math.hypot(...delta(before.view.position, before.view.target))]);
      assert.ok(Math.hypot(...delta(after.view.position, before.view.position)) > 0.1, mode + " orbit changes orientation");

      before = after; await drag("left"); after = await read(); cameraUnchanged(before.view, after.view);
      before = after; await drag("right"); after = await read(); unchanged(before, after); cameraUnchanged(before.view, after.view);
      before = after; await page.mouse.wheel(0, -120);
      after = await read(); unchanged(before, after);
      assert.ok(after.view.zoom !== before.view.zoom || Math.hypot(...delta(after.view.position, before.view.position)) > 0.1, mode + " wheel zooms");
    }

    await page.evaluate(() => window.navigationCheck.viewport.restoreView({ mode: "orthographic", position: [0, 0, 60], target: [0, 0, 0], up: [0, 1, 0], span: 60, zoom: 1 }));
    let point = await screenPoint([-10, 5]);
    await page.mouse.click(...point);
    await page.keyboard.down("Shift"); await page.mouse.click(...await screenPoint([0, 0])); await page.keyboard.up("Shift");
    assert.equal((await read()).selected.length, 2, "Shift-left adds to selection without orbiting");
    let before = await read();
    await drag("left", false, point);
    await page.waitForFunction(() => !window.navigationCheck.tool.pending);
    let after = await read(); cameraUnchanged(before.view, after.view);
    const pointId = await page.evaluate(() => window.navigationCheck.point.id);
    assert.notDeepEqual(after.state.entities.find(e => e.reference.id === pointId).geometry, before.state.entities.find(e => e.reference.id === pointId).geometry);
    point = await screenPoint(after.state.entities.find(e => e.reference.id === pointId).geometry.position);
    before = after; await drag("middle", false, point); after = await read(); unchanged(before, after);

    // Navigate while waiting for the second rectangle corner.
    await page.locator('#sketch-ribbon [data-tool="rectangle"]').click();
    await page.mouse.click(...await screenPoint([-15, -8]));
    // Keep the pointer clear of the live dimension inputs beside the first corner.
    const draftCorner = await screenPoint([-5, -3]);
    assert.equal(await page.evaluate(([x, y]) => document.elementFromPoint(x, y)?.id, draftCorner), "model-canvas");
    await page.mouse.move(...draftCorner);
    await page.waitForFunction(() => window.navigationCheck.tool.draftValid && !window.navigationCheck.tool.pending);
    before = await read();
    const cubeBounds=await page.locator("#model-canvas").boundingBox();
    await drag("left",false,[cubeBounds.x+cubeBounds.width-60,cubeBounds.y+60]);
    after=await read();unchanged(before,after);
    assert.ok(Math.hypot(...delta(after.view.position,before.view.position))>0.1,"Cube drag preserves unfinished geometry");
    await page.mouse.move(...draftCorner); before=await read();
    await page.mouse.down({ button: "middle" }); await page.mouse.move(point[0] + 40, point[1] + 40, { steps: 6 }); await page.mouse.up({ button: "middle" });
    after = await read(); unchanged(before, after);
    before = after;
    await page.keyboard.down("Shift"); await page.mouse.down({ button: "middle" }); await page.mouse.move(point[0] + 80, point[1], { steps: 6 }); await page.mouse.up({ button: "middle" }); await page.keyboard.up("Shift");
    after = await read(); unchanged(before, after);

    // A late preview must not restore a draft after Escape.
    await page.evaluate(() => {
      const check = window.navigationCheck, primitives = check.tool.sketch.primitives;
      const add = primitives.add;
      check.restoreAdd = () => { primitives.add = add; };
      primitives.add = async (...args) => {
        const result = await add(...args);
        if (args[2]?.preview) await new Promise(resolve => { check.releasePreview = resolve; });
        return result;
      };
      const field = document.querySelector("#width");
      field.value = "8";
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await page.waitForFunction(() => !!window.navigationCheck.releasePreview);
    await page.keyboard.press("Escape");
    assert.ok(await page.locator("#sketch-workspace").isVisible());
    assert.equal(await page.locator('#sketch-ribbon [aria-pressed="true"]').count(), 0);
    await page.evaluate(() => { window.navigationCheck.restoreAdd(); window.navigationCheck.releasePreview(); });
    await page.waitForFunction(() => !window.navigationCheck.tool.pending);
    after = await read();
    assert.deepEqual(after.state, before.state, "Canceled previews never change working geometry");
    const display = await page.evaluate(() => {
      const { tool, viewport } = window.navigationCheck;
      return { working: tool.proxy.curves.map(c => c.entity.id), visible: viewport.sketchDisplayState[1].curves.map(c => c.entity.id), cached: viewport.sketches.children.length };
    });
    assert.deepEqual(display.visible, display.working, "Late preview completion does not replace the working display");
    assert.equal(await page.locator(".sketch-live-dimensions").isVisible(), false);
    await page.locator("#apply").click();
    await page.waitForFunction(() => !document.querySelector("#extrude").disabled);
    await page.locator("#sketches-tab").click();
    await page.locator("#object-list").getByRole("button", { name: "Sketch 1", exact: true }).click();
    await page.locator("#extrude").click();
    await page.waitForFunction(() => !document.querySelector("#apply").disabled);
    before = await read();
    const previewCube = await page.locator("#model-canvas").boundingBox();
    const previewBodies = await page.evaluate(() => window.navigationCheck.viewport.preview.children.map(body => body.proxy));
    assert.ok(previewBodies.length > 0);
    await drag("left", false, [previewCube.x + previewCube.width - 60, previewCube.y + 60]);
    after = await read(); unchanged(before, after);
    assert.ok(Math.hypot(...delta(after.view.position, before.view.position)) > 0.1, "Cube drag orbits an extrusion preview");
    assert.deepEqual(await page.evaluate(() => window.navigationCheck.viewport.preview.children.map(body => body.proxy)), previewBodies);
    before = await read(); await drag("middle"); after = await read(); unchanged(before, after);
    before = after; await drag("middle", true); after = await read(); unchanged(before, after);
    const handle = page.locator('[data-handle="length"]');
    let h = await handle.boundingBox();
    before = await read(); await drag("middle", false, [h.x + h.width / 2, h.y + h.height / 2]); after = await read(); unchanged(before, after);
    h = await handle.boundingBox();
    before = after; await drag("right", false, [h.x + h.width / 2, h.y + h.height / 2]); after = await read(); unchanged(before, after);
    h = await handle.boundingBox();
    before = after; const length = await page.locator("#length").inputValue();
    await drag("left", false, [h.x + h.width / 2, h.y + h.height / 2]);
    await page.waitForFunction(() => !document.querySelector("#apply").disabled);
    after = await read(); cameraUnchanged(before.view, after.view);
    assert.notEqual(await page.locator("#length").inputValue(), length, "Left-drag edits the extrusion handle");
    await page.locator("#cancel").click();
    // Exercise the real workspace lifecycle after changing both camera mode and up axis.
    for (const mode of ["orthographic", "perspective"]) {
      for (const [action, reopen] of [["apply", false], ["cancel", false], ["cancel", true]]) {
        await reset(mode);
        const saved = await page.evaluate(() => window.navigationCheck.viewport.captureView());
        if (!reopen) await page.locator("#new-sketch").click();
        const back = await page.evaluate(view => {
          const { viewport } = window.navigationCheck;
          view.position[2] *= -1;
          viewport.restoreView(view);
          return viewport.captureView();
        }, saved);
        if (reopen) await page.locator("#features li").first().dblclick();
        else await page.evaluate(() => chooseSketchPlane("XY"));
        await page.waitForFunction(() => document.querySelector("#sketch-workspace") && !document.querySelector("#apply").disabled);
        const aligned = await page.evaluate(() => window.navigationCheck.viewport.captureView());
        assert.ok(aligned.position[2] < aligned.target[2], mode + (reopen ? " reopens" : " creates") + " from below");
        await page.evaluate(() => {
          const viewport = window.navigationCheck.viewport;
          viewport.orbit.rotateLeft(Math.PI);
          viewport.setCameraMode(viewport.captureView().mode === "orthographic" ? "perspective" : "orthographic");
        });
        await page.locator("#sketch-view").click();
        const realigned = await page.evaluate(() => window.navigationCheck.viewport.captureView());
        assert.ok(realigned.position[2] < realigned.target[2], mode + " returns to the entry side");
        if (!reopen && action === "cancel") {
          await page.evaluate(async view => {
            document.querySelector("#sketch-repair-support").click();
            view.position[0] *= -1;
            window.navigationCheck.viewport.restoreView(view);
            await chooseSketchPlane("YZ");
          }, saved);
          await page.waitForFunction(() => document.querySelector("#sketch-support").hidden && !document.querySelector("#apply").disabled);
          const changed = await page.evaluate(() => window.navigationCheck.viewport.captureView());
          assert.ok(changed.position[0] < changed.target[0], mode + " uses the new side after changing support");
        }
        await page.locator(`#${action}`).click();
        await page.waitForFunction(() => !document.querySelector("#js").disabled);
        cameraUnchanged(reopen ? back : saved, await page.evaluate(() => window.navigationCheck.viewport.captureView()));
      }
    }
    console.log("Sketch camera: upright opposite/tilted planes, alignment after orbit, projection switches and Finish/Cancel restoration passed");
    console.log("Navigation: cube drag/click/cancel, middle pan, Shift-middle orbit, wheel zoom, point/handle editing and draft preservation passed in both projections");
  } finally { await page.evaluate(() => { delete window.navigationCheck; }); }
}
