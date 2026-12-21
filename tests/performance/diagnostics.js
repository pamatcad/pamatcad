// Shared by Chromium and the release-profile desktop smoke harness.
async function testDiagnostics() {
  const wait = async condition => {
    const end = Date.now() + 45000;
    while (!condition()) {
      if (Date.now() > end) throw new Error("Diagnostics timed out");
      await new Promise(resolve => setTimeout(resolve, 25));
    }
  };
  await wait(() => document.getElementById("new-sketch")?.disabled === false);
  const snapshot = () => ["document-tabs", "features", "log"].map(id => document.getElementById(id).textContent).join("\n");
  const original = snapshot();
  const menu = document.querySelector('[data-action="diagnostics"]');
  menu.click();
  const dialog = document.querySelector("#performance-diagnostics");
  await wait(() => dialog.open && !dialog.querySelector("button").disabled);
  const output = dialog.innerText;
  if (!output.includes("Complete, 100 passes") || !output.includes("FPS")) throw new Error(output);
  const results = {};
  for (const row of dialog.querySelectorAll("tbody tr")) {
    const [label, ...cells] = [...row.cells].map(cell => cell.textContent);
    const numbers = cells.map(cell => Number(cell.replace("<", "")));
    if (numbers.length !== 5 || numbers.some(x => !Number.isFinite(x) || x < 0)) throw new Error(output);
    const [mean, median, p95, min, max] = numbers;
    if (min > median || median > p95 || p95 > max || mean > max) throw new Error(output);
    results[label] = mean;
  }
  const expected = ["Worker message", "Parameters list", "Rectangle preview", "Create preview",
    "Read state and proxy", "Build sketch display", "Rectangle preview, batched", "Batch round trip", "Frame interval", "Prepare viewport", "Submit WebGL and UI"];
  if (window.__TAURI_INTERNALS__) expected.push("Tauri invoke", "Native core only");
  if (expected.some(key => !(key in results))) throw new Error(output);
  if (snapshot() !== original) throw new Error("Diagnostics changed editor state");
  dialog.querySelector("button").click();
  if (!dialog.querySelector("button").disabled) throw new Error("Run again did not start");
  dialog.close();
  await wait(() => !dialog.isConnected);
  return results;
}
