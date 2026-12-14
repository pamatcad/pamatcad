async function testMcpEditor() {
  const find = id => document.getElementById(id);
  const wait = async (predicate, step) => {
    const deadline = performance.now() + 12000;
    while (!predicate()) {
      if (performance.now() > deadline) throw new Error(step + " timed out: " + find("mcp-activity").textContent + " / " + find("status").textContent);
      await new Promise(resolve => setTimeout(resolve, 20));
    }
  };
  const send = text => {
    find("mcp-message").value = text;
    find("mcp-message").dispatchEvent(new Event("input"));
    find("mcp-send").click();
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
  if (find("mcp-connection").textContent !== "Connected to pamatcad-test" || find("mcp-mode").value !== "Interactive") throw new Error("Wrong connection or default mode");
  await wait(() => find("mcp-activity").textContent === "Start review", "Activity");
  mode("Step by step");
  send("Ready");
  await review("Create sketch");
  find("mcp-pause").click();
  if (!find("mcp-review").hidden) throw new Error("Paused review still actionable");
  find("mcp-pause").click();
  find("mcp-confirm").click();
  await review("Extrude");
  if (document.querySelectorAll(".timeline-feature").length !== 1) throw new Error("Expected one completed sketch before extrusion");
  find("mcp-confirm").click();
  await wait(() => find("mcp-activity").textContent === "Pick a face", "Extrusion reply");
  const entries = document.querySelectorAll(".timeline-feature").length;
  const body = [...document.querySelectorAll(".object-row")].some(row => /Body 1/.test(row.textContent));
  if (entries !== 2 || !body || !document.querySelector('.timeline-history-button[aria-label="Undo"]:enabled')) throw new Error("Missing geometry or undo");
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
  send("Two M5 attachments, 12 mm deep");
  await wait(() => find("mcp-activity").textContent === "Run automatically", "Read selection");
  mode("Autonomous");
  send("Go");
  await wait(() => find("mcp-activity").textContent === "Resume review" && find("progress").hidden
    && document.querySelectorAll(".timeline-feature").length === 2, "Autonomous undo and redo");
  mode("Step by step");
  send("Review");
  await review("Undo");
  find("mcp-adjust").click();
  send("Keep the extrusion");
  await review("Undo");
  find("mcp-stop").click();
  await wait(() => find("mcp-panel").hidden, "Disconnect");
  return { mcpEditor: true, entries };
}
