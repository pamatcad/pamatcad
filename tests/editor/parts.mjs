import assert from "node:assert/strict";

import { createRequire } from "node:module";
import { resolve } from "node:path";
const require = createRequire(resolve("apps/editor/package.json"));
const { createServer } = await import(require.resolve("vite"));

export async function testParts(browser) {
  const server = await createServer({root: resolve("apps/editor"), configFile: resolve("apps/editor/vite.config.ts"),
    mode: "web", server: {host: "127.0.0.1", port: 0, watch: null, hmr: false}, logLevel: "error"});
  await server.listen();
  const url = "http://127.0.0.1:" + server.httpServer.address().port;
  const page=await browser.newPage({viewport:{width:1800,height:1000}});
  const errors=[];
  page.on("pageerror",error=>errors.push(error.message));
  try {
    await page.goto(url);
    const command=name=>page.locator('[data-part-command="'+name+'"]');
    await page.waitForFunction(() => !document.querySelector('[data-part-command="create"]').disabled);
    await page.evaluate(async () => {
      const {Viewport} = await import("/src/viewport.ts");
      const original = Viewport.prototype.setBodies;
      Viewport.prototype.setBodies = function(...args) {
        window.partsViewport = this;
        return original.apply(this, args);
      };
    });
    const parts = page.getByRole("tab",{name:"Parts",exact:true});
    const tree = page.locator("#object-list");
    const apply = page.locator("#apply");
    const ready = () => page.waitForFunction(() => !document.querySelector("#apply")?.disabled && document.querySelector("#progress").hidden);
    const finish = async () => { await ready(); await apply.click(); await page.waitForFunction(() => document.querySelector("#tool-panel").hidden && document.querySelector("#progress").hidden); };
    const edit = async entry => { await entry.click({button:"right"}); await page.getByRole("menuitem",{name:"Edit",exact:true}).click(); await ready(); };
    const pickCube = async z => {
      const [x,y] = await page.evaluate(async z => {
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        const p = window.partsViewport.projectToClient([5,5,z]);
        const hit = document.elementFromPoint(p[0],p[1]);
        if (hit?.id !== "model-canvas") throw Error("Cube pick is covered by " + hit?.outerHTML.slice(0,160) + " at " + p);
        return [p[0],p[1]];
      }, z);
      await page.mouse.click(x,y);
    };
    for (const removed of ["activate", "edit", "instance"]) assert.equal(await command(removed).count(), 0);
    await command("create").click();
    assert.ok(await apply.isDisabled());
    await page.locator("#cancel").click();
    if(await page.locator("#output-dock").isHidden()) await page.locator("#toggle-output").click();
    await page.locator("#js").fill('await scene.construction.create({type:"offsetPlane",support:scene.construction.builtin.planes.xy,offset:30});const s=await scene.sketches.create(scene.construction.builtin.planes.xy);await s.primitives.add("rectangle",{from:[0,0],to:[10,10]});await s.complete();await core.solid.extrude(await s.regions.only(),{length1:10});');
    await page.locator("#js").press("Enter");
    await page.waitForFunction(()=>document.querySelectorAll(".timeline-feature").length===3 && !document.querySelector("#js").disabled);
    // Frame the fixture's full travel, including the Move handles above the raised cube.
    await page.evaluate(() => window.partsViewport.restoreView({
      mode: "orthographic", position: [40, -40, 50], target: [5, 5, 15],
      up: [0, 0, 1], span: 70, zoom: 1
    }));
    await page.locator("#bodies-tab").click();
    await tree.getByRole("button",{name:"Body 1",exact:true}).click();
    await page.locator("#pattern-move").click();
    await page.locator("#pattern-translateZ").fill("10 mm");
    await ready();
    await page.evaluate(() => {
      const solid = window.partsViewport.preview.children[0];
      window.movePreview = { solid, geometry: solid.geometry, edge: solid.children[0], matrix: [...solid.matrix.elements] };
    });
    await page.locator("#pattern-rotateY").fill("35 deg");
    await ready();
    assert.ok(await page.evaluate(() => {
      const current = window.partsViewport.preview.children[0], old = window.movePreview;
      current.updateMatrix();
      return current === old.solid && current.geometry === old.geometry && current.children[0] === old.edge &&
        current.matrix.elements.some((value, i) => value !== old.matrix[i]);
    }));
    await page.locator("#pattern-rotateY").fill("0 deg");
    await finish();
    await command("create").click();
    await page.locator("#part-name").fill("Bracket");
    await pickCube(20);
    await page.getByRole("button",{name:"Remove Body 1",exact:true}).waitFor();
    await finish();
    const source=tree.getByRole("button",{name:"Bracket · 1",exact:true});
    await source.waitFor();
    assert.equal(await source.getAttribute("aria-pressed"), "true");
    await page.locator("#bodies-tab").click();
    assert.equal(await tree.getByRole("button",{name:"Body 1",exact:true}).count(),0);
    const move=page.locator('.timeline-feature[data-icon="move"], .timeline-feature[data-icon="pattern-move"]');
    await edit(move.first());
    assert.match(await page.locator("#pattern-translateZ").inputValue(),/10/);
    await page.locator("#pattern-translateZ").fill("15 mm");
    await finish();
    const bottom = await page.evaluate(() => {
      const solid = window.partsViewport.bodies.children[0];
      solid.updateMatrixWorld(true);
      return Math.min(...solid.proxy.vertices.map(v => solid.localToWorld(solid.position.clone().set(...v.position)).z));
    });
    assert.ok(Math.abs(bottom - 15) < 1e-6, "replayed viewport bottom is Z=15, got " + bottom);
    await parts.click();
    await source.dblclick();
    const active = tree.getByRole("button",{name:"Bracket · 1 (active)",exact:true});
    await active.waitFor();
    assert.ok(await page.evaluate(() => window.partsViewport.bodies.children[0].userData.activePart &&
      window.partsViewport.sketchCurves.children.some(curve => curve.userData.dimmed)));
    await active.dblclick();
    await source.waitFor();
    await page.locator("#pattern-move").click();
    await page.locator("#pattern-copy").selectOption("instances");
    await pickCube(25);
    await ready();
    assert.match(await page.locator("#pick-source").textContent(),/Bracket/);
    const pivot = await page.evaluate(() => window.partsViewport.handles.group.children.find(g => g.userData.handle)?.userData.handle.origin);
    assert.deepEqual(pivot.map(v=>Math.round(v)), [5,5,20]);
    await page.locator("#pattern-duplicate").check();
    await page.locator("#pattern-translateZ").fill("2 mm");
    await finish();
    const second=tree.getByRole("button",{name:"Bracket · 2",exact:true});
    await second.waitFor();
    await edit(move.last());
    assert.match(await page.locator("#pattern-translateZ").inputValue(),/2/);
    assert.equal(await page.locator("#pattern-copy").inputValue(),"instances");
    assert.equal(await page.locator(".tool-move-access").count(),6);
    const handle=page.locator('.tool-move-access[data-handle="translateZ"]');
    const box=await handle.boundingBox();
    assert.ok(box);
    const x=box.x+box.width/2,y=box.y+box.height/2;
    await page.mouse.move(x,y);
    await page.mouse.down();
    await page.mouse.move(x,y-48,{steps:6});
    await page.mouse.up();
    await page.waitForFunction(()=>parseFloat(document.querySelector("#pattern-translateZ").value)!==2 && !document.querySelector("#apply").disabled);
    await page.locator("#cancel").click();
    await parts.click();
    await second.click({button:"right"});
    await page.getByRole("menuitem",{name:"Ground / Unground",exact:true}).click();
    const grounded = tree.getByRole("button",{name:"Bracket · 2 (grounded)",exact:true});
    await grounded.locator('img[title="Grounded"]').waitFor();
    await grounded.click({button:"right"});
    await page.getByRole("menuitem",{name:"Find in timeline"}).click();
    await page.getByRole("button",{name:"Show full timeline"}).click();
    await source.click();
    await page.locator("#pattern-mirror").click();
    await page.locator("#pick-plane").click();
    await page.getByRole("tab",{name:"Construction",exact:true}).click();
    await tree.getByRole("button",{name:"YZ plane",exact:true}).click();
    await page.waitForFunction(()=>!document.querySelector("#apply").disabled);
    await apply.click();
    await page.waitForFunction(()=>document.querySelector("#tool-panel").hidden);
    await parts.click();
    await tree.getByRole("button",{name:"Bracket · 3",exact:true}).waitFor();
    assert.equal(await page.locator('.timeline-feature[data-icon="pattern-mirror"]').count(),1);
    const third = tree.getByRole("treeitem", { name: "Bracket · 3", exact: true });
    await third.getByRole("button", { name: "Body 1", exact: true }).click({button: "right"});
    await page.getByRole("menuitem", {name: "Remove from Part"}).click();
    await page.waitForFunction(() => !document.querySelector('#object-list button[aria-label="Body 1"]') &&
      [...document.querySelectorAll(".timeline-feature")].at(-1)?.dataset.icon?.includes("transfer"));
    await page.getByRole("tab", {name: "Bodies", exact: true}).click();
    await tree.getByRole("button", {name: "Body 1", exact: true}).click({button: "right"});
    await page.getByRole("menuitem", {name: "Move to Part"}).click();
    const destination = page.getByRole("combobox", {name: "Move to Part"});
    const [instancePath] = await destination.selectOption({label: "Bracket · 2"});
    await page.getByRole("dialog").getByRole("button", {name: "Apply"}).click();
    await page.waitForFunction(() => document.querySelectorAll('.timeline-feature[data-icon*="transfer"]').length === 2);
    await page.locator('.timeline-feature[data-icon*="transfer"]').last().click({button: "right"});
    await page.getByRole("menuitem", {name: "Edit", exact: true}).click();
    assert.equal(await destination.inputValue(), instancePath);
    await page.getByRole("dialog").getByRole("button", {name: "Apply"}).click();
    await third.getByRole("button", {name: "Body 1", exact: true}).waitFor();
    await page.waitForFunction(() => document.querySelector("#progress").hidden && !document.querySelector("#js").disabled);
    await page.locator("#construction-tab").click();
    await command("create").click();
    const datum = tree.getByRole("button", {name: "Offset plane 1", exact:true});
    await datum.click();
    await page.locator("#sketches-tab").click();
    await tree.getByRole("button", {name:"Sketch 1", exact:true}).click();
    await page.locator("#part-name").fill("Datums");
    await finish();
    await tree.getByRole("treeitem", {name:"Datums · 1", exact:true}).getByRole("button", {name:"Sketch 1",exact:true}).waitFor();
    await page.locator("#sketches-tab").click();
    assert.equal(await tree.getByRole("button",{name:"Sketch 1",exact:true}).count(),0);
    await page.locator("#construction-tab").click();
    assert.equal(await datum.count(),0);
    const groupEntry = page.locator('.timeline-feature[data-icon="pattern-create"]').last();
    await edit(groupEntry);
    await page.getByRole("button",{name:"Remove Offset plane 1",exact:true}).click();
    await finish();
    await page.locator("#construction-tab").click();
    await datum.waitFor();
    const remove = page.getByRole("menuitem",{name:"Remove",exact:true});
    const removals = page.locator('.timeline-feature[data-icon="remove"]');
    await tree.getByRole("button",{name:"YZ plane",exact:true}).click({button:"right"});
    assert.equal(await remove.count(),0);
    await page.keyboard.press("Escape");
    await datum.click();
    await parts.click();
    const sketch = tree.getByRole("button",{name:"Sketch 1",exact:true});
    await sketch.click({modifiers:["Shift"]});
    await sketch.click({button:"right"});
    await remove.click();
    await removals.nth(1).waitFor();
    assert.equal(await sketch.count(),0);
    await page.locator("#construction-tab").click();
    assert.equal(await datum.count(),0);
    await parts.click();
    await third.getByRole("button",{name:"Bracket · 3",exact:true}).click({button:"right"});
    await remove.click();
    await removals.nth(2).waitFor();
    assert.equal(await tree.getByRole("button",{name:"Body 1",exact:true}).count(),2);
    await tree.getByRole("button",{name:"Body 1",exact:true}).first().click({button:"right"});
    await remove.click();
    await removals.nth(3).waitFor();
    assert.equal(await tree.getByRole("button",{name:"Body 1",exact:true}).count(),0);
    assert.deepEqual(errors,[]);
    console.log("Parts navigator, linked placement, gizmo drag, numeric timeline Edit, grounding, timeline search, Mirror and membership transfer through a chosen instance passed");
  } finally {await page.close(); await server.close();}
}
