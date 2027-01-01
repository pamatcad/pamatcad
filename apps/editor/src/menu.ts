import "./menu.css";
import type { Core } from "@pamatcad/sdk";
import type { ScreenshotMode } from "./screenshot";
import { initSettings, type ViewportSettings } from "./settings";

declare const __PAMATCAD_VERSION__: string;
declare const __OCCT_VERSION__: string;

export function initMenu(actions: { diagnostics: () => void; performance: Core["performance"]; scheduleCacheCleanup: (seconds: number) => void; materials: Core["materials"]; undo: () => void; redo: () => void; open: () => void; importSolid: () => void; importSurface:()=>void; importMesh: () => void; exportSolid: () => void; exportMesh: () => void; exportWeb: () => void; save: () => void; saveAs: () => void; upload: () => void; rename: () => void; delete: () => void; close: () => void; download: () => void; graph: () => void; cache: () => void; newScene: () => void; resetUi: () => void; screenshot: (mode: ScreenshotMode) => Promise<void>; evaluateLength: (expression: string) => Promise<number>; applyViewport: (settings: ViewportSettings) => void }) {
  const native = import.meta.env.MODE === "desktop";
  const nav = document.querySelector<HTMLElement>("#web-menu")!;
  nav.innerHTML = `
    <details>
      <summary aria-controls="file-menu-items" aria-expanded="false">File</summary>
      <div class="menu-items" id="file-menu-items">
        <button id="menu-new" type="button" data-action="new">New</button>
        <button id="menu-open" type="button" data-action="open">Open</button>
        <button id="menu-upload" type="button" data-action="upload">Upload...</button>
        <button id="menu-save-as" type="button" data-action="saveAs">Save as...</button>
        <button id="menu-rename" type="button" data-action="rename">Rename...</button>
        <button id="menu-delete" type="button" data-action="delete">Delete...</button>
        <button id="menu-close" type="button" data-action="close">Close...</button>
        <button id="menu-download" type="button" data-action="download">Download...</button>
        <button id="menu-save" type="button" data-action="save">Save…</button>
        <button id="menu-settings" type="button" data-action="settings">Settings</button>
      </div>
    </details>
    <details>
      <summary aria-controls="edit-menu-items" aria-expanded="false">Edit</summary>
      <div class="menu-items" id="edit-menu-items">
        <button type="button" data-action="undo" disabled>Undo</button>
        <button type="button" data-action="redo" disabled>Redo</button>
        <details>
          <summary aria-controls="import-menu-items" aria-expanded="false">Import <span aria-hidden="true">›</span></summary>
          <div class="menu-items" id="import-menu-items">
            <button id="menu-import-solid" type="button" data-action="importSolid">Solid…</button>
            <button id="menu-import-surface" type="button" data-action="importSurface">Surface…</button>
            <button id="menu-import-mesh" type="button" data-action="importMesh">Mesh…</button>
          </div>
        </details>
        <details>
          <summary aria-controls="export-menu-items" aria-expanded="false">Export <span aria-hidden="true">›</span></summary>
          <div class="menu-items" id="export-menu-items">
            <button id="menu-export-solid" type="button" data-action="exportSolid">Solid…</button>
            <button id="menu-export-mesh" type="button" data-action="exportMesh">Mesh…</button>
          </div>
        </details>
      </div>
    </details>
    <details>
      <summary aria-controls="tools-menu-items" aria-expanded="false">Tools</summary>
      <div class="menu-items" id="tools-menu-items">
        <button id="menu-export-web" type="button" data-action="exportWeb">Export as webpage…</button>
        <button type="button" data-action="dependency-graph">View dependency graph</button>
        <button type="button" data-action="cache-breakdown">Cache breakdown</button>
        <details>
          <summary aria-controls="screenshot-menu-items" aria-expanded="false">Capture screenshot <span aria-hidden="true">›</span></summary>
          <div class="menu-items" id="screenshot-menu-items">
            <button type="button" data-action="screenshot-app">Full app</button>
            <button type="button" data-action="screenshot-viewport-ui">Viewport with UI</button>
            <button type="button" data-action="screenshot-viewport">Viewport without UI</button>
          </div>
        </details>
      </div>
    </details>
    <details>
      <summary aria-controls="help-menu-items" aria-expanded="false">Help</summary>
      <div class="menu-items" id="help-menu-items">
        <button type="button" data-action="diagnostics">Performance diagnostics</button>
        <button id="menu-reset-ui" type="button" data-action="reset-ui">Reset UI</button>
        <button id="menu-about" type="button" data-action="about">About</button>
      </div>
    </details>`;
  nav.hidden = native;
  nav.querySelector("#menu-upload")!.after(nav.querySelector("#menu-save")!);
  let nativeState = "", sentState = "", sending = false;
  let latest: Record<string, boolean>;
  async function sendMenu() {
    sending = true;
    let attempted = nativeState;
    try {
      const {invoke} = await import("@tauri-apps/api/core");
      while (nativeState !== sentState) {
        attempted = nativeState;
        await invoke("update_file_menu", latest);
        sentState = attempted;
      }
    } catch (error) {
      console.error("Could not update File menu", error);
    } finally {
      sending = false;
      if (attempted !== nativeState && nativeState !== sentState) void sendMenu();
    }
  }
  const menus = [...nav.querySelectorAll("details")];
  const topMenus = [...nav.querySelectorAll<HTMLDetailsElement>(":scope > details")];
  const captures = [...nav.querySelectorAll<HTMLButtonElement>('[data-action^="screenshot-"]')];
  let capturing = false;
  const undo = nav.querySelector<HTMLButtonElement>('[data-action="undo"]')!;
  const redo = nav.querySelector<HTMLButtonElement>('[data-action="redo"]')!;
  const newScene = nav.querySelector<HTMLButtonElement>("#menu-new")!;
  const importSolid = nav.querySelector<HTMLButtonElement>("#menu-import-solid")!;
  const importMesh = nav.querySelector<HTMLButtonElement>("#menu-import-mesh")!;
  const resetUi = nav.querySelector<HTMLButtonElement>("#menu-reset-ui")!;
  const settings = nav.querySelector<HTMLButtonElement>("#menu-settings")!;
  const showSettings = initSettings(actions.performance, actions.materials, actions.evaluateLength, actions.applyViewport, actions.scheduleCacheCleanup);
  const about = document.createElement("dialog");
  about.id = "about";
  about.setAttribute("aria-labelledby", "about-title");
  about.innerHTML = `
    <h2 id="about-title">About PamatCAD</h2>
    <div id="about-versions">
      <div>PamatCAD <strong>${__PAMATCAD_VERSION__}</strong></div>
      <div>OCCT <strong>${__OCCT_VERSION__}</strong></div>
    </div>
    <p>Copyright 2026 PamatCAD contributors</p>
    <p>Licensed under the Apache License, Version 2.0.</p>
    <p>
      <a href="https://github.com/pamatcad/pamatcad/blob/main/LICENSE" target="_blank" rel="noopener noreferrer">Full license</a> ·
      <a href="https://github.com/pamatcad/pamatcad/blob/main/THIRD_PARTY_NOTICES.md" target="_blank" rel="noopener noreferrer">Third-party notices</a>
    </p>
    <p><a href="https://github.com/pamatcad/pamatcad" target="_blank" rel="noopener noreferrer">PamatCAD on GitHub</a></p>
    <p class="error" id="about-error" role="status" hidden></p>
    <div class="about-actions">
      <form method="dialog"><button autofocus>Close</button></form>
    </div>`;
  document.body.append(about);
  about.addEventListener("keydown", (event) => {
    if (event.key === "Escape") event.stopPropagation();
  });
  const error = about.querySelector<HTMLElement>("#about-error")!;
  if (native) {
    for (const link of document.querySelectorAll<HTMLAnchorElement>("#about a, #project-website")) {
      link.addEventListener("click", async (event) => {
        event.preventDefault();
        error.hidden = true;
        try {
          const { invoke } = await import("@tauri-apps/api/core");
          await invoke("open_project", { url: link.href });
        } catch (failure) {
          const message = about.contains(link) ? error : document.getElementById("status")!;
          message.textContent = "Could not open the project link: " + String(failure);
          message.hidden = false;
        }
      });
    }
  }

  const closeMenus = () => { for (const menu of menus) menu.open = false; };
  const run = (id: string) => {
    closeMenus();
    if (id === "undo" && !undo.disabled) actions.undo();
    if (id === "redo" && !redo.disabled) actions.redo();
    if (id === "dependency-graph") actions.graph();
    if (id === "cache-breakdown") actions.cache();
    if (id === "diagnostics") actions.diagnostics();
    if (id === "new" && !newScene.disabled) actions.newScene();
    if (id === "open" && !newScene.disabled) actions.open();
    if (id === "importSurface" && !importSolid.disabled) actions.importSurface();
    if (id === "importSolid" && !importSolid.disabled) actions.importSolid();
    if (id === "importMesh" && !importMesh.disabled) actions.importMesh();
    if ((id === "exportSolid" || id === "exportMesh" || id === "exportWeb") && !nav.querySelector<HTMLButtonElement>(`[data-action="${id}"]`)!.disabled) actions[id]();
    if (["upload","saveAs","rename","delete","close","download"].includes(id)) {
      const control=nav.querySelector<HTMLButtonElement>(`[data-action="${id}"]`);
      if(control&&!control.disabled&&!control.hidden)actions[id as "upload"|"saveAs"|"rename"|"delete"|"close"|"download"]();
    }
    if (id === "save" && !nav.querySelector<HTMLButtonElement>("#menu-save")!.disabled) actions.save();
    if (id === "settings" && !settings.disabled) {
      if (!native) nav.querySelector<HTMLElement>('[aria-controls="file-menu-items"]')!.focus();
      showSettings();
    }
    if (id === "reset-ui" && !resetUi.disabled) actions.resetUi();
    const mode = id.slice("screenshot-".length);
    if (id.startsWith("screenshot-") && ["app", "viewport-ui", "viewport"].includes(mode) && !capturing) {
      capturing = true;
      captures.forEach(item => { item.disabled = true; });
      void actions.screenshot(mode as ScreenshotMode).finally(() => {
        capturing = false;
        captures.forEach(item => { item.disabled = false; });
      });
    }
    if (id === "about" && !about.open) {
      error.hidden = true;
      about.showModal();
    }
  };
  for (const item of nav.querySelectorAll<HTMLButtonElement>("[data-action]")) {
    item.onclick = () => run(item.dataset.action!);
  }
  for (const menu of menus) {
    menu.addEventListener("toggle", () => {
      menu.querySelector("summary")!.setAttribute("aria-expanded", String(menu.open));
      if (menu.open) for (const other of menus) {
        if (other !== menu && other.parentElement === menu.parentElement) other.open = false;
      }
      else for (const child of menu.querySelectorAll("details")) child.open = false;
    });
  }
  document.addEventListener("pointerdown", (event) => {
    if (event.target instanceof Node && !nav.contains(event.target)) closeMenus();
  });
  document.addEventListener("focusin", (event) => {
    if (event.target instanceof Node && !nav.contains(event.target)) closeMenus();
  });
  nav.addEventListener("keydown", (event) => {
    if (!(event.target instanceof HTMLElement)) return;
    const menu = event.target.closest("details");
    if (!menu) return;
    const summary = menu.querySelector("summary")!;
    const buttons = [...menu.querySelectorAll<HTMLElement>(":scope > .menu-items > button:not(:disabled):not([hidden]), :scope > .menu-items > details > summary")];
    const parent = menu.parentElement?.closest("details");
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      if (parent && !menu.open) {
        parent.open = false;
        parent.querySelector("summary")!.focus();
        return;
      }
      if (parent) menu.open = false;
      else closeMenus();
      summary.focus();
    } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      menu.open = true;
      const current = buttons.indexOf(event.target);
      const next = current < 0
        ? event.key === "ArrowDown" ? 0 : buttons.length - 1
        : (current + (event.key === "ArrowDown" ? 1 : -1) + buttons.length) % buttons.length;
      buttons[next]?.focus();
    } else if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
      event.preventDefault();
      if (parent) {
        menu.open = event.key === "ArrowRight";
        if (menu.open) buttons[0]?.focus();
        else summary.focus();
        return;
      }
      const offset = event.key === "ArrowLeft" ? -1 : 1;
      const next = topMenus[(topMenus.indexOf(menu) + offset + topMenus.length) % topMenus.length];
      const wasOpen = menu.open;
      closeMenus();
      next.open = wasOpen;
      next.querySelector("summary")!.focus();
    }
  });
  if (native) {
    void import("@tauri-apps/api/event")
      .then(({ listen }) => listen<string>("editor-menu", (event) => run(event.payload)))
      .then((unlisten) => window.addEventListener("pagehide", unlisten, { once: true }))
      .catch((failure) => console.error("Could not connect the application menu", failure));
  }
  return {
    setBusy(busy: boolean, hasDocument = true, saved = false, undoLabel?: string | null, redoLabel?: string | null, canExport = hasDocument, canImportMesh = false, canExportSolid = false) {
      undo.disabled = !undoLabel;
      redo.disabled = !redoLabel;
      undo.title = undoLabel ? `Undo ${undoLabel}` : "Undo";
      redo.title = redoLabel ? `Redo ${redoLabel}` : "Redo";
      const save=nav.querySelector<HTMLButtonElement>("#menu-save")!;save.textContent=saved?"Save":"Save...";
      for (const id of ["upload", "saveAs", "rename", "delete", "close", "download"]) {
        const item = nav.querySelector<HTMLButtonElement>(`[data-action="${id}"]`)!;
        item.hidden = id === "upload" || id === "download" ? native : id === "close" ? saved : !saved;
        item.disabled = busy || (id !== "upload" && !hasDocument);
      }
      if (native) {
        latest = {busy, hasDocument, saved, canExport, canExportSolid, canImportMesh,
          undoEnabled: !undo.disabled, redoEnabled: !redo.disabled};
        nativeState = JSON.stringify(latest);
        if (!sending && nativeState !== sentState) void sendMenu();
      }

      newScene.disabled = resetUi.disabled = settings.disabled = busy;
      importSolid.disabled = busy || !hasDocument;
      nav.querySelector<HTMLButtonElement>("#menu-import-surface")!.disabled=importSolid.disabled;
      importMesh.disabled = !canImportMesh;
      nav.querySelector<HTMLButtonElement>("#menu-export-solid")!.disabled = busy || !canExportSolid;
      nav.querySelector<HTMLButtonElement>("#menu-export-web")!.disabled = busy || !canExport;
      nav.querySelector<HTMLButtonElement>("#menu-export-mesh")!.disabled = busy || !canExport;
      nav.querySelector<HTMLButtonElement>("#menu-open")!.disabled = busy;
      nav.querySelector<HTMLButtonElement>("#menu-save")!.disabled = busy || !hasDocument;
    },
  };
}
