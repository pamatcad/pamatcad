import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { testSketchConstructors, testSketchDrawingStages, testSketchDrawingFixes } from "./sketch-geometry.mjs";
import { testInteractiveUpdates } from "./interactive-updates.mjs";
import { testTimeline } from "./timeline.mjs";
import { testParameters } from "./parameters.mjs";
import { testBranches } from "./branches.mjs";
import { testTimelineEditing } from "./timeline-edit.mjs";
import { testNavigation } from "./navigation.mjs";
import { testSketchDragging } from "./sketch-drag.mjs";
import { testSketchUpdates } from "./sketch-updates.mjs";
import { testSketchEditing, testOffsetPlacementAndFilletDefaults, testMoveControl, testSketchProjections, testConnectedSelection } from "./sketch-editing.mjs";
import { testSketchDimensions } from "./sketch-dimensions.mjs";
import { testSketchAppearance, testConstraintMarkers, testConstraintRelations } from "./sketch-appearance.mjs";
import { testSketchPanel } from "./sketch-panel.mjs";
import { testSketchModes } from "./sketch-modes.mjs";
import { testSketchPatterns } from "./sketch-patterns.mjs";
import { testSketchText } from "./sketch-text.mjs";
import { testSketchSplines, testSplineCurveDragging } from "./sketch-splines.mjs";

const require = createRequire(new URL("../../apps/editor/package.json", import.meta.url));
const { createServer } = await import(require.resolve("vite"));

export async function testToolInputs(browser) {
  const server = await createServer({ root: resolve("apps/editor"), configFile: resolve("apps/editor/vite.config.ts"),
    mode: "web", server: { host: "127.0.0.1", port: 0, watch: null, hmr: false }, logLevel: "error" });
  const page = await browser.newPage();
  try {
    await server.listen();
    await page.goto("http://127.0.0.1:" + server.httpServer.address().port);
    const result = await page.evaluate(async (sdk) => {
      const { Core } = await import(sdk);
      const { editorTransport } = await import("/src/runtime/transport.ts");
      const { FormulaInput, lengthStep } = await import("/src/formula-input.ts");
      const commands = [];
      const core = new Core(editorTransport(method => { commands.push(method); }));
      const scene = await core.scene.create("Input units", { length: "in", angle: "rad" });
      const container = document.createElement("div");
      document.body.append(container);
      const input = document.createElement("textarea");
      input.id = "test-formula";
      container.append(input);
      try {
        const length = new FormulaInput(input, "length", scene, () => {});
        const mirror = document.createElement("textarea");
        container.append(mirror);
        length.bind(mirror, () => {});
        input.value = "(1/8) in";
        const [evaluated] = await Promise.all([length.evaluate(), length.evaluate()]);
        const initialReads = commands.filter(m => m === "scene.parameters.list").length;
        length.setFromHandle(6.35);
        const handled = await length.evaluate();
        const text = input.value;
        const selection = [input.selectionStart, input.selectionEnd];
        const angleInput = document.createElement("textarea");
        angleInput.id = "test-angle";
        container.append(angleInput);
        const angle = new FormulaInput(angleInput, "angle", scene, () => {});
        angle.setFromHandle(5);
        const angleText = angleInput.value;
        const degrees = await angle.evaluate();
        const evaluations = commands.filter(m => m === "scene.evaluateFormula").length;
        const parameter = await scene.parameters.add({name: "width", unit: "mm", formula: "12"});
        input.value = "width / 2";
        input.dispatchEvent(new Event("input", { bubbles: true }));
        const before = await length.evaluate();
        await scene.parameters.update(parameter.id, {formula: "20"});
        const after = await length.evaluate();
        return { initialReads, evaluations, handled, before, after, evaluated, text, selection, angleText, degrees, steps: [
          lengthStep(0.1, 800, "mm", 30), lengthStep(0.001, 800, "mm", 0.3),
          lengthStep(25.4 / 128, 800, "in", 25.4), lengthStep(25.4 / 256, 800, "in", 25.4),
          lengthStep(25.4 * 2.5 / 16, 800, "in", 25.4 * 20),
        ] };
      } finally { container.remove(); await scene.close(); core.close(); }
    }, "/@fs" + resolve("sdk/javascript/dist/index.js"));
    assert.ok(Math.abs(result.evaluated - 3.175) < 1e-12);
    assert.equal(result.initialReads, 1, "Mirrored inputs share the initial parameter read");
    assert.equal(result.evaluations, 1, "Concurrent checks share one evaluation and handles use local values");
    assert.equal(result.handled, 6.35);
    assert.ok(Math.abs(result.before - 6) < 1e-10 && Math.abs(result.after - 10) < 1e-10);
    assert.equal(result.text, "0.25 in");
    assert.deepEqual(result.selection, [0, result.text.length]);
    assert.match(result.angleText, / rad$/);
    assert.ok(Math.abs(parseFloat(result.angleText) - Math.PI / 36) < 1e-12);
    assert.ok(Math.abs(result.degrees - 5) < 1e-10);
    assert.deepEqual(result.steps, [2, 0.02, 25.4 / 8, 25.4 / 16, 25.4 * 2.5]);
    console.log("Formula fields: inch/radian evaluation, explicit-unit drag values, selection, and scale-dependent snapping passed");
    await testFormulaConsistency(page);
    await testTimeline(page);
    await testTimelineEditing(page);
    await testBranches(page);
    if (process.env.PAMATCAD_EDITOR_TEST === "timeline") return;
    await testParameters(page);
    await testSketchConstructors(page, "/@fs" + resolve("sdk/javascript/dist/index.js"));
    await testSketchDrawingStages(page);
    await testSketchDrawingFixes(page);
    await testSketchSplines(page);
    await testSplineCurveDragging(page);
    await testInteractiveUpdates(page, "/@fs" + resolve("sdk/javascript/dist/index.js"));
    await testNavigation(page);
    await testSketchDragging(page);
    await testSketchUpdates(page);
    await testSketchPanel(page);
    await testSketchDimensions(page);
    await testSketchEditing(page);
    await testOffsetPlacementAndFilletDefaults(page);
    await testMoveControl(page);
    await testConnectedSelection(page);
    await testSketchProjections(page);
    await testSketchAppearance(page);
    await testConstraintMarkers(page);
    await testConstraintRelations(page);
    await testSketchModes(page);
    await testSketchText(page);
    await testSketchPatterns(page);
  } finally { await page.close(); await server.close(); }
}

export async function testFormulaConsistency(page) {
  const result = await page.evaluate(async sdk => {
    const { Core } = await import(sdk);
    const { editorTransport } = await import("/src/runtime/transport.ts");
    const { FormulaInput } = await import("/src/formula-input.ts");
    const core = new Core(editorTransport(() => {}));
    const scene = await core.scene.create("Shared formula fields");
    const container = document.createElement("div");
    container.style.cssText = "position:fixed;top:0;left:0;z-index:10000;background:white";
    document.body.append(container);
    const input = document.createElement("textarea"), mirror = document.createElement("textarea");
    input.id = "consistency-formula"; container.append(input, mirror);
    const sketch = await scene.sketches.create(scene.construction.builtin.planes.xy);
    const line = await sketch.primitives.add("line", { from: [0, 0], to: [10, 0] });
    await sketch.dimensions.add("length", { line: line.curves[0], name: "width", value: 10, mode: "driving" });
    input.value = "dimension[width] / 3";
    const field = new FormulaInput(input, "length", scene, () => {}, { sketch: () => sketch });
    try {
      await field.evaluate();
      const unfocused = input.value;
      input.focus(); const focused = input.value;
      const selected = input.value.slice(input.selectionStart, input.selectionEnd);
      field.bind(mirror, () => {});
      const mirrored = mirror.value;
      mirror.focus(); const mirrorSource = mirror.value;
      const mirrorSelected = mirror.value.slice(mirror.selectionStart, mirror.selectionEnd);
      mirror.value = "2 deg"; mirror.dispatchEvent(new Event("input", { bubbles: true }));
      await field.evaluate().catch(() => {});
      const errors = [input, mirror].map(el => el.getAttribute("aria-invalid"));
      mirror.value = "1 mm / 3"; mirror.dispatchEvent(new Event("input", { bubbles: true }));
      await field.evaluate(); mirror.blur();
      const corrected = { input: input.value, mirror: mirror.value, value: field.value, expression: field.expression };
      const root = document.documentElement, shadow = root.style.getPropertyValue("--shadow"), opacity = root.style.getPropertyValue("--backdrop-opacity");
      const standard = document.createElement("dialog"); document.body.append(standard);
      let dialogs;
      try {
        root.style.setProperty("--shadow", "#ff0000"); root.style.setProperty("--backdrop-opacity", "0.9");
        const timeline = document.createElement("dialog"); timeline.className = "timeline-dialog"; document.body.append(timeline);
        dialogs = [standard, document.querySelector("#parameters-dialog"), document.querySelector("#scene-inspector"), timeline]
          .map(el => ({ backdrop: getComputedStyle(el, "::backdrop").backgroundColor, radius: getComputedStyle(el).borderRadius }));
        timeline.remove();
      } finally {
        standard.remove();
        if (shadow) root.style.setProperty("--shadow", shadow); else root.style.removeProperty("--shadow");
        if (opacity) root.style.setProperty("--backdrop-opacity", opacity); else root.style.removeProperty("--backdrop-opacity");
      }
      return { unfocused, focused, selected, mirrored, mirrorSource, mirrorSelected, errors, corrected, dialogs };
    } finally { field.invalidate(); container.remove(); await scene.close(); core.close(); }
  }, "/@fs" + resolve("sdk/javascript/dist/index.js"));
  assert.equal(result.unfocused, "3.3333 mm");
  assert.equal(result.focused, "dimension[width] / 3");
  assert.equal(result.selected, result.focused);
  assert.equal(result.mirrored, "3.3333 mm");
  assert.equal(result.mirrorSource, result.focused);
  assert.equal(result.mirrorSelected, result.focused);
  assert.deepEqual(result.errors, ["true", "true"]);
  assert.equal(result.corrected.input, "0.3333 mm");
  assert.equal(result.corrected.mirror, result.corrected.input);
  assert.equal(result.corrected.expression, "1 mm / 3");
  assert.ok(Math.abs(result.corrected.value - 1 / 3) < 1e-12);
  for (const dialog of result.dialogs) assert.deepEqual(dialog, result.dialogs[0]);
  console.log("Shared formula fields: local references, focus/blur, full precision, mirrored errors and themed dialogs passed");
}
