import type { Workbench } from "./ribbon";

const storageKey = "pamatcad.settings.shortcuts";
// Keep Control literal for this chord. macOS uses Command+Space for Spotlight.
const controlSpace = "Ctrl+Space";
const mac = /Mac|iPhone|iPad/.test(navigator.platform);
const doubleKeys = new Map([
  ["Shift", "DoubleShift"], ["Control", "DoubleCtrl"], ["Alt", "DoubleAlt"], [" ", "DoubleSpace"],
]);
if (mac) doubleKeys.set("Meta", "DoubleCmd");
const doubleBindings = new Set(doubleKeys.values());
const completedTaps = new WeakMap<KeyboardEvent, string>();
type Shortcut = [id: string, label: string, defaultKey: string, command?: HTMLButtonElement, section?: string];
type Bindings = Record<string, string>;
type Scope = Workbench | "global";
const globalActions: Shortcut[] = [
  ["open", "Open", "Ctrl+KeyO"],
  ["save", "Save", "Ctrl+KeyS"],
  ["close", "Close document", "Ctrl+KeyW"],
  ["undo", "Undo", "Ctrl+KeyZ"],
  ["redo", "Redo", "Ctrl+Shift+KeyZ"],
  ["autocomplete", "Formula autocomplete", controlSpace],
  ["commandSearch", "Command search", "DoubleShift"],
  ["measure", "Measure", "KeyM"],
  ["home", "Home (fit isometric view)", "KeyH"],
];
const defaults: Bindings = {
  "new-sketch": "KeyS", extrude: "KeyE", revolve: "KeyR", sweep: "KeyW", loft: "KeyL",
  fillet: "KeyF", offsetFace: "KeyO",
  rectangle: "KeyR", circle: "KeyC", text: "KeyT", project: "KeyP", vertical: "KeyV",
  horizontal: "KeyH", equal: "KeyE", line: "KeyL", dimension: "KeyD",
};
const clipboard = new Map([["Ctrl+KeyC", "Copy"], ["Ctrl+KeyV", "Paste"], ["Ctrl+KeyX", "Cut"]]);
const groups: { title: string; scopes: Scope[]; actions: Shortcut[] }[] = [
  { title: "Global", scopes: ["global"], actions: globalActions },
];
const byScope = new Map<Scope, Shortcut[]>([["global", globalActions]]);
const keyPattern = /^(?!Space$)(Ctrl\+)?(Alt\+)?(Shift\+)?(Space|Key[A-Z]|Digit\d|F(?:[1-9]|1\d|2[0-4])|Numpad\d|Backquote|Minus|Equal|BracketLeft|BracketRight|Backslash|Semicolon|Quote|Comma|Period|Slash)$/;
const formulaKey = /^(Ctrl\+|Alt\+|Shift\+Space$|(?:Shift\+)?F\d+$|Double(?:Shift|Ctrl|Alt|Cmd)$)/;

function chord(event: KeyboardEvent) {
  if (event.type === "keyup") return completedTaps.get(event) ?? "";
  if (event.isComposing || event.ctrlKey && event.metaKey || event.getModifierState("AltGraph")) return "";
  const value = (event.ctrlKey || event.metaKey ? "Ctrl+" : "") + (event.altKey ? "Alt+" : "") +
    (event.shiftKey ? "Shift+" : "") + event.code;
  if (value === controlSpace && event.metaKey) return "";
  return keyPattern.test(value) ? value : "";
}

function display(value: string) {
  if (doubleBindings.has(value)) return mac && value === "DoubleAlt" ? "Double Option" : value.replace("Double", "Double ");
  const primary = value !== controlSpace && mac ? "Cmd" : "Ctrl";
  return value.replace(/^Ctrl/, primary).replace(/(Key|Digit)(\w)$/, "$2").replaceAll("+", " + ");
}

function readBindings(): Bindings {
  try {
    const stored = JSON.parse(localStorage.getItem(storageKey) ?? "{}");
    const result: Bindings = {};
    for (const { actions } of groups) for (const [id] of actions) {
      const value = stored[id];
      if (id === "autocomplete" && value && !formulaKey.test(value)) continue;
      if (value === "" || doubleBindings.has(value) || typeof value === "string" && keyPattern.test(value) && !clipboard.has(value)) result[id] = value;
    }
    for (const group of byScope.values()) {
      const keys = group.map(([id,, key]) => result[id] ?? key).filter(Boolean);
      if (new Set(keys).size !== keys.length) return {};
    }
    return result;
  } catch { return {}; }
}

let saved: Bindings = {};

export function registerRibbonShortcuts(sections: { host: HTMLElement; caption: HTMLElement; commands: HTMLButtonElement[] }[]) {
  // Retain the original commands even when the ribbon moves them into overflow.
  const ribbons: [string[], Workbench[], string][] = [
    [["solid-ribbon"], ["solid"], "Solid"],
    [["surface-ribbon"], ["surface"], "Surface"],
    [["sketch-ribbon"], ["sketch"], "Sketch"],
    [["construction-ribbon", "configuration-ribbon"], ["solid", "sketch","surface","sheetMetal"], "Solid, Surface, Sketch & Sheet Metal"],
    [["mesh-ribbon"], ["mesh"], "Mesh"],
    [["support-ribbon"], ["3d"], "3D"],
    [["sheetMetal-ribbon"], ["sheetMetal"], "Sheet Metal"],
    [["cam-ribbon"], ["cam"], "CAM"],
  ];
  for (const [hosts, scopes, title] of ribbons) {
    const actions: Shortcut[] = [];
    for (const section of sections) {
      if (!hosts.includes(section.host.id)) continue;
      for (const command of section.commands) {
        const { tool, constraint, construction, partCommand, cam, tooltip } = command.dataset;
        // Keep the original IDs for existing user assignments.
        const id = command.id || tool || constraint || (construction ? "construction:" + construction
          : partCommand ? "part:" + partCommand : cam ? "cam:" + cam : "");
        if (!id) continue;
        const label = id === "new-sketch" ? "Sketch" : tooltip || command.getAttribute("aria-label") || command.textContent.trim();
        actions.push([id, label, defaults[id] ?? "", command, section.caption.textContent]);
      }
    }
    groups.push({ title, scopes, actions });
    for (const scope of scopes) byScope.set(scope, [...byScope.get(scope) ?? [], ...actions]);
  }
  saved = readBindings();
}

export function shortcutAction(event: KeyboardEvent, workbench?: Workbench) {
  const value = chord(event);
  if (!value || clipboard.has(value)) return;
  const matches = ([id,, key]: Shortcut) => (saved[id] ?? key) === value;
  const local = workbench && byScope.get(workbench)?.find(matches);
  return local?.[3] ?? globalActions.find(matches)?.[0];
}

// Mark only the second release. The recorder, formula fields and editor then
// resolve the same gesture in their own shortcut contexts.
export function initDoubleTaps() {
  const interval = 350;
  let pressed: KeyboardEvent | undefined, previous: KeyboardEvent | undefined;
  let dragging = false;
  const reset = () => { pressed = previous = undefined; };
  window.addEventListener("blur", () => { dragging = false; reset(); });
  document.addEventListener("focusin", reset, true);
  document.addEventListener("pointerdown", () => { dragging = true; reset(); }, true);
  for (const type of ["pointerup", "pointercancel"]) {
    document.addEventListener(type, () => { dragging = false; reset(); }, true);
  }
  document.addEventListener("wheel", reset, { capture: true, passive: true });
  document.addEventListener("keydown", event => {
    if (dragging || pressed || event.repeat || event.isComposing || !doubleKeys.has(event.key) ||
        event.getModifierState("AltGraph") || event.ctrlKey && event.key !== "Control" ||
        event.metaKey && event.key !== "Meta" || event.shiftKey && event.key !== "Shift" ||
        event.altKey && event.key !== "Alt") {
      reset();
      return;
    }
    pressed = event;
  }, true);
  document.addEventListener("keyup", event => {
    if (!pressed || event.code !== pressed.code || event.key !== pressed.key || event.isComposing ||
        event.timeStamp - pressed.timeStamp > interval) {
      reset();
      return;
    }
    pressed = undefined;
    if (previous && previous.key === event.key && previous.target === event.target && event.timeStamp - previous.timeStamp <= interval) {
      completedTaps.set(event, doubleKeys.get(event.key)!);
      reset();
    } else previous = event;
  }, true);
}

export function initShortcutSettings(panel: HTMLElement) {
  let draft: Bindings = {};
  const rows = new Map<string, { record: HTMLButtonElement; clear: HTMLButtonElement; hint: HTMLElement }>();
  const binding = ([id,, key]: Shortcut) => draft[id] ?? key;
  let recording: string | undefined;

  function render() {
    const conflicts = new Map<string, string[]>();
    for (const { title, actions } of groups) {
      if (actions === globalActions) continue;
      for (const action of actions) {
        const key = binding(action);
        if (!key) continue;
        const global = globalActions.find(other => other[0] !== "autocomplete" && binding(other) === key);
        if (!global) continue;
        const [id, label] = global;
        const matches = conflicts.get(id) ?? [];
        matches.push(title + " → " + action[1]);
        conflicts.set(id, matches);
        conflicts.set(action[0], ["Global → " + (id === "home" ? "Home" : label)]);
      }
    }
    for (const { actions } of groups) for (const action of actions) {
      const [id] = action;
      const { record, clear, hint } = rows.get(id)!;
      const key = binding(action);
      record.textContent = recording === id ? "Press keys…" : display(key) || "Unassigned";
      record.setAttribute("aria-pressed", String(recording === id));
      clear.disabled = !key;
      const global = actions === globalActions;
      const matches = conflicts.get(id);
      hint.textContent = matches ? (global ? "Conflicts with " : "Overrides ") + matches.join(", ") : "";
      hint.hidden = !matches;
      hint.classList.toggle("conflict", global && !!matches);
    }
  }

  for (const { title, scopes, actions } of groups) {
    const peers = groups.filter(group => group.scopes.some(scope => scopes.includes(scope)));
    const section = document.createElement("details");
    section.className = "settings-section";
    section.open = actions === globalActions;
    section.innerHTML = `<summary>${title}</summary><fieldset aria-label="${title}"></fieldset>`;
    const fields = section.querySelector("fieldset")!;
    panel.append(section);
    for (const [id, label, defaultKey,, caption] of actions) {
      const row = document.createElement("div");
      row.className = "shortcut-row";
      if (caption) row.dataset.ribbonSection = caption;
      row.innerHTML = `<span></span><button type="button"></button><button type="button">Clear</button>
        <small role="status" hidden></small>`;
      row.querySelector("span")!.textContent = label;
      const [record, clear] = row.querySelectorAll("button");
      record.setAttribute("aria-label", label + " shortcut");
      clear.setAttribute("aria-label", "Clear " + label + " shortcut");
      const hint = row.querySelector("small")!;
      hint.id = "shortcut-hint-" + id;
      record.setAttribute("aria-describedby", hint.id);
      rows.set(id, { record, clear, hint });
      fields.append(row);
      record.onclick = () => {
        record.focus();
        recording = recording === id ? undefined : id;
        render();
      };
      record.onblur = () => {
        if (recording === id) { recording = undefined; render(); }
      };
      record.onkeydown = record.onkeyup = (event: KeyboardEvent) => {
        if (recording !== id || event.code === "Tab" || event.type === "keyup" && !completedTaps.has(event)) return;
        event.preventDefault();
        event.stopPropagation();
        const key = chord(event);
        if (event.repeat || !key && (doubleKeys.has(event.key) || /^(Control|Meta|Shift|Alt)(Left|Right)$/.test(event.code))) return;
        recording = undefined;
        render();
        if (event.code === "Escape") return;
        let duplicate = clipboard.get(key);
        for (const group of peers) {
          const other = key && group.actions.find(action => action[0] !== id && binding(action) === key);
          if (other) { duplicate = group.title + " → " + other[1]; break; }
        }
        if (!key || duplicate || id === "autocomplete" && !formulaKey.test(key)) {
          hint.textContent = duplicate ? "Conflicts with " + duplicate
            : id === "autocomplete" ? "Use Ctrl or Alt with a key, Shift + Space, a function key or a double modifier tap so you can still type formulas."
            : "Use a letter, number, punctuation, function key, modified Space or double tap.";
          hint.classList.add("conflict");
          hint.hidden = false;
          return;
        }
        if (key === defaultKey) delete draft[id];
        else draft[id] = key;
        render();
      };
      clear.onclick = () => { draft[id] = ""; render(); };
    }
    if (actions === globalActions) {
      for (const [key, name] of clipboard) {
        const row = document.createElement("div");
        row.className = "shortcut-row";
        row.innerHTML = `<span>${name}</span><kbd>${display(key)}</kbd><small>System</small>`;
        fields.append(row);
      }
    }
  }
  return {
    open() { recording = undefined; draft = { ...saved }; render(); },
    reset() { recording = undefined; draft = {}; render(); },
    save() {
      localStorage.setItem(storageKey, JSON.stringify(draft));
      saved = { ...draft };
    },
  };
}
