// Run the same ribbon and tool windows in the native WKWebView.
async function testSurfaceNative() {
  const find = (id) => document.getElementById(id);
  const wait = async (check, label) => {
    const end = Date.now() + 30000;
    while (!check()) {
      if (Date.now() > end)
        throw new Error(
          label +
            " failed. " +
            [find("status"), find("selection-hint"), find("surface-error")].map((e) => e?.textContent).join(" ")
        );
      await new Promise((resolve) => setTimeout(resolve, 30));
    }
  };
  const ready = () => wait(() => find("apply") && !find("apply").disabled && find("progress").hidden, "Surface preview");
  const row = () =>
    [...document.querySelectorAll("#object-list .object-row")].find((b) => b.textContent.trim() === "Surface 1");
  await wait(() => find("loading-screen").hidden && !find("workbench").disabled, "Editor startup");
  find("workbench").click();
  document.querySelector('#workbench-menu button[value="surface"]').click();
  find("surfacePatch").click();
  await wait(() => find("surface-mode"), "Patch panel");
  find("surface-mode").value = "Grid";
  find("surface-mode").dispatchEvent(new Event("change", {bubbles: true}));
  await ready();
  find("apply").click();
  await wait(() => row() && find("progress").hidden && !find("surfaceReverseNormals").disabled, "Surface in Navigator");
  find("surfaceReverseNormals").click();
  await wait(() => find("pick-surface-body") && find("progress").hidden && !find("cancel").disabled, "Direction picker");
  row().click();
  await ready();
  await wait(() => document.querySelector(".surface-normal"), "Face normal");
  find("apply").click();
  await wait(
    () =>
      document.querySelectorAll(".timeline-feature").length === 2 &&
      find("progress").hidden &&
      !find("surface-sketch").disabled,
    "Direction feature"
  );
  find("surface-sketch").click();
  await wait(() => find("workbench").value === "sketch", "Sketch entry");
  await chooseSketchPlane();
  find("cancel").click();
  await wait(() => find("workbench").value === "surface" && find("progress").hidden, "Surface return");
  if (find("output-dock").hidden) find("toggle-output").click();
  find("js").value = `
    const sketch=await scene.sketches.create(scene.construction.builtin.planes.xy);
    for(const y of [0,20]) await sketch.primitives.add("line",{from:[-10,y],to:[10,y]});
    await sketch.complete();
    return "Disconnected lines ready";`;
  find("console-form").requestSubmit();
  await wait(
    () => !find("js").disabled && find("console-output").lastElementChild?.textContent.includes("Disconnected lines ready"),
    "Sketch creation"
  );
  find("toggle-output").click();
  find("surfaceExtrude").click();
  await wait(() => find("pick-profiles") && find("progress").hidden && !find("cancel").disabled, "Extrude profiles");
  find("sketches-tab").click();
  const sketchRow = [...document.querySelectorAll("#object-list .object-row")].find(
    (b) => b.textContent.trim() === "Sketch 1"
  );
  sketchRow.click();
  await ready();
  document.querySelector('[data-extrude-type="twoSides"]').click();
  await ready();
  await wait(
    () => document.querySelector('[data-handle="length2"]') && document.querySelector('[data-handle="taper2"]'),
    "Second side handles"
  );
  find("apply").click();
  await wait(
    () => find("progress").hidden && document.querySelectorAll("#object-list .object-row").length === 3,
    "Three surface bodies"
  );
  find("toggle-output").click();
  find("js").value = `
    const plane=scene.construction.builtin.planes.xy;
    for(const z of [30,45]){
      const offset=await scene.construction.create({type:"offsetPlane",support:plane,offset:z});
      const s=await scene.sketches.create({sceneId:scene.id,id:offset.id});
      await s.primitives.add("rectangle",{from:[2,2],to:[12,12]});
      await s.complete();
    }
    return "Loft sketches ready";`;
  find("console-form").requestSubmit();
  await wait(()=>!find("js").disabled && find("console-output").lastElementChild?.textContent.includes("Loft sketches ready"), "Loft sketches");
  find("toggle-output").click();
  find("surfaceLoft").click();
  await wait(()=>find("loft-profiles") && find("progress").hidden, "Surface Loft");
  find("sketches-tab").click();
  for(const name of ["Sketch 2","Sketch 3"])
    [...document.querySelectorAll("#object-list .object-row")].find(b=>b.textContent.trim()===name).click();
  await ready();
  await wait(()=>document.querySelectorAll(".loft-pin").length===8, "Loft connections");
  find("apply").click();
  await wait(()=>find("progress").hidden && find("tool-panel").hidden, "Loft applied");
  find("toggle-output").click();
  find("js").value = `
    const last=await scene.features.get((await scene.timeline.list()).at(-1).id);
    const ref=last.newSurfaces[0],proxy=await scene.getProxyFor(ref);
    if(proxy.surfaceNumber!==4)throw Error("Unexpected Loft number");
    const deletion=await core.surface.deleteFaces({sceneId:scene.id,faces:[proxy.faces[0].face]});
    return deletion.operation.type;`;
  find("console-form").requestSubmit();
  await wait(()=>!find("js").disabled && find("console-output").lastElementChild?.textContent.includes("surfaceDeleteFaces"), "Delete Faces");
  find("js").value = `
    const plane=scene.construction.builtin.planes.xy,sceneId=scene.id;
    const patch=await core.surface.patch({sceneId,grid:{plane,width:30,height:20}});
    const proxy=await scene.getProxyFor(patch.newSurfaces[0]);
    const edge={type:"edge",edge:proxy.edges[0].edge};
    const extended=await core.surface.extend({sceneId,edge,distance:5,mode:"tangent"});
    return extended.operation.type;`;
  find("console-form").requestSubmit();
  await wait(()=>!find("js").disabled && find("console-output").lastElementChild?.textContent.includes("surfaceExtend"), "Extend");
  find("toggle-output").click();
  const entry=[...document.querySelectorAll(".timeline-feature")].at(-1);
  entry.dispatchEvent(new MouseEvent("contextmenu",{bubbles:true,clientX:200,clientY:500}));
  [...document.querySelectorAll('[role="menuitem"]')].find(item=>item.textContent.trim()==="Edit").click();
  await ready();
  await wait(()=>find("surface-extension")?.value==="Tangent" &&
    document.querySelector('[data-handle="surface-extend-distance"]'), "Tangent handle");
  find("surface-extension").value="Straight";
  find("surface-extension").dispatchEvent(new Event("change",{bubbles:true}));
  await ready();
  await wait(()=>find("pick-surface-direction").textContent.includes("Automatic"), "Straight direction");
  find("cancel").click();
  await wait(()=>find("progress").hidden && find("tool-panel").hidden, "Extend cancellation");
  find("toggle-output").click();
  find("js").value = `
    const sceneId=scene.id, plane=scene.construction.builtin.planes.xy;
    const patch=await core.surface.patch({sceneId,grid:{plane,width:40,height:20}});
    const body=patch.newSurfaces[0], face=(await scene.getProxyFor(body)).faces[0].face;
    const edit=await core.surface.editControlPoints({sceneId,face,insertV:0.5,changes:[{u:2,v:4,z:3}]});
    return edit.operation.type;`;
  find("console-form").requestSubmit();
  await wait(()=>!find("js").disabled && find("console-output").lastElementChild?.textContent.includes("surfaceEditControlPoints"), "Control point edit");
  find("toggle-output").click();
  const controlEdit=[...document.querySelectorAll(".timeline-feature")].at(-1);
  controlEdit.dispatchEvent(new MouseEvent("contextmenu",{bubbles:true,clientX:200,clientY:500}));
  [...document.querySelectorAll('[role="menuitem"]')].find(item=>item.textContent.trim()==="Edit").click();
  await ready();
  await wait(()=>document.querySelectorAll(".surface-pole").length===20 &&
    document.querySelectorAll(".surface-pole")[14].getAttribute("aria-pressed")==="true" &&
    find("surface-z").value==="3 mm", "Refined control grid and selected point");
  find("cancel").click();
  await wait(()=>find("progress").hidden && find("tool-panel").hidden, "Control point cancellation");
  find("toggle-output").click();
  find("js").value = `
    const last=await scene.features.get((await scene.timeline.list()).at(-1).id);
    const proxy=await scene.getProxyFor(last.affectedSurfaces[0]);
    const move=await core.surface.moveFaces({sceneId:scene.id,faces:[proxy.faces[0].face],
      translation:[0,0,"2 + 3"],rotation:[0,0,15],copy:true});
    return move.operation.type;`;
  find("console-form").requestSubmit();
  await wait(()=>!find("js").disabled && find("console-output").lastElementChild?.textContent.includes("surfaceMoveFaces"), "Move Faces");
  find("toggle-output").click();
  const moveEdit=[...document.querySelectorAll(".timeline-feature")].at(-1);
  moveEdit.dispatchEvent(new MouseEvent("contextmenu",{bubbles:true,clientX:200,clientY:500}));
  [...document.querySelectorAll('[role="menuitem"]')].find(item=>item.textContent.trim()==="Edit").click();
  await ready();
  await wait(()=>find("pattern-duplicate")?.checked && parseFloat(find("pattern-translateZ").value)===5 &&
    document.querySelectorAll(".tool-move-access").length===7, "Move Faces inputs and handles");
  find("cancel").click();
  await wait(()=>find("progress").hidden && find("tool-panel").hidden, "Move Faces cancellation");
  return {patch:true,reverseNormals:true,sketchReturn:true,multiCurveExtrude:true,surfaceLoft:true,deleteFaces:true,extend:true,controlPoints:true,moveFaces:true};
}
