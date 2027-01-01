import { clickSketchCommand } from "./ribbon.mjs";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

export async function testSketchPatterns(page) {
  await page.getByText("File",{exact:true}).click();await page.locator("#menu-new").click();
  await page.waitForFunction(() => document.querySelector("#new-sketch") && !document.querySelector("#new-sketch").disabled);
  await page.evaluate(async () => {
    const { SketchTool } = await import("/src/tools/sketch.ts"), start = SketchTool.prototype.start;
    const lifetime=new AbortController();
    window.patternCheck = { events: [], restore: () => { SketchTool.prototype.start = start; lifetime.abort(); } };
    document.querySelector("#model-canvas").addEventListener("dblclick",e=> { const t=window.patternCheck.tool;window.patternCheck.events.push({picks:t.viewport.sketchPicks(e),blocking:t.blocking,pending:t.pending,tool:t.tool}); },{capture:true,signal:lifetime.signal});
    SketchTool.prototype.start = function (...args) { window.patternCheck.tool = this; return start.apply(this, args); };
  });
  const idle = () => page.waitForFunction(() => { const t = window.patternCheck.tool; return t?.state && !t.pending && !t.updateRunning && !t.previewQueued && !t.creating && !t.viewport.renderPending; });
  const screen = xy => page.evaluate(xy => {
    const t = window.patternCheck.tool, v = t.viewport, f = t.state.frame, r = document.querySelector("#model-canvas").getBoundingClientRect(); v.renderFrame();
    const p = v.camera.position.clone().fromArray(f.origin).addScaledVector(v.camera.position.clone().fromArray(f.u), xy[0]).addScaledVector(v.camera.position.clone().fromArray(f.v), xy[1]).project(v.camera);
    return [r.x + (p.x + 1) * r.width / 2, r.y + (1 - p.y) * r.height / 2];
  }, xy);
  const click = async xy => { await page.mouse.click(...await screen(xy)); await idle(); };
  const grip = id => page.locator(`button[data-handle="${id}"]`);
  const drag = async (id, dx, dy) => {
    const r = await grip(id).boundingBox();
    assert.ok(r, id + " grip");
    const x = r.x + r.width/2, y = r.y + r.height/2;
    await page.mouse.move(x,y); await page.mouse.down();
    await page.mouse.move(x+dx,y+dy,{steps:4}); await page.mouse.up(); await idle();
  };
  const icon = () => page.evaluate(() => {
    const t = window.patternCheck.tool, v = t.viewport; v.renderFrame();
    const sprite = v.sketchDisplay.children.find(o => o.userData.pick?.kind === "pattern"), p = sprite.position.clone().project(v.camera), r = document.querySelector("#model-canvas").getBoundingClientRect();
    return [r.x + (p.x + 1) * r.width / 2, r.y + (1 - p.y) * r.height / 2];
  });
  try {
    await page.locator("#new-sketch").click();
    await page.evaluate(async () => { const t = window.patternCheck.tool; await t.setSupport(t.scene.construction.builtin.planes.xy); }); await idle();
    await page.evaluate(async () => {
      const t = window.patternCheck.tool, s = t.sketch;
      window.patternCheck.seed = await s.primitives.add("line", { from: [0,0], to: [4,0] });
      window.patternCheck.direction = await s.primitives.add("line", { from: [-5,-5], to: [5,-5], construction: true });
      await s.primitives.add("line", { from: [8,-5], to: [5,-5], construction: true });
      window.patternCheck.extra = await s.primitives.add("line", { from: [0,4], to: [4,4] });
      window.patternCheck.rectangle = await s.primitives.add("rectangle", { from: [-12,5], to: [-8,9] });
      await t.reload();
    }); await idle();
    for (const tool of ["gridPattern", "circularPattern", "alongLinePattern"]) {
      assert.equal(await page.locator(`#sketch-ribbon [data-tool="${tool}"]`).count(), 1);
      await clickSketchCommand(page, tool);
      assert.ok(await page.locator("#sketch-tool-icon svg").isVisible());
      await page.locator("#sketch-pattern-cancel").click(); await idle();
    }
    await click([2,0]);await clickSketchCommand(page, "gridPattern");
    assert.equal(await page.locator('[data-pattern-pick="sources"]').count(),0);
    await page.keyboard.down("Shift");await click([2,4]);await page.keyboard.up("Shift");
    assert.equal(await page.evaluate(()=>window.patternCheck.tool.patternControls.sources.length),2);
    await click([2,4]);assert.equal(await page.evaluate(()=>window.patternCheck.tool.patternControls.sources.length),1);
    await page.mouse.dblclick(...await screen([-10,5]));await idle();
    const connected=await page.evaluate(async()=>{const t=window.patternCheck.tool,{connectedSelection}=await import("/src/tools/sketch-constraints.ts");return [[...t.selected].sort(),[...connectedSelection(t.state,window.patternCheck.rectangle.lines[0].id)].sort()];});
    assert.deepEqual(connected[0],connected[1]);
    await click([2,0]);
    await page.locator('#pick-pattern-direction0').click();await click([8,0]);
    assert.equal(await page.evaluate(()=>window.patternCheck.tool.patternControls.parameters().directions[0].axis.id),await page.evaluate(()=>window.patternCheck.tool.scene.construction.builtin.axes.x.id));
    // The same shared selector also accepts navigator axes and sketch lines.
    await page.locator('#pick-pattern-direction0').click();await click([0,-5]);
    assert.equal(await page.evaluate(()=>window.patternCheck.tool.patternControls.parameters().directions[0].line.id),await page.evaluate(()=>window.patternCheck.direction.id));
    await page.locator('#pick-pattern-direction0').click();await page.locator('#construction-tab').click();
    const origin=page.locator('#object-list [role="treeitem"][aria-label="Origin"]');
    if(await origin.getAttribute('aria-expanded')==='false')await origin.locator(':scope > .scene-tree-row > .tree-expand').click();
    await page.locator('#object-list [role="treeitem"][aria-label="X axis"] .object-row').click();await idle();
    assert.equal(await page.locator('#pick-pattern-direction0 .extrude-pick-label').textContent(),'X axis');
    assert.equal(await page.locator("#pattern-result").textContent(), "3 new copies");
    const grid = "sketch-pattern-length-0-positive", canvasLength = page.locator("#pattern-canvas-length-0-positive");
    await drag(grid,60,0);
    assert.ok(parseFloat(await page.locator("#pattern-length-0-positive").inputValue()) > 10);
    await page.locator("#pattern-reverse-0").check(); await idle();
    assert.ok((await grip(grid).boundingBox()).x < (await screen([0,0]))[0]);
    await page.locator("#pattern-reverse-0").uncheck(); await idle();
    await page.locator("#pattern-distance-mode").selectOption("total"); await idle();
    await canvasLength.fill("15 * 2"); await canvasLength.press("Enter"); await idle();
    assert.equal(await page.locator("#pattern-result").textContent(),"3 new copies");
    assert.equal(await page.evaluate(()=>window.patternCheck.tool.editPreview.patterns[0].parameters.directions[0].positive.length.computed.value),30);
    await page.locator("#pattern-distance-mode").selectOption("spacing"); await idle();
    await canvasLength.fill("10"); await canvasLength.press("Enter"); await idle();
    assert.ok(await page.locator("#apply").isDisabled(), "Finish cannot commit an unfinished pattern");
    await page.locator("#sketch-action").click();await idle();
    assert.equal(await grip(grid).count(),0);
    await page.locator("#sketch-pattern-cancel").click();await idle();
    assert.equal(await page.evaluate(() => window.patternCheck.tool.state.patterns.length), 1);
    await click([12,0]);
    const selected = await page.evaluate(() => {
      const {tool:t,seed}=window.patternCheck, pattern=t.state.patterns[0], refs=pattern.instances[0].entities;
      return {selected:[...t.selected],id:pattern.id,line:refs[seed.id].id,end:refs[seed.points[1].id].id,all:Object.values(refs).map(r=>r.id).sort(),highlight:t.options.patternHighlight};
    });
    assert.deepEqual(selected.selected,[selected.line]);assert.equal(selected.highlight,undefined);
    assert.equal(await page.evaluate(()=>window.patternCheck.tool.constraintState("fix")),"invalid");
    const before = await page.evaluate(() => window.patternCheck.tool.state.entities);
    const out = await screen([12,0]);await page.mouse.move(...out);await page.mouse.down();await page.mouse.move(out[0]+25,out[1]+20,{steps:3});await page.mouse.up();await idle();
    assert.deepEqual(await page.evaluate(() => window.patternCheck.tool.state.entities),before);
    await page.mouse.dblclick(...await screen([12,0]));await idle();assert.equal(await page.evaluate(() => window.patternCheck.tool.tool),"select");
    assert.deepEqual(await page.evaluate(()=>[...window.patternCheck.tool.selected].sort()),selected.all);
    for (const construction of [true,false]) {
      await page.locator('#sketch-construction button[data-construction="'+construction+'"]').click();await idle();
      const changed=await page.evaluate(()=>window.patternCheck.tool.state.entities.filter(e=>e.construction).map(e=>e.reference.id));
      assert.deepEqual(changed.filter(id=>selected.all.includes(id)).sort(),construction?selected.all:[]);
    }
    await click([12,0]);await page.keyboard.down("Shift");await click([2,4]);await page.keyboard.up("Shift");
    await clickSketchCommand(page,"parallel","constraint");await idle();
    const parallel=await page.evaluate(id=>window.patternCheck.tool.state.constraints.find(c=>c.kind==="parallel"&&c.parameters.curves.some(r=>r.id===id)),selected.line);
    assert.ok(parallel);
    await page.keyboard.press("Escape");await idle();
    await clickSketchCommand(page,"coincident","constraint");await click([14,0]);await click([4,4]);
    const coincident=await page.evaluate(id=>window.patternCheck.tool.state.constraints.find(c=>c.kind==="coincident"&&c.parameters.points.some(r=>r.id===id)),selected.end);
    assert.ok(coincident);
    await page.keyboard.press("Escape");await idle();
    await page.evaluate(async ids=>{const t=window.patternCheck.tool;await t.sketch.remove(ids);await t.reload();},[parallel.id,coincident.id]);await idle();
    await page.mouse.click(...await icon());await idle();
    const colors = await page.evaluate(async () => {
      const t=window.patternCheck.tool, {editorTheme}=await import("/src/theme.ts");
      const input=t.viewport.sketchDisplay.children.find(o=>o.isLineSegments2&&o.userData.pick?.id===window.patternCheck.seed.id);
      const output=t.viewport.sketchDisplay.children.find(o=>o.isLineSegments2&&o.userData.pick?.id===t.state.patterns[0].instances[0].entities[window.patternCheck.seed.id].id);
      return {input:input.material.color.getHexString(),output:output.material.color.getHexString(),highlight:t.options.patternHighlight};
    });assert.equal(colors.highlight,selected.id);assert.equal(colors.input,"315e8b");assert.equal(colors.output,"45678b");
    const hidden=await page.evaluate(()=>{
      const t=window.patternCheck.tool;t.options.lines=false;t.options.points=false;t.options.constraints=false;t.display();
      const children=t.viewport.sketchDisplay.children;
      return {icon:children.some(o=>o.userData.pick?.kind==="pattern"),input:children.some(o=>o.isPoints&&o.userData.pick?.id===window.patternCheck.seed.points[1].id),output:children.some(o=>o.isPoints&&o.userData.pick?.id===t.state.patterns[0].instances[0].entities[window.patternCheck.seed.points[1].id].id)};
    });assert.deepEqual(hidden,{icon:true,input:true,output:true});
    await click([14,0]);assert.deepEqual(await page.evaluate(()=>{const t=window.patternCheck.tool;return {selected:[...t.selected],highlight:t.options.patternHighlight,geometry:t.viewport.sketchDisplay.children.some(o=>o.userData.pick?.kind==="geometry")};}),{selected:[selected.end],highlight:undefined,geometry:false});
    await page.evaluate(()=>{const t=window.patternCheck.tool;t.options.lines=true;t.options.points=true;t.options.constraints=true;t.display();});await idle();
    await page.mouse.dblclick(...await icon());await idle();assert.equal(await page.evaluate(() => window.patternCheck.tool.tool),"gridPattern",JSON.stringify(await page.evaluate(()=>window.patternCheck.events)));
    assert.ok(await canvasLength.isVisible());
    await page.locator("#pattern-count-0-positive").fill("2");await idle();assert.equal(await page.locator("#pattern-result").textContent(),"2 new copies");
    assert.equal(await page.evaluate(() => window.patternCheck.tool.state.patterns[0].generatedCount),3);
    await page.locator("#sketch-pattern-cancel").click();await idle();assert.equal(await page.evaluate(() => window.patternCheck.tool.state.patterns[0].generatedCount),3);
    await page.mouse.dblclick(...await icon()); await idle();
    await page.locator("#pattern-count-0-positive").fill("1 - 1"); await idle();
    assert.equal(await page.locator("#pattern-result").textContent(),"0 new copies");
    await page.locator("#sketch-action").click(); await idle();
    assert.equal(await page.evaluate(() => window.patternCheck.tool.state.patterns[0].generatedCount),0);
    await page.mouse.dblclick(...await icon());await idle();await page.locator("#pattern-count-0-positive").fill("2");await idle();await page.locator("#sketch-action").click();await idle();
    assert.equal(await page.evaluate(() => window.patternCheck.tool.state.patterns[0].generatedCount),2);
    await page.mouse.click(...await icon());await page.keyboard.press("Delete");await idle();assert.equal(await page.evaluate(() => window.patternCheck.tool.state.patterns.length),0);
    await clickSketchCommand(page, "circularPattern");await click([2,0]);
    await page.locator('#pick-pattern-center').click();await click([0,0]);
    await page.locator("#pattern-count").fill("1"); await idle();
    await grip("pattern-count").press("ArrowDown"); await idle();
    assert.equal(await page.locator("#pattern-result").textContent(),"0 new copies");
    await page.locator("#pattern-count").fill("3"); await idle();
    await grip("pattern-count").press("ArrowUp"); await idle();
    assert.equal(await page.locator("#pattern-result").textContent(),"4 new copies");
    await drag("pattern-count",65,0);
    assert.ok(Number(await page.locator("#pattern-count").inputValue()) > 4);
    await page.locator("#pattern-circular-mode").selectOption("partial");await page.locator("#pattern-count").fill("3");await idle();
    await drag("pattern-start",0,75);
    assert.ok(parseFloat(await page.locator("#pattern-start").inputValue()) < 0);
    await page.locator("#pattern-canvas-end").fill("-90"); await idle();
    assert.equal(await page.locator("#pattern-result").textContent(),"3 new copies");
    await page.locator("#pattern-canvas-start").fill("0"); await page.locator("#pattern-canvas-end").fill("90"); await idle();
    assert.equal(await page.locator("#pattern-result").textContent(),"2 new copies");
    await page.locator("#sketch-action").click();await idle();await page.locator("#sketch-pattern-cancel").click();await idle();
    await page.mouse.dblclick(...await icon());await idle();assert.equal(await page.locator("#pattern-circular-mode").inputValue(),"partial");
    await page.locator("#pattern-count").fill("1");await idle();assert.ok(await page.locator("#pattern-end").isDisabled());
    assert.equal(await grip("pattern-end").count(),0); assert.ok(await grip("pattern-start").isVisible());
    assert.equal(await grip("pattern-start").locator("span").count(),1,"The single start grip owns the ring's zero marker");
    await drag("pattern-start",0,-60); assert.equal(await page.locator("#pattern-result").textContent(),"1 new copy");
    await page.locator("#sketch-pattern-cancel").click();await idle();await page.mouse.click(...await icon());await page.keyboard.press("Delete");await idle();
    await clickSketchCommand(page, "alongLinePattern");await click([2,0]);
    await page.locator("#pattern-count").fill("3"); await idle();
    await page.locator('#pick-pattern-path').click();
    await page.mouse.dblclick(...await screen([0,-5])); await idle();
    assert.deepEqual(await page.evaluate(() => {
      const { tool, seed, direction } = window.patternCheck, p = tool.patternControls.parameters();
      return [p.path.length, p.path[0].id === direction.curves[0].id, p.sources[0].id === seed.curves[0].id];
    }), [2, true, true]);
    await click([6.5,-5]);
    assert.ok(await page.locator("#sketch-action").isDisabled());
    await drag("pattern-distance",-10,0);
    assert.ok(await page.locator("#sketch-action").isEnabled());
    await page.locator("#pattern-count").fill("2");await page.locator("#pattern-distance").fill("4");await page.locator("#pattern-orientation").selectOption("tangent");await page.locator("#pattern-path-reverse").check();await idle();
    await drag("pattern-distance",12,0);
    assert.ok(parseFloat(await page.locator("#pattern-distance").inputValue()) < 4);
    await page.locator("#pattern-canvas-distance").fill("4"); await idle();
    assert.equal(await page.locator("#pattern-result").textContent(),"2 new copies");await page.locator("#sketch-action").click();await idle();
    const path=await page.evaluate(()=>window.patternCheck.tool.state.patterns[0].parameters);assert.equal(path.type,"alongLine");assert.equal(path.orientation,"tangent");assert.equal(path.reverse,true);
    await page.locator("#sketch-pattern-cancel").click();await idle();await page.mouse.click(...await icon());await page.keyboard.press("Delete");await idle();
    // Narrow panels retain all controls without horizontal scrolling.
    await page.setViewportSize({width:1280,height:840});
    // Let the ribbon's ResizeObserver move commands into overflow before picking.
    await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))));
    await clickSketchCommand(page, "gridPattern");await click([2,0]);
    await page.locator("#pattern-dimensions").selectOption("2");
    for(const [i,axis] of [[0,"X"],[1,"Y"]]){
      await page.locator(`#pick-pattern-direction${i}`).click();
      await page.locator(`#object-list [role="treeitem"][aria-label="${axis} axis"] .object-row`).click();await idle();
      await page.locator(`#pattern-side-${i}`).selectOption("twoSided");
      for(const side of ["positive","negative"])await page.locator(`#pattern-count-${i}-${side}`).fill("1");
    }
    await page.evaluate(()=>window.patternCheck.tool.scene.parameters.add({name:"pattern_pitch",unit:"mm",formula:"20"}));
    const spacing=page.locator('#pattern-length-1-negative');await spacing.fill('pattern_pitch / 2');await idle();await spacing.press('Enter');await idle();
    assert.equal(await page.locator('#pattern-result').textContent(),'8 new copies');
    const sides = page.locator('button[data-handle^="sketch-pattern-length-"]');
    assert.equal(await sides.count(),4);
    await page.locator("#pattern-count-0-negative").fill("0"); await idle();
    assert.equal(await sides.count(),3);
    await page.locator("#pattern-count-0-negative").fill("1"); await idle();
    await page.locator("#pattern-canvas-length-1-negative").focus();
    assert.equal(await page.locator("#pattern-canvas-length-1-negative").inputValue(),"pattern_pitch / 2");
    await spacing.focus();assert.equal(await spacing.inputValue(),'pattern_pitch / 2');
    assert.equal(await spacing.evaluate(e=>e.value.slice(e.selectionStart,e.selectionEnd)),'pattern_pitch / 2');
    assert.ok(await page.locator("#sketch-pattern-controls").evaluate(e => e.scrollWidth <= e.clientWidth));
    assert.ok(await page.locator('#sketch-pattern-controls').evaluate(e=>[...e.querySelectorAll('textarea')].filter(f=>f.getClientRects().length).every(f=>{const a=f.getBoundingClientRect(),b=f.parentElement.getBoundingClientRect();return a.left>=b.left&&a.right<=b.right+.5&&a.height>=30;})));
    const actions=await page.locator('#sketch-pattern-actions').evaluate(e=>{const r=e.getBoundingClientRect();return {visible:r.top>=0&&r.bottom<=innerHeight,buttons:[...e.querySelectorAll('button')].map(b=>({h:b.getBoundingClientRect().height,border:getComputedStyle(b).borderTopStyle}))};});
    assert.equal(actions.visible,true);assert.ok(actions.buttons.every(b=>b.h>=32&&b.border==='solid'));
    await page.locator('#pattern-direction-0').scrollIntoViewIfNeeded();
    if(process.env.PAMATCAD_SCREENSHOT)await page.screenshot({path:process.env.PAMATCAD_SCREENSHOT.replace('.png','-first.png')});
    await spacing.scrollIntoViewIfNeeded();
    if(process.env.PAMATCAD_SCREENSHOT) await page.screenshot({path:process.env.PAMATCAD_SCREENSHOT});
    await page.locator("#sketch-pattern-cancel").click();await idle();
    assert.equal(await sides.count(),0);
    await page.evaluate(async () => {
      const t=window.patternCheck.tool, s=t.sketch, arc=await s.primitives.add("arc",{center:[0,0],radius:12,start:180,end:0,construction:true});
      await t.reload(); t.selected=new Set([window.patternCheck.seed.id]); t.choose("alongLinePattern");
      const controls=t.patternControls; controls.refs.path=[arc.curves[0]]; controls.changed();
    }); await idle();
    await page.locator("#pattern-distance-mode").selectOption("total");
    await page.locator("#pattern-path-reverse").uncheck(); await idle();
    const cx=(await screen([0,0]))[0];
    assert.ok((await grip("pattern-distance").boundingBox()).x < cx);
    await page.locator("#pattern-path-reverse").check(); await idle();
    assert.ok((await grip("pattern-distance").boundingBox()).x > cx);
    await page.locator("#sketch-pattern-cancel").click(); await idle();
    assert.equal(await grip("pattern-distance").count(),0);
    const touching=await page.evaluate(async()=>{
      const {tool:t,rectangle}=window.patternCheck;
      const pattern=await t.sketch.patterns.add({type:"grid",sources:rectangle.lines,mode:"spacing",
        directions:[{axis:t.scene.construction.builtin.axes.x,mode:"oneSided",positive:{count:2,length:4}}]});
      await t.reload();
      return pattern.instances.map(i=>Object.values(i.entities).map(r=>r.id).sort());
    });await idle();
    await page.mouse.dblclick(...await screen([-6,9]));await idle();
    assert.deepEqual(await page.evaluate(()=>[...window.patternCheck.tool.selected].sort()),touching[0]);
    await page.locator('#sketch-construction button[data-construction="true"]').click();await idle();
    const guides=await page.evaluate(()=>window.patternCheck.tool.state.entities.filter(e=>e.construction).map(e=>e.reference.id));
    assert.ok(touching[0].every(id=>guides.includes(id)) && touching[1].every(id=>!guides.includes(id)));
    console.log("Sketch pattern previews, editing, constraint picks, isolated construction overrides and deletion passed");
  } finally { await page.evaluate(() => window.patternCheck.restore()); }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const require = createRequire(new URL("../../apps/editor/package.json", import.meta.url));
  const { createServer } = await import(require.resolve("vite")), { chromium } = await import("playwright-core");
  const server = await createServer({ root: resolve("apps/editor"), configFile: resolve("apps/editor/vite.config.ts"), mode: "web", server: { host: "127.0.0.1", port: 0, watch: null, hmr: false }, logLevel: "error" });
  await server.listen(); let browser;
  try {
    browser = await chromium.launch({ channel: process.env.CHROME_BIN ? undefined : "chrome", executablePath: process.env.CHROME_BIN, args: ["--enable-unsafe-swiftshader"] });
    const page = await browser.newPage({ viewport: { width: 1600, height: 1000 } });
    const errors=[];page.on("pageerror",e=>errors.push(e.message));
    await page.goto(server.resolvedUrls.local[0]);await testSketchPatterns(page);assert.deepEqual(errors,[]);
  } finally { await browser?.close(); await server.close(); }
}
