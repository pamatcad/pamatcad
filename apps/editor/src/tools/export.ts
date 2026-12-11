import type { ExportEncoding, ExportOptions, ExportScope, ExportTarget, Scene, ShapeFormat, StepSchema } from "@pamatcad/sdk";
import { readUiSetting, writeUiSetting } from "../ui-settings";

export type ExportKind = "solid" | "mesh";

const presets = { low: [0.5, 25], medium: [0.1, 12], high: [0.02, 5] } as const;
const formats: Record<ExportKind, readonly ShapeFormat[]> = { solid: ["step", "brep"], mesh: ["stl", "obj", "3mf"] };

export class ExportTool {
  private readonly scope: HTMLSelectElement;
  private readonly format: HTMLSelectElement;
  private readonly schema: HTMLSelectElement;
  private readonly encoding: HTMLSelectElement;
  private readonly linear: HTMLInputElement;
  private readonly angular: HTMLInputElement;
  private readonly error: HTMLElement;

  constructor(panel: HTMLElement, private readonly kind: ExportKind, private readonly contextTargets: ExportTarget[] | undefined,
    private readonly selected: () => ExportTarget[], private readonly hidden: () => string[], changed: () => void) {
    const field = <T extends HTMLElement>(name: string) => panel.querySelector<T>("#export-" + name)!;
    this.scope = field("scope");
    this.format = field("format");
    this.schema = field("step");
    this.encoding = field("encoding");
    this.linear = field("linear");
    this.angular = field("angular");
    this.error = field("error");
    const preset = field<HTMLSelectElement>("preset");
    field("heading").textContent = kind === "solid" ? "Export Solid" : "Export Mesh";
    field("scope-row").hidden = contextTargets !== undefined;
    this.scope.value = selected().length ? "selected" : "all";
    this.format.replaceChildren(...formats[kind].map(format => new Option(format.toUpperCase(), format)));
    if (kind === "mesh") {
      const recent = readUiSetting<ShapeFormat>("export.meshFormat", "stl");
      this.format.value = formats.mesh.includes(recent) ? recent : "stl";
    }

    let previousFormat: ShapeFormat | undefined;
    const update = () => {
      const format = this.format.value as ShapeFormat;
      field("step-row").hidden = format !== "step";
      field("encoding-row").hidden = format !== "brep" && format !== "stl";
      for (const row of ["preset-row", "linear-row", "angular-row"]) field(row).hidden = kind !== "mesh";
      if (format !== previousFormat) {
        this.encoding.value = format === "brep" ? "text" : "binary";
        previousFormat = format;
      }
      this.error.hidden = true;
      changed();
    };
    const applyPreset = () => {
      const quality = presets[preset.value as keyof typeof presets];
      if (quality) [this.linear.value, this.angular.value] = quality.map(String);
      update();
    };
    preset.onchange = applyPreset;
    this.linear.oninput = this.angular.oninput = () => { preset.value = "custom"; update(); };
    this.scope.onchange = this.format.onchange = this.schema.onchange = this.encoding.onchange = update;
    applyPreset();
  }

  get ready() {
    if (!this.contextTargets && this.scope.value === "selected" && !this.selected().length) return false;
    return this.kind === "solid" || this.linear.valueAsNumber > 0
      && this.angular.valueAsNumber > 0 && this.angular.valueAsNumber <= 180;
  }

  get options(): ExportOptions {
    const scope = this.scope.value as ExportScope["type"];
    const options: ExportOptions = {
      format: this.format.value as ShapeFormat,
      scope: this.contextTargets || scope === "selected" ? { type: "selected", targets: this.contextTargets ?? this.selected() }
        : scope === "visible" ? { type: "visible", hidden: this.hidden() } : { type: "all" },
    };
    if (options.format === "step") options.stepSchema = this.schema.value as StepSchema;
    if (options.format === "brep" || options.format === "stl") options.encoding = this.encoding.value as ExportEncoding;
    if (this.kind === "mesh") options.mesh = {
      surfaceDeviationMm: this.linear.valueAsNumber, angularDeviationDegrees: this.angular.valueAsNumber,
    };
    return options;
  }

  fail(message: string) {
    this.error.textContent = message;
    this.error.hidden = false;
  }
}

export async function saveExport(scene: Scene, name: string, options: ExportOptions): Promise<boolean> {
  const stem = name.replace(/[<>:"/\\|?*\p{Cc}]/gu, "_").trim() || "Untitled";
  if (import.meta.env.MODE === "desktop") {
    const { invoke } = await import("@tauri-apps/api/core");
    return invoke<boolean>("export_geometry", { stem, request: { ...options, sceneId: scene.id } });
  }
  const file = await scene.export(options);
  const blob = new Blob([new Uint8Array(file.bytes)], { type: file.mediaType });
  const href = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = href;
  link.download = `${stem}.${options.format}`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(href), 60_000);
  return true;
}

export function rememberExportFormat(kind: ExportKind, format: ShapeFormat) {
  if (kind === "mesh") writeUiSetting("export.meshFormat", format);
}
