import { spawnSync } from "node:child_process";

const build = spawnSync("cargo", [
  "build", "--locked", "--release", "--manifest-path", "apps/editor/src-tauri/Cargo.toml",
  "--features", process.env.PAMATCAD_EDITOR_TEST === "diagnostics" ? "editor-smoke,transport-probes" : "editor-smoke", "--message-format", "json-render-diagnostics",
], { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"], maxBuffer: 8 * 1024 * 1024 });
if (build.error) throw build.error;
const messages = build.stdout.trim().split("\n").filter(Boolean).map(line => JSON.parse(line));
for (const message of messages) {
  if (message.reason === "compiler-message" && message.message.rendered) process.stderr.write(message.message.rendered);
}
if (build.status !== 0) process.exit(build.status ?? 1);
const executable = messages.find(message =>
  message.reason === "compiler-artifact" && message.target.name === "pamatcad-editor" && message.executable)?.executable;
if (!executable) throw new Error("Cargo did not report the desktop smoke executable");

const cases = ["basics", "documents", "surface", "revolve", "fillet", "chamfer", "sweep", "helical", "construction", "persistence"];
const selected = process.env.PAMATCAD_EDITOR_TEST;
if (selected && selected !== "diagnostics" && !cases.includes(selected)) throw new Error(`Unknown desktop smoke case ${selected}`);
for (const name of selected ? [selected] : cases) {
  const started = performance.now();
  const result = spawnSync(executable, {
    env: { ...process.env, PAMATCAD_EDITOR_TEST: name },
    stdio: "inherit", timeout: 135_000, killSignal: "SIGKILL",
  });
  const elapsed = (performance.now() - started).toFixed(1);
  if (result.status === 0) console.log(`✔ Desktop ${name} (${elapsed}ms)`);
  else {
    console.error(`✖ Desktop ${name} (${elapsed}ms) ${result.error?.message ?? result.signal ?? `exit ${result.status}`}`);
    process.exitCode = 1;
  }
}
