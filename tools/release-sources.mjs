import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const [destination, ...extra] = process.argv.slice(2);
if (!destination || extra.length) throw new Error("Usage: node tools/release-sources.mjs <directory>");

// Read the release checkout's pins, even when running this tool against an older tag.
const occt = readFileSync("native/occt/dependencies.cmake", "utf8");
const sketch = readFileSync("native/sketch/CMakeLists.txt", "utf8");
const version = occt.match(/^set\(PAMATCAD_OCCT_VERSION\s+(\d+\.\d+\.\d+)\)/m)?.[1];
if (!version) throw new Error("Missing PAMATCAD_OCCT_VERSION");

function pin(cmake, name) {
  const declarations = [...cmake.matchAll(/^FetchContent_Declare\((\w+)\s+([^)]*)\)/gm)]
    .filter(([, library]) => library === name);
  if (declarations.length !== 1) throw new Error(`Expected one FetchContent declaration for ${name}`);
  const body = declarations[0][2];
  const url = body.match(/^\s*URL\s+(https:\/\/\S+)\s*$/m)?.[1];
  const hash = body.match(/^\s*URL_HASH\s+SHA256=([a-f0-9]{64})\s*$/m)?.[1];
  if (!url || !hash) throw new Error(`Missing URL or SHA-256 for ${name}`);
  return { url, hash };
}

const kernel = pin(occt, "occt");
const solver = pin(sketch, "planegcs");
const commit = solver.url.match(/\/([a-f0-9]{40})$/)?.[1];
if (!commit) throw new Error("Expected a pinned PlaneGCS commit");
kernel.url = kernel.url.replace("${occt_tag}", version.replaceAll(".", "_"));
if (!kernel.url.endsWith(`/V${version.replaceAll(".", "_")}`))
  throw new Error("OCCT archive URL does not match PAMATCAD_OCCT_VERSION");

mkdirSync(destination, { recursive: true });
for (const [file, { url, hash }] of [
  [`OCCT-${version}.tar.gz`, kernel],
  [`PlaneGCS-${commit.slice(0, 7)}.tar.gz`, solver],
]) {
  const response = await fetch(url, { signal: AbortSignal.timeout(120_000) });
  if (!response.ok) throw new Error(`${url} returned HTTP ${response.status}`);
  const archive = new Uint8Array(await response.arrayBuffer());
  const actual = createHash("sha256").update(archive).digest("hex");
  if (actual !== hash) throw new Error(`${file} SHA-256 mismatch: expected ${hash}, got ${actual}`);
  writeFileSync(join(destination, file), archive);
  console.log(`${actual}  ${file}`);
}
