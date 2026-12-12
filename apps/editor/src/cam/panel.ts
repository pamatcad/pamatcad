import "./style.css";
export function node<K extends keyof HTMLElementTagNameMap>(tag: K, parent: HTMLElement, label?: string) {
  const el = document.createElement(tag);
  if (label !== undefined) el.textContent = label;
  parent.append(el);
  return el;
}
export function button(parent: HTMLElement, label: string, run: () => unknown) {
  const b = node("button", parent, label);
  b.type = "button";
  b.onclick = () => void Promise.resolve().then(run).catch(report);
  return b;
}
export function report(error: unknown) {
  const box = document.getElementById("cam-error") ?? document.getElementById("cam-message");
  if (box) box.textContent = error instanceof Error ? error.message : String(error);
}
export function row(parent: HTMLElement, label: string) {
  const l = node("label", parent);
  node("span", l, label);
  return l;
}
export function input(
  parent: HTMLElement,
  label: string,
  value: string | number | boolean,
  change: (v: string) => void,
) {
  const field = node("input", row(parent, label));
  if (typeof value === "boolean") {
    field.type = "checkbox";
    field.checked = value;
  } else {
    field.value = String(value);
    if (typeof value === "number") {
      field.type = "number";
      field.step = "any";
      field.required = true;
    }
  }
  field.oninput = () => change(field.type === "checkbox" ? String(field.checked) : field.value);
  return field;
}
export function field<T extends object, K extends keyof T>(parent: HTMLElement, label: string, obj: T, key: K) {
  const value = obj[key];
  return input(parent, label, value as string | number | boolean, (s) => {
    obj[key] = (typeof value === "boolean" ? s === "true" : typeof value === "number" ? Number(s) : s) as T[K];
  });
}
export function select(
  parent: HTMLElement,
  label: string,
  value: string,
  values: (string | [string, string])[],
  change: (v: string) => void,
) {
  const el = node("select", row(parent, label));
  for (const item of values) {
    const [v, text] = typeof item === "string" ? [item, item] : item;
    node("option", el, text).value = v;
  }
  el.value = value;
  el.onchange = () => change(el.value);
  return el;
}
export function choices<T extends { id: string; name: string }>(entries: T[]): [string, string][] {
  return entries.map((e) => [e.id, e.name]);
}
export function strip(parent: HTMLElement) {
  const div = node("div", parent);
  div.className = "cam-strip";
  return div;
}
export function tabs(parent: HTMLElement, names: string[]) {
  const bar = strip(parent),
    sections = names.map(() => node("section", parent));
  const controls = names.map((name, i) => button(bar, name, () => show(i)));
  function show(i: number) {
    sections.forEach((s, j) => {
      s.hidden = i !== j;
      controls[j].setAttribute("aria-pressed", String(i === j));
    });
  }
  show(0);
  return sections;
}
export class Panel {
  root = node("form", document.querySelector("main")!);
  body = node("div", this.root);
  footer = node("footer", this.root);
  constructor(title: string, close: () => void) {
    this.root.id = "cam-panel";
    this.root.setAttribute("aria-label", title);
    const header = node("header", this.root);
    this.root.prepend(header);
    node("h2", header, title);
    button(header, "×", close).ariaLabel = "Close CAM window";
    this.body.className = "cam-body";
    const message = node("output", this.footer);
    message.id = "cam-error";
    message.role = "alert";
    button(this.footer, "Close", close);
    this.root.onsubmit = (e) => e.preventDefault();
    this.root.onkeydown = (e) => {
      e.stopPropagation();
      if (e.key === "Escape") close();
    };
  }
  save(label: string, run: () => unknown) {
    const b = button(this.footer, label, async () => {
      if (!this.root.reportValidity()) return;
      b.disabled = true;
      try {
        await run();
      } finally {
        b.disabled = false;
      }
    });
    b.className = "cam-primary";
  }
}
export async function download(filename: string, content: string) {
  if (import.meta.env.MODE === "desktop") {
    const { invoke } = await import("@tauri-apps/api/core");
    return invoke("save_cam_file", { filename, content });
  }
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([content], { type: "text/plain" }));
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 60000);
}
