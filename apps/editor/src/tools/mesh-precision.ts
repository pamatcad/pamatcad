import { FormulaInput } from "../formula-input";
import type { ExportMeshQuality, Scene } from "@pamatcad/sdk";

const presets = { low: [0.5, 25], medium: [0.1, 12], high: [0.02, 5] } as const;

export class MeshPrecision {
  private preset: HTMLSelectElement;
  private linear: FormulaInput;
  private angular: FormulaInput;
  private version = 0;
  valid = true;

  constructor(panel: HTMLElement, scene: Scene, prefix: "export" | "tessellate", changed: () => void) {
    const template = document.querySelector<HTMLTemplateElement>("#mesh-precision-fields")!;
    const fields = panel.querySelector<HTMLElement>(".mesh-precision")!;
    fields.append(template.content.cloneNode(true));
    for (const control of fields.querySelectorAll<HTMLElement>("[id]")) control.id = prefix + "-" + control.id;
    this.preset = fields.querySelector("select")!;
    const edit = async () => {
      const version = ++this.version;
      this.preset.value = "custom";
      this.valid = false;
      changed();
      try {
        const [mm, deg] = await Promise.all([this.linear.evaluate(), this.angular.evaluate()]);
        if (version !== this.version) return;
        this.valid = mm > 0 && deg > 0 && deg <= 180;
        if (!(mm > 0)) this.linear.setError("Enter a positive deviation.");
        if (!(deg > 0 && deg <= 180)) this.angular.setError("Enter an angle greater than 0 and at most 180 degrees.");
      } catch {
        // FormulaInput reports the invalid expression.
        return;
      }
      if (this.valid) changed();
    };
    this.linear = new FormulaInput(fields.querySelector("#" + prefix + "-linear")!, "length", scene, edit);
    this.angular = new FormulaInput(fields.querySelector("#" + prefix + "-angular")!, "angle", scene, edit);
    this.preset.onchange = () => {
      const preset = presets[this.preset.value as keyof typeof presets];
      if (preset) this.load({ surfaceDeviationMm: preset[0], angularDeviationDegrees: preset[1] });
      changed();
    };
    this.load();
  }

  load(quality?: ExportMeshQuality) {
    const [linear, angular] = quality
      ? [quality.surfaceDeviationMm, quality.angularDeviationDegrees] : presets.medium;
    this.version++;
    this.linear.load(linear);
    this.angular.load(angular);
    this.valid = true;
    this.preset.value = Object.entries(presets).find(([, [mm, deg]]) =>
      mm === linear && deg === angular)?.[0] ?? "custom";
  }

  get value(): ExportMeshQuality {
    return {
      surfaceDeviationMm: this.linear.expression as ExportMeshQuality["surfaceDeviationMm"],
      angularDeviationDegrees: this.angular.expression as ExportMeshQuality["angularDeviationDegrees"],
    };
  }
}
