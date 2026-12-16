async function testMcpEditor() {
  const find = id => document.getElementById(id);
  const wait = async (predicate, step) => {
    const deadline = performance.now() + 12000;
    while (!predicate()) {
      if (performance.now() > deadline) throw new Error(step + " timed out: " + find("mcp-activity").textContent + " / " + find("status").textContent);
      await new Promise(resolve => setTimeout(resolve, 20));
    }
  };
  const mode = value => {
    find("mcp-mode").value = value;
    find("mcp-mode").dispatchEvent(new Event("change"));
  };
  const review = async name => {
    await wait(() => !find("mcp-review").hidden, name);
    if (!find("mcp-activity").textContent.includes(name)) throw new Error("Unexpected step " + find("mcp-activity").textContent);
  };
  await wait(() => !find("mcp-panel").hidden, "Connection");
  if (find("mcp-panel").querySelector("input, textarea, form")) throw new Error("Unexpected messaging controls");
  if (find("mcp-connection").textContent !== "Connected to pamatcad-test" || find("mcp-mode").value !== "Interactive") throw new Error("Wrong connection or default mode");
  const ready = async id => {
    await wait(() => find(id) && !find("tool-panel").hidden && !find("apply").hidden &&
      !find("apply").disabled && !find("tool-window-fields").inert, id);
    if (!find("mcp-review").hidden) throw new Error("Duplicate review actions");
  };
  find("mcp-delay").value = "250";
  for (const name of ["Interactive", "Autonomous", "Step by step"]) {
    await wait(() => find("mcp-activity").textContent === name, name);
    mode(name);
    await chooseSketchPlane();
    if (name === "Step by step") {
      await review("Create document");
      find("mcp-confirm").click();
    }
    if (name !== "Autonomous") {
      for (const id of ["sketch-workspace","length","shell-thickness"]) {
        if (name === "Interactive") {
          await wait(() => find(id) && !find("tool-panel").hidden && !find("tool-panel").inert &&
            find("tool-window-fields").inert && find("apply").hidden, "Read-only " + id);
        } else {
          await ready(id);
          find("apply").click();
        }
      }
    }
    await wait(() => document.querySelectorAll(".timeline-feature").length === 3 && find("tool-panel").hidden &&
      find("mcp-activity").textContent !== name, name + " result");
  }
  await wait(() => find("mcp-activity").textContent === "Start review", "Activity");
  mode("Step by step");
  await chooseSketchPlane();
  await review("Create document");
  find("mcp-confirm").click();
  await ready("sketch-workspace");
  find("mcp-pause").click();
  if (!find("apply").hidden || !find("tool-window-fields").inert) throw new Error("Paused review still actionable");
  find("mcp-pause").click();
  find("sketch-auto").click();
  await ready("sketch-workspace");
  find("apply").click();
  await ready("length");
  if (document.querySelectorAll(".timeline-feature").length !== 1) throw new Error("Expected one completed sketch before extrusion");
  if (parseFloat(find("length").value) !== 10) throw new Error("Wrong extrusion length");
  find("length").value = "15";
  find("length").dispatchEvent(new Event("input", {bubbles:true}));
  await ready("length");
  mode("Autonomous");
  if (find("mcp-mode").value !== "Step by step") throw new Error("Switched with pending edits");
  find("apply").click();
  await ready("shell-thickness");
  if (!find("shell-internal-fillet").checked || parseFloat(find("shell-internal-radius").value) !== 2)
    throw new Error("Missing shell fillet");
  find("clear-shell-faces").click();
  if (!find("apply").disabled) throw new Error("Missing opening should disable Apply");
  find("cancel").click();
  await ready("sketch-workspace");
  find("cancel").click();
  await wait(() => find("mcp-activity").textContent === "Pick a face", "Extrusion reply");
  const entries = document.querySelectorAll(".timeline-feature").length;
  const body = [...document.querySelectorAll(".object-row")].some(row => /Body 1/.test(row.textContent));
  if (entries !== 2 || !body || !document.querySelector('.timeline-history-button[aria-label="Undo"]:enabled')) throw new Error("Missing geometry or undo");
  mode("Autonomous");
  find("home").click();
  const canvas = find("model-canvas"), r = canvas.getBoundingClientRect();
  const capture = canvas.setPointerCapture;
  canvas.setPointerCapture = () => {};
  try {
    for (const [x,y] of [[.5,.5],[.45,.54],[.54,.56],[.5,.44]]) {
      const pointer = {clientX:r.x+r.width*x,clientY:r.y+r.height*y,button:0,pointerId:1,pointerType:"mouse",bubbles:true};
      canvas.dispatchEvent(new PointerEvent("pointerdown",{...pointer,buttons:1}));
      canvas.dispatchEvent(new PointerEvent("pointerup",pointer));
      if (find("status").textContent === "Face selected") break;
    }
  } finally { canvas.setPointerCapture = capture; }
  if (find("status").textContent !== "Face selected") throw new Error("Face picking failed: " + find("status").textContent);
  await wait(() => find("mcp-activity").textContent === "Resume review" && find("progress").hidden
    && document.querySelectorAll(".timeline-feature").length === 2, "Autonomous undo and redo");
  mode("Step by step");
  await chooseSketchPlane();
  await review("Undo");
  find("mcp-reject").click();
  await review("Create document");
  if (document.querySelectorAll(".timeline-feature").length !== 2) throw new Error("Rejected undo changed the model");
  find("mcp-confirm").click();
  await ready("shell-thickness");
  find("mcp-stop").click();
  await wait(() => find("tool-panel").hidden, "Stopped preview");
  await wait(() => find("mcp-panel").hidden, "Disconnect");
  return { mcpEditor: true, entries };
}
