import type { EvaluatedFormula, Formula, FormulaDimension, FormulaUnit, Scene } from "@pamatcad/sdk";
import { parameterAutocomplete, resizeFormulaField } from "./formula-autocomplete";

export const unitScale: Record<FormulaUnit, number> = { mm: 1, cm: 10, m: 1000, in: 25.4, ft: 304.8, deg: 1, rad: 180 / Math.PI, scalar: 1 };

// Share only the synchronous binding pass. Focus and explicit completion must
// see later parameter changes, even when the previous read is still pending.
const suggestions = new WeakMap<Scene, ReturnType<Scene["parameters"]["list"]>>();

/** Values exchanged with viewport handles use millimetres and degrees. */
export class FormulaInput {
  value = 0;
  private version = 0;
  private error: HTMLElement;
  private formula: Formula<FormulaUnit>;
  private fields = new Map<HTMLTextAreaElement, () => void>();
  private displayed = new WeakMap<HTMLTextAreaElement, string>();
  private valid = false;
  private literal = false;
  private handleEvent?: Event;
  private evaluation?: { version: number; unit: FormulaUnit; sketch?: string; promise: Promise<number> };
  private finishResize?: () => void;
  private errorMessage = "";
  private showComputedWhenFocused = false;

  constructor(readonly input: HTMLTextAreaElement, readonly dimension: FormulaDimension, private scene: Scene, private changed: () => void,
    private options: {
      unit?: FormulaUnit;
      prepare?: (source: string) => string;
      resolved?: (value: EvaluatedFormula<FormulaUnit>) => void;
      optional?: boolean; sketch?: () => { sceneId: string; id: string } | undefined; resized?: () => void; error?: HTMLElement } = {}) {
    this.formula = input.value;
    this.valid = this.literal = input.value === "0";
    const shared = options.error ?? input.closest(".tool-fields")?.parentElement
      ?.querySelector<HTMLElement>(":scope > .actions > .field-error");
    this.error = shared ?? document.createElement("small");
    if (!shared) {
      this.error.className = "field-error";
      this.error.id = input.id + "-error";
      this.error.setAttribute("aria-live", "polite");
      this.error.hidden = true;
      input.parentElement!.append(this.error);
    }
    this.bind(input, options.resized ?? (() => {}));
  }

  get unit() { return this.options.unit ?? (this.dimension === "scalar" ? "scalar" : this.scene.units[this.dimension]); }

  /** Attach another view of the same expression and computed value. */
  bind(field: HTMLTextAreaElement, resized: () => void) {
    if (this.fields.has(field)) return;
    this.fields.set(field, resized);
    field.spellcheck = false;
    field.setAttribute("aria-describedby", this.error.id);
    // Restore the expression before the shared formula editor selects it.
    field.addEventListener("focus", () => {
      this.finishResize?.();
      const text = this.showComputedWhenFocused && this.valid ? this.computedText : this.source;
      if (field.value !== text) field.value = text;
      this.displayed.set(field, field.value);
      resizeFormulaField(field); resized();
    });
    parameterAutocomplete(field, async () => {
      let read = suggestions.get(this.scene);
      if (!read) {
        read = this.scene.parameters.list();
        suggestions.set(this.scene, read);
        queueMicrotask(() => suggestions.delete(this.scene));
      }
      return (await read).parameters;
    }, resized);
    field.addEventListener("input", event => {
      this.showComputedWhenFocused = false;
      this.version++;
      this.formula = field.value;
      this.displayed.set(field, field.value);
      this.valid = this.literal = event === this.handleEvent && Number.isFinite(this.value);
      // Autocomplete already resized this input during capture. Keep its exact
      // literal intact until focus has moved from the other view.
      this.setError(""); this.sync(field); this.changed();
    });
    field.addEventListener("blur", event => {
      if (event.relatedTarget instanceof HTMLButtonElement) {
        // Keep Apply/Cancel in place between the pointer press and click.
        this.finishResize?.();
        const finish = () => {
          document.removeEventListener("click", finish);
          document.removeEventListener("keyup", finish);
          document.removeEventListener("pointercancel", finish);
          this.finishResize = undefined;
          this.sync();
        };
        this.finishResize = finish;
        document.addEventListener("click", finish, { once: true });
        document.addEventListener("keyup", finish, { once: true });
        document.addEventListener("pointercancel", finish, { once: true });
      }
      this.sync();
      const version = this.version;
      queueMicrotask(() => {
        // Removing an inline editor also blurs it; cancellation must not validate it.
        if (this.options.optional && !field.value.trim()) return;
        if (version === this.version && !this.valid && field.isConnected && document.activeElement !== field) void this.evaluate().catch(() => {});
      });
    });
    this.sync();
  }

  private get source() {
    return typeof this.formula === "object" ? this.formula.expression : typeof this.formula === "number"
      ? `${this.formula}${this.dimension === "length" ? " mm" : this.dimension === "angle" ? " deg" : ""}` : this.formula;
  }

  private get computedText() {
    return `${formatDimension(this.value / unitScale[this.unit])}${this.unit === "scalar" ? "" : " " + this.unit}`;
  }

  private sync(edited?: HTMLTextAreaElement) {
    const text = this.valid ? this.computedText : this.source;
    for (const [field, resized] of this.fields) {
      if (field === edited) continue;
      if (document.activeElement !== field && field.value !== text) field.value = text;
      this.displayed.set(field, field.value);
      if (!this.finishResize) { resizeFormulaField(field); resized(); }
    }
  }

  load(formula: Formula<FormulaUnit>, value?: number, showComputedWhenFocused = false, numericLiteral = false) {
    this.version++;
    this.formula = formula;
    this.showComputedWhenFocused = showComputedWhenFocused;
    const computed = value ?? (typeof formula === "object" ? formula.computed.value * unitScale[formula.computed.unit] : typeof formula === "number" ? formula : undefined);
    this.valid = computed !== undefined;
    this.literal = (numericLiteral || typeof formula === "number") && Number.isFinite(computed);
    if (computed !== undefined) this.value = computed;
    for (const field of this.fields.keys()) if (document.activeElement === field) {
      field.value = showComputedWhenFocused && this.valid ? this.computedText : this.source;
    }
    this.setError(""); this.sync();
  }

  get expression(): Formula<FormulaUnit> {
    // Also accommodate programmatic edits before their input event is dispatched.
    for (const field of this.fields.keys()) if (field.value !== this.displayed.get(field)) {
      this.version++;
      this.formula = field.value; this.valid = this.literal = false; this.displayed.set(field, field.value);
    }
    return this.formula;
  }

  get needsEvaluation() { return !this.literal || !this.valid; }

  async evaluate(): Promise<number> {
    const expression = this.expression;
    if (!this.needsEvaluation) return this.value;
    const sketch = this.options.sketch?.(), unit = this.unit;
    const pending = this.evaluation;
    if (pending && pending.version === this.version && pending.unit === unit && pending.sketch === sketch?.id) return pending.promise;
    const version = ++this.version;
    try {
      if (typeof expression === "string" && !expression.trim()) throw new Error("Enter a value.");
      const source = this.source;
      const prepared = this.options.prepare?.(source);
      const input = prepared === undefined || prepared === source ? expression :
        typeof expression === "object" ? { ...expression, expression: prepared } : prepared;
      const promise = this.scene.evaluateFormula(input, { expectedDimension: this.dimension, unit: this.options.unit, sketch })
        .then(result => {
          if (version === this.version && this.input.isConnected)
            this.options.resolved?.({ ...result, expression: source });
          return result.computed.value * unitScale[result.computed.unit];
        });
      this.evaluation = { version, unit, sketch: sketch?.id, promise };
      const value = await promise;
      if (version === this.version && [...this.fields.keys()].some(field => field.isConnected)) {
        this.value = value; this.valid = true; this.setError(""); this.sync();
      }
      return value;
    } catch (error) {
      if (version === this.version && [...this.fields.keys()].some(field => field.isConnected)) {
        this.valid = false; this.setError(error instanceof Error ? error.message : String(error));
      }
      throw error;
    } finally {
      if (this.evaluation?.version === version) this.evaluation = undefined;
    }
  }

  setFromHandle(value: number, input = this.input) {
    const displayed = Number((value / unitScale[this.unit]).toPrecision(12));
    this.value = displayed * unitScale[this.unit];
    input.value = `${displayed}${this.unit === "scalar" ? "" : " " + this.unit}`;
    this.handleEvent = new Event("input", { bubbles: true });
    input.dispatchEvent(this.handleEvent);
    this.handleEvent = undefined;
    input.focus({ preventScroll: true });
    input.select();
  }

  invalidate() { this.version++; this.finishResize?.(); }

  setError(message: string) {
    for (const field of this.fields.keys()) {
      field.setCustomValidity(message);
      field.setAttribute("aria-invalid", String(!!message));
    }
    if (message || this.error.textContent === this.errorMessage) {
      this.error.textContent = message;
      // A shared footer also receives operation errors directly from its tool.
      this.error.hidden = !message && !this.error.closest(".actions");
    }
    this.errorMessage = message;
  }
}

export function lengthStep(mmPerPixel: number, screenPixels: number, unit: FormulaUnit, value: number): number {
  const scale = unitScale[unit];
  const desired = mmPerPixel * screenPixels / 50 / scale;
  if (unit === "in" && Math.abs(value / scale) < 10) {
    return 2 ** Math.round(Math.log2(Math.max(desired, 1 / 1024))) * scale;
  }
  return niceValue(desired) * scale;
}

/** Closest proportional decimal value, shared by drag steps and geometry defaults. */
export function niceValue(desired: number): number {
  const power = 10 ** Math.floor(Math.log10(Math.max(desired, 1e-9)));
  const candidates = [1, 2, 2.5, 5, 10].map((n) => n * power);
  return candidates.reduce((best, n) => Math.abs(Math.log(n / desired)) < Math.abs(Math.log(best / desired)) ? n : best);
}

/** Round numeric presentation only; expressions and stored values retain their precision. */
export function formatDimension(value: number | string): string {
  if (typeof value === "number") return String(Number(value.toFixed(4)));
  const literal = value.trim().match(/^([+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?)(\s*(?:mm|cm|m|in|ft|deg|rad))?$/i);
  return literal ? formatDimension(Number(literal[1])) + (literal[2] ?? "") : value;
}
