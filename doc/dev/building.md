# Building

Requires Node.js 24+, Rustup, CMake 3.24+, and a C++ compiler (macOS: Xcode Command Line Tools; Linux: GCC/Clang and Make; Windows: Visual Studio C++ Build Tools).

Web builds and the full test suite require a local [Emscripten installation](#browser) on `PATH` and the Rust `wasm32-unknown-emscripten` target. Native CLI and desktop builds do not need Emscripten. The full suite also requires the [desktop](#standalone) and [UI test](#ui-tests) prerequisites.

```sh
npm ci
npm test
```

The first build downloads the pinned Rust toolchain and OCCT 8.0.2, builds OCCT, and generates SDK types from Rust. Later builds reuse Cargo/CMake caches; OCCT version changes trigger a fresh kernel build. No system OCCT installation or manual compiler flags are needed.

`VERSION` is the release version source. After editing it, run `npm run version:sync` and commit the updated manifests and lockfiles. Run `npm run version:check` locally or in CI to detect mismatches without changing files. The editor reads `VERSION` directly; desktop bundles inherit the synchronized Cargo version. Builds do not synchronize versions automatically.

`npm test` runs Rust unit tests, native API tests, WASM API tests, browser UI tests, and the desktop smoke test, including the required builds. Native-only WebSocket/session and CLI replay cases are skipped under WASM. A failed stage stops the command.

`npm run test:api` builds the native core and JavaScript SDK and runs every test under `tests/api/`, including nested folders. Put shared helpers in `tests/support/`. The extrusion test uses the compiled SDK and a real WebSocket server to check that the resulting body has a volume of 1500 mm³.

Run `npm test -- --report` for an offline HTML overview of the native API tests alongside the full suite, or `npm run test:api -- --report` for the API suite alone. Open the printed `reports/tests/<run>/index.html` path. Each test with a solid scene gets a JPEG of its final committed geometry and a STEP download. Keep the `assets/` directory beside the HTML when sharing the report.

Performance tests are separate and opt-in: `npm run test:performance` (native) or `npm run test:performance -- --runtime wasm`. They are excluded from normal test commands and routine feature validation. See [Performance testing](performance.md).

The same exports are available to SDK callers through `scene.export({ format: "step" })` and `scene.capture({ format: "jpeg" })`. Both return `{ bytes, mediaType }` and accept an optional `bodies` array of body references. Capture defaults to a 1200 × 900 orthographic view from the (1, 1, 1) direction toward the world origin, with Z up and 32 px padding.

See [Export geometry](../api/command/scene/export/spec.md) for additional formats and occurrence-aware scopes.

Run `npm run build:api-docs` to generate the offline SDK reference. Open `build/api-docs/index.html` or serve the whole `build/api-docs/` directory. The build reads SDK declarations and the `Name`, `Short Description`, and `Description` sections of `doc/api/<kind>/<symbol>/spec.md`. An optional `# Topology` section appears after Description. Relative links to Markdown files under `doc/` open offline in the reference. Command folders use the dotted method name as a path, for example `command/solid/extrude`. Classes and types use their declaration names, for example `type/Formula`.

Run `npm run build:user-docs` for the user guide at `build/user-docs/index.html`. Its [authoring conventions](../generation.md#user-documentation) describe the landing page and operation choices.

Add language-specific guides as Markdown under `sdk/<language>/docs/`, including subdirectories. The first `#` heading gives the title in **Guides** and search. Use relative Markdown links to other guides or API specs, as in the [JavaScript integration guide](../../sdk/javascript/docs/integration.md).

To build without testing: `npm run build`. To run the server:

```sh
cargo run --locked -p pamatcad-host -- serve --listen 127.0.0.1:8787
```

## Editor

Run `npm ci` from the repository root. Both editors use the JavaScript SDK and the same Rust and OCCT engine.

### Browser

Install Emscripten outside the repository. On macOS, run `brew install emscripten`. Alternatively, install and activate the [official SDK](https://emscripten.org/docs/getting_started/downloads.html) in your shell. Make sure `emcc`, `em++`, `em-config`, `emcmake` and `emmake` are on `PATH`.

```sh
em++ -dumpversion
rustup target add wasm32-unknown-emscripten
npm run build:web
npm run dev:editor
```

For reproducible web releases use Emscripten 7.0.5. The build uses the active compiler and stores intermediates under `target/emscripten-<version>/` (or inside `CARGO_TARGET_DIR`). Switching versions rebuilds OCCT once for that version.

Open the URL printed by Vite. To deploy the production build, serve `build/web/` over HTTP(S), including the `wasm/` folder. The browser runs the kernel in a worker. Changes to editor code reload during development. Rebuild the WASM module after changing the kernel. `PAMATCAD_BUILD_JOBS` sets the number of OCCT compile jobs for the first build.

### Release notices

Production editors check `https://notices.pamatcad.com/` on launch at most once per 24 hours per browser profile and origin, including failed attempts. To disable external notice checks on a self-hosted web editor, set `<meta name="pamatcad-notices" content="off">` in its `index.html`. Exported viewers never check.

The editor verifies the original JSON bytes against `apps/editor/src/notice-public.pem` before matching locally. Keep this ML-DSA-65 public key in sync with the publisher when preparing a release. Linux packages include a `platform` file beside `viewer-runtime.zip` containing `deb`, `rpm` or `tar`.

Run `PAMATCAD_EDITOR_TEST=notices npm run test:editor:web` to check platform groups, version bounds, expiry, language fallback, simultaneous launches, opt-out, dismissal, repeat delivery, invalid signatures and rollback protection with local signed fixtures.

### Configurable webpages

`npm run build:viewer` builds the SDK, WASM and [website viewer](web-export.md). The web build includes this step and shares the editor's WASM files. Local desktop builds embed `build/viewer-runtime.zip` when available. Native development builds can still compile without it.

Release packages share one `viewer-runtime.zip` between the CLI and editor. Keep it beside the executables in Windows and portable archives. macOS uses the app's `Contents/Resources/` directory and Linux system packages use `/usr/lib/PamatCAD/`. Development builds can also use the checkout's `build/` directory. Set `PAMATCAD_VIEWER_RUNTIME` to an absolute ZIP path to override runtime selection for either native application. Use a matching PamatCAD build. Export itself needs no compiler or Node.js.

### Standalone

Run `npm run dev:desktop` to rebuild the SDK and desktop UI, then launch the app with `tauri dev`. Rust changes rebuild automatically; rerun the command after frontend changes.

Run `npm run build:desktop` with the [Tauri platform prerequisites](https://v2.tauri.app/start/prerequisites/) installed. On macOS, open `apps/editor/src-tauri/target/release/bundle/macos/PamatCAD.app`. This builds a locally ad-hoc signed application. The editor sends commands directly to the native engine. Installed fonts are discovered through the OS using `font-kit`; Linux builds also require the Fontconfig and FreeType development packages.

### UI tests

Run `npm run test:editor:web` after the web build (installed Chrome, or set `CHROME_BIN` to a Chromium executable). Run `npm run test:editor:desktop` after building the SDK. Both checks operate the editor controls and use the console to measure the finished body.

## Release builds

Run [Draft a release on new tag](../../.github/workflows/tag-release.yml) manually for one platform, `web`, `sources` or `all`. Manual runs only upload workflow artifacts. Pushing a tag matching `v<VERSION>` creates a draft after all eight packages and both library source archives pass verification. `SHA256SUMS` covers all ten files.

Except for `sources`, each run builds WASM once, tests the extracted web ZIP and passes the verified runtime to native packaging. The [web action](../../.github/actions/build-web/action.yml) caches the patched WASM OCCT installation separately from native libraries. To reproduce a desktop release locally, stage the matching ZIP at `apps/editor/src-tauri/target/viewer-runtime.zip` before bundling with the platform release configuration.

To prepare just the original OCCT and PlaneGCS archives locally, run `node tools/release-sources.mjs output/sources` from the release checkout. The script verifies each download against the SHA-256 in the corresponding CMake declaration.

To rebuild, extract the two library archives and the matching PamatCAD source archive. Set `PAMATCAD_OCCT_SOURCE` and `PAMATCAD_PLANEGCS_SOURCE` to the absolute paths of the extracted library roots, then follow the build instructions above from a clean checkout. Use separate writable OCCT trees for musl and other targets. The build applies [patches](../../native/occt/patches) in place, including a musl-only stack trace change. Check [redistribution and rebuilding](../../THIRD_PARTY_NOTICES.md#redistribution-and-rebuilding) before publishing.

| Platform | Package | CLI |
| --- | --- | --- |
| Web | Extract `PamatCAD-<version>-web.zip` and serve the contents over HTTP(S) | Browser only |
| Windows x64 | NSIS installer, signed on release tags | Adds the installation directory to the user PATH |
| macOS arm64 and x64 | Separate ad hoc signed, unnotarized DMGs | Copy the app to Applications and choose **PamatCAD → Install Command Line Tools…** to link `/usr/local/bin/pamatcad` |
| Linux x64 | DEB, RPM, tar.gz | Packages install both binaries in `/usr/bin`. For the archive, keep both binaries together and add the extracted directory to PATH |
| Linux x64 musl | Static CLI tar.gz | Run `pamatcad` directly. Use `mcp --headless` for MCP without an editor |

Windows tag builds sign and timestamp the editor, CLI, installer and uninstaller with Azure Artifact Signing. To test signing without a release, run the workflow from `main`, select `windows-x64` or `all` and check **Sign Windows binaries**. Manual builds default to unsigned. A separate runner verifies signatures, timestamps and publisher consistency for every signed build.

The `windows-signing` GitHub environment needs a `v*` tag rule and, for manual signing, a `main` branch rule. Set `AZURE_CLIENT_ID`, `AZURE_TENANT_ID` and `AZURE_SUBSCRIPTION_ID` as environment variables. Its federated identity needs the Artifact Signing Certificate Profile Signer role for [the configured profile](../../apps/editor/src-tauri/windows/sign.ps1).

API tests and Linux GNU releases [queue OCCT preparation](../../.github/workflows/linux-occt.yml) and recheck the cache before compiling. Tests and packaging can then run concurrently. Cache keys cover the target, toolchain, kernel configuration and patches. A default-branch cache can serve new tags. A tag-only cache cannot serve the default branch or another tag. To warm all targets before tagging, run the manual workflow on the default branch.
