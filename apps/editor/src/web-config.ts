import type { DocumentParameter, ParameterTable, Scene, TimelineStatus } from "@pamatcad/sdk";

export type WebInput = { id: string; label?: string; default: number } &
  ({ min: number; max: number; values?: never } | { values: number[]; min?: never; max?: never });

export type WebConfig = {
  version: 1;
  title: string;
  description: string;
  parameters: WebInput[];
  branches?: { allowed: string[]; default: string };
  downloads: { document: boolean };
  html?: string;
  css?: string;
  cssMode?: "append" | "replace";
};

// Packaging is an editor preference. Keep it out of the portable JSON config.
export type WebExportSettings = WebConfig & {singleFile?: boolean};

export function independent(p: DocumentParameter) {
  return typeof p.formula !== "object" || !p.formula.references?.length;
}

export function validateConfig(config: WebConfig, table: ParameterTable, timeline: TimelineStatus) {
  const keys = (value: object, allowed: string[]) =>
    value && typeof value === "object" && Object.keys(value).every(key => allowed.includes(key));
  if (!keys(config, ["version", "title", "description", "parameters", "branches", "downloads", "html", "css", "cssMode"]) ||
      config.version !== 1 || typeof config.title !== "string" || !config.title.trim() ||
      typeof config.description !== "string" || !Array.isArray(config.parameters) ||
      !keys(config.downloads, ["document"]) || typeof config.downloads.document !== "boolean") {
    throw new Error("Provide a version 1 configuration with title, description, parameters and download settings.");
  }
  if (config.html !== undefined && typeof config.html !== "string" ||
      config.css !== undefined && typeof config.css !== "string" ||
      config.cssMode !== undefined && (config.css === undefined || !["append", "replace"].includes(config.cssMode))) {
    throw new Error("Provide HTML and CSS as text. CSS mode requires CSS and must be append or replace.");
  }
  const b = config.branches;
  if (b !== undefined && (!keys(b, ["allowed", "default"]) || !Array.isArray(b.allowed) ||
      !b.allowed.includes(b.default) || new Set(b.allowed).size !== b.allowed.length ||
      b.allowed.some(id => !timeline.branches.some(item => item.id === id)))) {
    throw new Error("Choose allowed branches and one of them as the default.");
  }
  const seen = new Set<string>();
  for (const input of config.parameters) {
    const p = table.parameters.find(item => item.id === input?.id);
    if (!p || !independent(p) || seen.has(p.id)) throw new Error("Unknown, calculated or duplicate parameter " + input?.id);
    seen.add(p.id);
    const valid = input.values !== undefined
      ? Array.isArray(input.values) && input.min === undefined && input.max === undefined &&
        input.values.every(Number.isFinite) && new Set(input.values).size === input.values.length && input.values.includes(input.default)
      : Number.isFinite(input.min) && Number.isFinite(input.max) && input.min < input.max &&
        input.min <= input.default && input.default <= input.max;
    if (!keys(input, ["id", "label", "default", "min", "max", "values"]) ||
        input.label !== undefined && (typeof input.label !== "string" || !input.label.trim()) ||
        !Number.isFinite(input.default) || !valid) {
      throw new Error("Check the label, limits or unique choices, and default for " + p.name + ".");
    }
  }
}

// The caller owns an isolated scene until the complete configuration is valid.
export async function configureScene(scene: Scene, config: WebConfig) {
  let [timeline, table] = await Promise.all([scene.timeline.status(), scene.parameters.list()]);
  const branch = config.branches?.default ?? timeline.branch;
  if (branch !== timeline.branch) {
    timeline = await scene.timeline.branches.activate(branch);
    table = await scene.parameters.list();
  }
  validateConfig(config, table, timeline);
  const parameters = config.parameters.flatMap(input => {
    const p = table.parameters.find(item => item.id === input.id)!;
    return p.computed.value === input.default ? [] : [{ id: p.id, name: p.name, unit: p.unit, formula: input.default }];
  });
  if (parameters.length) await scene.parameters.apply({
    expectedRevision: table.revision, parameters, remove: [], replaceUsed: false,
  });
  const result = parameters.length ? await scene.timeline.status() : timeline;
  const active = result.branches.find(b => b.id === branch)!;
  if (active.state !== "upToDate") throw new Error(active.diagnostics[0]?.message ?? "Could not regenerate " + active.name);
  return { table, timeline: result };
}
