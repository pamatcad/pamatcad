import type { Core, Scene } from "@pamatcad/sdk";
import { chooseBrowserFile, downloadFile, fileBase64 } from "../files/browser-file";
import { configureScene, independent, validateConfig, type WebConfig, type WebExportSettings, type WebInput } from "../web-config";
import { encodePreview, scenePreview } from "../web-preview";
import "./publish.css";

declare const __PAMATCAD_VERSION__: string;
declare const __PAMATCAD_RUNTIME__: { loader: string; wasm: string; viewer: string };
const desktop = import.meta.env.MODE === "desktop";

async function checksum(bytes: Uint8Array) {
  const digest = await crypto.subtle.digest("SHA-256", bytes as Uint8Array<ArrayBuffer>);
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
}

async function browserRuntime(template?: "index.html" | "viewer.css") {
  const { unzipSync } = await import("fflate");
  const assets = __PAMATCAD_RUNTIME__;
  const paths = template ? [assets.viewer] : [assets.viewer, assets.loader, assets.wasm];
  const [runtime, loader, wasm] = await Promise.all(paths.map(async path => {
    const response = await fetch(path);
    if (!response.ok) throw new Error("Missing " + path + ". Rebuild the web editor with npm run build:web.");
    return new Uint8Array(await response.arrayBuffer());
  }));
  const files = unzipSync(runtime);
  if (!template) {
    files["wasm/pamatcad.mjs"] = loader;
    files["wasm/pamatcad.wasm"] = wasm;
  }
  const manifest = JSON.parse(new TextDecoder().decode(files["runtime.json"]));
  if (manifest.version !== __PAMATCAD_VERSION__ ||
      ["index.html", "viewer.js", "viewer.css"].some(name => !manifest.sha256[name])) {
    throw new Error("Incompatible viewer runtime. Reload the editor.");
  }
  for (const [path, hash] of Object.entries(manifest.sha256)) {
    if (template && path !== template) continue;
    if (!files[path]) throw new Error("Missing viewer asset " + path);
    if (crypto.subtle && await checksum(files[path]) !== hash) {
      throw new Error("Viewer checksum mismatch for " + path + ". Reload the editor.");
    }
  }
  return {files, manifest};
}

async function browserPackage(model: string, config: WebConfig, preview: Blob, singleFile: boolean) {
  const { zip, strToU8 } = await import("fflate");
  const { files, manifest } = await browserRuntime();
  const loader = files["assets/standalone.html"];
  if (singleFile && !manifest.sha256["assets/standalone.html"]) {
    throw new Error("Standalone HTML requires an updated viewer runtime. Reload the editor.");
  }
  delete files["assets/standalone.html"];
  delete manifest.sha256["assets/standalone.html"];
  for (const [name, text] of [["index.html", config.html], ["viewer.css", config.css]] as const) {
    if (text === undefined) continue;
    const prefix = name === "viewer.css" && config.cssMode !== "replace"
      ? new TextDecoder().decode(files[name]) + "\n" : "";
    files[name] = strToU8(prefix + text);
    if (crypto.subtle) manifest.sha256[name] = await checksum(files[name]);
    else delete manifest.sha256[name];
  }
  files["runtime.json"] = strToU8(JSON.stringify(manifest));
  files["config.json"] = strToU8(JSON.stringify(config, null, 2));
  const bytes = Uint8Array.from(atob(model), c => c.charCodeAt(0));
  files["preview.bin"] = new Uint8Array(await preview.arrayBuffer());
  const revision = crypto.subtle ? await checksum(bytes)
    : Array.from(crypto.getRandomValues(new Uint8Array(32)), b => b.toString(16).padStart(2, "0")).join("");
  files["revision.txt"] = strToU8(revision);
  const archive = await new Promise<Blob>((resolve, reject) => {
    zip({ ...files, "model.pamatcad": [bytes, {level: 0}] }, (error, data) =>
      error ? reject(error) : resolve(new Blob([new Uint8Array(data)], {type: "application/zip"})));
  });
  if (!singleFile) return archive;
  return new Blob([new Uint8Array(loader), await fileBase64(archive), "</script></body></html>"],
    {type: "text/html;charset=utf-8"});
}

export async function publishDialog(core: Core, scene: Scene, name: string, stored: WebExportSettings | undefined,
  presentation: (config: WebExportSettings) => string, remember: (config: WebExportSettings) => void) {
  const [table, timeline] = await Promise.all([scene.parameters.list(), scene.timeline.status()]);
  const dialog = document.createElement("dialog");
  dialog.id = "publish";
  dialog.setAttribute("aria-labelledby", "publish-title");
  dialog.innerHTML = `<form>
    <h2 id="publish-title">Export as webpage</h2>
    <fieldset>
      <label>Export for<select name="target" aria-describedby="publish-hint">
        <option value="hosting">Hosting on your website (HTML + assets)</option>
        <option value="standalone">Standalone HTML</option>
      </select></label>
      <p id="publish-hint"></p>
      <label>Title<input name="title" required></label>
      <label>Description<textarea name="description" rows="2"></textarea></label>
      <h3>Featured parameters</h3>
      <div id="featured"></div>
      <div${timeline.branches.length < 2 ? " hidden" : ""}>
        <h3>Allowed branches</h3>
        <div id="allowed"></div>
        <label>Default branch<select name="branch"></select></label>
      </div>
      <details>
        <summary>Customization</summary>
        <div id="custom-files"></div>
        <label class="inline">CSS mode<select name="cssMode"><option value="append">Append</option><option value="replace">Replace</option></select></label>
        <p>Use trusted files only. Custom HTML replaces the entire page, including its scripts.</p>
      </details>
      <h3>Downloads</h3>
      <label class="inline"><input name="document" type="checkbox"> Also allow downloading the configured PamatCAD file</label>
      <p>The published website will still contain model data that can be extracted with a certain effort.</p>
      <label id="destination">Output<select name="output"><option value="zip">ZIP archive</option><option value="folder">Empty folder</option></select></label>
      <footer>
        <button type="button" id="load-config">Load JSON…</button>
        <button type="button" id="save-config">Save JSON…</button>
        <button type="button" id="cancel-publish">Cancel</button>
        <button type="submit">Export</button>
      </footer>
    </fieldset>
    <p role="status"></p>
  </form>`;
  const form = dialog.querySelector("form")!;
  const fieldset = dialog.querySelector("fieldset")!;
  const field = <T extends HTMLElement>(key: string) => form.elements.namedItem(key) as T;
  const title = field<HTMLInputElement>("title");
  const description = field<HTMLTextAreaElement>("description");
  const downloadable = field<HTMLInputElement>("document");
  const branch = field<HTMLSelectElement>("branch");
  const status = dialog.querySelector<HTMLElement>('[role="status"]')!;
  const featured = dialog.querySelector<HTMLElement>("#featured")!;
  const branches = dialog.querySelector<HTMLElement>("#allowed")!;
  const cssMode = field<HTMLSelectElement>("cssMode");
  const custom: Pick<WebConfig, "html" | "css"> = {};
  const customFiles = dialog.querySelector<HTMLElement>("#custom-files")!;
  for (const kind of ["html", "css"] as const) {
    const label = kind === "html" ? "HTML template" : "Stylesheet";
    const row = document.createElement("div");
    row.className = "custom-file";
    row.dataset.kind = kind;
    row.setAttribute("role", "group");
    row.setAttribute("aria-label", label);
    row.innerHTML = `<span>${label}</span><span class="filename"></span>
      <button type="button">Choose file…</button><button class="clear" type="button">Clear</button>
      <button type="button">Download default</button>`;
    const [choose, clear, download] = row.querySelectorAll("button");
    choose.onclick = () => void run("choose", kind);
    clear.onclick = () => setFile(kind, undefined);
    download.onclick = () => void run("default", kind);
    customFiles.append(row);
  }
  function setFile(kind: "html" | "css", contents?: string, filename?: string) {
    custom[kind] = contents;
    const row = customFiles.querySelector(`[data-kind="${kind}"]`)!;
    const caption = row.querySelector<HTMLElement>(".filename")!;
    caption.textContent = contents === undefined ? "Default" : filename ?? "Embedded " + kind.toUpperCase();
    caption.title = caption.textContent;
    row.querySelector<HTMLButtonElement>(".clear")!.disabled = contents === undefined;
    if (kind === "css") {
      cssMode.disabled = contents === undefined;
      if (cssMode.disabled) cssMode.value = "append";
    }
  }
  const target = field<HTMLSelectElement>("target");
  target.value = stored?.singleFile ? "standalone" : "hosting";
  const updateTarget = () => {
    const singleFile = target.value === "standalone";
    dialog.querySelector<HTMLElement>("#destination")!.hidden = !desktop || singleFile;
    dialog.querySelector<HTMLElement>("#publish-hint")!.textContent = singleFile
      ? "One large HTML file. Open it directly in your browser, even offline."
      : "Requires a web server. The page cannot be opened directly from disk.";
  };
  target.onchange = updateTarget;
  updateTarget();
  const inputs = new Map<string, () => WebInput | undefined>();
  const allowed = new Map<string, HTMLInputElement>();
  function render(config: WebConfig) {
    title.value = config.title;
    description.value = config.description;
    downloadable.checked = config.downloads.document;
    setFile("html", config.html);
    setFile("css", config.css);
    cssMode.value = config.cssMode ?? "append";
    inputs.clear();
    featured.replaceChildren();
    const available = table.parameters.filter(independent);
    if (!available.length) featured.textContent = "No independent parameters in this document.";
    for (const p of available) {
      const input = config.parameters.find(item => item.id === p.id);
      const row = document.createElement("div");
      row.className = "feature-row";
      row.innerHTML = `<label class="inline"><input type="checkbox"><span></span></label>
        <fieldset>
          <label>Label<input class="label"></label>
          <label>Input<select><option value="range">Range</option><option value="list">Choices</option></select></label>
          <label>Default<input type="number" step="any"></label>
          <label>Minimum<input type="number" step="any"></label>
          <label>Maximum<input type="number" step="any"></label>
          <label class="choices">Comma-separated numbers<input placeholder="10, 20, 30"></label>
        </fieldset>`;
      const [check, label, initial, min, max, choices] = row.querySelectorAll("input");
      const mode = row.querySelector("select")!;
      row.querySelector("span")!.textContent = p.name + (p.unit === "scalar" ? "" : " (" + p.unit + ")") + " · " + p.id;
      check.checked = !!input;
      label.value = input?.label ?? p.name;
      initial.value = String(input?.default ?? p.computed.value);
      choices.value = input?.values?.join(", ") ?? initial.value;
      min.value = String(input?.min ?? Math.min(0, p.computed.value * 2));
      max.value = String(input?.max ?? Math.max(1, p.computed.value * 2));
      mode.value = input?.values ? "list" : "range";
      const changed = () => {
        const fields = row.querySelector("fieldset")!;
        fields.disabled = fields.hidden = !check.checked;
        min.parentElement!.hidden = max.parentElement!.hidden = mode.value === "list";
        choices.parentElement!.hidden = mode.value !== "list";
      };
      check.onchange = mode.onchange = changed;
      changed();
      inputs.set(p.id, () => {
        if (!check.checked) return;
        const common = { id: p.id, label: label.value.trim() || undefined, default: initial.valueAsNumber };
        return mode.value === "range" ? { ...common, min: min.valueAsNumber, max: max.valueAsNumber }
          : { ...common, values: choices.value.split(",").map(value => value.trim() ? Number(value) : NaN) };
      });
      featured.append(row);
    }
    branches.replaceChildren();
    allowed.clear();
    const updateBranches = () => {
      const previous = branch.value;
      branch.replaceChildren(...timeline.branches.filter(b => allowed.get(b.id)?.checked).map(b => new Option(b.name, b.id)));
      if (allowed.get(previous)?.checked) branch.value = previous;
    };
    for (const b of timeline.branches) {
      const label = document.createElement("label");
      label.className = "inline";
      const check = document.createElement("input");
      check.type = "checkbox";
      check.checked = config.branches?.allowed.includes(b.id) ?? b.id === timeline.branch;
      check.onchange = updateBranches;
      label.append(check, b.name + " · " + b.id);
      branches.append(label);
      allowed.set(b.id, check);
    }
    updateBranches();
    branch.value = config.branches?.default ?? timeline.branch;
  }
  let saved = stored && {...stored};
  delete saved?.singleFile;
  if (saved) {
    try { validateConfig(saved, table, timeline); }
    catch {
      status.textContent = "Saved settings no longer match this document. Review the parameters and branches.";
      saved = undefined;
    }
  }
  render(saved ?? { version: 1, title: name, description: "", parameters: [], downloads: {document: false} });
  async function run(...[action, kind]: ["load" | "save" | "export"] | ["choose" | "default", "html" | "css"]) {
    if (fieldset.disabled) return;
    fieldset.disabled = true;
    status.textContent = "";
    try {
      if (action === "choose") {
        const file = await chooseBrowserFile(kind === "html" ? ".html,.htm" : ".css");
        if (file) {
          const decoder = new TextDecoder("utf-8", {fatal: true, ignoreBOM: true});
          setFile(kind, decoder.decode(await file.arrayBuffer()), file.name);
        }
        return;
      }
      if (action === "default") {
        const template = kind === "html" ? "index.html" : "viewer.css";
        if (desktop) {
          const { invoke } = await import("@tauri-apps/api/core");
          await invoke("export_web", { template, stem: "", config: "", model: null, folder: false, singleFile: false });
        } else {
          const { files } = await browserRuntime(template);
          downloadFile(template, new Blob([new Uint8Array(files[template])]));
        }
        return;
      }
      if (action === "load") {
        const file = await chooseBrowserFile(".json");
        if (!file) return;
        const config: WebConfig = JSON.parse(await file.text());
        validateConfig(config, table, timeline);
        render(config);
        return;
      }
      const config: WebConfig = {
        version: 1, title: title.value.trim(), description: description.value,
        parameters: [...inputs.values()].flatMap(read => read() ?? []),
        branches: { allowed: [...allowed.keys()].filter(id => allowed.get(id)!.checked), default: branch.value },
        downloads: { document: downloadable.checked },
        ...custom, cssMode: custom.css === undefined ? undefined : cssMode.value as WebConfig["cssMode"],
      };
      validateConfig(config, table, timeline);
      const json = JSON.stringify(config, null, 2);
      const singleFile = target.value === "standalone";
      const settings = singleFile ? {...config, singleFile} : config;
      status.textContent = action === "export" ? "Preparing website…" : "";
      const model = action === "export" ? (await scene.save(presentation(settings))).file.base64 : null;
      if (desktop) {
        const { invoke } = await import("@tauri-apps/api/core");
        if (!await invoke("export_web", { stem: config.title, config: json, model, singleFile,
          folder: !singleFile && field<HTMLSelectElement>("output").value === "folder" })) return;
      } else if (model) {
        const copy = await core.scene.open(model);
        let preview: Blob;
        try {
          const state = await configureScene(copy.scene, config);
          preview = encodePreview(await scenePreview(copy.scene, state, copy.presentation));
        } finally { await copy.scene.close(); }
        downloadFile(config.title + (singleFile ? ".html" : ".zip"), await browserPackage(model, config, preview, singleFile));
      } else {
        downloadFile(config.title + ".web.json", new Blob([json], { type: "application/json" }));
      }
      remember(settings);
      if (model) dialog.close("export");
    } catch (error) {
      status.textContent = error instanceof Error ? error.message : String(error);
    } finally {
      if (status.textContent === "Preparing website…") status.textContent = "";
      fieldset.disabled = false;
    }
  }
  form.onsubmit = event => { event.preventDefault(); void run("export"); };
  dialog.querySelector<HTMLButtonElement>("#load-config")!.onclick = () => void run("load");
  dialog.querySelector<HTMLButtonElement>("#save-config")!.onclick = () => void run("save");
  dialog.querySelector<HTMLButtonElement>("#cancel-publish")!.onclick = () => dialog.close();
  dialog.oncancel = event => { if (fieldset.disabled) event.preventDefault(); };
  document.body.append(dialog);
  dialog.showModal();
  await new Promise<void>(resolve => dialog.onclose = () => resolve());
  dialog.remove();
  return dialog.returnValue === "export";
}
