import { createHash } from "node:crypto";
import { globSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { zipSync } from "fflate";

process.chdir(fileURLToPath(new URL("../../", import.meta.url)));
const version = readFileSync("VERSION", "utf8").trim();
const template = readFileSync("build/viewer/viewer.html", "utf8");
const files = { "index.html": Buffer.from(template.replaceAll("__PAMATCAD_VERSION__", version)) };
// Both exporters prepend this loader to a base64 ZIP. Keep user data out of executable markup.
const browserCheck = readFileSync("apps/editor/browser-check.js", "utf8");
const loader = readFileSync("build/viewer/standalone.js", "utf8");
if (/<\/script/i.test(browserCheck + loader)) throw new Error("Unsafe inline viewer loader");
files["assets/standalone.html"] = Buffer.from(`<!doctype html>
<html><head><meta charset="utf-8"><meta name="generator" content="PamatCAD Web Export v${version}"><title>PamatCAD</title></head>
<body data-standalone><p>Opening model…</p><script>${browserCheck}</script>
<script type="module">${loader}</script>
<script type="application/octet-stream" id="pamatcad-archive">`);
for (const name of ["viewer.js", "viewer.css"]) files[name] = readFileSync("build/viewer/" + name);
for (const name of globSync("assets/*", {cwd: "build/viewer"}).sort()) {
  files[name] = readFileSync("build/viewer/" + name);
}
for (const name of ["LICENSE", "NOTICE", "THIRD_PARTY_NOTICES.md", "native/sketch/fonts/OFL.txt",
  ...globSync("build/viewer-licenses/*").sort()]) {
  files["licenses/" + name.split("/").pop()] = readFileSync(name);
}
files["licenses/Three.js.txt"] = readFileSync("node_modules/three/LICENSE");
const wasm = Object.fromEntries(["wasm/pamatcad.mjs", "wasm/pamatcad.wasm"].map(name =>
  [name, readFileSync("apps/editor/public/" + name)]));
if (!files["licenses/LICENSE_LGPL_21.txt"] || !WebAssembly.validate(wasm["wasm/pamatcad.wasm"])) {
  throw new Error("Missing WASM build or licenses. Run npm run build:wasm.");
}
const sha256 = Object.fromEntries(Object.entries({...files, ...wasm}).map(([name, data]) =>
  [name, createHash("sha256").update(data).digest("hex")]).sort());
files["runtime.json"] = Buffer.from(JSON.stringify({version, sha256}));
const options = {level: 6, mtime: new Date(2000, 0, 1)};
// The browser editor already serves the matching WASM pair.
writeFileSync("apps/editor/public/viewer.zip", zipSync(files, options));
writeFileSync("build/viewer-runtime.zip", zipSync({...files, ...wasm}, options));
