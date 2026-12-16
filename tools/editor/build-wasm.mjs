import { spawnSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../", import.meta.url));
function run(program, args, capture = false) {
  const result = spawnSync(program, args, {
    cwd: root, encoding: "utf8", stdio: ["inherit", capture ? "pipe" : "inherit", "inherit"],
  });
  if (result.error?.code === "ENOENT" && program.startsWith("em")) {
    console.error(`Missing ${program}. Install Emscripten locally and add its tools to PATH (see doc/dev/building.md).`);
    process.exit(1);
  }
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
  return result.stdout?.trim();
}

const version = run("em++", ["-dumpversion"], true).match(/^\d+\.\d+\.\d+/)?.[0];
if (!version) throw new Error("Could not determine the Emscripten version with em++ -dumpversion.");
console.log(`Building WebAssembly with Emscripten ${version}`);

// Let the toolchain choose the compilers. Homebrew's PATH wrappers differ from CMake's cached paths.
const emRoot = run("em-config", ["EMSCRIPTEN_ROOT"], true);
process.env.CMAKE_TOOLCHAIN_FILE_wasm32_unknown_emscripten ??= join(emRoot, "cmake/Modules/Platform/Emscripten.cmake");
// CMake caches absolute compiler paths and OCCT objects depend on the Emscripten ABI.
const targetDir = resolve(root, process.env.CARGO_TARGET_DIR || "target", `emscripten-${version}`);
const target = "wasm32-unknown-emscripten";
run("cargo", ["build", "--locked", "--release", "--target", target, "--target-dir", targetDir, "-p", "pamatcad-wasm"]);
const output = join(root, "apps/editor/public/wasm");
mkdirSync(output, { recursive: true });
run("em++", [
  join(targetDir, target, "release", "libpamatcad_wasm.a"),
  "-o",
  join(output, "pamatcad.mjs"),
  "--no-entry",
  "-O2",
  "-fexceptions",
  "-sMODULARIZE",
  "-sEXPORT_ES6",
  "-sENVIRONMENT=worker,node",
  "-sALLOW_MEMORY_GROWTH",
  "-sSTACK_SIZE=4194304",
  "-sEXPORTED_FUNCTIONS=_pamatcad_execute,_pamatcad_execute_with_library,_pamatcad_release,_free,_malloc",
  "-sEXPORTED_RUNTIME_METHODS=UTF8ToString,stringToNewUTF8",
]);
