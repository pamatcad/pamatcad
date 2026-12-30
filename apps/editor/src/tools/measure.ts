import type { MeasureGeometry, MeasurePick, Measurement, Scene } from "@pamatcad/sdk";
import { unitScale } from "../formula-input";
import { anglePath, type MeasureAnnotation, type WorldPoint } from "../measure-overlay";
import { selectionKey, type SelectionItem } from "../selection";

function geometry(item: SelectionItem): MeasureGeometry | undefined {
  switch (item.kind) {
    case "point":
    case "sketchPoint":
    case "vertex":
    case "edge":
    case "face":
      return { type: item.kind, reference: item.ref } as MeasureGeometry;
  }
}

const quantity = new Intl.NumberFormat("en", { maximumFractionDigits: 4, useGrouping: false });

async function copyNumber(value: string) {
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(value);
      return;
    } catch {
      // WebViews can expose the API without granting clipboard access.
    }
  }
  const input = document.createElement("textarea");
  input.value = value;
  input.style.position = "fixed";
  input.style.opacity = "0";
  const focus = document.activeElement;
  document.body.append(input);
  try {
    input.select();
    if (!document.execCommand("copy")) throw new Error("Clipboard is unavailable");
  } finally {
    input.remove();
    if (focus instanceof HTMLElement) focus.focus({ preventScroll: true });
  }
}

export class MeasureTool {
  private picks: { item: SelectionItem; request: MeasurePick }[] = [];
  private generation = 0;
  private result?: Measurement;
  private list: HTMLElement;
  private results: HTMLElement;
  private clear: HTMLButtonElement;
  private status: HTMLParagraphElement;

  constructor(panel: HTMLElement, private scene: Scene, private changed: () => void) {
    this.list = panel.querySelector("#measure-selection")!;
    this.results = panel.querySelector("#measure-results")!;
    this.clear = panel.querySelector("#measure-clear")!;
    this.status = panel.querySelector("#measure-status")!;
    this.clear.onclick = () => {
      this.picks = [];
      void this.update();
    };
  }

  get selection() { return this.picks.map(pick => pick.item); }

  get annotations(): MeasureAnnotation[] {
    const result = this.result;
    if (!result) return [];
    const marks: MeasureAnnotation[] = [];
    for (const pair of result.pairs) {
      const prefix = result.pairs.length > 1 ? `${pair.items[0] + 1}–${pair.items[1] + 1} · ` : "";
      for (const kind of ["shortest", "longest"] as const) {
        const distance = pair[kind];
        if (!distance || kind === "longest" && Math.abs(distance.distanceMm - pair.shortest.distanceMm) < 1e-9) continue;
        const { number, unit } = this.format(distance.distanceMm, "length");
        const label = kind === "shortest" ? "Shortest" : "Longest";
        marks.push({ kind, path: distance.endpoints, label: `${prefix}${label} ${number} ${unit}` });
      }
    }
    const angle = result.angle;
    if (angle && angle.degrees !== null) {
      const { number, unit } = this.format(angle.degrees, "angle");
      marks.push({ kind: "angle", path: anglePath(angle.points), label: `${number}${unit === "°" ? "" : " "}${unit}` });
    }
    return marks;
  }

  seed(items: SelectionItem[]) {
    this.picks = items.flatMap(item => {
      const reference = geometry(item);
      return reference ? [{ item, request: { geometry: reference } }] : [];
    }).slice(0, 3);
    void this.update();
  }

  pick(item?: SelectionItem, hit?: WorldPoint) {
    if (!item) return;
    const reference = geometry(item);
    if (!reference) return;
    const existing = this.picks.findIndex(pick => selectionKey(pick.item) === selectionKey(item));
    if (existing >= 0) {
      const current = this.picks[existing]!;
      if (!current.request.hit && hit && (item.kind === "edge" || item.kind === "face")) {
        current.request.hit = hit;
      } else {
        this.picks.splice(existing, 1);
      }
    } else {
      if (this.picks.length === 3) {
        this.status.textContent = "Remove a selection before picking another item.";
        return;
      }
      this.picks.push({ item, request: { geometry: reference, ...(hit ? { hit } : {}) } });
    }
    void this.update();
  }

  close() {
    this.generation++;
  }

  private format(value: number, kind: "length" | "area" | "angle") {
    const length = this.scene.units.length, angle = this.scene.units.angle;
    const scale = kind === "angle" ? unitScale[angle] : unitScale[length] ** (kind === "area" ? 2 : 1);
    const unit = kind === "angle" ? angle === "deg" ? "°" : angle : length + (kind === "area" ? "²" : "");
    const converted = value / scale;
    const number = converted !== 0 && Math.abs(converted) < 0.00005
      ? converted.toExponential(3) : quantity.format(converted);
    return { number, unit };
  }

  private value(label: string, value: number | null, kind: "length" | "area" | "angle") {
    const row = document.createElement("div");
    const name = document.createElement("span");
    name.textContent = label;
    row.append(name);
    if (value === null) {
      const unavailable = document.createElement("span");
      unavailable.textContent = "Unavailable";
      row.append(unavailable);
      return row;
    }
    const { number, unit } = this.format(value, kind);
    const button = document.createElement("button");
    button.type = "button";
    button.className = "measure-value";
    button.textContent = `${number}${unit === "°" ? "" : " "}${unit}`;
    button.setAttribute("aria-label", `Copy ${label}: ${button.textContent}`);
    button.onclick = async () => {
      try {
        await copyNumber(number);
        this.status.textContent = `Copied ${number}`;
      } catch {
        this.status.textContent = "Could not copy the value.";
      }
    };
    row.append(button);
    return row;
  }

  private group(parent: HTMLElement, title: string) {
    const section = document.createElement("section");
    const heading = document.createElement("h3");
    heading.textContent = title;
    section.append(heading);
    parent.append(section);
    return section;
  }

  private renderResult(result: Measurement) {
    result.items.forEach((item, index) => {
      const section = this.list.children[index] as HTMLElement;
      if (item.type === "point") {
        item.position.forEach((coordinate, axis) => section.append(this.value("XYZ"[axis]!, coordinate, "length")));
      } else if (item.type === "edge") {
        section.append(this.value("Length", item.lengthMm, "length"));
      } else {
        section.append(this.value("Area", item.areaMm2, "area"));
        const surface = document.createElement("p");
        surface.textContent = `Surface · ${item.surface[0]!.toUpperCase()}${item.surface.slice(1)}`;
        section.append(surface);
      }
      if (item.type !== "point" && item.radiusMm != null) {
        section.append(this.value("Radius", item.radiusMm, "length"));
        section.append(this.value("Diameter", item.radiusMm * 2, "length"));
      }
    });
    for (const pair of result.pairs) {
      const section = this.group(this.results, `Distance · ${pair.items[0] + 1}–${pair.items[1] + 1}`);
      pair.componentsMm.forEach((distance, axis) => section.append(this.value(`${"XYZ"[axis]} distance`, distance, "length")));
      section.append(this.value("Shortest", pair.shortest.distanceMm, "length"));
      if (pair.longest || result.items[pair.items[0]]?.type !== "point" || result.items[pair.items[1]]?.type !== "point") {
        section.append(this.value("Longest", pair.longest?.distanceMm ?? null, "length"));
      }
    }
    const angle = result.angle;
    if (this.picks.length === 3) {
      const section = this.group(this.results, "Angle · 1–2–3");
      for (const [label, value] of [
        ["3D angle", angle?.degrees], ["XY projection", angle?.xyDegrees],
        ["XZ projection", angle?.xzDegrees], ["YZ projection", angle?.yzDegrees],
      ] as const) {
        section.append(this.value(label, value ?? null, "angle"));
      }
      if (!angle) this.status.textContent = "Click the angle location on each selected edge or face.";
    }
  }

  private async update() {
    const generation = ++this.generation;
    this.result = undefined;
    this.status.textContent = "";
    this.list.replaceChildren();
    this.results.replaceChildren();
    this.picks.forEach(({ request }, index) => {
      const type = request.geometry.type;
      const label = type === "sketchPoint" ? "Sketch point" : type[0]!.toUpperCase() + type.slice(1);
      const row = this.group(this.list, `${index + 1} · ${label}`);
      const remove = document.createElement("button");
      remove.type = "button";
      remove.className = "measure-remove";
      remove.textContent = "×";
      remove.setAttribute("aria-label", `Remove selection ${index + 1}`);
      remove.onclick = () => {
        this.picks.splice(index, 1);
        void this.update();
      };
      row.querySelector("h3")!.append(remove);
    });
    this.clear.disabled = this.picks.length === 0;
    this.changed();
    if (!this.picks.length) return;
    try {
      const result = await this.scene.measure(this.picks.map(pick => pick.request));
      if (generation !== this.generation) return;
      this.result = result;
      this.renderResult(result);
      this.changed();
    } catch (error) {
      if (generation === this.generation) this.status.textContent = error instanceof Error ? error.message : String(error);
    }
  }
}
