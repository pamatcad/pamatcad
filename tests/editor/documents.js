// Runs after the rectangle/output checks in Chromium and the native WKWebView.
async function testDocumentEditor() {
  const find = (id) => document.getElementById(id);
  const tabs = () => [...find("document-tabs").querySelectorAll('button[role="tab"]')];
  const active = () => tabs().find((tab) => tab.getAttribute("aria-selected") === "true")?.dataset.document;
  const tabFor = (id) => tabs().find((tab) => tab.dataset.document === id);
  const check = (condition, reason) => { if (!condition) throw new Error(reason); };
  const wait = async (condition, reason) => {
    const start = Date.now();
    while (!await condition()) {
      if (Date.now() - start > 60000) throw new Error(reason + ": " + find("status")?.textContent);
      await new Promise((resolve) => setTimeout(resolve, 30));
    }
  };
  const change = (id, value) => {
    find(id).value = value;
    find(id).dispatchEvent(new Event("input", { bubbles: true }));
  };
  const create = async (button = "menu-new") => {
    const before = tabs().length;
    const previous = active();
    await wait(() => !find(button).disabled, "Enable New scene");
    find(button).click();
    await wait(() => tabs().length === before + 1 && active() !== previous && !find("menu-new").disabled,
      "Create document tab");
    const names = tabs().map((tab) => tab.textContent);
    check(new Set(names).size === names.length, "Document titles should be distinct");
    return active();
  };
  const activate = async (id) => {
    await wait(() => tabFor(id) && !tabFor(id).disabled, "Enable document switch");
    tabFor(id).click();
    await wait(() => active() === id && !find("menu-new").disabled, "Switch document");
  };
  const run = async (source, marker) => {
    await wait(() => !find("js").disabled, "Enable document console");
    const count = find("console-output").children.length;
    find("js").value = source;
    find("console-form").requestSubmit();
    await wait(() => !find("js").disabled && find("console-output").children.length > count + 1 &&
      find("console-output").lastElementChild.textContent.includes(marker), "Run document console");
    return find("console-output").lastElementChild.textContent;
  };
  const close = async (id) => {
    await wait(() => tabFor(id) && !tabFor(id).disabled, "Enable document close");
    tabFor(id).parentElement.querySelector(".close-document").click();
    if (!native) document.querySelector(".confirmation[open] .destructive")?.click();
    await wait(() => !tabFor(id) && !find("menu-new").disabled, "Close document");
  };
  const native = !!window.__TAURI_INTERNALS__;
  const closeState = (accept) => window.__TAURI_INTERNALS__.invoke("close_test_state", {accept});
  const originalAlert = window.alert;
  try {
    await wait(() => find("loading-screen").hidden && !find("new-sketch").disabled, "Ready for document checks");
    check(find("loading-screen").hidden && !document.body.hasAttribute("data-loading"),
      "Loading screen should finish after editor initialization");
    for (const group of ["import", "export"]) {
      const submenu = find("edit-menu-items").querySelector(`#${group}-menu-items`);
      check(submenu?.querySelector(`#menu-${group}-solid`)?.textContent === "Solid…" &&
        submenu.querySelector(`#menu-${group}-mesh`)?.textContent === "Mesh…", `Edit should offer solid and mesh ${group}`);
    }
    check(find("tools-menu-items").firstElementChild === find("menu-export-web") &&
      find("menu-export-web")?.textContent === "Export as webpage…" && !find("file-menu-items").querySelector('[data-action="exportWeb"]'),
      "Web export should appear first in Tools and be absent from File");
    find("menu-export-web").click();
    await wait(() => find("publish")?.open, "Open web export");
    check(find("destination").hidden !== native, "Only desktop offers a folder destination");
    const target = find("publish").querySelector('[name="target"]');
    target.value = "standalone";
    target.dispatchEvent(new Event("change"));
    check(find("destination").hidden, "Standalone HTML has no ZIP or folder destination");
    target.value = "hosting";
    target.dispatchEvent(new Event("change"));
    check(find("destination").hidden !== native, "Restore hosted destination choices");
    find("cancel-publish").click();
    await wait(() => !find("publish") && !find("menu-new").disabled, "Cancel web export");
    let homeMessage;
    window.alert = (message) => { homeMessage = message; };
    find("document-home").click();
    await wait(() => !find("document-home-panel").hidden, "Show document Home");
    find("document-home-panel").querySelector('[data-home="close"]').click();

    find("menu-settings").click();
    const settings = document.querySelector(".settings-dialog");
    check(settings.open, "Settings should open from the File menu");
    check(settings.querySelector(".settings-section > summary").textContent === "Default units", "Settings should show the default units section");
    settings.querySelector(".settings-cancel").click();
    check(!settings.open, "Settings should close on Cancel");

    find("menu-about").click();
    check(find("about").open, "About should open");
    check(find("about-versions").textContent.includes("PamatCAD") &&
      find("about-versions").textContent.includes("OCCT"), "About should include both versions");
    check(find("about").textContent.includes("Copyright 2026 PamatCAD contributors") &&
      find("about").textContent.includes("Licensed under the Apache License, Version 2.0."),
      "About should show the contributor notice and Apache license");
    for (const [label, path] of [["PamatCAD on GitHub", ""], ["Full license", "/blob/main/LICENSE"],
      ["Third-party notices", "/blob/main/THIRD_PARTY_NOTICES.md"]]) {
      const link = find("about").querySelector(`a[href="https://github.com/pamatcad/pamatcad${path}"]`);
      check(link?.textContent === label && link.target === "_blank", `About should link to ${label}`);
    }
    check(!find("about").textContent.includes("Editor controls") && !find("help"),
      "About should not contain navigation instructions");
    find("about").close();

    const originalDocuments = tabs().map((tab) => tab.dataset.document);
    const first = await create();
    check(find("features").children.length === 0, "New document should have no timeline entries");
    await run('return "first-document-history"', "first-document-history");
    const firstHistory = find("console-output").textContent;
    find("js").value = "unfinished first-document input";
    find("new-sketch").click();
    await wait(() => find("sketch-support"), "Show sketch planes");
    await chooseSketchPlane();
    await wait(() => !find("apply").disabled, "Choose sketch plane");
    beginRectangleDraft();
    change("width", "12");
    change("height", "8");

    const second = await create();
    check(find("features").children.length === 0 && find("tool-panel").hidden,
      "New document should not inherit another document's sketch draft");
    check(find("js").value === "" && !find("console-output").textContent.includes("first-document-history"),
      "New document should have its own console");
    await run('return "second-document-history"', "second-document-history");
    find("js").value = "unfinished second-document input";
    find("new-sketch").click();
    await wait(() => find("sketch-support"), "Show sketch planes");
    await chooseSketchPlane();
    await wait(() => !find("apply").disabled, "Choose sketch plane");
    beginRectangleDraft();
    change("width", "5");
    change("height", "7");
    find("height").dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await wait(() => !find("apply").disabled, "Commit second rectangle");
    find("apply").click();
    await wait(() => find("features").children.length === 1 && !find("extrude").disabled,
      "Commit second document's sketch");
    find("sketches-tab").click();
    const secondSketch = [...document.querySelectorAll("#object-list .object-row")].find(row => row.textContent.trim() === "Sketch 1");
    check(secondSketch.getAttribute("aria-pressed") === "false", "Finish must clear the second document's sketch selection");
    secondSketch.click();
    find("extrude").click();
    change("length", "9 / 3");
    await wait(() => find("apply") && !find("apply").disabled, "Preview second document's extrusion");

    await activate(first);
    find("width").focus();
    const restoredWidth = find("width").value;
    find("height").focus();
    check(restoredWidth === "12" && find("height")?.value === "8",
      "Restore first document's sketch draft");
    check(find("features").children.length === 0, "Sketch draft should not commit when switching tabs");
    check(find("js").value === "unfinished first-document input" &&
      find("console-output").textContent === firstHistory, "Restore first document's console draft and history");
    tabFor(first).focus();
    tabFor(first).dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
    check(active() === second && document.activeElement?.dataset.document === second,
      "Keyboard document switching should move focus to the newly active tab");
    await activate(first);
    change("width", "0");
    await activate(second);
    await activate(first);
    find("width").focus();
    check(find("width").value === "0" && find("apply").disabled,
      "Returning to an invalid sketch draft must keep Finish disabled");
    change("width", "12");
    find("width").dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await wait(() => !find("apply").disabled, "Commit first rectangle");
    find("apply").click();
    await wait(() => !find("extrude").disabled, "Commit first document's sketch");
    find("sketches-tab").click();
    const firstSketch = [...document.querySelectorAll("#object-list .object-row")].find(row => row.textContent.trim() === "Sketch 1");
    check(firstSketch.getAttribute("aria-pressed") === "false", "Finish must clear the first document's sketch selection");
    firstSketch.click();
    find("extrude").click();
    change("length", "4");
    await wait(() => !find("apply").disabled, "Preview first document's extrusion");
    find("apply").click();
    await wait(() => find("features").children.length === 2 && !find("js").disabled,
      "Commit first document's extrusion");

    await activate(second);
    find("length").focus();
    check(find("length")?.value === "9 / 3" && find("features").children.length === 1,
      "Restore second document's uncommitted extrusion");
    check(find("js").value === "unfinished second-document input" &&
      find("console-output").textContent.includes("second-document-history") &&
      !find("console-output").textContent.includes("first-document-history"),
      "Restore second document's isolated console");
    await wait(() => !find("apply").disabled, "Restore second document's preview");
    find("apply").click();
    await wait(() => find("features").children.length === 2 && !find("js").disabled,
      "Commit second document's extrusion");
    const secondGeometry = JSON.parse(await run(`const bodies = await scene.bodies.all();
      return {marker: "second-geometry", scene: scene.id, bodies: bodies.length,
        volume: (await (await scene.bodies.get(bodies[0].id)).properties()).volume.value};`, "second-geometry"));
    check(secondGeometry.scene === second && secondGeometry.bodies === 1 &&
      Math.abs(secondGeometry.volume - 105) < 1e-7, "Second document should contain its own extrusion");

    await activate(first);
    const firstGeometry = JSON.parse(await run(`const bodies = await scene.bodies.all();
      return {marker: "first-geometry", scene: scene.id, bodies: bodies.length,
        volume: (await (await scene.bodies.get(bodies[0].id)).properties()).volume.value};`, "first-geometry"));
    check(firstGeometry.scene === first && firstGeometry.bodies === 1 &&
      Math.abs(firstGeometry.volume - 384) < 1e-7, "First document should retain its own extrusion");

    tabFor(first).parentElement.querySelector(".close-document").click();
    if (native) {
      await wait(async () => (await closeState(null))[0].length === 1, "Confirm closing a populated document");
      check((await closeState(null))[0][0].includes(tabFor(first).textContent.replace(/\*$/, "")), "Confirmation names the document");
    } else {
      await wait(() => document.querySelector(".confirmation[open]"), "Confirm closing a populated document");
      const dialog = document.querySelector(".confirmation[open]");
      check(dialog.querySelector("p").textContent.includes(tabFor(first).textContent.replace(/\*$/, "")), "Confirmation names the document");
      check(document.activeElement.value === "cancel", "Cancel is the safe default");
      dialog.querySelector('[value="cancel"]').click();
      await wait(() => !dialog.isConnected, "Close prompt after cancel");
    }
    check(tabFor(first) && active() === first && find("features").children.length === 2,
      "Canceling close should preserve the document");

    // All documents in this fixture are disposable test scenes.
    if (native) await closeState(true);
    await close(second);
    check(active() === first && find("features").children.length === 2,
      "Closing an inactive tab should preserve the active document");
    await close(first);
    check(originalDocuments.includes(active()), "Closing the active tab should select a remaining document");
    for (const id of originalDocuments) await close(id);
    check(tabs().length === 0 && !find("empty-document").hidden && find("new-sketch").disabled && find("js").disabled,
      "Closing the last tab should leave an empty editor with modeling disabled");
    await create("empty-new-scene");
    check(tabs().length === 1 && find("features").children.length === 0 && !find("new-sketch").disabled,
      "Create a fresh scene after closing every tab");
    return { documents: "passed", volumes: [firstGeometry.volume, secondGeometry.volume] };
  } finally {
    window.alert = originalAlert;
  }
}
