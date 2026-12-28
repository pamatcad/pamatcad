import type { BodyProxy, ExportEncoding, ExportOptions, ExportScope, ExportTarget, Parts, Scene, ShapeFormat, StepSchema } from "@pamatcad/sdk";
import type { PartOccurrence } from "../parts";
import { downloadFile } from "../files/browser-file";
import { MeshPrecision } from "./mesh-precision";
import { readUiSetting, writeUiSetting } from "../ui-settings";

export type ExportKind = "solid" | "mesh";

const formats: Record<ExportKind, readonly ShapeFormat[]> = { solid: ["step", "brep"], mesh: ["stl", "obj", "3mf"] };

type ExportScene = { proxies: Map<string, BodyProxy>; parts?: Parts; occurrences?: PartOccurrence[] };

export function exportContents(doc: ExportScene, scope: ExportScope) {
  const hidden = scope.type === "visible" ? new Set(scope.hidden) : undefined;
  const within = (path: string, parent: string) => path === parent || path.startsWith(parent + "|");
  function matches(id: string, path?: string) {
    if (scope.type === "selected") return scope.targets.some(target => target.type === "body"
      ? target.id === id && (!target.occurrence || target.occurrence === path)
      : path !== undefined && within(path, target.occurrence));
    if (hidden?.has(id)) return false;
    if (hidden && path) {
      if (hidden.has(path + "#" + id)) return false;
      for (const parent of hidden) if (within(path, parent)) return false;
    }
    return true;
  }
  let solid = false, mesh = false;
  for (const [id, proxy] of doc.proxies) {
    const isMesh = proxy.meshName !== undefined;
    if (isMesh ? mesh : solid) continue;
    const owner = doc.parts?.owners[id];
    const included = owner ? doc.occurrences?.some(o => o.part === owner && matches(id, o.path)) : matches(id);
    if (!included) continue;
    if (isMesh) mesh = true;
    else solid = true;
    if (solid && mesh) break;
  }
  return { solid, mesh };
}

export class ExportTool {
  private readonly scope: HTMLSelectElement;
  private readonly format: HTMLSelectElement;
  private readonly schema: HTMLSelectElement;
  private readonly encoding: HTMLSelectElement;
  private readonly precision?: MeshPrecision;
  private readonly error: HTMLElement;
  private readonly warning?: HTMLElement;
  private hasSolid = true;

  constructor(panel: HTMLElement, scene: Scene, kind: ExportKind, private readonly contextTargets: ExportTarget[] | undefined,
    private readonly selected: () => ExportTarget[], private readonly hidden: () => string[], changed: () => void) {
    const field = <T extends HTMLElement>(name: string) => panel.querySelector<T>("#export-" + name)!;
    this.scope = field("scope");
    this.format = field("format");
    this.schema = field("step");
    this.encoding = field("encoding");
    this.error = field("error");
    if (kind === "solid") this.warning = field("warning");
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
      if (format !== previousFormat) {
        this.encoding.value = format === "brep" ? "text" : "binary";
        previousFormat = format;
      }
      this.error.hidden = true;
      changed();
    };
    if (kind === "mesh") {
      panel.querySelector<HTMLElement>(".mesh-precision")!.hidden = false;
      this.precision = new MeshPrecision(panel, scene, "export", update);
    }
    this.scope.onchange = this.format.onchange = this.schema.onchange = this.encoding.onchange = update;
    update();
  }

  get ready() {
    if (!this.hasSolid) return false;
    if (!this.contextTargets && this.scope.value === "selected" && !this.selected().length) return false;
    return this.precision?.valid ?? true;
  }

  private currentScope(): ExportScope {
    if (this.contextTargets || this.scope.value === "selected")
      return { type: "selected", targets: this.contextTargets ?? this.selected() };
    return this.scope.value === "visible" ? { type: "visible", hidden: this.hidden() } : { type: "all" };
  }

  updateSolidScope(doc: ExportScene) {
    if (!this.warning) return;
    const { solid, mesh } = exportContents(doc, this.currentScope());
    this.hasSolid = solid;
    const message = !solid ? "No solids in this scope." : mesh ? "Meshes won’t be exported. Only solids will be saved." : "";
    this.warning.hidden = !message;
    if (this.warning.textContent !== message) this.warning.textContent = message;
  }

  get options(): ExportOptions {
    const options: ExportOptions = { format: this.format.value as ShapeFormat, scope: this.currentScope() };
    if (options.format === "step") options.stepSchema = this.schema.value as StepSchema;
    if (options.format === "brep" || options.format === "stl") options.encoding = this.encoding.value as ExportEncoding;
    if (this.precision) options.mesh = this.precision.value;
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
  downloadFile(`${stem}.${options.format}`, blob);
  return true;
}

export function rememberExportFormat(kind: ExportKind, format: ShapeFormat) {
  if (kind === "mesh") writeUiSetting("export.meshFormat", format);
}
