import assert from "node:assert/strict";
import { slotPlate } from "../support/fillet.ts";
import { createRequire } from "node:module";
import { resolve } from "node:path";

const require = createRequire(resolve("apps/editor/package.json"));
const { createServer } = await import(require.resolve("vite"));

export async function testChamferEditor(browser) {
  const server = await createServer({
    root: resolve("apps/editor"), configFile: resolve("apps/editor/vite.config.ts"), mode: "web",
    server: {host: "127.0.0.1", port: 0, watch: null, hmr: false}, logLevel: "error",
  });
  await server.listen();
  const context = await browser.newContext({viewport: {width: 1440, height: 1000}});
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", error => errors.push(String(error)));
  try {
    await page.goto("http://127.0.0.1:" + server.httpServer.address().port);
    await page.waitForFunction(() => !document.querySelector("#new-sketch").disabled);
    await page.evaluate(async () => {
      const { Viewport } = await import("/src/viewport.ts");
      const original = Viewport.prototype.setSketches;
      Viewport.prototype.setSketches = function (...args) {
        window.chamferViewport = this;
        return original.apply(this, args);
      };
    });
    let serial = 0;
    async function run(source) {
      if (await page.locator("#output-dock").isHidden()) await page.locator("#toggle-output").click();
      const marker = "chamfer-" + ++serial;
      await page.locator("#js").fill(`return {marker:${JSON.stringify(marker)},value:await(async()=>{${source}})()}`);
      await page.locator("#js").press("Enter");
      await page.waitForFunction(marker => !document.querySelector("#js").disabled
        && document.querySelector("#console-output").lastElementChild?.textContent.includes(marker), marker);
      return JSON.parse(await page.locator("#console-output > :last-child").textContent()).value;
    }
    async function ready() {
      try {
        await page.waitForFunction(() => !document.querySelector("#apply")?.disabled
          && document.querySelector("#progress").hidden && !!document.querySelector("#chamfer-mode"));
      } catch (error) {
        const state = await page.evaluate(() => ({
          error: document.querySelector("#chamfer-error")?.textContent,
          status: document.querySelector("#status")?.textContent,
          hover: window.chamferViewport.hover,
          selection: window.chamferViewport.selection,
        }));
        throw new Error("Chamfer editor state " + JSON.stringify(state), {cause: error});
      }
    }
    async function pick(world, kind, clickCount = 1) {
      const point = await page.evaluate(async world => {
        await new Promise(requestAnimationFrame);
        await new Promise(requestAnimationFrame);
        const view = window.chamferViewport;
        const bounds = document.querySelector("#model-canvas").getBoundingClientRect();
        view.camera.updateMatrixWorld();
        const projected = view.camera.position.clone().set(...world).project(view.camera);
        return {x: bounds.x + (projected.x + 1) * bounds.width / 2, y: bounds.y + (1 - projected.y) * bounds.height / 2};
      }, world);
      await page.mouse.move(point.x, point.y);
      await page.waitForFunction(expected => window.chamferViewport.hover?.kind === expected, kind);
      await page.mouse.click(point.x, point.y, {clickCount});
    }
    async function highlightedSide() {
      return page.evaluate(() => {
        const view = window.chamferViewport;
        const selected = view.selection.find(item => item.kind === "face")?.ref.faceKey;
        const preview = view.preview.children[0];
        const visible = preview?.geometry.groups.some(group => group.materialIndex === 1 && group.count > 0
          && preview.material[1].visible);
        return {selected, visible};
      });
    }
    await run('const s=await scene.sketches.create(scene.construction.builtin.planes.xy);await s.primitives.add("rectangle",{from:[0,0],to:[10,10]});await s.complete();await core.solid.extrude(await s.regions.only(),{length1:10});');
    await page.locator("#toggle-output").click();
    await page.evaluate(() => {
      const view = window.chamferViewport;
      view.restoreView({...view.captureView(), position: [24, -32, 23], target: [5, 5, 5], span: 30, zoom: 1});
    });
    const chamfer = page.locator("#chamfer");
    const tooltip = page.getByRole("tooltip");
    await chamfer.hover();
    await page.waitForFunction(() => {
      const tip = document.querySelector("#ui-tooltip");
      const image = tip.querySelector("img");
      return !tip.hidden && tip.classList.contains("ui-tooltip-expanded") &&
        !image.hidden && image.complete && image.naturalWidth > 0;
    });
    assert.equal(await tooltip.locator(".ui-tooltip-name").textContent(), "Chamfer");
    assert.equal(await tooltip.locator(".ui-tooltip-description").textContent(), "Bevel selected solid edges by distance, angle, or throat.");
    assert.equal(await tooltip.locator("img").getAttribute("alt"), "Chamfer illustration");
    await chamfer.click();
    await tooltip.waitFor({state: "hidden"});
    assert.equal(await page.locator("#chamfer-edge-scope").count(), 0);
    assert.equal(await page.locator("#tool-panel .chamfer-guide").count(), 0);
    assert.ok(await page.locator("#apply").isDisabled());
    await pick([10, 0, 5], "edge");
    await ready();
    assert.ok(await page.locator("#chamfer-distance").isVisible());
    assert.ok(await page.locator("#chamfer-angle").isHidden());
    const grips=page.locator(".edge-grip");
    const drag=async(selector,points)=>{
      const [from,to]=await page.locator(selector).evaluate(async (node,points)=>{
        await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
        return points.map(([x,y])=>{
          const p=new DOMPoint(x,y).matrixTransform(node.getScreenCTM());return [p.x,p.y];
        });
      },points);
      await page.mouse.move(...from);await page.mouse.down();await page.mouse.move(...to,{steps:5});await page.mouse.up();await ready();
    };
    assert.equal(await grips.count(),1);
    await drag(".edge-grip .edge-axis",[[0,0],[0,-21]]);
    assert.ok(parseFloat(await page.locator("#chamfer-distance").inputValue())>1);
    await page.locator("#chamfer-canvas-distance").fill("1 mm");await ready();
    assert.equal(await page.locator("#chamfer-distance").inputValue(),"1 mm");
    await page.locator("#chamfer-mode").selectOption("distanceAngle");await ready();
    await drag(".chamfer-arc",[45,30].map(a=>[78*Math.cos(a*Math.PI/180),78*Math.sin(a*Math.PI/180)]));
    assert.equal(parseFloat(await page.locator("#chamfer-angle").inputValue()),30);
    assert.equal(await page.locator("#chamfer-canvas-angle").inputValue(),await page.locator("#chamfer-angle").inputValue());
    await page.locator("#chamfer-mode").selectOption("constantThroat");await ready();
    assert.equal(await grips.getAttribute("data-handle"),"chamfer-throat");
    await page.locator("#chamfer-mode").selectOption("twoDistances");
    assert.ok(await page.locator("#chamfer-distance2").isVisible());
    await ready();
    const original = await highlightedSide();
    const directions=()=>grips.locator(".edge-axis").evaluateAll(async axes=>{
      await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
      return axes.map(axis=>axis.getAttribute("transform"));
    });
    const initialDirections=await directions();
    assert.equal(initialDirections.length,2);
    assert.notEqual(...initialDirections);
    assert.ok(original.selected && original.visible, JSON.stringify(original));
    const flip = page.getByRole("button", {name: "Flip side", exact: true});
    const firstDistance = await page.locator("#chamfer-distance1").inputValue();
    const secondDistance = await page.locator("#chamfer-distance2").inputValue();
    await pick([10, 10, 5], "edge");
    await ready();
    assert.equal(await flip.count(), 1);
    assert.equal(await flip.evaluate(button => getComputedStyle(button).borderTopWidth), "1px");
    const selectedSides = () => page.evaluate(() => window.chamferViewport.selection
      .filter(item => item.kind === "face").map(item => item.ref.faceKey));
    const beforeFlip = await selectedSides();
    assert.equal(beforeFlip.length, 2);
    await flip.click();
    await ready();
    const afterFlip = await selectedSides();
    assert.equal(afterFlip.length, 2);
    afterFlip.forEach((face, index) => assert.notEqual(face, beforeFlip[index]));
    await pick([10, 0, 2], "edge", 2);
    await ready();
    assert.deepEqual(await selectedSides(), afterFlip);
    await pick([10, 10, 5], "edge");
    await ready();
    assert.equal(await flip.count(), 1);
    const flipped = await highlightedSide();
    assert.ok(flipped.selected && flipped.visible, JSON.stringify(flipped));
    assert.notEqual(flipped.selected, original.selected);
    assert.deepEqual(await directions(),initialDirections.reverse());
    assert.equal(await page.locator("#chamfer-distance1").inputValue(), firstDistance);
    assert.equal(await page.locator("#chamfer-distance2").inputValue(), secondDistance);
    await page.locator("#chamfer-mode").selectOption("throatWithPenetration");
    await ready();
    assert.ok(await page.locator("#chamfer-offset").isVisible());
    assert.deepEqual(await grips.evaluateAll(items=>items.map(item=>item.dataset.handle)),["chamfer-offset","chamfer-throat"]);
    await page.locator("#chamfer-mode").selectOption("twoDistances");
    await ready();
    assert.deepEqual(await highlightedSide(), flipped);
    await page.locator("#apply").click();
    const entry = page.getByRole("button", {name: "Chamfer 1 timeline feature"});
    await entry.waitFor();
    assert.ok(Math.abs(await run('return (await(await scene.bodies.get((await scene.bodies.all())[0].id)).properties()).volume.value;') - 990) < 1e-6);
    assert.equal(await run('const entry=(await scene.timeline.list()).find(e=>e.type==="chamfer");return (await scene.features.get(entry.id)).operation.inputs.edgeScope;'), "selectedEdges");
    await page.locator("#toggle-output").click();
    await entry.click({button: "right"});
    await page.getByRole("menuitem", {name: "Edit", exact: true}).click();
    await ready();
    assert.equal(await page.locator("#chamfer-mode").inputValue(), "twoDistances");
    assert.ok(await flip.isEnabled());
    assert.deepEqual(await highlightedSide(), flipped);
    await page.locator("#chamfer-distance1").fill("100 mm");
    await page.waitForFunction(() => document.querySelector("#chamfer-error").textContent.length > 0
      && document.querySelector("#progress").hidden);
    assert.ok(await page.locator("#apply").isDisabled());
    assert.ok(await flip.isEnabled());
    await page.locator("#chamfer-distance1").fill("3 mm");
    await ready();
    await page.locator("#cancel").click();
    await page.locator("#tool-panel").waitFor({state: "hidden"});
    assert.equal(await page.locator(".edge-grip,.edge-field").count(),0);
    assert.ok(Math.abs(await run('return (await(await scene.bodies.get((await scene.bodies.all())[0].id)).properties()).volume.value;') - 990) < 1e-6);
    const archive = await run(`const {scene}=await (${slotPlate.toString()})(core);
      const file=(await scene.save()).file.base64; await scene.close(); return file;`);
    await page.locator("#toggle-output").click();
    const chooser = page.waitForEvent("filechooser");
    await page.evaluate(() => document.getElementById("menu-upload").click());
    await (await chooser).setFiles({name:"chamfer-slot.pamatcad", mimeType:"application/octet-stream", buffer:Buffer.from(archive,"base64")});
    await page.waitForFunction(() => window.chamferViewport.bodies.children[0]?.proxy.edges.length === 24 && document.querySelector("#progress").hidden);
    await page.evaluate(() => {
      const view = window.chamferViewport;
      view.restoreView({...view.captureView(), position:[-45,-60,55], target:[0,0,2.5], span:55, zoom:1});
    });
    await chamfer.click();
    await page.locator("#chamfer-distance").fill("0.5 mm");
    await pick([-10.949952036,-2.5,5], "edge", 2);
    await ready();
    const rim = await page.evaluate(() => window.chamferViewport.selection.map(item => item.ref.edgeId));
    assert.equal(new Set(rim).size, 4);
    await pick([-7.949952036,4.054273483,5], "edge", 2);
    await ready();
    assert.deepEqual(await page.evaluate(() => window.chamferViewport.selection.map(item => item.ref.edgeId)), rim);
    await page.locator("#apply").click();
    await page.locator("#tool-panel").waitFor({state:"hidden"});
    assert.deepEqual(await run(`const entry=(await scene.timeline.list()).find(e=>e.type==="chamfer");
      const {edgeScope,edges}=(await scene.features.get(entry.id)).operation.inputs;
      return {edgeScope, ids:edges.map(e=>e.edge.edgeId)};`), {edgeScope:"selectedEdges",ids:rim});
    // Reopen the same contour with the older API scope and pick a different segment.
    await run(`const entry=(await scene.timeline.list()).find(e=>e.type==="chamfer");
      const {edges}= (await scene.features.get(entry.id)).operation.inputs;
      await core.solid.chamfer([edges[0]],{type:"equalDistance",distance:0.5},{editFeature:entry.id,edgeScope:"tangentChain"});`);
    await page.locator("#toggle-output").click();
    await page.locator(".timeline-feature").last().click({button:"right"});
    await page.getByRole("menuitem", {name:"Edit", exact:true}).click();
    await ready();
    await pick([-7.949952036,4.054273483,5], "edge", 2);
    await ready();
    assert.deepEqual(await page.evaluate(() => window.chamferViewport.selection.map(item => item.ref.edgeId)), [rim[0]]);
    await page.locator("#cancel").click();
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
    await server.close();
  }
}
