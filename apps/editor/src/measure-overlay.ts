import { Vector3 } from "three";

export type WorldPoint = [number, number, number];
export type MeasureAnnotation = {
  kind: "shortest" | "longest" | "angle";
  path: WorldPoint[];
  label: string;
  field?: HTMLTextAreaElement;
};

const svg = "http://www.w3.org/2000/svg";

export function anglePath([first, corner, last]: [WorldPoint, WorldPoint, WorldPoint]): WorldPoint[] {
  const center = new Vector3(...corner);
  const a = new Vector3(...first).sub(center), b = new Vector3(...last).sub(center);
  const radius = Math.min(a.length(), b.length()) * 0.3;
  a.normalize();
  b.normalize();
  const angle = a.angleTo(b);
  const side = b.clone().addScaledVector(a, -a.dot(b));
  if (side.lengthSq() < 1e-12) {
    side.set(0, Math.abs(a.z) < 0.9 ? 0 : 1, Math.abs(a.z) < 0.9 ? 1 : 0);
    side.addScaledVector(a, -a.dot(side));
  }
  side.normalize();
  return Array.from({ length: 25 }, (_, i) => {
    const t = angle * i / 24;
    return center.clone().addScaledVector(a, Math.cos(t) * radius)
      .addScaledVector(side, Math.sin(t) * radius).toArray();
  });
}

export class MeasureOverlay {
  private root = document.createElementNS(svg, "svg");
  private marks: { annotation: MeasureAnnotation; line: SVGPolylineElement; text: SVGTextElement }[] = [];

  constructor(private host: HTMLElement) {
    this.root.classList.add("measure-overlay");
    this.root.setAttribute("aria-hidden", "true");
    this.root.style.display = "none";
    host.append(this.root);
  }

  set(annotations: MeasureAnnotation[]) {
    for (const {annotation} of this.marks) {
      if (annotation.field && !annotations.some(a=>a.field===annotation.field)) annotation.field.remove();
    }
    this.root.replaceChildren();
    this.root.style.display = annotations.length ? "" : "none";
    this.marks = annotations.map(annotation => {
      const group = document.createElementNS(svg, "g");
      group.dataset.kind = annotation.kind;
      const line = document.createElementNS(svg, "polyline");
      const text = document.createElementNS(svg, "text");
      text.textContent = annotation.label;
      if (annotation.field && !annotation.field.isConnected) this.host.append(annotation.field);
      group.append(line, text);
      this.root.append(group);
      return { annotation, line, text };
    });
  }

  update(project: (point: WorldPoint) => WorldPoint) {
    if (!this.marks.length) return;
    const { left, top } = this.host.getBoundingClientRect();
    for (const { annotation, line, text } of this.marks) {
      const points = annotation.path.map(project);
      const visible = points.every(([x, y, depth]) => depth > 0 && Number.isFinite(x) && Number.isFinite(y));
      line.style.display = text.style.display = visible ? "" : "none";
      if (annotation.field) annotation.field.hidden = !visible;
      if (!visible) continue;
      line.setAttribute("points", points.map(([x, y]) => `${x - left},${y - top}`).join(" "));
      const a = points[Math.floor((points.length - 1) / 2)]!;
      const b = points[Math.ceil((points.length - 1) / 2)]!;
      if (annotation.field) {
        annotation.field.style.left = (a[0] + b[0])/2 - left + "px";
        annotation.field.style.top = (a[1] + b[1])/2 - top - 15 + "px";
      }
      text.setAttribute("x", String((a[0] + b[0]) / 2 - left));
      const offset = annotation.kind === "longest" ? 16 : -8;
      text.setAttribute("y", String((a[1] + b[1]) / 2 - top + offset));
    }
  }
}
