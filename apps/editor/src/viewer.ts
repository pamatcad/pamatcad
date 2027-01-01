import { Core, type Scene, type BodyProxy, type SolidMaterial, type ExportTarget } from "@pamatcad/sdk";
import { downloadFile, fileBase64 } from "./files/browser-file";
import { partOccurrences } from "./parts";
import { editorTransport } from "./runtime/transport";
import { editorTheme, ribbonImage, updateSelectChevron } from "./theme";
import { ExportTool, rememberExportFormat, saveExport, type ExportKind } from "./tools/export";
import { Viewport } from "./viewport";
import { configureScene, type WebConfig } from "./web-config";
import { decodePreview, encodePreview, scenePreview, type Preview } from "./web-preview";
import { viewerState, type ViewerState } from "./files/viewer-storage";
import solidIcon from "./icons/scene.svg?raw";
import meshIcon from "./icons/mesh-body.svg?raw";
import chevronIcon from "./icons/tree-chevron.svg?raw";
import "./style.css";
import "./viewer.css";

const element = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const status = element("status");
const controls = element<HTMLFieldSetElement>("controls");
const form = element<HTMLFormElement>("configuration");
const branch = element<HTMLSelectElement>("branch");
const hidden = new Set<string>();
const selected = new Map<string, ExportTarget>();
let current: Scene;
let config: WebConfig;

function exportDialog(kind: ExportKind, target?: ExportTarget) {
  const dialog = element<HTMLDialogElement>("geometry");
  const panel = element("tool-panel");
  panel.replaceChildren(element<HTMLTemplateElement>("export-fields").content.cloneNode(true));
  const apply = element<HTMLButtonElement>("apply");
  const cancel = element<HTMLButtonElement>("cancel");
  let tool: ExportTool;
  tool = new ExportTool(panel, current, kind, target ? [target] : undefined,
    () => [...selected.values()], () => [...hidden], () => { if (tool) apply.disabled = cancel.disabled || !tool.ready; });
  apply.disabled = !tool.ready;
  cancel.onclick = () => dialog.close();
  dialog.oncancel = event => { if (cancel.disabled) event.preventDefault(); };
  apply.onclick = async () => {
    const options = tool.options;
    apply.disabled = cancel.disabled = true;
    try {
      await saveExport(current, config.title, options);
      rememberExportFormat(kind, options.format);
      dialog.close();
    } catch (error) {
      tool.fail(String(error));
    } finally {
      cancel.disabled = false;
      apply.disabled = !tool.ready;
    }
  };
  dialog.showModal();
}

function exportButtons(container: HTMLElement, target?: ExportTarget, meshOnly = false) {
  for (const kind of ["solid", "mesh"] as const) {
    if (kind === "solid" && meshOnly) continue;
    const button = document.createElement("button");
    button.className = "icon";
    button.title = kind === "solid" ? "Export Solid…" : "Export Mesh…";
    button.setAttribute("aria-label", button.title);
    const image = document.createElement("img");
    image.alt = "";
    image.src = kind === "solid" ? ribbonImage(solidIcon, "icon") : ribbonImage(meshIcon, "mesh");
    button.append(image);
    button.onclick = () => exportDialog(kind, target);
    container.append(button);
  }
}

function showInputs(preview: Preview, settings: WebConfig) {
  const fields: (HTMLInputElement | HTMLSelectElement)[] = [];
  branch.replaceChildren();
  element("inputs").replaceChildren();
  const choices = settings.branches?.allowed ?? [preview.branch];
  element("branch-row").hidden = choices.length < 2;
  for (const id of choices) branch.add(new Option(preview.branches.find(b => b.id === id)!.name, id));
  branch.value = preview.branch;
  for (const input of settings.parameters) {
    const p = preview.parameters.find(p => p.id === input.id)!;
    const label = document.createElement("label");
    const caption = document.createElement("span");
    caption.textContent = (input.label ?? p.name) + (p.unit === "scalar" ? "" : " (" + p.unit + ")");
    label.append(caption);
    const field = input.values ? document.createElement("select") : document.createElement("input");
    if (field instanceof HTMLSelectElement) {
      for (const value of input.values!) field.add(new Option(String(value), String(value)));
    } else {
      const limits = document.createElement("small");
      limits.textContent = input.min + " – " + input.max;
      caption.append(limits);
      field.type = "number";
      field.min = String(input.min);
      field.max = String(input.max);
      field.step = "any";
      field.required = true;
    }
    field.value = String(input.default);
    fields.push(field);
    label.append(field);
    element("inputs").append(label);
  }
  form.hidden = false;
  form.querySelector<HTMLButtonElement>(".primary")!.hidden = choices.length < 2 && !fields.length;
  return fields;
}

function display(viewport: Viewport, preview: Preview, defaults: boolean, changed: () => void) {
  const {parts} = preview;
  const occurrences = partOccurrences(parts);
  const proxies = new Map<string, BodyProxy>();
  const materials = new Map<string, SolidMaterial>();
  let presentation;
  try { presentation = JSON.parse(preview.presentation || "{}"); } catch { /* Optional editor state */ }
  const savedHidden = Array.isArray(presentation?.hiddenObjects) ? presentation.hiddenObjects : [];
  const originalHidden = new Set<string>(savedHidden);
  for (const id of preview.tessellated) if (!presentation?.shownOriginals?.includes(id)) originalHidden.add(id);
  const rows = document.createDocumentFragment();
  selected.clear();
  element("export-title").textContent = "Export all";
  if (defaults) hidden.clear();
  let index = 0;
  for (const body of preview.bodies) {
    const {proxy, material} = body;
    const id = proxy.body.id;
    proxies.set(id, proxy);
    if (material) materials.set(id, material);
    index++;
    const owner = parts.owners[id];
    for (const item of owner ? occurrences.filter(o => o.part === owner) : [undefined]) {
      const key = item ? item.path + "#" + id : id;
      const target: ExportTarget = { type: "body", id, occurrence: item?.path };
      const name = (item ? item.qualifiedName + " / " : "") + (body.name || proxy.meshName || "Body " + (proxy.bodyNumber ?? index));
      if (defaults && (originalHidden.has(id) || originalHidden.has(key) || item &&
        [...originalHidden].some(h => item.path === h || item.path.startsWith(h + "|")))) hidden.add(key);
      const row = document.createElement("div");
      row.className = "body-row";
      const toggle = document.createElement("button");
      toggle.className = "icon visibility";
      const visibility = () => {
        toggle.title = (hidden.has(key) ? "Show " : "Hide ") + name;
        toggle.setAttribute("aria-label", toggle.title);
        toggle.setAttribute("aria-pressed", String(!hidden.has(key)));
        row.classList.toggle("muted", hidden.has(key));
      };
      toggle.onclick = () => {
        if (hidden.has(key)) hidden.delete(key); else hidden.add(key);
        visibility();
        viewport.setVisibility(hidden);
        changed();
      };
      const label = document.createElement("button");
      label.textContent = name;
      label.title = "Select for export";
      label.setAttribute("aria-pressed", "false");
      label.onclick = () => {
        if (selected.has(key)) selected.delete(key); else selected.set(key, target);
        label.setAttribute("aria-pressed", String(selected.has(key)));
        element("export-title").textContent = selected.size ? "Export selected (" + selected.size + ")" : "Export all";
        viewport.selectedPartPaths = [...selected.keys()].filter(k => k.startsWith("|"));
        viewport.setSelection([...selected.keys()].filter(k => !k.startsWith("|")).map(id => ({kind: "body", id})));
      };
      row.append(toggle, label);
      exportButtons(row, target, proxy.meshName !== undefined);
      rows.append(row);
      visibility();
    }
  }
  const empty = !rows.childElementCount;
  element("export-title").hidden = element("all").hidden = empty;
  if (empty) rows.append("No bodies on this branch.");
  element("bodies").replaceChildren(rows);
  element("all").replaceChildren();
  exportButtons(element("all"), undefined, [...proxies.values()].every(p => p.meshName !== undefined));
  viewport.selectedPartPaths = [];
  viewport.setSelection([]);
  viewport.setPartContext(parts.owners, occurrences);
  viewport.setBodies(proxies, materials);
  viewport.setVisibility(hidden);
}

function settingsFor(branchId: string, values: number[]): WebConfig {
  if (values.length !== config.parameters.length || !values.every(Number.isFinite) ||
      config.branches && !config.branches.allowed.includes(branchId)) throw new Error("Invalid configuration");
  return {
    ...config, branches: config.branches && {...config.branches, default: branchId},
    parameters: config.parameters.map((p, i) => ({...p, default: values[i]})),
  };
}

async function start() {
  if (document.getElementById("browser-unsupported")) return;
  updateSelectChevron(chevronIcon, getComputedStyle(document.documentElement).color);
  const assets = window.pamatcadAssets?.urls;
  const viewport = new Viewport(element("viewport"), () => {}, () => {}, editorTheme.definition);
  editorTheme.subscribe(theme => viewport.setTheme(theme));
  const warning = element("storage-warning");
  function storageError() {
    warning.hidden = false;
    warning.textContent = "Could not access saved viewer settings. Changes may not persist.";
  }
  const [settings, stamp, record] = await Promise.all([
    fetch(assets?.["config.json"] ?? "config.json", {cache: "no-cache"}),
    fetch(assets?.["revision.txt"] ?? "revision.txt", {cache: "no-cache"}),
    viewerState().catch(() => { storageError(); return undefined; }),
  ]);
  if (!settings.ok || !stamp.ok) throw new Error("Missing publication configuration or revision.");
  config = await settings.json();
  const download = document.getElementById("document");
  if (config.downloads.document !== true) download?.remove();
  else if (download) download.hidden = false;
  document.title = document.querySelector("h1")!.textContent = config.title;
  element("description").textContent = config.description;
  const modelId = (await stamp.text()).trim();
  const revision = modelId + JSON.stringify(config);
  const core = new Core(editorTransport(() => {}));
  const model = fetch(assets?.["model.pamatcad"] ?? "model.pamatcad?v=" + modelId).then(async response => {
    if (!response.ok) throw new Error("Missing document");
    return fileBase64(await response.blob());
  }).catch(error => new Error(String(error)));

  let applied = config;
  let fields: ReturnType<typeof showInputs> = [];
  let preview: Preview;
  let snapshot: Blob | undefined;
  let cameraTimer: number | undefined;
  let resetting = false;

  async function remember() {
    if (!preview || resetting) return;
    try {
      snapshot ??= encodePreview(preview);
      await viewerState({
        revision, branch: preview.branch, parameters: applied.parameters.map(p => p.default),
        hidden: [...hidden], camera: viewport.captureView(), preview: snapshot,
      });
    } catch { storageError(); }
  }

  // Restore rendering data independently of the CAD worker. Never show the default
  // model first when this visitor already has a matching configured preview.
  function show(data: Preview, next: WebConfig, defaults: boolean, blob?: Blob) {
    fields = showInputs(data, next);
    display(viewport, data, defaults, () => void remember());
    preview = data;
    applied = next;
    snapshot = blob;
  }

  async function restore(saved: ViewerState | undefined) {
    if (saved) {
      try {
        if (saved.revision === revision) {
          const next = settingsFor(saved.branch, saved.parameters);
          const data = await decodePreview(saved.preview);
          if (data.branch !== saved.branch) throw new Error("Mismatched preview");
          for (const key of saved.hidden) hidden.add(key);
          show(data, next, false, saved.preview);
          viewport.restoreView(saved.camera);
          return;
        }
      } catch { /* Discard an unreadable local preview. */ }
      await viewerState(null).catch(storageError);
    }
    const response = await fetch(assets?.["preview.bin"] ?? "preview.bin?v=" + modelId, {cache: "no-cache"});
    if (!response.ok) return;
    const blob = await response.blob();
    show(await decodePreview(blob), config, true, blob);
    viewport.home();
  }

  await restore(record).catch(() => { /* The CAD document can still load without a preview. */ });
  const canvas = element("model-canvas");
  function rememberMovement() {
    if (cameraTimer === undefined) return;
    clearTimeout(cameraTimer);
    cameraTimer = undefined;
    void remember();
  }
  function cameraChanged() {
    if (resetting) return;
    clearTimeout(cameraTimer);
    cameraTimer = window.setTimeout(rememberMovement, 150);
  }
  canvas.addEventListener("wheel", cameraChanged, {passive: true});
  // The orientation cube consumes pointer releases on the canvas in capture phase.
  element("viewport").addEventListener("pointerup", event => {
    if (event.target === canvas) cameraChanged();
  }, true);
  window.addEventListener("pagehide", rememberMovement);
  element("home").onclick = () => { viewport.home(); cameraChanged(); };

  const loaded = await model;
  if (loaded instanceof Error) throw loaded;
  let source = loaded;
  async function update(next: WebConfig, action: "open" | "apply" | "reset") {
    controls.disabled = true;
    status.classList.remove("error");
    status.textContent = action === "open" ? "Loading CAD tools…" : "Updating model…";
    let candidate: Scene | undefined;
    try {
      const opened = await core.scene.open(source);
      candidate = opened.scene;
      if (!current && opened.rebuilt && (config.parameters.length || (config.branches?.allowed.length ?? 0) > 1)) {
        source = (await candidate.save(opened.presentation ?? undefined)).file.base64;
      }
      const state = await configureScene(candidate, next);
      const data = await scenePreview(candidate, state, opened.presentation);
      const preserveCamera = action === "open" && !!preview;
      show(data, next, next === config, preserveCamera ? snapshot : undefined);
      if (!preserveCamera) viewport.home(action === "apply");
      const previous = current;
      current = candidate;
      candidate = undefined;
      await previous?.close();
      if (action === "apply") await remember();
      status.textContent = "";
    } catch (error) {
      if (action === "open" && next !== config) {
        await viewerState(null).catch(storageError);
        await update(config, "reset");
        return;
      }
      status.classList.add("error");
      status.textContent = String(error) + (current ? " Showing the last valid model." : "");
    } finally {
      controls.disabled = !current;
      await candidate?.close();
    }
  }
  form.onsubmit = event => {
    event.preventDefault();
    if (!controls.disabled) void update(settingsFor(branch.value, fields.map(f => Number(f.value))), "apply");
  };
  element("reset").onclick = async () => {
    controls.disabled = true;
    resetting = true;
    clearTimeout(cameraTimer);
    cameraTimer = undefined;
    try {
      await viewerState(null).catch(storageError);
      await update(config, "reset");
    } finally { resetting = false; }
  };
  if (config.downloads.document === true && download) download.onclick = async () => {
    controls.disabled = true;
    try {
      const saved = await current.save(JSON.stringify({view: viewport.captureView(), hiddenObjects: [...hidden],
        webConfig: assets ? {...config, singleFile: true} : config}));
      downloadFile(config.title + ".pamatcad", new Blob([Uint8Array.from(atob(saved.file.base64), c => c.charCodeAt(0))]));
    } catch (error) { status.textContent = String(error); }
    finally { controls.disabled = false; }
  };
  await update(applied, "open");
}

void start().catch(error => { status.classList.add("error"); status.textContent = String(error); });
