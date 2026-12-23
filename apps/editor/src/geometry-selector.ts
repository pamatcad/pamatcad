import type { BodyProxy, SketchProxy } from "@pamatcad/sdk";
import { changeSelection, selectionKey, type SelectionItem } from "./selection";

/** Shared pick/clear row for modeling tools. Geometry validation stays with the tool. */
export class GeometrySelector {
  private pick: HTMLButtonElement;
  private clear: HTMLButtonElement;
  private empty: string;

  constructor(panel: HTMLElement, slot: string, activate: () => void, clear: () => void, private label?: (item: SelectionItem) => string | undefined) {
    this.pick = panel.querySelector<HTMLButtonElement>("#pick-" + slot)!;
    this.clear = panel.querySelector<HTMLButtonElement>("#clear-" + slot)!;
    this.empty = this.pick.querySelector(".extrude-pick-label")!.textContent!;
    this.pick.onclick = activate;
    this.clear.onclick = clear;
  }

  update(items: SelectionItem[], active: boolean, sketches: Map<string, SketchProxy>, bodies: Map<string, BodyProxy>, savedLabel?: string, empty = this.empty) {
    const labels = items.map(item => {
      const label = this.label?.(item);
      if (label) return label;
      if (item.kind === "helix") return "Helix · "+item.id;
      if (item.kind === "plane") return "Plane · " + item.id;
      if (item.kind === "axis") return "Axis · " + item.ref.id;
      if (item.kind === "point") return "Point · " + item.ref.id;
      if (item.kind === "sketchPoint") return `Point ${(sketches.get(item.ref.sketchId)?.points ?? []).findIndex(p => p.entity.id === item.ref.id) + 1} · Sketch ${[...sketches.keys()].indexOf(item.ref.sketchId) + 1}`;
      if (item.kind === "vertex") return `Vertex ${item.ref.vertexId} · Body ${[...bodies.keys()].indexOf(item.ref.bodyId) + 1}`;
      if (item.kind === "region") {
        const index = (sketches.get(item.ref.sketchId)?.regions ?? []).findIndex(r => r.region.id === item.ref.id);
        return `${index < 0 ? "Selected area" : `Region ${index + 1}`} · Sketch ${[...sketches.keys()].indexOf(item.ref.sketchId) + 1}`;
      }
      if (item.kind === "sketchCurve") return `Line ${(sketches.get(item.ref.sketchId)?.curves ?? []).findIndex(c => c.entity.id === item.ref.id) + 1} · Sketch ${[...sketches.keys()].indexOf(item.ref.sketchId) + 1}`;
      if (item.kind === "face") {
        const ref = item.ref;
        const proxy = "faceKey" in ref ? [...bodies.values()].find(p => p.faces.some(f => f.faceKeys.includes(ref.faceKey))) : bodies.get(ref.bodyId);
        const number = "faceKey" in ref ? (proxy?.faces.findIndex(f => f.faceKeys.includes(ref.faceKey)) ?? -1) + 1 : "faceId" in ref ? ref.faceId : "";
        return `Face ${number || ""} · Body ${[...bodies.keys()].indexOf(proxy?.body.id ?? ref.bodyId) + 1}`;
      }
      if (item.kind === "edge") return `Edge ${item.ref.edgeId} · Body ${[...bodies.keys()].indexOf(item.ref.bodyId) + 1}`;
      return item.kind === "body" ? `Body ${[...bodies.keys()].indexOf(item.id) + 1}` : "";
    });
    if (!labels.length && savedLabel) labels.push(savedLabel);
    const count = labels.length, first = items[0];
    let label = empty;
    const oneSketch = first?.kind === "region" && items.every(i => i.kind === "region" && i.ref.sketchId === first.ref.sketchId);
    if (oneSketch) label = `${count} ${count === 1 ? "region" : "regions"} · Sketch ${[...sketches.keys()].indexOf(first.ref.sketchId) + 1}`;
    else if (count === 1) label = labels[0];
    else if (count) label = `${count} ${first?.kind === "body" ? "bodies selected" : "items selected"}`;
    this.show(labels, active, label);
  }

  show(labels: string[], active: boolean, label = labels.length === 1 ? labels[0] : labels.length ? `${labels.length} selected` : this.empty) {
    const count = labels.length;
    this.pick.setAttribute("aria-pressed", String(active));
    this.pick.classList.toggle("has-selection", !!count);
    this.clear.disabled = !count;
    this.pick.querySelector(".extrude-pick-label")!.textContent = label;
    this.pick.querySelector<HTMLElement>(".extrude-pick-change")!.hidden = !count;
    this.pick.dataset.tooltip = this.pick.getAttribute("aria-label")! + (count ? ": " + labels.join(", ") : "");
  }
}

export function selectGeometry(current: SelectionItem[], items: SelectionItem[], additive: boolean, multiple: boolean, seeding = false): SelectionItem[] {
  if (!multiple) return items.slice(-1);
  let next = additive ? current : [];
  for (const item of items) {
    if (!seeding || !next.some(existing => selectionKey(existing) === selectionKey(item))) next = changeSelection(next, item, true);
  }
  return next;
}
