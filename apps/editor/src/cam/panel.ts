import "./style.css";
import type { CamTool, Formula, FormulaUnit, Scene } from "@pamatcad/sdk";
import { FormulaInput, unitScale } from "../formula-input";
import { initToolWindow } from "../tool-window";

export function mm(value: Formula<FormulaUnit>, inches = false) {
  if (typeof value === "number") return value * (inches ? 25.4 : 1);
  return typeof value === "object" ? value.computed.value * unitScale[value.computed.unit] : NaN;
}

export function diameterLabel(tool: CamTool) {
  const diameter = mm(tool.diameter, tool.inches) / (tool.inches ? 25.4 : 1);
  return "Ø " + Number(diameter.toPrecision(8)) + (tool.inches ? " in" : " mm");
}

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
  l.className = "extrude-row";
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
  root = node("form", document.getElementById("viewport")!);
  body = node("div", this.root);
  footer = node("footer", this.root);
  private window: ReturnType<typeof initToolWindow>;
  private formulas = new WeakMap<HTMLTextAreaElement, FormulaInput>();
  private revision = 0;
  constructor(title: string, private scene: Scene, close: () => void) {
    this.root.id = "cam-panel";
    this.root.setAttribute("aria-label", title);
    const heading = node("h2", this.root, title);
    heading.tabIndex = 0;
    this.root.prepend(heading);
    this.body.className = "tool-fields extrude-fields cam-body";
    this.footer.className = "actions";
    const message = node("output", this.footer);
    message.id = "cam-error";
    message.className = "field-error";
    message.role = "alert";
    button(this.footer, "Close", close);
    this.window = initToolWindow(this.root, () => {});
    this.window.restore();
    button(this.root.querySelector(".tool-window-header")!, "×", close).ariaLabel = "Close CAM window";
    this.root.oninput = () => this.revision++;
    this.root.onsubmit = (e) => e.preventDefault();
    this.root.onkeydown = (e) => {
      e.stopPropagation();
      if (e.key === "Escape") close();
    };
  }
  dispose() {
    this.window.dispose();
    this.root.remove();
  }
  formula<T extends object, K extends keyof T>(parent: HTMLElement, label: string, obj: T, key: K,
    unit: "mm" | "in" | "deg" = "mm", changed?: () => void, tool?: () => CamTool) {
    const field = node("textarea", row(parent, label));
    field.rows = 1;
    field.parentElement!.classList.add("formula-field");
    const input = new FormulaInput(field, unit === "deg" ? "angle" : "length", this.scene, () => {
      obj[key] = input.expression as T[K];
      void input.evaluate().catch(() => {});
    }, {
      unit,
      prepare: tool && (source => {
        const t = tool();
        return source.replaceAll("tool.diameter", "(" + mm(t.diameter, t.inches) + " mm)");
      }),
      resolved: value => {
        obj[key] = value as T[K];
        changed?.();
      },
    });
    this.formulas.set(field, input);
    const value = obj[key] as Formula<FormulaUnit>;
    if (unit === "in" && typeof value === "number") input.load(value + " in", value * 25.4, false, true);
    else input.load(value);
    if (typeof value !== "number") void input.evaluate().catch(() => {});
    return input;
  }
  async evaluateFormulas(changedTool = false) {
    const fields = this.body.querySelectorAll<HTMLTextAreaElement>("textarea.formula-editor:enabled");
    await Promise.all([...fields].map(field => {
      const formula = this.formulas.get(field);
      if (changedTool) formula?.invalidate();
      return formula?.evaluate();
    }));
  }
  save(label: string, run: () => unknown) {
    const b = button(this.footer, label, async () => {
      const revision = this.revision;
      b.disabled = true;
      try {
        await this.evaluateFormulas();
        if (revision !== this.revision || !this.root.isConnected || !this.root.reportValidity()) return;
        await run();
      } finally {
        b.disabled = false;
      }
    });
    return b;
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
