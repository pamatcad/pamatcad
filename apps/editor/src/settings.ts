import type { Core, ThreadSettings, ThreadStatus, Currency, SceneUnits } from "@pamatcad/sdk";
import { initShortcutSettings } from "./shortcuts";
import { automaticTheme, systemAppearance, hexColor, readThemes, themesKey, builtInThemes, editorTheme, ribbonKeys, ribbonRoles, type RibbonTheme } from "./theme";
import "./settings.css";

type DefaultUnits = Required<SceneUnits>;

const storageKey = "pamatcad.settings.defaultUnits";
const materialKey = "pamatcad.settings.defaultMaterial";
const satinId = "system/Stainless steel/Stainless steel 304 · Satin";
const performanceKey = "pamatcad.settings.performance";
const viewportStorageKey = "pamatcad.settings.viewport";

function initThemeSettings(panel: HTMLElement) {
  const picker = panel.querySelector<HTMLSelectElement>('[name="theme"]')!;
  const name = panel.querySelector<HTMLInputElement>('[name="theme-name"]')!;
  const remove = panel.querySelector<HTMLButtonElement>(".theme-delete")!;
  const duplicate = panel.querySelector<HTMLButtonElement>(".theme-duplicate")!;
  const autoLabel = "Auto (follow system)";
  const groups = new Map<string, HTMLFieldSetElement>();
  let { themes, active } = readThemes();
  let saved = active;

  const rows = ribbonKeys.map(key => {
    const [group, label] = ribbonRoles[key];
    let fields = groups.get(group);
    if (!fields) {
      const details = document.createElement("details");
      details.className = "settings-section";
      details.open = group === "Ribbon";
      const summary = document.createElement("summary");
      summary.textContent = group;
      fields = document.createElement("fieldset");
      fields.setAttribute("aria-label", group);
      details.append(summary, fields);
      panel.append(details);
      groups.set(group, fields);
    }
    const row = document.createElement("div");
    row.className = "theme-color";
    row.innerHTML = `<span>${label}</span><input type="color" aria-label="${group} ${label}"><input type="text" aria-label="${group} ${label} hex" maxlength="7" spellcheck="false">`;
    const [swatch, hex] = row.querySelectorAll("input");
    const preview = (color: string) => {
      if (builtInThemes.includes(active)) return;
      // The saved palette stays intact for Cancel and Escape.
      active.colors = { ...active.colors, [key]: color };
      editorTheme.setPalette(active.colors);
    };
    swatch.oninput = () => {
      hex.value = swatch.value;
      preview(swatch.value);
    };
    hex.oninput = () => {
      const value = hex.value.startsWith("#") ? hex.value : "#" + hex.value;
      if (!hexColor.test(value)) return;
      swatch.value = value;
      preview(swatch.value);
    };
    hex.onchange = () => { hex.value = swatch.value; };
    fields.append(row);
    return { key, swatch, hex };
  });

  function select(theme: RibbonTheme) {
    active = theme;
    const builtIn = builtInThemes.includes(active);
    picker.replaceChildren(...themes.map(t => new Option(t === automaticTheme ? autoLabel : t.name, t.name, false, t === active)));
    name.value = picker.selectedOptions[0].text;
    name.disabled = remove.disabled = builtIn;
    duplicate.disabled = active === automaticTheme;
    name.setCustomValidity("");
    for (const { key, swatch, hex } of rows) {
      swatch.value = hex.value = active.colors[key];
      swatch.disabled = hex.disabled = builtIn;
    }
    editorTheme.setPalette(active.colors);
  }
  systemAppearance?.addEventListener("change", () => {
    if (active === automaticTheme) select(automaticTheme);
  });
  picker.onchange = () => select(themes[picker.selectedIndex]);
  duplicate.onclick = () => {
    if (active === automaticTheme) return;
    const base = active.name + " copy";
    let next = base;
    for (let i = 2; themes.some(t => t.name.toLowerCase() === next.toLowerCase()); i++) next = base + " " + i;
    const copy = { name: next, colors: { ...active.colors } };
    themes.push(copy);
    select(copy);
    name.focus();
    name.select();
  };
  name.oninput = () => {
    const next = name.value.trim();
    const taken = next.toLowerCase() === autoLabel.toLowerCase() ||
      themes.some(t => t !== active && t.name.toLowerCase() === next.toLowerCase());
    name.setCustomValidity(!next ? "Enter a theme name." : taken ? "This theme name is already in use." : "");
    if (name.validity.valid && !builtInThemes.includes(active)) {
      active.name = next;
      const option = picker.options[picker.selectedIndex];
      option.text = next;
      option.value = next;
    }
  };
  remove.onclick = () => {
    if (builtInThemes.includes(active)) return;
    themes.splice(themes.indexOf(active), 1);
    select(themes[0]);
  };
  select(active);
  return {
    open() {
      const stored = readThemes();
      themes = stored.themes;
      saved = builtInThemes.includes(stored.active) ? stored.active : { ...stored.active };
      select(stored.active);
    },
    reset() { select(themes[0]); },
    save() {
      localStorage.setItem(themesKey, JSON.stringify({ active: active.name, custom: themes.slice(builtInThemes.length) }));
      saved = active;
    },
    close() { active = saved; editorTheme.setPalette(saved.colors); },
  };
}
export type ViewportSettings = { expression: string; size: number; gridBase: "metric" | "imperial" };
const viewportDefaults: ViewportSettings = { expression: "10 m", size: 10000, gridBase: "metric" };

export function readViewportSettings(): ViewportSettings {
  try {
    const stored = JSON.parse(localStorage.getItem(viewportStorageKey) ?? "null");
    if (stored && typeof stored.expression === "string" && Number.isFinite(stored.size) && stored.size > 0 &&
        (stored.gridBase === "metric" || stored.gridBase === "imperial")) return stored;
  } catch { /* Use defaults for unavailable or malformed settings. */ }
  return { ...viewportDefaults };
}
const defaults: DefaultUnits = { length: "mm", angle: "deg", weight: "g", currency: "EUR" };
export const currencies = ["EUR","USD","GBP","CHF","CAD","AUD","NZD","JPY","CNY","INR","SEK","NOK","DKK","PLN","CZK","HUF","RON","UAH","TRY","BRL","MXN","ZAR","KRW","SGD"] satisfies Currency[];
const names = new Intl.DisplayNames(["en"], { type: "currency" });
const choices = {
  currency: Object.fromEntries(currencies.map(code => [code, code + " · " + names.of(code)])),
  length: { mm: "Millimeters (mm)", m: "Meters (m)", in: "Inches (in)", ft: "Feet (ft)" },
  angle: { deg: "Degrees (°)", rad: "Radians (rad)" },
  weight: { g: "Grams (g)", kg: "Kilograms (kg)", lb: "Pounds (lb)" },
};
const wordPattern = /[\p{L}\p{N}]+/gu;

function words(text: string) {
  return text.toLowerCase().match(wordPattern) ?? [];
}

function searchableLabel(element: HTMLElement) {
  const text = element.textContent ?? "";
  return {
    words: words(text),
    highlight(terms: string[]) {
      const parts: (string | HTMLElement)[] = [];
      let end = 0;
      if (terms.length) for (const match of text.matchAll(wordPattern)) {
        const word = match[0].toLowerCase();
        const length = terms.reduce((longest, term) =>
          word.startsWith(term) ? Math.max(longest, term.length) : longest, 0);
        if (!length) continue;
        const start = match.index;
        const mark = document.createElement("mark");
        mark.textContent = text.slice(start, start + length);
        parts.push(text.slice(end, start), mark);
        end = start + length;
      }
      if (parts.length) element.replaceChildren(...parts, text.slice(end));
      else if (element.childElementCount) element.textContent = text;
    },
  };
}

function validUnits(candidate: Partial<DefaultUnits> | null): DefaultUnits {
  const { length, angle, weight, currency } = candidate ?? {};
  return {
    length: typeof length === "string" && Object.hasOwn(choices.length, length) ? length : defaults.length,
    angle: typeof angle === "string" && Object.hasOwn(choices.angle, angle) ? angle : defaults.angle,
    currency: currency && currencies.includes(currency) ? currency : defaults.currency,
    weight: typeof weight === "string" && Object.hasOwn(choices.weight, weight) ? weight : defaults.weight,
  };
}

export function readDefaultUnits(): DefaultUnits {
  try {
    return validUnits(JSON.parse(localStorage.getItem(storageKey) ?? "null"));
  } catch {
    return { ...defaults };
  }
}

export async function readDefaultMaterial(materials: Core["materials"]) {
  let id: string | null;
  try { id = localStorage.getItem(materialKey); }
  catch { return undefined; }
  if (!id || id === satinId) return undefined;
  const {system, user} = await materials.collections();
  // A deleted personal material falls back to the core's satin default.
  return [...system, ...user].flatMap(group => group.sections).flatMap(section => section.materials)
    .find(material => material.id === id);
}

export function initSettings(performance: Core["performance"], materials: Core["materials"], evaluateLength: (expression: string) => Promise<number>, applyViewport: (settings: ViewportSettings) => void, scheduleCacheCleanup: (seconds: number) => void) {
  const dialog = document.createElement("dialog");
  dialog.className = "settings-dialog";
  dialog.setAttribute("aria-labelledby", "settings-title");
  dialog.innerHTML = `
    <h2 id="settings-title">Settings</h2>
    <div class="settings-search">
      <input type="search" aria-label="Search settings" placeholder="Search settings" autocomplete="off" autofocus>
    </div>
    <form>
      <div class="settings-layout">
        <nav aria-label="Settings categories">
          <details open>
            <summary>General</summary>
            <button type="button" class="settings-page" aria-current="page" aria-controls="settings-units">Units</button>
            <button type="button" class="settings-page" aria-controls="settings-viewport">Viewport</button>
            <button type="button" class="settings-page" aria-controls="settings-performance">Performance</button>
            <button type="button" class="settings-page" aria-controls="settings-themes">Themes</button>
            <button type="button" class="settings-page" aria-controls="settings-shortcuts">Keyboard shortcuts</button>
          </details>
          <details open>
            <summary>Modeling</summary>
            <button type="button" class="settings-page" aria-controls="settings-solid">Solid</button>
          </details>
        </nav>
        <div class="settings-content">
          <section id="settings-units" aria-labelledby="settings-units-title">
            <h3 id="settings-units-title">Units</h3>
            <details class="settings-section" open>
              <summary id="settings-default-units">Default units</summary>
              <fieldset aria-labelledby="settings-default-units">
                <label><span>Length</span><select name="length"></select></label>
                <label><span>Angle</span><select name="angle"></select></label>
                <label><span>Weight</span><select name="weight"></select></label>
                <label><span>Currency</span><select name="currency"></select></label>
              </fieldset>
            </details>
          </section>
          <section id="settings-viewport" aria-labelledby="settings-viewport-title" hidden>
            <h3 id="settings-viewport-title">Viewport</h3>
            <details class="settings-section" open>
              <summary id="settings-viewport-display">Display</summary>
              <fieldset aria-labelledby="settings-viewport-display">
                <label><span>Viewport size</span><input name="viewport-size" type="text" spellcheck="false"></label>
                <label><span>Grid base</span><select name="grid-base"><option value="metric">Metric</option><option value="imperial">Imperial</option></select></label>
              </fieldset>
            </details>
          </section>
          <section id="settings-performance" aria-labelledby="settings-performance-title" hidden>
            <h3 id="settings-performance-title">Performance</h3>
            <details class="settings-section" open>
              <summary id="settings-cache">Document cache</summary>
              <fieldset aria-labelledby="settings-cache">
                <label><span>Cache per document (MiB)</span><input type="number" name="cache-mib" min="0" max="512" step="1" required></label>
                <label><span>Cleanup interval (seconds)</span><input type="number" name="cleanup-seconds" min="1" max="3600" step="1" required></label>
                <small>Zero disables saved checkpoints. Larger histories rebuild on open.${import.meta.env.MODE === "desktop" ? "" : " Web archives use up to 64 MiB of cache."}</small>
              </fieldset>
            </details>
            <details class="settings-section" open>
              <summary id="settings-cpu">CPU</summary>
              <fieldset aria-labelledby="settings-cpu">
                <label><span>Use multithreading</span><input type="checkbox" name="multithreading" checked></label>
                <label><span>CPU threads to keep spare</span><input type="number" name="spare-threads" min="0" step="1" value="2" required></label>
                <output aria-live="polite" id="settings-thread-count"></output>
              </fieldset>
            </details>
          </section>
          <section id="settings-shortcuts" aria-labelledby="settings-shortcuts-title" hidden>
            <h3 id="settings-shortcuts-title">Keyboard shortcuts</h3>
            <p>Click a shortcut and press the new keys. You can also double-tap Shift, Ctrl, Alt (Option), Space or Cmd (Mac). Escape cancels recording. Workspace shortcuts take priority over global shortcuts.</p>
          </section>
          <section id="settings-themes" aria-labelledby="settings-themes-title" hidden>
            <h3 id="settings-themes-title">Themes</h3>
            <details class="settings-section" open>
              <summary>Editor theme</summary>
              <fieldset>
                <label><span>Theme</span><select name="theme"></select></label>
                <label><span>Name</span><input name="theme-name" maxlength="80" autocomplete="off"></label>
                <div class="theme-actions">
                  <button type="button" class="theme-duplicate">Duplicate</button>
                  <button type="button" class="theme-delete">Delete</button>
                </div>
                <small>Duplicate Slate Light or Slate Dark to edit its colors.</small>
              </fieldset>
            </details>
          </section>
          <section id="settings-solid" aria-labelledby="settings-solid-title" hidden>
            <h3 id="settings-solid-title">Solid</h3>
            <details class="settings-section" open>
              <summary id="settings-new-documents">New documents</summary>
              <fieldset aria-labelledby="settings-new-documents">
                <label><span>Default material</span><select name="default-material"></select></label>
                <small>Existing documents keep their saved material.</small>
              </fieldset>
            </details>
          </section>
          <p class="settings-no-matches" role="status" hidden>No matching settings.</p>
        </div>
      </div>
      <footer>
        <p class="settings-error" role="alert" hidden></p>
        <p class="settings-notice" role="status" hidden></p>
        <button type="button" class="settings-reset">Reset all settings to defaults</button>
        <button type="button" class="settings-cancel">Cancel</button>
        <button type="submit" class="settings-save">Save</button>
      </footer>
    </form>`;
  const form = dialog.querySelector("form")!;
  const theme = initThemeSettings(form.querySelector("#settings-themes")!);
  const shortcuts = initShortcutSettings(form.querySelector("#settings-shortcuts")!);
  const fields = {
    length: form.querySelector<HTMLSelectElement>('[name="length"]')!,
    angle: form.querySelector<HTMLSelectElement>('[name="angle"]')!,
    currency: form.querySelector<HTMLSelectElement>('[name="currency"]')!,
    weight: form.querySelector<HTMLSelectElement>('[name="weight"]')!,
  };
  const keys = ["length", "angle", "weight", "currency"] as const;
  for (const key of keys) {
    for (const [value, label] of Object.entries(choices[key])) {
      fields[key].add(new Option(label, value));
    }
  }
  const setDraft = (units: DefaultUnits) => {
    for (const key of keys) fields[key].value = units[key];
  };
  const material = form.querySelector<HTMLSelectElement>('[name="default-material"]')!;
  const viewportSize = form.querySelector<HTMLInputElement>('[name="viewport-size"]')!;
  viewportSize.addEventListener("focus", () => viewportSize.select());
  const gridBase = form.querySelector<HTMLSelectElement>('[name="grid-base"]')!;
  const setViewportDraft = (settings: ViewportSettings) => {
    viewportSize.value = settings.expression;
    gridBase.value = settings.gridBase;
  };
  const enabled = form.querySelector<HTMLInputElement>('[name="multithreading"]')!;
  const spare = form.querySelector<HTMLInputElement>('[name="spare-threads"]')!;
  const count = form.querySelector<HTMLOutputElement>("#settings-thread-count")!;
  const native = import.meta.env.MODE === "desktop";
  const defaultsCPU = {multithreading: true, spareThreads: 2};
  const budget = form.querySelector<HTMLInputElement>('[name="cache-mib"]')!;
  const interval = form.querySelector<HTMLInputElement>('[name="cleanup-seconds"]')!;
  const cacheDefaults = {cacheMiB: 50, cleanupSeconds: 30};
  let savedCache = cacheDefaults;
  let savedCPU = defaultsCPU;
  let policy: ThreadStatus | undefined;
  try {
    const value = JSON.parse(localStorage.getItem(performanceKey) ?? "null");
    if (typeof value?.multithreading === "boolean" && Number.isSafeInteger(value.spareThreads) &&
        value.spareThreads >= 0 && value.spareThreads <= 0xffffffff)
      savedCPU = {multithreading: value.multithreading, spareThreads: value.spareThreads};
    if (Number.isInteger(value?.cacheMiB) && value.cacheMiB >= 0 && value.cacheMiB <= 512 &&
        Number.isInteger(value.cleanupSeconds) && value.cleanupSeconds >= 1 && value.cleanupSeconds <= 3600)
      savedCache = {cacheMiB: value.cacheMiB, cleanupSeconds: value.cleanupSeconds};
  } catch { /* Use the engine defaults if storage is unavailable. */ }
  const setCacheDraft = (value: typeof cacheDefaults) => {
    budget.valueAsNumber = value.cacheMiB;
    interval.valueAsNumber = value.cleanupSeconds;
  };
  const updateThreads = () => {
    enabled.disabled = !native || !policy;
    spare.disabled = enabled.disabled || !enabled.checked;
    if (!native) {
      count.textContent = "The web geometry engine uses one CPU thread.";
    } else if (!policy) {
      count.textContent = "Reading CPU settings…";
    } else if (!spare.disabled && !spare.validity.valid) {
      count.textContent = "Enter a whole number of spare threads.";
    } else {
      const threads = enabled.checked ? Math.max(1, Math.min(policy.ceiling, policy.logicalCpus - spare.valueAsNumber)) : 1;
      count.textContent = `${threads} of ${policy.logicalCpus} logical CPU threads available for geometry` +
        (policy.ceiling < policy.logicalCpus ? ` (launch limit ${policy.ceiling})` : "");
    }
  };
  const setThreadDraft = (value: ThreadSettings) => {
    enabled.checked = native && value.multithreading;
    spare.value = String(value.spareThreads);
    updateThreads();
  };
  enabled.onchange = () => {
    if (!spare.validity.valid || !Number.isInteger(spare.valueAsNumber)) spare.value = String(savedCPU.spareThreads);
    updateThreads();
  };
  spare.oninput = updateThreads;
  spare.max = "4294967295";
  setThreadDraft(savedCPU);
  setCacheDraft(savedCache);
  scheduleCacheCleanup(savedCache.cleanupSeconds);
  if (native || savedCache.cacheMiB !== cacheDefaults.cacheMiB) {
    void performance(native ? savedCPU : undefined, {cacheMiB: savedCache.cacheMiB}).then(result => {
      policy = result;
      if (native) savedCPU = result.settings;
      updateThreads();
    }).catch(() => { count.textContent = "Could not apply performance settings."; });
  }
  const search = dialog.querySelector<HTMLInputElement>('input[type="search"]')!;
  const noMatches = form.querySelector<HTMLElement>(".settings-no-matches")!;
  const categories = [...form.querySelectorAll<HTMLDetailsElement>("nav > details")].map(tree => {
    const title = searchableLabel(tree.querySelector("summary")!);
    const pages = [...tree.querySelectorAll<HTMLButtonElement>(".settings-page")].map(button => {
      const label = searchableLabel(button);
      const panel = form.querySelector<HTMLElement>("#" + button.getAttribute("aria-controls"))!;
      const heading = searchableLabel(panel.querySelector("h3")!);
      const sections = [...panel.querySelectorAll<HTMLDetailsElement>(".settings-section")].map(details => {
        const summary = searchableLabel(details.querySelector("summary")!);
        const sectionWords = [...title.words, ...label.words, ...heading.words, ...summary.words];
        const controls = [...details.querySelectorAll<HTMLElement>("label, .theme-color, .shortcut-row")].map(row => {
          const label = searchableLabel(row.querySelector("span")!);
          return {row, label, words: [...sectionWords, ...words(row.dataset.ribbonSection ?? ""), ...label.words]};
        });
        return {details, summary, words: sectionWords, controls};
      });
      return {button, label, panel, heading, sections};
    });
    return {tree, title, pages};
  });
  const allPages = categories.flatMap(category => category.pages);
  let activePage = allPages.find(page => page.button.getAttribute("aria-current") === "page") ?? allPages[0];
  const expandables = [...form.querySelectorAll<HTMLDetailsElement>("details")];
  const initialExpansion = expandables.map(details => details.open);
  let beforeSearch: boolean[] | undefined;
  const updateSearch = () => {
    const terms = words(search.value);
    const searching = terms.length > 0;
    if (searching) beforeSearch ??= expandables.map(details => details.open);
    else if (beforeSearch) {
      expandables.forEach((details, index) => { details.open = beforeSearch![index]; });
      beforeSearch = undefined;
    }
    const matches = (indexed: string[]) =>
      searching && terms.every(term => indexed.some(word => word.startsWith(term)));
    let anyMatch = false;
    for (const {tree, title, pages} of categories) {
      let categoryMatch = false;
      for (const page of pages) {
        let pageMatch = false;
        for (const section of page.sections) {
          let sectionMatch = matches(section.words);
          for (const control of section.controls) {
            const hit = searching && matches([...control.words, ...[...control.row.querySelectorAll("option")].flatMap(option => words(option.label))]);
            control.row.toggleAttribute("data-search-match", hit);
            control.label.highlight(hit ? terms : []);
            sectionMatch ||= hit;
          }
          section.details.hidden = searching && !sectionMatch;
          section.details.toggleAttribute("data-search-match", sectionMatch);
          if (sectionMatch) section.details.open = true;
          section.summary.highlight(sectionMatch ? terms : []);
          pageMatch ||= sectionMatch;
        }
        page.panel.hidden = searching ? !pageMatch : page !== activePage;
        page.button.hidden = searching && !pageMatch;
        page.button.toggleAttribute("data-search-match", pageMatch);
        page.label.highlight(pageMatch ? terms : []);
        page.heading.highlight(pageMatch ? terms : []);
        categoryMatch ||= pageMatch;
      }
      tree.hidden = searching && !categoryMatch;
      if (categoryMatch) tree.open = true;
      title.highlight(categoryMatch ? terms : []);
      anyMatch ||= categoryMatch;
    }
    noMatches.hidden = !searching || anyMatch;
  };
  search.oninput = updateSearch;
  for (const page of allPages) {
    page.button.onclick = () => {
      if (beforeSearch) {
        page.panel.querySelector<HTMLElement>(".settings-section[data-search-match] summary")?.focus();
        return;
      }
      activePage.button.removeAttribute("aria-current");
      activePage = page;
      page.button.setAttribute("aria-current", "page");
      updateSearch();
      page.panel.querySelector<HTMLElement>("details[open] :is(select, input, textarea)")?.focus();
    };
  }
  const error = form.querySelector<HTMLParagraphElement>(".settings-error")!;
  const notice = form.querySelector<HTMLParagraphElement>(".settings-notice")!;
  let revision = 0;
  dialog.addEventListener("close", () => { revision++; theme.close(); });
  form.querySelector<HTMLButtonElement>(".settings-reset")!.onclick = () => {
    setDraft(defaults);
    material.value = satinId;
    setViewportDraft(viewportDefaults);
    setThreadDraft(defaultsCPU);
    setCacheDraft(cacheDefaults);
    theme.reset();
    shortcuts.reset();
    error.hidden = true;
    notice.textContent = "Defaults restored. Save to apply.";
    notice.hidden = false;
  };
  form.addEventListener("input", () => { notice.hidden = true; });
  form.querySelector<HTMLButtonElement>(".settings-cancel")!.onclick = () => dialog.close();
  form.onsubmit = async event => {
    event.preventDefault();
    const units = validUnits({
      length: fields.length.value as DefaultUnits["length"],
      angle: fields.angle.value as DefaultUnits["angle"],
      currency: fields.currency.value as Currency,
      weight: fields.weight.value as DefaultUnits["weight"],
    });
    const save = form.querySelector<HTMLButtonElement>(".settings-save")!;
    save.disabled = true;
    const request = revision;
    try {
      const expression = viewportSize.value.trim();
      const size = await evaluateLength(expression);
      if (!dialog.open || request !== revision) return;
      if (!Number.isFinite(size) || size <= 0) throw new Error("Viewport size must be a positive length.");
      const viewport: ViewportSettings = { expression, size, gridBase: gridBase.value === "imperial" ? "imperial" : "metric" };
      const nextCPU = {multithreading: enabled.checked, spareThreads: spare.valueAsNumber};
      const nextCache = {cacheMiB: budget.valueAsNumber, cleanupSeconds: interval.valueAsNumber};
      const changeCPU = native && policy && (nextCPU.multithreading !== savedCPU.multithreading ||
        nextCPU.spareThreads !== savedCPU.spareThreads);
      if (changeCPU || nextCache.cacheMiB !== savedCache.cacheMiB) {
        policy = await performance(changeCPU ? nextCPU : undefined, {cacheMiB: nextCache.cacheMiB});
        if (changeCPU) savedCPU = policy.settings;
        if (!dialog.open || request !== revision) return;
      }
      if (nextCache.cleanupSeconds !== savedCache.cleanupSeconds) scheduleCacheCleanup(nextCache.cleanupSeconds);
      savedCache = nextCache;
      localStorage.setItem(performanceKey, JSON.stringify({...savedCPU, ...savedCache}));
      localStorage.setItem(storageKey, JSON.stringify(units));
      localStorage.setItem(viewportStorageKey, JSON.stringify(viewport));
      if (material.value === satinId) localStorage.removeItem(materialKey);
      else if (material.value) localStorage.setItem(materialKey, material.value);
      theme.save();
      shortcuts.save();
      applyViewport(viewport);
      dialog.close();
    } catch (failure) {
      if (!dialog.open || request !== revision) return;
      error.textContent = failure instanceof Error ? failure.message : "Could not save settings.";
      error.hidden = false;
    } finally {
      save.disabled = false;
    }
  };
  document.body.append(dialog);
  return () => {
    if (dialog.open) return;
    setDraft(readDefaultUnits());
    setViewportDraft(readViewportSettings());
    setThreadDraft(savedCPU);
    setCacheDraft(savedCache);
    theme.open();
    shortcuts.open();
    search.value = "";
    updateSearch();
    expandables.forEach((details, index) => { details.open = initialExpansion[index]; });
    error.hidden = true;
    notice.hidden = true;
    const request = ++revision;
    let saved = satinId;
    try { saved = localStorage.getItem(materialKey) || satinId; }
    catch { /* The preset is still available with storage disabled. */ }
    material.replaceChildren(new Option("Stainless steel 304 · Satin", satinId));
    if (saved !== satinId) material.add(new Option("Loading material…", saved));
    material.value = saved;
    material.disabled = true;
    dialog.showModal();
    void materials.collections().then(({system, user}) => {
      if (!dialog.open || request !== revision) return;
      const selected = material.value;
      material.replaceChildren();
      for (const group of [...system, ...user]) for (const section of group.sections) {
        const options = document.createElement("optgroup");
        options.label = group.name + " / " + section.name;
        for (const item of section.materials) options.append(new Option(item.name, item.id));
        material.append(options);
      }
      material.value = selected;
      if (!material.value) material.value = satinId;
      material.disabled = false;
      if (search.value) updateSearch();
    }).catch(() => {
      if (!dialog.open || request !== revision) return;
      error.textContent = "Could not load the material library.";
      error.hidden = false;
    });
  };
}
