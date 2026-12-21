import { Core } from "@pamatcad/sdk";
import { SketchDisplay, sketchDisplayDefaults } from "../sketch-display";
import { editorTheme } from "../theme";
import type { Viewport } from "../viewport";
import { editorTransport } from "./transport";

declare const __PAMATCAD_VERSION__: string;
const passes = 100, warmups = 5;
type Samples = Record<string, number>;
type Measure = (label: string, run: (i: number) => Promise<Samples>) => Promise<void>;
type NativeReport = { samples: number[]; platform: string; webview: string; probes: boolean };

// Probes have one outstanding message at a time. Stop a missing reply from
// preventing the remaining measurements on machines with restricted webviews.
function reply(target: EventTarget, send: () => void, accepts: (data: unknown) => boolean, event = "message") {
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      target.removeEventListener(event, received);
      reject(new Error("Timed out"));
    }, 2500);
    function received(e: Event) {
      if (!accepts((e as MessageEvent).data)) return;
      clearTimeout(timer);
      target.removeEventListener(event, received);
      resolve();
    }
    target.addEventListener(event, received);
    send();
  });
}

async function webviewMessages(measure: Measure) {
  const { invoke } = await import("@tauri-apps/api/core");
  const host = (window as Window & { chrome?: { webview: EventTarget & { postMessage(data: object): void } } }).chrome?.webview;
  if (!host) throw new Error("WebView2 unavailable");
  await invoke("benchmark_messages", { enabled: true });
  try {
    await measure("WebView2 postMessage", async () => {
      await reply(host, () => host.postMessage({ pamatcadProbe: 1 }), data => data === "pamatcad-pong");
      return {};
    });
  } finally { await invoke("benchmark_messages", { enabled: false }); }
}

async function loopback(measure: Measure) {
  const { invoke } = await import("@tauri-apps/api/core");
  const port = await invoke<number>("benchmark_socket");
  const socket = new WebSocket("ws://127.0.0.1:" + port);
  try {
    await reply(socket, () => {}, () => true, "open");
    await measure("Loopback WebSocket", async () => {
      await reply(socket, () => socket.send("ping"), data => data === "pong");
      return {};
    });
  } finally { socket.close(); }
}

export function showDiagnostics(viewport: Viewport) {
  if (document.querySelector("#performance-diagnostics")) return;
  const dialog = document.createElement("dialog");
  dialog.id = "performance-diagnostics";
  dialog.setAttribute("aria-labelledby", "diagnostics-title");
  dialog.innerHTML = `
    <h2 id="diagnostics-title">Performance diagnostics</h2>
    <div class="system"></div>
    <table><thead><tr><th>Time in ms</th><th>Mean</th><th>Median</th><th>P95</th><th>Min</th><th>Max</th></tr></thead><tbody></tbody></table>
    <p class="note">Rectangle previews compare three requests with one batch. Viewport timings measure CPU work and frame intervals. GPU execution is asynchronous.</p>
    <div class="actions"><span role="status"></span><button type="button" disabled>Run again</button><button type="button">Close</button></div>`;
  document.body.append(dialog);
  const table = dialog.querySelector("tbody")!;
  const status = dialog.querySelector<HTMLElement>('[role="status"]')!;
  const system = dialog.querySelector<HTMLElement>(".system")!;
  const [again, close] = dialog.querySelectorAll("button");
  const canvas = document.querySelector<HTMLCanvasElement>("#model-canvas")!;
  const gl = canvas.getContext("webgl2");
  const ext = gl?.getExtension("WEBGL_debug_renderer_info");
  const gpu = gl?.getParameter(ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER) ?? "GPU unavailable";
  let runtime = import.meta.env.MODE === "desktop" ? "Desktop" : "Web, " + navigator.platform;
  let fps = 0, failed = false;

  function report(label: string, samples: number[], detail = false) {
    const sorted = samples.sort((a, b) => a - b);
    const mean = samples.reduce((sum, n) => sum + n, 0) / samples.length;
    const row = table.insertRow();
    if (detail) row.className = "detail";
    row.insertCell().textContent = label;
    const middle = Math.floor(sorted.length / 2);
    const median = sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
    for (const n of [mean, median, sorted[Math.ceil(sorted.length * .95) - 1], sorted[0], sorted[sorted.length - 1]]) {
      row.insertCell().textContent = n > 0 && n < .001 ? "<0.001" : n.toFixed(3);
    }
    if (label === "Frame interval" && mean > 0) fps = Math.round(1000 / mean);
  }

  function unavailable(label: string, error: unknown) {
    failed = true;
    const row = table.insertRow();
    row.insertCell().textContent = label;
    const cell = row.insertCell();
    cell.colSpan = 5;
    cell.textContent = String(error).slice(0, 70);
  }

  const measure: Measure = async (label, run) => {
    status.textContent = "Testing " + label + "…";
    const results = new Map<string, number[]>();
    for (let i = -warmups; i < passes; i++) {
      if (!dialog.open) throw new Error("Cancelled");
      const start = performance.now();
      const parts = await run(i);
      const elapsed = performance.now() - start;
      if (i < 0) continue;
      for (const [key, value] of Object.entries({ [label]: elapsed, ...parts })) {
        if (!results.has(key)) results.set(key, []);
        results.get(key)!.push(value);
      }
    }
    for (const [key, times] of results) report(key, times, key !== label);
  };

  function describe() {
    system.textContent = `PamatCAD ${__PAMATCAD_VERSION__}, ${runtime}, ${canvas.width} × ${canvas.height}\n${gpu}`;
  }

  async function test() {
    again.disabled = true;
    table.replaceChildren();
    failed = false;
    fps = 0;
    describe();
    const url = URL.createObjectURL(new Blob(["onmessage = () => postMessage(1)"], { type: "text/javascript" }));
    try {
      const worker = new Worker(url);
      try {
        await measure("Worker message", async () => {
          await reply(worker, () => worker.postMessage(1), data => data === 1);
          return {};
        });
      } finally { worker.terminate(); }
    } catch (e) { unavailable("Worker message", e); }
    finally { URL.revokeObjectURL(url); }

    if (dialog.open && import.meta.env.MODE === "desktop") {
      const { invoke } = await import("@tauri-apps/api/core");
      await measure("Tauri invoke", async () => { await invoke("benchmark_ping"); return {}; });
      const native = await invoke<NativeReport>("benchmark_core");
      report("Native core only", native.samples);
      const windows = native.platform === "windows";
      runtime = native.platform + ", " + (windows ? "WebView2 " : "WebKit ") + native.webview;
      describe();
      if (native.probes && dialog.open) {
        if (windows) await webviewMessages(measure).catch(e => unavailable("WebView2 postMessage", e));
        if (dialog.open) await loopback(measure).catch(e => unavailable("Loopback WebSocket", e));
      }
    }
    if (!dialog.open) return;
    // Keep benchmark traffic out of the user's command history and undo stack.
    const transport = editorTransport(() => {}, undefined, undefined, {automatic: false});
    const core = new Core(transport);
    try {
      const scene = await core.scene.create("Performance diagnostics");
      try {
        await measure("Parameters list", async () => { await scene.parameters.list(); return {}; });
        const sketch = await scene.sketches.create(scene.construction.builtin.planes.xy);
        const display = new SketchDisplay();
        try {
          await measure("Rectangle preview", async i => {
            const start = performance.now();
            await sketch.primitives.add("rectangle", { from: [0, 0], to: [20 + i / 10, 10] }, { preview: true });
            const read = performance.now();
            const [state, proxy] = await Promise.all([
              sketch.state({ preview: true }), sketch.getProxy({ preview: true, regions: false }),
            ]);
            const rebuild = performance.now();
            display.set(state, proxy, new Set(), sketchDisplayDefaults, editorTheme.definition);
            return {
              "Create preview": read - start, "Read state and proxy": rebuild - read,
              "Build sketch display": performance.now() - rebuild,
            };
          });
          await measure("Rectangle preview, batched", async i => {
            const sketchRef = sketch.reference;
            const start = performance.now();
            const [add, state, proxy] = await transport.batch([
              {method: "sketch.primitives.add", params: {sketch: sketchRef, primitive: {
                type: "rectangle", parameters: {from: [0, 0], to: [20 + i / 10, 10]}}, preview: true}},
              {method: "sketch.state", params: {sketch: sketchRef, preview: true}},
              {method: "sketch.getProxy", params: {sketch: sketchRef, preview: true, regions: false}},
            ], {stopOnError: true});
            if (add.status === "rejected") throw add.reason;
            if (state.status === "rejected") throw state.reason;
            if (proxy.status === "rejected") throw proxy.reason;
            const rebuild = performance.now();
            display.set(state.value, proxy.value, new Set(), sketchDisplayDefaults, editorTheme.definition);
            return {"Batch round trip": rebuild - start, "Batched display build": performance.now() - rebuild};
          });
        } finally { display.clearDisplay(); }
      } finally { await scene.close(); }
    } catch (e) { unavailable("CAD requests", e); }
    finally { core.close(); }

    let last = 0;
    await measure("Frame interval", async () => {
      const now = await new Promise<number>(resolve => requestAnimationFrame(resolve));
      const interval = now - last;
      last = now;
      const frame = viewport.diagnosticFrame();
      return { "Frame interval": interval, "Prepare viewport": frame.preparation, "Submit WebGL and UI": frame.submission };
    });
  }

  function run() {
    void test().catch(error => unavailable("Diagnostics", error)).finally(() => {
      again.disabled = false;
      status.textContent = [failed ? "Partial results" : "Complete", passes + " passes", fps ? fps + " FPS" : ""].filter(Boolean).join(", ");
    });
  }
  again.onclick = run;
  close.onclick = () => dialog.close();
  dialog.onclose = () => dialog.remove();
  dialog.showModal();
  run();
}
