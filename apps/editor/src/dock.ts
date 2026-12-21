import type { BatchTiming } from "./runtime/transport";
import type { LogPage } from "@pamatcad/sdk";
import stylesheet from "./style.css?url";
import { editorTheme } from "./theme";

// Keep references in the editor. The same panel (including its handlers and draft)
// is adopted by the detached window and moved back when that window closes.
const panel = document.querySelector<HTMLElement>("#output-dock")!;
const toggle = document.querySelector<HTMLButtonElement>("#toggle-output")!;
const locationButton = panel.querySelector<HTMLButtonElement>("#dock-location")!;
const input = panel.querySelector<HTMLInputElement>("#js")!;
const runButton = panel.querySelector<HTMLButtonElement>("#console-form button")!;
const output = panel.querySelector<HTMLElement>("#console-output")!;
const log = panel.querySelector<HTMLElement>("#log")!;
const rows = document.createDocumentFragment();
const events = panel.querySelector<HTMLElement>("#timeline-log")!;
const tree = panel.querySelector<HTMLElement>("#tree")!;
const footer = document.querySelector("footer")!;
let detached: Window | null = null;
let releaseTheme: (() => void) | undefined;
let collapseOnReturn = false;
let stopConsole: (() => void) | undefined;

export type OutputState = { history: Node[]; commands: Node[]; events: Node[]; input: string };

export function captureOutput(): OutputState {
  if (rows.firstChild) log.append(rows);
  return { history: [...output.childNodes], commands: [...log.childNodes], events: [...events.childNodes], input: input.value };
}

export function restoreOutput(state?: OutputState) {
  rows.replaceChildren();
  output.replaceChildren(...state?.history ?? []);
  log.replaceChildren(...state?.commands ?? []);
  events.replaceChildren(...state?.events ?? []);
  input.value = state?.input ?? "";
  tree.replaceChildren();
}

export function appendOutput(text: string, error = false) {
  const line = document.createElement("div");
  line.className = error ? "entry error" : "entry";
  line.textContent = text;
  output.append(line);
  output.scrollTop = output.scrollHeight;
}

export function logCommand(method: string, params: unknown) {
  if (method === "scene.log.read") return;
  const row = document.createElement("details");
  const title = document.createElement("summary");
  const name = document.createElement("span");
  const duration = document.createElement("span");
  const data = document.createElement("pre");
  name.className = "command-name";
  name.textContent = method;
  duration.className = "command-duration";
  duration.textContent = "…";
  duration.title = "Elapsed request time, including queueing and communication";
  title.append(name, duration);
  // Capture mutable arguments now. Only indent the snapshot if it is opened.
  data.textContent = JSON.stringify(params);
  row.ontoggle = () => {
    if (!row.open) return;
    row.ontoggle = null;
    if (data.textContent) data.textContent = JSON.stringify(JSON.parse(data.textContent), null, 2);
  };
  row.append(title, data);
  if (!rows.firstChild) queueMicrotask(() => { if (rows.firstChild) log.append(rows); });
  rows.append(row);
  return (elapsedMs: number, batch?: BatchTiming) => {
    duration.textContent = `${elapsedMs.toFixed(1)} ms`;
    if (!batch) return;
    row.dataset.batch = String(batch.id);
    const label = document.createElement("span");
    label.className = "command-batch";
    const position = batch.skipped ? "skipped" : `${batch.index + 1}/${batch.count}`;
    label.textContent = `Batch #${batch.id} (${position}) ${batch.elapsedMs.toFixed(1)} ms total${batch.cached ? ", unchanged" : ""}`;
    label.title = "Round trip for the entire batch, including queueing and communication";
    duration.title = "Execution time for this command in the CAD worker";
    if (batch.skipped) duration.textContent = "—";
    title.insertBefore(label, duration);
  };
}

export function appendTimelineLog(page: LogPage, branchNames: Map<string, string>) {
  const follow = events.scrollHeight - events.scrollTop - events.clientHeight < 40;
  if (page.truncated) events.title = "Earlier log lines have been evicted; the latest 10,000 are retained.";
  for (const entry of page.entries) {
    const row = document.createElement("div"); row.className = `entry log-${entry.level}`;
    row.dataset.sequence = String(entry.sequence);
    const branch = document.createElement("span"); branch.className = "log-branch";
    branch.textContent = `${branchNames.get(entry.branch) ?? entry.branch} · `;
    row.append(branch);
    if (entry.feature) {
      const link = document.createElement("button"); link.textContent = entry.message;
      link.dataset.tooltip = "Highlight this timeline feature";
      link.onclick = () => window.dispatchEvent(new CustomEvent("pamatcad:log-feature", {detail: {branch:entry.branch, feature:entry.feature}}));
      row.append(link);
    } else row.append(document.createTextNode(entry.message));
    events.append(row);
  }
  while (events.childNodes.length > 10_000) events.firstChild!.remove();
  if (follow) events.scrollTop = events.scrollHeight;
}

export function updateSceneTree(groups: [string, string[]][]) {
  tree.replaceChildren(...groups.map(([title, items]) => {
    const branch = document.createElement("details");
    branch.open = true;
    const summary = document.createElement("summary");
    summary.textContent = title + " (" + items.length + ")";
    branch.append(summary);
    for (const id of items) {
      const item = document.createElement("div");
      item.textContent = "  " + id;
      branch.append(item);
    }
    return branch;
  }));
}

export function setConsoleEnabled(enabled: boolean, stop?: () => void) {
  stopConsole = stop;
  input.disabled = !enabled;
  runButton.textContent = stop ? "Stop" : "Run";
  runButton.disabled = !enabled && !stop;
}

function showDock(open: boolean) {
  panel.hidden = !open;
  document.body.classList.toggle("output-open", open);
  toggle.setAttribute("aria-expanded", String(open));
}

function dockBack() {
  releaseTheme?.();
  releaseTheme = undefined;
  if (!detached) return;
  detached = null;
  footer.before(panel);
  locationButton.textContent = "Pop out";
  toggle.title = "";
  showDock(!collapseOnReturn);
  collapseOnReturn = false;
  locationButton.focus();
}

export async function initOutputDock(run: (source: string) => void, report: (message: string) => void) {
  const tabs = panel.querySelectorAll<HTMLButtonElement>("[data-dock]");
  for (const tab of tabs) {
    tab.onclick = () => {
      for (const other of tabs) {
        other.setAttribute("aria-selected", String(other === tab));
        panel.querySelector<HTMLElement>("#" + other.dataset.dock)!.hidden = other !== tab;
      }
    };
  }
  panel.querySelector<HTMLFormElement>("#console-form")!.onsubmit = (event) => {
    event.preventDefault();
    if (stopConsole) {
      stopConsole();
      return;
    }
    const source = input.value.trim();
    if (!source || input.disabled) return;
    input.value = "";
    run(source);
  };

  const native = import.meta.env.MODE === "desktop";
  let closeWindow = (popup: Window) => popup.close();
  if (native) {
    const { invoke } = await import("@tauri-apps/api/core");
    const { listen } = await import("@tauri-apps/api/event");
    closeWindow = () => {
      void invoke("close_output").catch((error) => report(String(error)));
    };
    await listen("output-closed", dockBack);
  }
  toggle.onclick = () => {
    if (detached) closeWindow(detached);
    else showDock(panel.hidden);
  };
  locationButton.onclick = () => {
    if (detached) {
      closeWindow(detached);
      return;
    }
    const popup = window.open("about:blank", "_blank", "popup,width=720,height=420");
    if (!popup) {
      report(native ? "Could not open the output window." : "Allow pop-ups to open the output window.");
      return;
    }
    try {
      const doc = popup.document;
      releaseTheme = editorTheme.apply(doc);
      doc.title = "PamatCAD · Output";
      const css = doc.createElement("link");
      css.rel = "stylesheet";
      css.href = new URL(stylesheet, document.baseURI).href;
      doc.head.append(css);
      doc.body.className = "output-window";
      doc.body.append(panel);
      detached = popup;
      document.body.classList.remove("output-open");
      toggle.setAttribute("aria-expanded", "false");
      toggle.title = "Dock output back";
      locationButton.textContent = "Dock back";
      popup.addEventListener("pagehide", () => {
        if (detached !== popup) return;
        // Keep the panel alive until Tauri confirms the native window has closed.
        if (native) footer.before(panel);
        else dockBack();
      }, { once: true });
      locationButton.focus();
    } catch (error) {
      closeWindow(popup);
      dockBack();
      report(String(error));
    }
  };
  window.addEventListener("pagehide", () => {
    if (detached) closeWindow(detached);
  });
  window.addEventListener("pamatcad:reset-ui", () => {
    if (detached) {
      collapseOnReturn = true;
      closeWindow(detached);
    }
    else showDock(false);
    (tabs[0] as HTMLButtonElement).click();
  });
}
