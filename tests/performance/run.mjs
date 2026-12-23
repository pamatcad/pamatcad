import { spawn } from "node:child_process";
import { parseArgs } from "node:util";

const { values } = parseArgs({ options: {
  runtime: { type: "string", default: "native" },
  "test-name-pattern": { type: "string" },
  "solver-profile": { type: "boolean", default: false },
  "geometry-profile": { type: "boolean", default: false },
  "sweep-benchmark": { type: "boolean", default: false },
} });
const runtime = values.runtime;
if (runtime !== "native" && runtime !== "wasm") throw new Error("Performance runtime must be native or wasm");
const env = { ...process.env, PAMATCAD_TEST_RUNTIME: runtime };
if (values["sweep-benchmark"]) {
  if (runtime !== "native") throw new Error("The Sweep benchmark requires the native thread pool");
  env.PAMATCAD_SWEEP_BENCHMARK = "1";
  env.PAMATCAD_SWEEP_PROFILE = "1";
}
if (values["solver-profile"] && runtime !== "native") throw new Error("Internal solver profiling currently requires the native runtime");
if (values["solver-profile"]) env.PAMATCAD_SKETCH_PROFILE = "1";
else delete env.PAMATCAD_SKETCH_PROFILE;
if (values["geometry-profile"] && runtime !== "native") throw new Error("Internal geometry profiling currently requires the native runtime");
if (values["geometry-profile"]) env.PAMATCAD_GEOMETRY_PROFILE = "1";
else delete env.PAMATCAD_GEOMETRY_PROFILE;
delete env.PAMATCAD_TEST_REPORT_DIR;

async function run(command, args) {
  const child = spawn(command, args, { env, stdio: "inherit" });
  return await new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("exit", code => resolve(code ?? 1));
  });
}

const built = runtime === "wasm"
  ? await run(process.execPath, ["tools/editor/build-wasm.mjs"])
  : await run("cargo", ["build", "--locked", "--release", "-p", "pamatcad-host",
    ...(values["sweep-benchmark"] ? ["--features", "pamatcad-core/sweep-benchmark"] : [])]);
const tests = ["--test", "--test-concurrency=1"];
if (values["sweep-benchmark"]) tests.push("--test-name-pattern=native Sweep intersection");
else if (values["test-name-pattern"]) tests.push("--test-name-pattern=" + values["test-name-pattern"]);
const files = values["sweep-benchmark"] ? "tests/dist/performance/sweep.js" : "tests/dist/performance/**/*.js";
process.exitCode = built || await run(process.execPath, [...tests, files]);
