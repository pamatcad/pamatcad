import { defineConfig, type Plugin } from "vite";
import { createHash } from "node:crypto";
import { globSync, readFileSync } from "node:fs";
import { dirname, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { Parser } from "marked";
import { readSpec } from "../../tools/docs/spec.mjs";
import { startupTheme } from "./startup-theme";
import { editorTheme, ribbonKeys, ribbonProperty, themeVariables } from "./src/theme";

const version = readFileSync(new URL("../../VERSION", import.meta.url), "utf8").trim();
const dependencies = readFileSync(new URL("../../native/occt/dependencies.cmake", import.meta.url), "utf8");
const occtVersion = dependencies.match(/set\(PAMATCAD_OCCT_VERSION\s+([^\s)]+)\)/)?.[1];
if (!occtVersion) throw new Error("Missing OCCT version in native/occt/dependencies.cmake");

const commandDir = fileURLToPath(new URL("../../doc/api/command/", import.meta.url));
const parser = new Parser();
const commandHelp = Object.fromEntries(globSync("**/spec.md", { cwd: commandDir }).sort().map(file => {
  const { title, sections } = readSpec(resolve(commandDir, file));
  const shortDescription = sections.get("Short Description")!.map(token => token.type === "paragraph" && token.tokens
    ? parser.parseInline(token.tokens, parser.textRenderer) : "text" in token ? token.text : "").join(" ").trim();
  return [dirname(file).split(sep).join("."), { name: title, shortDescription }];
}));

// Only the deployed editor renames these files. Viewer archives and local tools
// use the original names and verify the bytes against runtime.json.
function runtimeAssets(hashed: boolean): Plugin {
  const paths = { loader: "wasm/pamatcad.mjs", wasm: "wasm/pamatcad.wasm", viewer: "viewer.zip" };
  const files = new Map<string, Buffer>();
  if (hashed) {
    for (const key of Object.keys(paths) as (keyof typeof paths)[]) {
      const path = paths[key];
      const source = readFileSync(new URL("./public/" + path, import.meta.url));
      const hash = createHash("sha256").update(source).digest("hex").slice(0, 16);
      paths[key] = path.replace(/\.[^.]+$/, `-${hash}$&`);
      files.set(paths[key], source);
    }
  }
  return {
    name: "pamatcad-runtime-assets",
    config() {
      return {
        build: { copyPublicDir: !hashed },
        define: { __PAMATCAD_RUNTIME__: JSON.stringify(paths) },
      };
    },
    buildStart() {
      for (const [fileName, source] of files) this.emitFile({ type: "asset", fileName, source });
    },
  };
}

export default defineConfig(({ mode, command }) => ({
  plugins: [runtimeAssets(mode === "web" && command === "build"), mode === "viewer" ? {
    name: "viewer-theme",
    enforce: "pre",
    transform(css, id) {
      if (!id.endsWith("/src/viewer.css")) return;
      // Include the complete theme in the downloadable, replaceable stylesheet.
      const variables = themeVariables(editorTheme.definition);
      for (const key of ribbonKeys) {
        if (!key.startsWith("editor.")) variables.push([ribbonProperty(key), editorTheme.ribbonColors[key]]);
      }
      return `:root {\n  color-scheme: light;\n${variables.map(([name, value]) => `  ${name}: ${value};`).join("\n")}\n}\n${css}`;
    },
  } : startupTheme(), mode !== "desktop" && {
    name: "browser-compatibility",
    transformIndexHtml() {
      // Classic scripts run before the deferred entry module, with the body in place.
      return [{tag: "script", injectTo: "body" as const,
        children: readFileSync(new URL("./browser-check.js", import.meta.url), "utf8")}];
    },
  }, {
    name: "shared-export-dialog",
    transformIndexHtml(html) {
      return html.replace("<!-- export templates -->", readFileSync(new URL("./src/tools/export.html", import.meta.url), "utf8"));
    },
  }],
  base: "./",
  publicDir: mode === "desktop" || mode === "viewer" ? false : "public",
  optimizeDeps: { entries: ["index.html"] },
  worker: { format: "es" },
  define: {
    __PAMATCAD_VERSION__: JSON.stringify(version),
    __OCCT_VERSION__: JSON.stringify(occtVersion),
    __PAMATCAD_COMMAND_HELP__: JSON.stringify(commandHelp),
  },
  build: {
    cssMinify: mode === "viewer" ? false : undefined,
    rollupOptions: mode === "viewer" ? {
      input: { viewer: "viewer.html", standalone: "src/standalone.ts" },
      output: {
        entryFileNames: "[name].js",
        assetFileNames: asset => asset.names.includes("viewer.css") ? "viewer.css" : "assets/[name]-[hash][extname]",
      },
    } : undefined,
    outDir: mode === "viewer" ? "../../build/viewer" : mode === "desktop" ? "../../build/desktop-ui" : "../../build/web",
    emptyOutDir: true,
  },
}));
