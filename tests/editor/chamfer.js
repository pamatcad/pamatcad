async function testChamferNative() {
  const find = id => document.getElementById(id);
  async function wait(check, label) {
    const end = Date.now() + 60000;
    while (!check()) {
      if (Date.now() > end) throw new Error(label + ": " + find("status").textContent);
      await new Promise(resolve => setTimeout(resolve, 30));
    }
  }
  let serial = 0;
  async function run(source) {
    if (find("output-dock").hidden) find("toggle-output").click();
    const marker = "chamfer-native-" + ++serial;
    find("js").value = `return {marker:${JSON.stringify(marker)},value:await(async()=>{${source}})()}`;
    find("console-form").requestSubmit();
    await wait(() => !find("js").disabled && find("console-output").lastElementChild?.textContent.includes(marker), "Chamfer script");
    return JSON.parse(find("console-output").lastElementChild.textContent).value;
  }
  await wait(() => find("menu-new") && !find("new-sketch").disabled, "Initialize editor");
  find("menu-new").click();
  await wait(() => find("progress").hidden, "Create test document");
  await run('const s=await scene.sketches.create(scene.construction.builtin.planes.xy);await s.primitives.add("rectangle",{from:[0,0],to:[10,10]});await s.complete();const f=await core.solid.extrude(await s.regions.only(),{length1:10});const p=await scene.getProxyFor(f.newSolids[0]);await core.solid.chamfer([{edge:p.edges[0].edge}],{type:"constantThroat",throat:2});');
  const selector = '.timeline-feature[data-icon="chamfer"]';
  await wait(() => document.querySelector(selector) && find("progress").hidden, "Chamfer timeline feature");
  if (!find("output-dock").hidden) find("toggle-output").click();
  document.querySelector(selector).dispatchEvent(new MouseEvent("contextmenu", {
    bubbles: true, clientX: 200, clientY: 500,
  }));
  [...document.querySelectorAll('[role="menuitem"]')].find(item => item.textContent.trim() === "Edit").click();
  const ready = () => wait(() => find("apply") && !find("apply").disabled && find("progress").hidden, "Chamfer preview");
  await ready();
  if (find("chamfer-mode").value !== "constantThroat" || find("chamfer-throat").value !== "2 mm") {
    throw new Error("Chamfer edit did not restore the throat mode and formula");
  }
  find("chamfer-throat").value = "1 mm";
  find("chamfer-throat").dispatchEvent(new Event("input", {bubbles: true}));
  await ready();
  find("apply").click();
  await wait(() => find("tool-panel").hidden && find("progress").hidden, "Chamfer apply");
  const actual = await run('return(await(await scene.bodies.get((await scene.bodies.all())[0].id)).properties()).volume.value;');
  if (!Number.isFinite(actual) || Math.abs(actual - 990) > 1e-6) {
    throw new Error("Unexpected native Chamfer volume: " + actual);
  }
  return {chamfer: "Native throat preview, timeline edit and apply passed"};
}
