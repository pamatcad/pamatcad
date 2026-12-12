import type { SceneUnits } from "@pamatcad/sdk";
import "./settings.css";

type DefaultUnits = Required<SceneUnits>;

const storageKey = "pamatcad.settings.defaultUnits";
const viewportStorageKey = "pamatcad.settings.viewport";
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
const defaults: DefaultUnits = { length: "mm", angle: "deg", weight: "g" };
const choices = {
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
  const { length, angle, weight } = candidate ?? {};
  return {
    length: typeof length === "string" && Object.hasOwn(choices.length, length) ? length : defaults.length,
    angle: typeof angle === "string" && Object.hasOwn(choices.angle, angle) ? angle : defaults.angle,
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

export function initSettings(evaluateLength: (expression: string) => Promise<number>, applyViewport: (settings: ViewportSettings) => void) {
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
  const fields = {
    length: form.querySelector<HTMLSelectElement>('[name="length"]')!,
    angle: form.querySelector<HTMLSelectElement>('[name="angle"]')!,
    weight: form.querySelector<HTMLSelectElement>('[name="weight"]')!,
  };
  const keys = ["length", "angle", "weight"] as const;
  for (const key of keys) {
    for (const [value, label] of Object.entries(choices[key])) {
      fields[key].add(new Option(label, value));
    }
  }
  const setDraft = (units: DefaultUnits) => {
    for (const key of keys) fields[key].value = units[key];
  };
  const viewportSize = form.querySelector<HTMLInputElement>('[name="viewport-size"]')!;
  viewportSize.addEventListener("focus", () => viewportSize.select());
  const gridBase = form.querySelector<HTMLSelectElement>('[name="grid-base"]')!;
  const setViewportDraft = (settings: ViewportSettings) => {
    viewportSize.value = settings.expression;
    gridBase.value = settings.gridBase;
  };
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
        const controls = [...details.querySelectorAll<HTMLLabelElement>("label")].map(row => {
          const label = searchableLabel(row.querySelector("span")!);
          const options = [...row.querySelectorAll("option")].flatMap(option => words(option.label));
          return {row, label, words: [...sectionWords, ...label.words, ...options]};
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
            const hit = matches(control.words);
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
  dialog.addEventListener("close", () => { revision++; });
  form.querySelector<HTMLButtonElement>(".settings-reset")!.onclick = () => {
    setDraft(defaults);
    setViewportDraft(viewportDefaults);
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
      localStorage.setItem(storageKey, JSON.stringify(units));
      localStorage.setItem(viewportStorageKey, JSON.stringify(viewport));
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
    search.value = "";
    updateSearch();
    expandables.forEach((details, index) => { details.open = initialExpansion[index]; });
    error.hidden = true;
    notice.hidden = true;
    dialog.showModal();
  };
}
