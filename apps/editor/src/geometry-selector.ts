import type { BodyProxy, SketchProxy, TimelineStatus } from "@pamatcad/sdk";
import { changeSelection, selectionKey, type SelectionItem } from "./selection";

// All tool instances in a document share its proxy map, including while editing a feature.
export const bodyMetadata = new WeakMap<Map<string, BodyProxy>, TimelineStatus["metadata"]>();

export function bodyLabel(id: string, bodies: Map<string, BodyProxy>, fallback?: string) {
  const proxy = bodies.get(id);
  const name = bodyMetadata.get(bodies)?.[id]?.name || proxy?.meshName;
  if (name) return name;
  if (proxy?.kind === "surface") {
    const number = proxy.surfaceNumber ?? [...bodies.values()].filter(p => p.kind === "surface").indexOf(proxy) + 1;
    return "Surface " + number;
  }
  if (proxy?.bodyNumber != null) return "Body " + proxy.bodyNumber;
  return fallback ?? (proxy ? "Body " + ([...bodies.keys()].indexOf(id) + 1) : "Missing body");
}

/** Shared pick/clear row for modeling tools. Geometry validation stays with the tool. */
export class GeometrySelector {
  static populate(container: HTMLElement, slot: string, title: string, action = title) {
    container.innerHTML =
      '<h3></h3><div class="extrude-pick-group"><button class="extrude-pick" type="button"><span class="extrude-pick-icon" aria-hidden="true"></span><span class="extrude-pick-label"></span><span class="extrude-pick-change" hidden>Change</span></button><button type="button" class="extrude-clear">×</button></div>';
    container.querySelector("h3")!.textContent = title;
    container.querySelector(".extrude-pick-label")!.textContent = "Select " + title.toLowerCase() + "…";
    const [pick, clear] = container.querySelectorAll("button");
    pick.id = "pick-" + slot;
    clear.id = "clear-" + slot;
    pick.setAttribute("aria-label", action);
    clear.setAttribute("aria-label", "Clear " + title);
  }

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
    const metadata = bodyMetadata.get(bodies);
    const sketchLabel = (id: string) => metadata?.[id]?.name ??
      (sketches.get(id)?.spatial ? "3D Sketch " : "Sketch ") + ([...sketches.keys()].indexOf(id) + 1);
    const labels = items.map(item => {
      const name = item.kind === "axis" || item.kind === "point" ? metadata?.[item.ref.id]?.name :
        item.kind === "plane" || item.kind === "helix" ? metadata?.[item.id]?.name : undefined;
      const label = name ?? this.label?.(item);
      if (label) return label;
      if (item.kind === "helix") return "Helix " + item.id;
      if (item.kind === "plane") return "Plane " + item.id;
      if (item.kind === "axis") return "Axis " + item.ref.id;
      if (item.kind === "point") return "Point " + item.ref.id;
      if (item.kind === "sketchPoint") return `Point ${(sketches.get(item.ref.sketchId)?.points ?? []).findIndex(p => p.entity.id === item.ref.id) + 1}, ${sketchLabel(item.ref.sketchId)}`;
      if (item.kind === "vertex") return `Vertex ${item.ref.vertexId}, ${bodyLabel(item.ref.bodyId, bodies)}`;
      if (item.kind === "region") {
        const index = (sketches.get(item.ref.sketchId)?.regions ?? []).findIndex(r => r.region.id === item.ref.id);
        const name = metadata?.[item.ref.sketchId + "/" + item.ref.id]?.name;
        return `${name ?? (index < 0 ? "Selected area" : `Region ${index + 1}`)}, ${sketchLabel(item.ref.sketchId)}`;
      }
      if (item.kind === "sketchCurve") return `Line ${(sketches.get(item.ref.sketchId)?.curves ?? []).findIndex(c => c.entity.id === item.ref.id) + 1}, ${sketchLabel(item.ref.sketchId)}`;
      if (item.kind === "face") {
        const ref = item.ref;
        const proxy = "faceKey" in ref ? [...bodies.values()].find(p => p.faces.some(f => f.faceKeys.includes(ref.faceKey))) : bodies.get(ref.bodyId);
        const number = "faceKey" in ref ? (proxy?.faces.findIndex(f => f.faceKeys.includes(ref.faceKey)) ?? -1) + 1 : "faceId" in ref ? ref.faceId : "";
        return `Face ${number || ""}, ${bodyLabel(proxy?.body.id ?? ref.bodyId, bodies)}`;
      }
      if (item.kind === "edge") return `Edge ${item.ref.edgeId}, ${bodyLabel(item.ref.bodyId, bodies)}`;
      if (item.kind === "sketch") return sketchLabel(item.id);
      return item.kind === "body" ? bodyLabel(item.id, bodies) : "";
    });
    if (!labels.length && savedLabel) labels.push(savedLabel);
    const count = labels.length, first = items[0];
    let label = empty;
    const oneSketch = first?.kind === "region" && items.every(i => i.kind === "region" && i.ref.sketchId === first.ref.sketchId);
    if (oneSketch && count === 1 && metadata?.[first.ref.sketchId + "/" + first.ref.id]?.name) label = labels[0];
    else if (oneSketch) label = `${count} ${count === 1 ? "region" : "regions"}, ${sketchLabel(first.ref.sketchId)}`;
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
