import type { ExportMeshQuality } from "@pamatcad/sdk";

const presets = { low: [0.5, 25], medium: [0.1, 12], high: [0.02, 5] } as const;

export class MeshPrecision {
  private preset: HTMLSelectElement;
  private linear: HTMLInputElement;
  private angular: HTMLInputElement;

  constructor(panel: HTMLElement, prefix: "export" | "tessellate", changed: () => void) {
    const template = document.querySelector<HTMLTemplateElement>("#mesh-precision-fields")!;
    const fields = panel.querySelector<HTMLElement>(".mesh-precision")!;
    fields.append(template.content.cloneNode(true));
    for (const control of fields.querySelectorAll<HTMLElement>("[id]")) control.id = prefix + "-" + control.id;
    this.preset = fields.querySelector("select")!;
    this.linear = fields.querySelector("#" + prefix + "-linear")!;
    this.angular = fields.querySelector("#" + prefix + "-angular")!;
    this.preset.onchange = () => {
      const quality = presets[this.preset.value as keyof typeof presets];
      if (quality) [this.linear.value, this.angular.value] = quality.map(String);
      changed();
    };
    this.linear.oninput = this.angular.oninput = () => {
      this.preset.value = "custom";
      changed();
    };
    this.load();
  }

  load(quality?: ExportMeshQuality) {
    const [linear, angular] = quality
      ? [quality.surfaceDeviationMm, quality.angularDeviationDegrees] : presets.medium;
    this.linear.value = String(linear);
    this.angular.value = String(angular);
    this.preset.value = Object.entries(presets).find(([, [mm, deg]]) =>
      mm === linear && deg === angular)?.[0] ?? "custom";
  }

  get valid() {
    return this.linear.valueAsNumber > 0 && this.angular.valueAsNumber > 0 && this.angular.valueAsNumber <= 180;
  }

  get value(): ExportMeshQuality {
    return { surfaceDeviationMm: this.linear.valueAsNumber, angularDeviationDegrees: this.angular.valueAsNumber };
  }
}
