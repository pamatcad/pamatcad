import assert from "node:assert/strict";

export async function testTimeline(page) {
  await testTimelineRendering(page);
  const idle = () => page.waitForFunction(() => document.querySelector("#progress").hidden, {timeout: 60000});
  await page.waitForFunction(() => !document.querySelector("#new-sketch").disabled);
  await page.evaluate(async () => {
    const { Viewport } = await import("/src/viewport.ts");
    const setBodies = Viewport.prototype.setBodies;
    Viewport.prototype.setBodies = function (...args) {
      window.timelineViewport = this;
      Viewport.prototype.setBodies = setBodies;
      return setBodies.apply(this, args);
    };
  });
  const sceneId = await page.locator('#document-tabs [aria-selected="true"]').getAttribute("data-document");
  // Use the same public console command path that an interactive script uses.
  await page.evaluate(() => {
    document.querySelector("#js").value = `
      const s = await scene.sketches.create(scene.construction.builtin.planes.xy);
      await s.primitives.add("rectangle", {from:[0,0], to:[10,10]});
      await s.complete();
      const p = await s.regions.only();
      await core.solid.extrude(p, {length1:10});
      for (const length1 of [1,3,5,7]) await core.solid.extrude(p, {mode:"cut", length1});
      console.log("Timeline fixture ready");`;
    document.querySelector("#console-form").requestSubmit();
  });
  await page.waitForFunction(() => document.querySelectorAll("#features li").length === 6 && document.querySelector("#progress").hidden);
  assert.equal(await page.locator("#features .timeline-feature svg").count(), 6);
  assert.equal(await page.evaluate(() => {
    const next = document.body.classList.contains("output-open") ? "#output-dock" : "body > footer";
    return document.querySelector(next).getBoundingClientRect().top - document.querySelector(".timeline").getBoundingClientRect().bottom;
  }), 6, "The timeline leaves only the footer gap, including with the console open");
  assert.equal(await page.locator('.timeline-boundary[aria-current="true"]').getAttribute("data-after"), "6");
  assert.equal(await page.locator("#features .timeline-feature").first().getAttribute("data-tooltip").then(Boolean), true);
  // The cut creates the bottom face, so look at the body from below.
  await page.evaluate(() => {
    const viewport = window.timelineViewport;
    viewport.restoreView({ ...viewport.captureView(), position: [24, -32, -23], target: [5, 5, 8], span: 30, zoom: 1 });
  });
  const canvas = page.locator("#model-canvas");
  const unhighlighted = await canvas.screenshot();
  const lastFeature = page.locator("#features .timeline-feature").last();
  const highlighted = expected => page.waitForFunction(expected =>
    window.timelineViewport.bodies.children.some(body => body.visible && body.geometry.groups.some(group => group.materialIndex === 1)) === expected, expected);
  await lastFeature.click();
  await highlighted(true);
  assert.ok(await page.evaluate(() => window.timelineViewport.bodies.children.every(body => !body.userData.selected && body.geometry.groups.some(group => group.materialIndex === 0))));
  assert.deepEqual(await page.evaluate(() => window.timelineViewport.selection), [], "Timeline highlight is separate from modeling selection");
  assert.ok(!(await canvas.screenshot()).equals(unhighlighted), "Highlight changes the rendered body");
  assert.equal(await page.locator('.timeline-boundary[aria-current="true"]').getAttribute("data-after"), "6", "Feature selection leaves cursor unchanged");
  assert.equal(await page.locator('#features .timeline-feature[aria-pressed="true"]').count(), 1);
  await page.locator("#status").click();
  await highlighted(false);
  assert.equal(await lastFeature.getAttribute("aria-pressed"), "false", "Clicking outside clears timeline focus");
  assert.ok((await canvas.screenshot()).equals(unhighlighted), "Clicking away restores the previous rendering");
  await page.locator("#features .timeline-feature").nth(1).click();
  await highlighted(true);
  await lastFeature.click();
  await highlighted(true);
  await page.locator('.timeline-boundary[data-after="2"]').click(); await idle();
  await highlighted(false);
  assert.equal(await lastFeature.getAttribute("aria-pressed"), "true", "Seeking keeps focus on the feature beyond the cursor");
  await page.locator("#features .timeline-feature").nth(1).click();
  await highlighted(true);
  assert.equal(await page.locator("#new-sketch").isEnabled(), true);
  assert.equal(await page.locator("#fillet").isEnabled(), true);
  assert.equal(await page.locator("#features li").count(), 6);
  await page.addScriptTag({path: "tests/editor/rectangle.js"});
  await page.locator("#new-sketch").click(); await idle();
  await page.evaluate(() => chooseSketchPlane("XY"));
  await page.waitForFunction(() => !document.querySelector("#apply").disabled);
  await page.locator("#cancel").click(); await idle();
  assert.equal(await page.locator('.timeline-boundary[aria-current="true"]').getAttribute("data-after"), "2");
  assert.equal(await page.locator("#features li").count(), 6);
  assert.equal(await page.locator("#new-sketch").isEnabled(), true);
  await page.locator('.timeline-boundary[aria-current="true"]').focus();
  await page.keyboard.press("Home"); await idle();
  assert.equal(await page.locator('.timeline-boundary[aria-current="true"]').getAttribute("data-after"), "0");
  await page.locator('.timeline-boundary[aria-current="true"]').focus(); await page.keyboard.press("End"); await idle();
  assert.equal(await page.locator("#new-sketch").isEnabled(), true);

  const open = async name => {
    await page.locator("#web-menu").getByText("Tools", {exact: true}).click();
    await page.getByRole("button", {name, exact: true}).click();
  };
  await open("View dependency graph");
  await page.waitForSelector("#scene-inspector .graph-node");
  assert.ok(await page.locator(".graph-node").count() > 6, "Implicit query nodes are shown");
  await page.locator(".graph-node").first().click();
  assert.match(await page.locator(".graph-details").textContent(), /Inputs.*Consumers/s);
  await page.getByRole("searchbox", {name: "Find feature or parameter"}).fill("sketch");
  await page.getByRole("searchbox").press("Enter");
  assert.ok(await page.locator(".graph-node.search-match").count() >= 1);
  await page.getByRole("button", {name: "Zoom in", exact: true}).click();
  await page.getByRole("button", {name: "Fit", exact: true}).click();
  await page.screenshot({path: "/private/tmp/pamatcad-dependency-graph.png"});
  await page.locator("#scene-inspector").getByRole("button", {name: "Close", exact: true}).click();
  assert.equal(await page.locator('.timeline-boundary[aria-current="true"]').getAttribute("data-after"), "6");
  await open("Cache breakdown");
  await page.waitForSelector("#scene-inspector tbody tr");
  assert.match(await page.locator("#scene-inspector").textContent(), /Pinned.*Evictable/s);
  assert.match(await page.locator("#scene-inspector").textContent(), /Serialized backing in memory/);
  assert.match(await page.locator("#scene-inspector").textContent(), /not OCCT heap usage/);
  await page.screenshot({path: "/private/tmp/pamatcad-cache-breakdown.png"});
  await page.locator("#scene-inspector").getByRole("button", {name: "Close", exact: true}).click();

  await page.locator('.timeline-boundary[data-after="2"]').click(); await idle();
  await page.evaluate(() => document.querySelector("#menu-new").click());
  await page.waitForFunction(old => document.querySelector('#document-tabs [aria-selected="true"]').dataset.document !== old && document.querySelector("#progress").hidden, sceneId);
  assert.equal(await page.locator("#features li").count(), 0);
  await page.locator(`#document-tabs [data-document="${sceneId}"]`).first().click(); await idle();
  assert.equal(await page.locator('.timeline-boundary[aria-current="true"]').getAttribute("data-after"), "2");
  await page.locator('.timeline-boundary[aria-current="true"]').focus(); await page.keyboard.press("End"); await idle();
  await page.locator("#features li").first().dblclick();
  await page.waitForFunction(() => !document.querySelector("#tool-panel").hidden && document.querySelector("#progress").hidden);
  await page.locator("#cancel").click(); await idle();
  assert.equal(await page.locator("#features li").count(), 6);
  const size = page.viewportSize();
  await page.setViewportSize({width: 680, height: 760});
  await page.evaluate(() => { document.querySelector(".timeline-track").style.maxWidth = "180px"; });
  assert.ok(await page.locator(".timeline-track").evaluate(el => el.scrollWidth > el.clientWidth));
  await page.locator('.timeline-boundary[data-after="0"]').click(); await idle();
  await page.locator('.timeline-boundary[aria-current="true"]').focus(); await page.keyboard.press("End"); await idle();
  assert.equal(await page.locator('.timeline-boundary[aria-current="true"]').getAttribute("data-after"), "6");
  await page.evaluate(() => { document.querySelector(".timeline-track").style.maxWidth = ""; });
  if (size) await page.setViewportSize(size);
  console.log("Timeline: shared icons, independent cursor/selection, keyboard navigation, document isolation, sketch editing, overflow and read-only inspectors passed");
}

async function testTimelineRendering(page) {
  const fixture = await page.context().browser().newPage(), errors = [];
  fixture.on("pageerror", error => errors.push(error.message));
  await fixture.route("**/timeline-render-fixture", route => route.fulfill({contentType:"text/html",body:`<!doctype html><link rel="stylesheet" href="/src/style.css"><style>body{min-width:0;min-height:0;height:500px;grid-template-rows:1fr calc(var(--timeline-height) + 6px)}main{background:white}</style><main></main><section class="timeline" aria-label="Timeline"><h2>Timeline</h2><ol id="features"></ol></section>`}));
  try {
    await fixture.setViewportSize({width:1100,height:550});
    await fixture.goto(new URL("/timeline-render-fixture", page.url()).href);
    await fixture.evaluate(async () => {
      const {initTimeline} = await import("/src/timeline.ts");
      const {themeVariables,lightTheme} = await import("/src/theme.ts");
      for (const [name,value] of themeVariables(lightTheme)) document.documentElement.style.setProperty(name,value);
      const entries=Array.from({length:5000},(_,i)=>({id:`operation-${i+1}`,type:i%2?"extrude":"sketch"}));
      const alt=[...entries.slice(0,4995),{id:"alternative",type:"branch"},{id:"alternative-cut",type:"extrude"}];
      const child=[...alt,{id:"child",type:"branch"},{id:"child-sketch",type:"sketch"}];
      const branch=(id,name,parent,fork,items,diagnostics=[])=>({id,name,parent,fork,state:diagnostics.some(d=>d.kind==="failed")?"failed":diagnostics.some(d=>d.kind==="missingReference")?"needsRepair":"upToDate",changed:[],entries:items,diagnostics});
      const state={cursor:5000,head:5000,revision:"3",branch:"main",metadata:{"operation-4997":{name:"Mounting holes",color:"#aa44cc"},"operation-4998":{name:"Failed cut",color:"#4488bb"}},branches:[
        branch("main","Main",null,null,entries,[{feature:"operation-4997",kind:"warning",message:"Check placement",inputPath:null},{feature:"operation-4998",kind:"failed",message:"No intersection",inputPath:"profiles"},{feature:"operation-4999",kind:"blocked",message:"Blocked by Failed cut",inputPath:null}]),
        branch("alternative","Alternative","main","operation-4995",alt,[{feature:"alternative-cut",kind:"missingReference",message:"Cached reference geometry",inputPath:"support"}]),
        branch("child","Child","alternative","alternative-cut",child)
      ]};
      const calls={seek:[],activate:[],recompute:[],apply:[],edit:[]};let selection;
      const render=()=>ui.render("fixture",state.branches.find(branch=>branch.id===state.branch).entries,structuredClone(state),selection,false,["operation-4996"]);
      const ui=initTimeline({
        seek(after){calls.seek.push(after);state.cursor=after;render();},
        select(id){selection=id;render();},edit(id){calls.edit.push(id);},
        async activate(id){calls.activate.push(id);state.branch=id;state.head=state.branches.find(branch=>branch.id===id).entries.length;state.cursor=state.head;render();},
        create:async()=>{},recompute(ids){calls.recompute.push(ids??null);return new Promise(resolve=>{window.timelineFixture.resolveRecompute=resolve;});},
        replay:async()=>{},inspect:async()=>({allowed:true,revision:"3",conflicts:[],branches:[{branch:"alternative",features:["alternative","alternative-cut"]},{branch:"child",features:["child","child-sketch"]}]}),
        apply:async(...args)=>{calls.apply.push(args);},metadata:async()=>{},related(){},clearRelated(){}
      });
      window.timelineFixture={calls,state,render,empty(){ui.render("empty",[],{cursor:0,head:0,revision:"1",branch:"main",branches:[branch("main","Empty",null,null,[])],metadata:{}},undefined,false);}};
      render();
    });
    await fixture.locator('[data-feature="operation-5000"].timeline-feature').waitFor();
    assert.ok(await fixture.locator('.timeline-feature').count()<100, "Long histories render a bounded visible window");
    assert.equal(await fixture.locator('.timeline-head,.timeline-position,.timeline-toolbar select').count(),0);
    assert.equal(await fixture.getByRole('button',{name:'Recalculate all',exact:true}).isVisible(),true);
    assert.equal(await fixture.locator('.timeline-feature[data-diagnostic="warning"] .timeline-diagnostic').count(),1);
    assert.equal(await fixture.locator('.timeline-feature[data-diagnostic="failed"] .timeline-diagnostic').count(),1);
    assert.equal(await fixture.locator('.timeline-feature[data-diagnostic="blocked"]').count(),1);
    assert.equal(await fixture.locator('.timeline-related').count(),1);
    const warning=fixture.locator('.timeline-feature[data-feature="operation-4997"]');
    const before=await warning.evaluate(el=>({line:getComputedStyle(el,'::after').backgroundColor,fill:getComputedStyle(el).backgroundColor}));
    await warning.click();
    const selected=await warning.evaluate(el=>({line:getComputedStyle(el,'::after').backgroundColor,fill:getComputedStyle(el).backgroundColor}));
    assert.equal(selected.line,before.line);assert.notEqual(selected.fill,before.fill);
    assert.match(await warning.getAttribute('aria-label'),/Check placement/);
    const earlier = fixture.getByRole("button", {name: "Scroll timeline left"});
    const later = fixture.getByRole("button", {name: "Scroll timeline right"});
    await earlier.press('Home');
    await fixture.locator('.timeline-feature[data-feature="operation-1"]').waitFor();
    await later.click();
    assert.ok(await fixture.locator(".timeline-track").evaluate(el => el.scrollLeft > 0));
    await later.press('End');
    await fixture.locator('.timeline-feature[data-feature="operation-5000"]').waitFor();
    await fixture.locator('.timeline-boundary[aria-current="true"]').focus();await fixture.keyboard.press('Home');
    assert.equal(await fixture.locator('.timeline-boundary[aria-current="true"]').getAttribute('data-after'),'0');
    await fixture.keyboard.press('End');
    assert.equal(await fixture.locator('.timeline-boundary[aria-current="true"]').getAttribute('data-after'),'5000');
    await fixture.getByRole('button',{name:'Show all',exact:true}).click();
    assert.equal(await fixture.locator('.timeline-branch-row').count(),3);
    assert.equal(await fixture.locator('.timeline-feature[data-feature="operation-4995"]').count(),1,'Shared history appears once');
    assert.equal(await fixture.locator('.timeline-feature[data-feature="alternative"]').count(),1);
    assert.equal(await fixture.locator('.timeline-edges path[data-branch="alternative"]').count(),1);
    await fixture.screenshot({path:'/private/tmp/pamatcad-timeline-states.png'});
    await fixture.locator('.timeline-branch-row[data-branch="alternative"]').click();
    assert.deepEqual(await fixture.evaluate(()=>window.timelineFixture.calls.activate),[]);
    await fixture.getByRole('button',{name:'Switch branch',exact:true}).click();
    assert.equal(await fixture.locator('.timeline-current-branch').getAttribute('data-branch'),'alternative');
    await fixture.locator('.timeline-branch-row[data-branch="child"]').dblclick();
    assert.equal(await fixture.locator('.timeline-current-branch').getAttribute('data-branch'),'child');
    await fixture.locator('.timeline-branch-row[data-branch="main"]').focus();await fixture.keyboard.press('Enter');
    assert.equal(await fixture.locator('.timeline-current-branch').getAttribute('data-branch'),'main');
    await fixture.locator('.timeline-branch-row[data-branch="alternative"]').click({button:'right'});
    await fixture.getByRole('menuitem',{name:'Delete branch…',exact:true}).click();
    const deletion=fixture.getByRole('dialog',{name:'Delete branch subtree'});
    assert.match(await deletion.textContent(),/Alternative.*Child/s);
    await deletion.getByRole('button',{name:'Cancel',exact:true}).click();
    assert.deepEqual(await fixture.evaluate(()=>window.timelineFixture.calls.apply),[]);
    await fixture.locator('.timeline-branch-row[data-branch="alternative"]').focus();await fixture.keyboard.press('Shift+F10');
    await fixture.getByRole('menuitem',{name:'Delete branch…',exact:true}).click();
    await deletion.getByRole('button',{name:'Delete subtree',exact:true}).click();
    assert.deepEqual(await fixture.evaluate(()=>window.timelineFixture.calls.apply),[['alternative',{type:'delete'},'3']]);
    await fixture.getByRole('button',{name:'Recalculate all',exact:true}).click();
    assert.equal(await fixture.getByRole('button',{name:'Recalculating…',exact:true}).isDisabled(),true);
    assert.deepEqual(await fixture.evaluate(()=>window.timelineFixture.calls.recompute),[null]);
    await fixture.evaluate(()=>window.timelineFixture.resolveRecompute());
    await fixture.getByRole('button',{name:'Recalculate all',exact:true}).waitFor();
    await fixture.locator(".timeline-track").evaluate(el => {
      el.scrollLeft = 0;
      el.dispatchEvent(new WheelEvent("wheel", {shiftKey:true, deltaY:el.scrollWidth / 2, cancelable:true}));
    });
    const scroll=await fixture.locator('.timeline-track').evaluate(el=>el.scrollLeft);
    assert.ok(scroll > 0, "Shift+wheel scrolls expanded history horizontally");
    await fixture.evaluate(()=>window.timelineFixture.empty());
    assert.ok(await earlier.isHidden() && await later.isHidden());
    assert.equal(await fixture.locator('.timeline-feature').count(),0);
    assert.equal(await fixture.locator('.timeline-boundary[aria-current="true"]').getAttribute('data-after'),'0');
    await fixture.evaluate(()=>window.timelineFixture.render());
    assert.ok(Math.abs((await fixture.locator('.timeline-track').evaluate(el=>el.scrollLeft))-scroll)<2);
    await fixture.setViewportSize({width:800,height:550});
    assert.ok(await fixture.locator('.timeline').evaluate(el=>el.scrollWidth<=el.clientWidth));
    await fixture.evaluate(()=>{
      const {state,render}=window.timelineFixture;
      for(let i=0;i<18;i++) state.branches.push({id:`extra-${i}`,name:`Extra ${i}`,parent:'main',fork:'operation-4995',state:'upToDate',changed:[],diagnostics:[],entries:[...state.branches[0].entries.slice(0,4995),{id:`extra-${i}`,type:'branch'},{id:`extra-cut-${i}`,type:'extrude'}]});
      document.body.classList.add('output-open');
      render();
    });
    await fixture.setViewportSize({width:800,height:530});
    assert.equal(await fixture.locator('.timeline-branch-row').count(),21);
    assert.ok(await fixture.locator('.timeline').evaluate(el=>el.getBoundingClientRect().height<=130), 'Expanded history leaves room for the desktop canvas and open output dock');
    await fixture.locator('.timeline-branch-row[data-branch="extra-17"]').scrollIntoViewIfNeeded();
    await fixture.waitForFunction(()=>Math.abs(document.querySelector('.timeline-track').scrollTop-document.querySelector('.timeline-branches').scrollTop)<2);
    assert.ok(await fixture.locator('.timeline-track').evaluate(el=>el.scrollTop>0), 'Every branch remains reachable with synchronized vertical scrolling');
    assert.deepEqual(errors,[]);
    console.log('Timeline rendering: 5,000-entry scrolling, bounded icons, shared forks, state/color layers, branch switching, deletion confirmation and all-branch recalculation passed');
  } finally {await fixture.close();}
}
