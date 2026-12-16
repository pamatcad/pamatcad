import { existsSync, realpathSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";

const args = process.argv.slice(2);
if (args.length && (args.length !== 1 || args[0] !== "--dry-run")) {
  throw new Error("Usage: npm run clean:debug [-- --dry-run]");
}
const dryRun = args.length === 1;
const root = resolve(import.meta.dirname, "..");

// Keep pamatcad-native, which shares the debug directory with Cargo.
for (const workspace of [".", "apps/editor/src-tauri"]) {
  const debug = join(root, workspace, "target", "debug");
  if (!existsSync(debug)) continue;
  if (realpathSync(debug) !== debug || !existsSync(join(debug, ".cargo-lock"))) {
    throw new Error(`Expected a local Cargo debug directory at ${debug}`);
  }
  for (const name of [".fingerprint", "build", "deps", "incremental"]) {
    const path = join(debug, name);
    if (!existsSync(path)) continue;
    console.log(dryRun ? "Would remove" : "Removing", path);
    if (!dryRun) rmSync(path, { recursive: true, maxRetries: 3 });
  }
}
