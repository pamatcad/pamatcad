import type { DocumentParameter } from "@pamatcad/sdk";
import { shortcutAction } from "./shortcuts";
import "./formula-autocomplete.css";

type Suggestion = Pick<DocumentParameter, "name" | "unit"> & Partial<Pick<DocumentParameter, "computed">>;
let nextList = 0;
const fieldParameters = new WeakMap<HTMLTextAreaElement, Suggestion[]>();

/** Resize without dispatching input or changing the stored expression/selection. */
export function resizeFormulaField(input: HTMLElement) {
  if (!(input instanceof HTMLTextAreaElement) || !input.classList.contains("formula-editor")) return;
  const text = input.value;
  const references = new Set([...text.matchAll(/(?:^|[+*/(,<>=-]|\b(?:and|or|not)\b)\s*(?!not\s+[a-z_])([a-z_][a-z0-9_]*)\b(?!\s*[\[(])/g)].map(match => match[1]));
  for (const match of text.matchAll(/\bparameters\[([a-z_][a-z0-9_]*)\]/g)) references.add(match[1]);
  const longest = Math.max(0, ...(fieldParameters.get(input) ?? []).filter(p => references.has(p.name)).map(p => p.name.length));
  const compact = input.matches(".sketch-dimension-input, .sketch-live-dimensions > textarea");
  const move = input.matches(".sketch-move-field > textarea");
  const edge = input.matches(".edge-field > textarea");
  const columns = Math.max(compact ? 7 : move ? 8 : edge || input.matches(".extrude-field, .sweep-field") ? 6 : 12, longest * 3, Math.min(text.length + (compact || move ? 1 : 2), 40));
  input.style.setProperty("--formula-columns", String(columns));
  input.style.width = `calc(${columns}ch + ${compact ? 29 : move ? 6 : edge ? 0 : 18}px)`;
  const panel = input.closest<HTMLElement>("#tool-panel, #cam-panel");
  if (panel) {
    const widths = [...panel.querySelectorAll<HTMLElement>("textarea.formula-editor")]
      .filter(field => field.getClientRects().length)
      .map(field => Number(field.style.getPropertyValue("--formula-columns")));
    panel.style.setProperty("--formula-min-width", `calc(${Math.max(12, ...widths)}ch + 140px)`);
  }
  const dialog = input.closest<HTMLElement>("#parameters-dialog");
  if (dialog) {
    const widths = [...dialog.querySelectorAll<HTMLElement>("textarea.formula-editor")]
      .map(field => Number(field.style.getPropertyValue("--formula-columns")));
    dialog.style.setProperty("--formula-min-width", `calc(${Math.max(12, ...widths)}ch + 570px)`);
  }
  input.rows = Math.max(1, Math.ceil(text.length / 40));
  input.style.height = "auto";
  if (input.getClientRects().length) {
    const style = getComputedStyle(input);
    const border = parseFloat(style.borderTopWidth) + parseFloat(style.borderBottomWidth);
    input.style.height = `${Math.max(input.offsetHeight, input.scrollHeight + border)}px`;
  }
}

/** Completes parameter operands without taking ownership of formula validation. */
export function parameterAutocomplete(input: HTMLTextAreaElement, parameters: () => Suggestion[] | Promise<Suggestion[]>, resized: () => void = () => {}) {
  const list = document.createElement("div");
  list.id = `parameter-completions-${++nextList}`;
  list.className = "formula-completions";
  if (input.matches(".sketch-dimension-input, .sketch-live-dimensions > textarea")) list.classList.add("sketch-completions");
  list.setAttribute("role", "listbox");
  list.setAttribute("aria-label", "Parameter suggestions");
  input.autocomplete = "off";
  input.classList.add("formula-editor");
  input.wrap = "soft";
  input.setAttribute("role", "combobox");
  input.setAttribute("aria-autocomplete", "list");
  input.setAttribute("aria-controls", list.id);
  input.setAttribute("aria-expanded", "false");
  let available: Suggestion[] = [], matches: Suggestion[] = [];
  let selected = 0, request = 0, frame = 0;
  let forced = false, accepting = false;
  let renderedRange = "";
  const resize = () => { resizeFormulaField(input); resized(); };

  const close = () => {
    cancelAnimationFrame(frame);
    list.remove();
    matches = [];
    renderedRange = "";
    input.setAttribute("aria-expanded", "false");
    input.removeAttribute("aria-activedescendant");
  };
  const range = () => {
    const text = input.value;
    let start = input.selectionStart ?? text.length, end = input.selectionEnd ?? start;
    const caret = start;
    while (start > 0 && /[a-z0-9_]/.test(text[start - 1])) start--;
    while (end < text.length && /[a-z0-9_]/.test(text[end])) end++;
    const prefix = text.slice(start, caret), token = text.slice(start, end);
    // Operands begin at the start or after an operator/parenthesis. In particular,
    // don't offer names inside references, unit suffixes or scientific literals.
    const before = text.slice(0, start).trimEnd();
    if (before && !/(?:[+*/(,<>=-]|\b(?:and|or|not))$/.test(before)) return;
    if (token === "if" && text.slice(end).trimStart().startsWith("(")) return;
    if (token && !/^[a-z_][a-z0-9_]*$/.test(token)) return;
    if (!forced && !prefix) return;
    return { start, end, prefix, token };
  };
  const position = () => {
    if (!list.isConnected) return;
    const rect = input.getBoundingClientRect();
    if (!input.isConnected || document.activeElement !== input || input.disabled || !rect.width || !rect.height || input.closest("[hidden]")) {
      close();
      return;
    }
    const width = list.getBoundingClientRect().width;
    list.style.left = `${Math.max(8, Math.min(rect.left, innerWidth - width - 8))}px`;
    const height = list.getBoundingClientRect().height;
    list.style.top = `${Math.max(8, rect.bottom + height + 4 <= innerHeight - 8 ? rect.bottom + 4 : rect.top - height - 4)}px`;
    frame = requestAnimationFrame(position);
  };
  const activate = () => {
    for (const [index, row] of [...list.children].entries()) row.setAttribute("aria-selected", String(index === selected));
    const row = list.children[selected] as HTMLElement | undefined;
    if (row) {
      input.setAttribute("aria-activedescendant", row.id);
      row.scrollIntoView({ block: "nearest" });
    }
  };
  const accept = (index: number) => {
    const span = range(), suggestion = matches[index];
    if (!span || !suggestion) return;
    input.setRangeText(suggestion.name, span.start, span.end, "end");
    close();
    forced = false;
    accepting = true;
    input.dispatchEvent(new Event("input", { bubbles: true }));
    accepting = false;
    input.focus({ preventScroll: true });
  };
  const render = () => {
    const span = range();
    if (document.activeElement !== input || input.disabled || !span || !forced && available.some(p => p.name === span.token)) {
      close();
      return;
    }
    const nextRange = `${span.start}:${span.end}:${span.prefix}`;
    const activeName = nextRange === renderedRange ? matches[selected]?.name : undefined;
    matches = available.filter(p => /^[a-z_][a-z0-9_]*$/.test(p.name) && p.name.includes(span.prefix))
      .sort((a, b) => a.name.localeCompare(b.name));
    if (!matches.length) { close(); return; }
    selected = Math.max(0, matches.findIndex(p => p.name === activeName));
    renderedRange = nextRange;
    list.replaceChildren();
    for (const [index, parameter] of matches.entries()) {
      const row = document.createElement("div");
      row.id = `${list.id}-${index}`;
      row.setAttribute("role", "option");
      const name = document.createElement("span"), value = document.createElement("span");
      name.textContent = parameter.name;
      value.textContent = `${parameter.computed ? Number(parameter.computed.value.toPrecision(12)) : "—"}${parameter.unit === "scalar" ? "" : " " + parameter.unit}`;
      value.className = "formula-completion-value";
      row.append(name, value);
      row.addEventListener("pointerdown", event => { event.preventDefault(); event.stopPropagation(); });
      row.addEventListener("click", event => { event.preventDefault(); event.stopPropagation(); accept(index); });
      list.append(row);
    }
    if (!list.isConnected) (input.closest("dialog") ?? document.body).append(list);
    input.setAttribute("aria-expanded", "true");
    cancelAnimationFrame(frame);
    position();
    activate();
  };
  const load = async () => {
    const version = ++request;
    try {
      const values = await parameters();
      if (version !== request) return;
      available = values;
      fieldParameters.set(input, available);
      resize();
      render();
    } catch { if (version === request) close(); }
  };
  input.addEventListener("focus", () => {
    input.select();
    available = []; forced = false; void load();
  });
  input.addEventListener("blur", () => { request++; close(); });
  input.addEventListener("input", () => { resize(); if (!accepting) { forced = false; render(); } }, { capture: true });
  input.addEventListener("click", () => { if (!accepting) render(); });
  const handleKey = (event: KeyboardEvent) => {
    if (event.isComposing) return;
    if (shortcutAction(event) === "autocomplete") {
      event.preventDefault(); event.stopImmediatePropagation();
      forced = true; void load(); return;
    }
    if (event.type === "keyup") {
      if (["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) render();
      return;
    }
    if (!list.isConnected) return;
    if (event.key === "Tab" && input.closest(".sketch-live-dimensions") && !event.altKey && !event.ctrlKey && !event.metaKey) {
      if (event.shiftKey) close(); else accept(selected);
      // Let the sketch's Tab handler move to the next dimension after completion.
      return;
    }
    if (["ArrowDown", "ArrowUp", "Enter", "Tab", "Escape"].includes(event.key) && !event.altKey && !event.ctrlKey && !event.metaKey) {
      event.preventDefault(); event.stopImmediatePropagation();
      if (event.key === "Escape") { request++; close(); forced = false; }
      else if (event.key === "Enter" || event.key === "Tab") accept(selected);
      else { selected = (selected + (event.key === "ArrowDown" ? 1 : -1) + matches.length) % matches.length; activate(); }
    }
  };
  input.addEventListener("keydown", handleKey, { capture: true });
  input.addEventListener("keyup", handleKey);
  input.addEventListener("beforeinput", event => {
    if (event.inputType === "insertLineBreak" || event.inputType === "insertParagraph") event.preventDefault();
  });
  resize();
  void load();
}
