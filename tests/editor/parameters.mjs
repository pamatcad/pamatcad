import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { join } from "node:path";

export async function testParameters(page) {
  const idle=()=>page.waitForFunction(()=>document.querySelector("#progress").hidden);
  const script=async source=>{await page.evaluate(source=>{document.querySelector("#js").value=source;document.querySelector("#console-form").requestSubmit();},source);await idle();};
  await page.evaluate(()=>document.querySelector("#menu-new").click());await idle();
  const dialog=page.locator("#parameters-dialog"), apply=dialog.getByRole("button",{name:"Apply",exact:true});
  const open=async()=>{await page.locator("#parameters").click();await dialog.waitFor();await page.waitForFunction(()=>document.querySelector('#parameters-dialog tbody input')||document.querySelector('#parameters-dialog [data-action="add"]')&&!document.querySelector('#parameters-dialog [data-action="add"]').disabled);};
  const commit=async()=>{await apply.click();await dialog.waitFor({state:"hidden"});await idle();};
  await open();await dialog.getByRole("button",{name:"Add parameter",exact:true}).click();
  await dialog.getByLabel("Parameter 1 name",{exact:true}).hover();
  await page.waitForFunction(()=>{const tip=document.querySelector('#ui-tooltip');return tip&&!tip.hidden&&tip.closest('#parameters-dialog')&&tip.querySelector('.ui-tooltip-name').textContent==='Parameter name';});
  assert.equal(await page.locator("#ui-tooltip").count(),1,"Dialog and tools share one tooltip");
  await dialog.getByLabel("Parameter 1 name",{exact:true}).fill("height");await dialog.getByLabel("Parameter 1 formula",{exact:true}).fill("10");
  await page.waitForFunction(()=>document.querySelector('#parameters-dialog output')?.textContent==="10 mm");
  assert.equal(await dialog.locator(".parameter-table-scroll").evaluate(e=>e.scrollWidth<=e.clientWidth),true,"All parameter columns fit at desktop width");
  await dialog.getByRole("button",{name:"Cancel",exact:true}).click();
  await open();assert.equal(await dialog.locator("tbody tr").count(),0);
  await dialog.getByRole("button",{name:"Add parameter",exact:true}).click();await dialog.getByLabel("Parameter 1 name",{exact:true}).fill("height");await dialog.getByLabel("Parameter 1 formula",{exact:true}).fill("10");await commit();
  await script(`const s=await scene.sketches.create(scene.construction.builtin.planes.xy);const r=await s.primitives.add("rectangle",{from:[0,0],to:[10,10]});await s.dimensions.add("length",{line:r.lines[0],mode:"driving",value:"parameters[height]"});await s.dimensions.add("length",{line:r.lines[1],mode:"driving",value:10});await s.complete();await core.solid.extrude(await s.regions.only(),{length1:"parameters[height]"});`);
  await open();await dialog.getByRole("button",{name:"Highlight",exact:true}).click();await page.waitForFunction(()=>document.querySelectorAll('#features .timeline-related').length===2);
  await dialog.getByLabel("Parameter 1 name",{exact:true}).fill("depth");await commit();
  await script(`return (await scene.parameters.list()).parameters[0].name`);assert.equal(await page.locator("#console-output > :last-child").textContent(),"depth");
  await open();await dialog.getByLabel("Parameter 1 formula",{exact:true}).fill("2 deg");
  await page.waitForFunction(()=>!document.querySelector('#parameters-dialog .parameter-error').hidden);assert.equal(await apply.isDisabled(),true);
  await dialog.getByRole("button",{name:"Cancel",exact:true}).click();
  // Sketch editing keeps Configuration available and preserves draft geometry.
  await page.locator("#features .timeline-feature").first().dblclick();await page.waitForFunction(()=>document.querySelector('#sketch-name')||document.querySelector('[data-tool="line"]')&&!document.querySelector('[data-tool="line"]').disabled);await idle();
  assert.equal(await page.locator("#workbench").getAttribute("value"),"sketch");assert.equal(await page.locator("#configuration-ribbon").isVisible(),true);
  await open();assert.equal(await dialog.getByLabel("Parameter 1 formula",{exact:true}).isEnabled(),true);
  await dialog.getByLabel("Parameter 1 formula",{exact:true}).fill("20");await commit();
  assert.equal(await page.getByRole("button",{name:"Finish sketch",exact:true}).isVisible(),true);
  await page.locator("#cancel").click();await idle();
  await script(`return (await (await scene.bodies.get((await scene.bodies.all())[0].id)).properties()).volume.value`);
  assert.ok(Math.abs(Number(await page.locator("#console-output > :last-child").textContent())-4000)<1e-6);
  // Solid tools allow inspection but lock parameter edits.
  await page.locator("#features .timeline-feature").nth(1).click({button:"right"});await page.getByRole("menuitem",{name:"Edit",exact:true}).click();await idle();
  await open();assert.equal(await dialog.getByLabel("Parameter 1 formula",{exact:true}).isDisabled(),true);assert.equal(await dialog.getByRole("button",{name:"Add parameter",exact:true}).isDisabled(),true);assert.equal(await dialog.locator(".parameter-lock").isVisible(),true);
  await dialog.getByRole("button",{name:"Cancel",exact:true}).click();await page.locator("#cancel").click();await idle();
  await open();await page.screenshot({path:join(tmpdir(),"pamatcad-parameters-table.png")});await dialog.getByRole("button",{name:"Remove",exact:true}).click();await dialog.locator(".parameter-removals").waitFor();assert.equal(await apply.isDisabled(),true);assert.match(await dialog.locator(".parameter-removals").textContent(),/20 mm/);
  await page.screenshot({path:join(tmpdir(),"pamatcad-parameters.png")});
  await dialog.getByRole("checkbox").check();await commit();
  await script(`return (await (await scene.bodies.get((await scene.bodies.all())[0].id)).properties()).volume.value`);assert.ok(Math.abs(Number(await page.locator("#console-output > :last-child").textContent())-4000)<1e-6);
  await open();assert.equal(await dialog.locator("tbody tr").count(),0);await dialog.getByRole("button",{name:"Cancel",exact:true}).click();
  await page.evaluate(()=>document.querySelector("#menu-new").click());await idle();await open();assert.equal(await dialog.locator("tbody tr").count(),0);await dialog.getByRole("button",{name:"Cancel",exact:true}).click();
  console.log("Parameters: shared ribbon, draft preview/Cancel, Apply, errors, rename, timeline highlighting, sketch editing, Extrude lock, removal and geometry preservation passed");
  await testParameterAutocomplete(page);
}

export async function testParameterAutocomplete(page) {
  const idle=()=>page.waitForFunction(()=>document.querySelector("#progress").hidden);
  const script=async source=>{await page.evaluate(source=>{document.querySelector("#js").value=source;document.querySelector("#console-form").requestSubmit();},source);await idle();};
  const dialog=page.locator("#parameters-dialog"), suggestions=page.getByRole("listbox",{name:"Parameter suggestions"});
  const open=async()=>{await page.locator("#parameters").click();await dialog.waitFor();await page.waitForFunction(()=>!document.querySelector('#parameters-dialog [data-action="add"]').disabled);};
  const commit=async()=>{await dialog.getByRole("button",{name:"Apply",exact:true}).click();await dialog.waitFor({state:"hidden"});await idle();};
  await open();
  for(const [index,name] of ["wall","wall_width","total","panel_width_dimension"].entries()){
    await dialog.getByRole("button",{name:"Add parameter",exact:true}).click();
    await dialog.getByLabel(`Parameter ${index+1} name`,{exact:true}).fill(name);
    await dialog.getByLabel(`Parameter ${index+1} formula`,{exact:true}).fill(String(index+2));
    await page.waitForFunction(({index,value})=>document.querySelectorAll('#parameters-dialog output')[index]?.textContent===`${value} mm`,{index,value:index+2});
  }
  const formula=dialog.getByLabel("Parameter 3 formula",{exact:true});
  const layout=field=>field.evaluate(e=>{const c=getComputedStyle(e),r=e.getBoundingClientRect();const canvas=document.createElement("canvas"),context=canvas.getContext("2d");context.font=c.font;return {tag:e.tagName,rows:e.rows,width:r.width,height:r.height,character:context.measureText("0").width,scrollWidth:e.scrollWidth,clientWidth:e.clientWidth};});
  const heights=[];
  for(const length of [40,41,80,81]){
    const expression=("1"+"+0".repeat(Math.floor((length-1)/2))).padEnd(length);
    await formula.fill(expression);
    await page.waitForFunction(()=>document.querySelectorAll('#parameters-dialog output')[2]?.textContent==="1 mm");
    const size=await layout(formula);assert.equal(size.tag,"TEXTAREA");assert.equal(size.rows,Math.ceil(length/40));heights.push(size.height);
    assert.equal(await formula.inputValue(),expression,"Visual wrapping preserves the exact formula");
    assert.ok(size.scrollWidth<=size.clientWidth,"Multiline text wraps without horizontal scrolling");
  }
  assert.ok(heights[1]>heights[0]&&heights[3]>heights[2],"Each 40-character boundary adds a row");
  await formula.fill("wall_width");
  const namedSize=await layout(formula);assert.equal(namedSize.rows,1);assert.ok(namedSize.width>=namedSize.character*30,"Width fits three copies of the longest referenced name");
  await formula.fill("wall");const shortSize=await layout(formula);assert.ok(shortSize.width<namedSize.width,"Unused longer parameters do not keep the field wide");
  assert.ok(shortSize.height<heights[3],"Deleting text shrinks the field");
  await formula.fill("panel_width_dimension");const longNameSize=await layout(formula);
  assert.ok(longNameSize.width>=longNameSize.character*63,"The dialog accommodates three copies of a long name");
  assert.equal(longNameSize.rows,1,"A wide parameter name alone stays single-line");
  await formula.fill("if(not panel_width_dimension > 2, 3, 5)");
  assert.equal((await layout(formula)).width, longNameSize.width);
  await formula.fill("wa");await suggestions.waitFor();
  assert.deepEqual(await suggestions.getByRole("option").allTextContents(),["wall2 mm","wall_width3 mm"]);
  const popup=await suggestions.evaluate(e=>({width:e.getBoundingClientRect().width,font:getComputedStyle(e).fontSize,shadow:getComputedStyle(e).boxShadow,row:e.firstElementChild.getBoundingClientRect().height}));
  assert.ok(popup.width<280);assert.equal(popup.font,"12px");assert.notEqual(popup.shadow,"none");assert.equal(popup.shadow,await page.locator(".ribbon").first().evaluate(e=>getComputedStyle(e).boxShadow));assert.equal(popup.row,24);
  await page.screenshot({path:join(tmpdir(),"pamatcad-parameter-autocomplete.png")});
  await formula.press("ArrowDown");await formula.press("Tab");assert.equal(await formula.inputValue(),"wall_width");
  assert.equal(await formula.evaluate(e=>document.activeElement===e),true);
  await formula.fill("wall_width + wa");await suggestions.waitFor();await formula.press("Enter");
  assert.equal(await formula.inputValue(),"wall_width + wall");assert.equal(await dialog.isVisible(),true,"Enter completion does not apply the dialog");
  for (const start of ["if(wall_width > ", "if(wall > 0 and ", "if(not ", "if(wall > 0, ", "if(wall > 0, wall_width, "]) {
    await formula.fill(start + "wa");await suggestions.waitFor();await formula.press("Tab");
    assert.equal(await formula.inputValue(), start + "wall");
  }
  await formula.fill("if(wall_width > wall, wall_width, wall)");
  await page.waitForFunction(()=>document.querySelectorAll('#parameters-dialog output')[2]?.textContent==="3 mm");
  const prefix="wall_width + ".repeat(4);
  await formula.fill(prefix+"wa");await suggestions.waitFor();await formula.press("Enter");
  assert.equal(await formula.inputValue(),prefix+"wall");assert.ok((await layout(formula)).rows>1);
  assert.equal(await formula.evaluate(e=>e.selectionStart),prefix.length+4,"Multiline completion keeps the caret after the inserted name");
  await formula.fill("idth");await suggestions.waitFor();
  assert.deepEqual(await suggestions.getByRole("option").allTextContents(),["panel_width_dimension5 mm","wall_width3 mm"]);
  await formula.press("ArrowDown");await formula.press("Enter");assert.equal(await formula.inputValue(),"wall_width");
  await formula.fill("wa");await suggestions.waitFor();await formula.press("Escape");assert.equal(await suggestions.count(),0);assert.equal(await dialog.isVisible(),true);
  await formula.fill("wa + 1 mm");await formula.evaluate(e=>e.setSelectionRange(0,2));await formula.press("Control+Space");await suggestions.waitFor();
  await formula.press("ArrowDown");await formula.press("ArrowDown");await formula.press("Tab");assert.equal(await formula.inputValue(),"wall_width + 1 mm");
  for(const expression of ["2 mm","1e-3 mm","parameters[wa"]){await formula.fill(expression);assert.equal(await suggestions.count(),0,`No completion inside ${expression}`);}
  await formula.fill("wa * 2 + 1 mm");
  await formula.evaluate(e=>{e.setSelectionRange(2,2);e.dispatchEvent(new Event("input",{bubbles:true}));});
  await suggestions.waitFor();await suggestions.getByRole("option").filter({hasText:/^wall2 mm$/}).click();
  assert.equal(await formula.inputValue(),"wall * 2 + 1 mm");assert.equal(await formula.evaluate(e=>document.activeElement===e),true);
  await dialog.getByLabel("Parameter 3 name",{exact:true}).fill("Total");
  await page.waitForFunction(()=>document.querySelector('#parameters-dialog .parameter-error').textContent.includes("names must match"));
  assert.equal(await dialog.getByRole("button",{name:"Apply",exact:true}).isDisabled(),true);
  await dialog.getByLabel("Parameter 3 name",{exact:true}).fill("total");await commit();
  await open();const totalRow=await dialog.locator("tbody tr").evaluateAll(rows=>rows.findIndex(row=>row.querySelector("input").value==="total"));
  const loaded=dialog.getByLabel(`Parameter ${totalRow+1} formula`,{exact:true});
  const savedFormula="wall * 2 + 1 mm"+" + 0 mm".repeat(10);
  await loaded.fill(savedFormula);await commit();await open();
  assert.equal(await loaded.inputValue(),savedFormula);assert.equal((await layout(loaded)).rows,Math.ceil(savedFormula.length/40));
  await loaded.click();
  assert.equal(await loaded.evaluate(e=>e.value.slice(e.selectionStart,e.selectionEnd)),savedFormula);
  await page.screenshot({path:join(tmpdir(),"pamatcad-adaptive-parameters.png")});
  await dialog.getByRole("button",{name:"Cancel",exact:true}).click();
  await script(`const s=await scene.sketches.create(scene.construction.builtin.planes.xy);const r=await s.primitives.add("rectangle",{from:[0,0],to:[20,10]});await s.dimensions.add("length",{line:r.lines[0],mode:"driving",value:20});await s.complete();await core.solid.extrude(await s.regions.only(),{length1:"total"});`);
  await page.locator("#features .timeline-feature").nth(1).click({button:"right"});await page.getByRole("menuitem",{name:"Edit",exact:true}).click();await idle();
  const length=page.locator("#length");await length.fill("wa");await suggestions.waitFor();await length.press("ArrowDown");await length.press("Enter");
  assert.equal(await length.inputValue(),"wall_width");assert.equal(await page.locator("#cancel").isVisible(),true,"Enter completion does not apply Extrude");
  const extrudeSize=await layout(length);assert.ok(extrudeSize.width>=extrudeSize.character*30,"Extrude accommodates the parameter name width");
  const originalViewport=page.viewportSize();
  await page.setViewportSize({width:820,height:700});await length.fill("panel_width_dimension");
  await page.waitForFunction(()=>{const field=document.querySelector('#length').getBoundingClientRect(),canvas=document.querySelector('#model-canvas').getBoundingClientRect();return field.x>=canvas.x&&field.right<=canvas.right;});
  await page.setViewportSize(originalViewport);
  await length.fill(savedFormula);assert.equal((await layout(length)).rows,Math.ceil(savedFormula.length/40));
  await page.screenshot({path:join(tmpdir(),"pamatcad-adaptive-extrude.png")});
  await length.fill("wa");await suggestions.waitFor();await length.press("Escape");assert.equal(await suggestions.count(),0);assert.equal(await length.isVisible(),true);
  await length.fill("wall_width");await page.locator("#cancel").click();await idle();
  await open();const wallRow=await dialog.locator("tbody tr").evaluateAll(rows=>rows.findIndex(row=>row.querySelector("input").value==="wall"));
  await dialog.getByLabel(`Parameter ${wallRow+1} name`,{exact:true}).fill("thickness");await commit();
  // Capture the real sketch tool to open its existing inline dimension editor and
  // assert that completion leaves the edited dimension and tool uncommitted.
  await page.evaluate(async()=>{
    const {SketchTool}=await import("/src/tools/sketch.ts");
    const start=SketchTool.prototype.start;
    SketchTool.prototype.start=function(...args){window.parameterSketch=this;return start.apply(this,args);};
    window.restoreParameterSketch=()=>{SketchTool.prototype.start=start;};
  });
  try {
    await page.locator("#features .timeline-feature").first().dblclick();await idle();
    await page.waitForFunction(()=>window.parameterSketch?.state&&!window.parameterSketch.pending);
    await page.evaluate(()=>{const t=window.parameterSketch;t.editDimension(t.state.dimensions[0].id,[0,0]);});
    const dimension=page.getByLabel("Dimension formula",{exact:true});
    await dimension.fill("wall_width"+" + 0 mm".repeat(10));
    assert.ok((await layout(dimension)).rows>1);
    await dimension.fill("1");assert.equal((await layout(dimension)).rows,1);
    await dimension.fill("wall_width");
    const sketchSize=await layout(dimension);assert.ok(sketchSize.width>=sketchSize.character*30);
    await dimension.fill("wall_width + ".repeat(4)+"thi");await suggestions.waitFor();await dimension.press("Enter");
    assert.equal(await dimension.inputValue(),"wall_width + ".repeat(4)+"thickness");
    assert.equal(await page.evaluate(()=>window.parameterSketch.state.dimensions[0].computed.value),20);
    await page.screenshot({path:join(tmpdir(),"pamatcad-adaptive-sketch.png")});
    await page.evaluate(()=>{const t=window.parameterSketch;t.dimensionFormula([-10000,10000],"panel_width_dimension + wall_width + thickness",async()=>{});});
    await page.waitForFunction(()=>document.querySelector('.sketch-dimension-input')?.style.getPropertyValue('--formula-columns')==='63');
    await page.waitForFunction(()=>!window.parameterSketch.viewport.renderPending);
    const edge=await dimension.boundingBox(),canvas=await page.locator('#model-canvas').boundingBox();
    assert.ok(edge.x>=canvas.x&&edge.y>=canvas.y&&edge.x+edge.width<=canvas.x+canvas.width&&edge.y+edge.height<=canvas.y+canvas.height,"Expanded formula stays inside the sketch viewport");
    await dimension.fill("wa");await suggestions.waitFor();
    const suggestionBounds=await suggestions.boundingBox(),screenSize=page.viewportSize();
    assert.ok(suggestionBounds.x>=0&&suggestionBounds.y>=0&&suggestionBounds.x+suggestionBounds.width<=screenSize.width&&suggestionBounds.y+suggestionBounds.height<=screenSize.height);
    await dimension.press("Escape");await dimension.press("Escape");
    await page.evaluate(()=>{const t=window.parameterSketch;t.editDimension(t.state.dimensions[0].id,[0,0]);});
    await dimension.fill("thi");await suggestions.waitFor();assert.match(await suggestions.textContent(),/thickness/);assert.ok(!(await suggestions.textContent()).includes("wall2 mm"));
    await dimension.press("Enter");assert.equal(await dimension.inputValue(),"thickness");
    assert.equal(await page.evaluate(()=>window.parameterSketch.state.dimensions[0].computed.value),20,"Completion does not save a dimension");
    await dimension.press("Enter");await page.waitForFunction(()=>!document.querySelector('.sketch-dimension-input')&&!window.parameterSketch.pending);
    assert.equal(await page.evaluate(()=>window.parameterSketch.state.dimensions[0].computed.value),2);
    for (const [tool,id] of [["offset","sketch-offset"],["scale","sketch-scale"],["rounding","sketch-radius"],["text","sketch-size"]]) {
      await page.evaluate(async tool=>{
        const t=window.parameterSketch;await t.queue;t.points=[];t.cursor=undefined;t.choose(tool);t.selected.clear();
        if(tool!=="text")for(const e of t.state.entities.filter(e=>e.geometry.type==="line").slice(0,tool==="rounding"?2:1))t.selected.add(e.reference.id);
        t.selectionChanged();t.updateDimensions();await t.handles();
      },tool);
      const field=page.locator(`#${id}`);await field.fill("thi");await suggestions.waitFor();await field.press("Tab");assert.equal(await field.inputValue(),"thickness");
      assert.equal(await page.evaluate(()=>window.parameterSketch.tool),tool,"Accepting a name keeps the sketch tool open");
    }
    await page.evaluate(async()=>{
      const t=window.parameterSketch;await t.queue;t.choose("select");
      const line=await t.sketch.primitives.add("line",{from:[50,50],to:[60,50]});await t.reload();
      t.choose("move");t.selected.clear();t.selected.add(line.curves[0].id);t.selectionChanged();t.moveInput="sketch-move-x";await t.handles();
    });
    const move=page.locator("#sketch-move-x");await move.fill("thi");await suggestions.waitFor();await move.press("Enter");
    assert.equal(await move.inputValue(),"thickness");assert.equal(await page.evaluate(()=>window.parameterSketch.moveInput),"sketch-move-x","Completion keeps Move's numeric field open");
    await page.waitForFunction(()=>!window.parameterSketch.pending&&!window.parameterSketch.updateRunning&&!window.parameterSketch.previewQueued);
    await page.evaluate(()=>{const t=window.parameterSketch;t.choose("rectangle");t.points=[[30,30]];t.updateDimensions();});
    const drawing=page.locator("#width");await drawing.fill("thi");await suggestions.waitFor();await drawing.press("Tab");assert.equal(await page.locator("#height").evaluate(e=>document.activeElement===e),true,"Tab accepts the parameter and advances to rectangle height");
    await page.locator("#height").press("Shift+Tab");assert.equal(await drawing.evaluate(e=>document.activeElement===e),true);assert.equal(await drawing.inputValue(),"thickness","The width formula survives leaving and returning to the field");
    await drawing.fill("thi");await suggestions.waitFor();await drawing.press("Escape");assert.equal(await page.evaluate(()=>window.parameterSketch.tool),"rectangle","Escape only closes completion");
    await page.locator("#cancel").click();await idle();
  } finally {await page.evaluate(()=>{window.restoreParameterSketch?.();delete window.restoreParameterSketch;delete window.parameterSketch;});}
  // Suggestions are local to the current document, including explicit invocation.
  await page.evaluate(()=>document.querySelector("#menu-new").click());await idle();await open();
  await dialog.getByRole("button",{name:"Add parameter",exact:true}).click();
  const empty=dialog.getByLabel("Parameter 1 formula",{exact:true});await empty.fill("");await empty.press("Control+Space");assert.equal(await suggestions.count(),0);
  await dialog.getByRole("button",{name:"Cancel",exact:true}).click();
  console.log("Parameter completion: adaptive multiline fields, name sizing, compact suggestions, draft values, prefix/caret insertion, keyboard and pointer acceptance, source names, Extrude/sketch isolation, token boundaries and document isolation passed");
}
