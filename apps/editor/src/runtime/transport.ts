import { CoreError, type BatchResults, type Request, type SketchProxy, type Method, type Parameters, type Result } from "@pamatcad/sdk";

type Response = { method: Method; value: unknown; storage?: string };
type Batch = { requests: readonly Request[]; stopOnError?: boolean; previewProxies?: boolean; sketchRevisions?: (string | undefined)[] };
type Item = { elapsedMs: number; result: { Ok?: Response | null; Err?: NonNullable<CoreError["details"]> };
  proxy?: Parameters<"scene.getProxyFor">; revision?: string };
export type BatchTiming = { id: number; elapsedMs: number; index: number; count: number; skipped: boolean; cached: boolean };
type Command = (method: Method, params: unknown) => void | ((elapsedMs: number, batch?: BatchTiming) => void);
type Pending = { resolve(value: Response | Item[]): void; reject(error: Error): void };
type Dispatch = (method: Method, params: unknown) => Promise<Response>;
const libraryKey = "pamatcad.materials.collections";
const usesLibrary = (method: Method) => method === "materials.collections" || method === "materials.edit";

const reads = new Set<Method>([
  "surface.properties", "surface.controlNet",
  "scene.timeline.list", "scene.timeline.status", "scene.bodies.revisions", "scene.history.status",
  "scene.construction.list", "scene.parts.list", "scene.features.get", "scene.features.faces",
  "scene.features.related", "scene.dependencies", "scene.parameters.list", "scene.evaluateFormula",
  "scene.getProxyFor", "scene.materials.list", "body.get", "body.physicalProperties", "face.properties",
  "body.faces.all", "body.vertices.all", "sketch.state", "sketch.getProxy", "sketch.regions.all", "cam.state",
]);
export const regionMethods = new Set<Method>([
  "mesh.regions",
  "mesh.generateRegions", "mesh.regenerateRegions", "mesh.combineRegions", "mesh.splitRegion",
  "mesh.createRegion", "mesh.reassignTriangles", "mesh.assignSurface", "mesh.refitRegions",
  "mesh.removeRegions",
]);
const bodyPreviews = new Set<Method>([
  "surface.patch", "surface.extrude", "surface.sweep", "surface.revolve", "surface.loft", "surface.trim", "surface.stitch", "surface.unstitch", "surface.moveFaces", "surface.deleteFaces", "surface.reverseNormals", "surface.extend", "surface.cutByPlane", "surface.editControlPoints", "surface.import",
  "solid.extrude", "solid.revolve", "solid.sweep", "solid.loft", "solid.boolean", "solid.splitBody",
  "solid.shell", "solid.offsetFace", "solid.fillet", "solid.chamfer", "solid.pattern", "solid.mirror",
  "solid.coil", "solid.thread", "scene.parts.apply", "mesh.import", "mesh.simplify", ...regionMethods, "mesh.tessellate",
  "body.cutWithPins", "support.membraneSlot", "support.branchedSlot", "support.membraneBottom",
  "support.branchedBottom", "support.membraneSide", "support.branchedSide",
]);
const solvedEdits = new Set<Method>(["sketch.settings", "sketch.construction", "sketch.support.update",
  "sketch.remove", "sketch.splines.setHandleMode", "sketch.splines.join"]);
const sketchPreviews = new Set<Method>(["sketch.primitives.add", "sketch.texts.update", "sketch.patterns.add",
  "sketch.patterns.update", "sketch.transform", "sketch.curves.modify"]);

export function editorTransport(onCommand: Command, onSuccess?: (method: Method, params: unknown, result: unknown) => void, onPending?: (count: number) => void,
  {automatic = true, interactive = () => true}: { automatic?: boolean; interactive?: () => boolean } = {}) {
  let dispatchBatch: (batch: Batch) => Promise<Item[]>;
  let dispatch: Dispatch;
  let close = () => {};
  let pendingRequests = 0;
  if (import.meta.env.MODE === "desktop") {
    dispatchBatch = async batch => {
      const { invoke } = await import("@tauri-apps/api/core");
      return invoke<Item[]>("execute_batch", { batch });
    };
    dispatch = async (method, params) => {
      const { invoke } = await import("@tauri-apps/api/core");
      try {
        const legacyMaterials = usesLibrary(method) ? localStorage.getItem(libraryKey) : undefined;
        return await invoke<Response>("execute", { request: { method, params }, legacyMaterials });
      } catch (failure) {
        if (failure && typeof failure === "object" && "message" in failure) {
          throw new CoreError(String(failure.message), -32000, failure as NonNullable<CoreError["details"]>);
        }
        throw new Error(String(failure));
      }
    };
  } else {
    const assets = import.meta.env.MODE === "viewer" ? window.pamatcadAssets : undefined;
    const worker = assets ? new Worker(assets.worker)
      : new Worker(new URL("./wasm.worker.ts", import.meta.url), { type: "module" });
    const pending = new Map<number, Pending>();
    let next = 0;
    let stopped: Error | undefined;
    function stop(error: Error) {
      stopped = error;
      for (const job of pending.values()) job.reject(error);
      pending.clear();
      worker.terminate();
    }
    worker.onerror = (event) => stop(new Error(event.message || "CAD worker stopped"));
    worker.onmessageerror = () => stop(new Error("Unreadable message from the CAD worker"));
    worker.onmessage = ({ data }) => {
      if (data.id === undefined && data.error) return stop(new Error(data.error.message));
      const job = pending.get(data.id);
      if (!job) return;
      pending.delete(data.id);
      if (data.error) job.reject(new CoreError(data.error.message, -32000, data.error));
      else job.resolve(data.response);
    };
    worker.postMessage(assets ? {module: assets.module, wasm: assets.wasm}
      : {moduleUrl: new URL("wasm/pamatcad.mjs", document.baseURI).href});
    const post = (message: object) =>
      new Promise<Response | Item[]>((resolve, reject) => {
        if (stopped) return reject(stopped);
        const id = ++next;
        pending.set(id, { resolve, reject });
        try { worker.postMessage({ id, ...message }); }
        catch (error) { pending.delete(id); reject(error); }
      });
    const send = (method: Method, params: unknown, storage?: string | null) =>
      post({ request: {method, params}, storage }) as Promise<Response>;
    dispatchBatch = batch => post({batch}) as Promise<Item[]>;
    dispatch = async (method, params) => {
      if (!usesLibrary(method)) return send(method, params);
      // The host never parses library bytes. Protect read/update/write across tabs.
      const run = async () => {
        const stored = localStorage.getItem(libraryKey);
        const result = await send(method, params, stored);
        if (result.storage !== undefined) {
          if (localStorage.getItem(libraryKey) !== stored) throw new Error("Materials changed in another tab. Reopen the library.");
          localStorage.setItem(libraryKey, result.storage);
        }
        return result;
      };
      return navigator.locks ? navigator.locks.request(libraryKey, run) : run();
    };
    close = () => stop(new Error("CAD worker closed"));
  }
  let nextBatch = 0, generation = 0;
  const revisions = new WeakMap<SketchProxy, string>();
  // Only the immediate follow-up reads of the latest interaction can consume these.
  const followups = new Map<string, PromiseSettledResult<unknown>>();
  function key({method, params}: Request) {
    if (method === "scene.getProxyFor") return JSON.stringify([method, params.body.sceneId, params.body.id, params.preview, params.revision]);
    if (method === "sketch.getProxy" || method === "sketch.state") return JSON.stringify([method,
      params.sketch.sceneId, params.sketch.id, params.preview, method === "sketch.getProxy" && params.regions]);
    return "";
  }

  function begin({method, params}: Request) {
    const finish = onCommand(method, params);
    onPending?.(++pendingRequests);
    return (ms: number, timing?: BatchTiming) => {
      try { finish?.(ms, timing); }
      finally { onPending?.(--pendingRequests); }
    };
  }

  async function single(command: Request) {
    const {method, params} = command;
    const finish = begin(command);
    const start = performance.now();
    try {
      const response = await dispatch(method, params);
      if (response.method !== method) throw new Error("Unexpected CAD response");
      onSuccess?.(method, params, response.value);
      return response.value;
    } finally { finish(performance.now() - start); }
  }

  async function execute(batch: Batch, capture = false, previous?: (SketchProxy | undefined)[]) {
    const current = generation, id = ++nextBatch;
    const commands = [...batch.requests];
    const finishes = commands.map(begin);
    const start = performance.now();
    let items: Item[], elapsedMs: number;
    try {
      items = await dispatchBatch(batch);
      elapsedMs = performance.now() - start;
    } catch (error) {
      elapsedMs = performance.now() - start;
      finishes.forEach((finish, index) => finish(0, {id, elapsedMs, index, count: 0, skipped: true, cached: false}));
      throw error;
    }
    for (const {proxy} of items) if (proxy) {
      const command: Request = { method: "scene.getProxyFor", params: proxy };
      commands.push(command);
      finishes.push(begin(command));
    }
    return commands.map((command, index): PromiseSettledResult<unknown> => {
      const item = items[index], { method, params } = command;
      const cached = item?.result.Ok === null;
      let outcome: PromiseSettledResult<unknown>;
      try {
        if (!item) throw new Error("Skipped after an earlier error");
        const {Err, Ok} = item.result;
        if (Err) throw new CoreError(Err.message, -32000, Err);
        if (!cached && Ok?.method !== method) throw new Error("Unexpected CAD response");
        const value = cached ? previous?.[index] : Ok!.value;
        if (item.revision) revisions.set(value as SketchProxy, item.revision);
        onSuccess?.(method, params, value);
        outcome = { status: "fulfilled", value };
      } catch (reason) { outcome = { status: "rejected", reason }; }
      finally { finishes[index](item?.elapsedMs ?? 0, {id, elapsedMs, index, count: items.length, skipped: !item, cached}); }
      if (capture && index && item && current === generation) followups.set(key(command), outcome);
      return outcome;
    });
  }

  function unwrap(result: PromiseSettledResult<unknown>) {
    if (result.status === "rejected") throw result.reason;
    return result.value;
  }
  // Same-turn reads share a message. Flush queued reads before sending any mutation.
  let waiting: { command: Request; resolve(value: unknown): void; reject(reason: unknown): void }[] = [];
  function flush() {
    const group = waiting;
    waiting = [];
    if (!group.length) return;
    if (group.length === 1) {
      void single(group[0].command).then(group[0].resolve, group[0].reject);
      return;
    }
    void execute({requests: group.map(job => job.command)}).then(
      results => results.forEach((result, i) => result.status === "fulfilled" ? group[i].resolve(result.value) : group[i].reject(result.reason)),
      error => group.forEach(job => job.reject(error)));
  }
  function boundary() {
    flush();
    generation++;
    followups.clear();
  }

  async function request(command: Request) {
    const {method, params} = command;
    if (automatic && reads.has(method)) {
      const name = key(command), ready = followups.get(name);
      if (ready) {
        followups.delete(name);
        return unwrap(ready);
      }
      return new Promise<unknown>((resolve, reject) => {
        if (!waiting.length) queueMicrotask(flush);
        waiting.push({command, resolve, reject});
        if (waiting.length === 16) flush();
      });
    }
    boundary();
    // Scripts and the viewer may only want the modeling result. Limit dependent
    // reads to active tools, which consume the results through their usual SDK calls.
    if (!automatic || !interactive() || !params) return single(command);
    if ("preview" in params && params.preview && bodyPreviews.has(method)) {
      const [result] = await execute({requests: [command], previewProxies: true}, true);
      return unwrap(result);
    }
    if ("sketch" in params && params.sketch) {
      const sketch = params.sketch;
      const preview = sketchPreviews.has(method) && "preview" in params && params.preview;
      const drag = method === "sketch.drag";
      const solved = solvedEdits.has(method);
      const finish = method === "sketch.gesture.finish" || method === "sketch.gesture.cancel";
      if (preview || drag || solved || finish) {
        const view = preview ? {sketch, preview: true} : {sketch};
        const requests: Request[] = [command];
        if (!drag && !solved) requests.push({method: "sketch.state", params: view});
        requests.push({method: "sketch.getProxy", params: {...view, regions: !preview && !drag}});
        const [result] = await execute({requests, stopOnError: true}, true);
        return unwrap(result);
      }
    }
    return single(command);
  }
  return {
    request<M extends Method>(method: M, params: Parameters<M>) {
      return request({method, params} as Request) as Promise<Result<M>>;
    },
    async batch<const T extends readonly Request[]>(requests: T, options?: {stopOnError?: boolean}) {
      if (!requests.length || requests.length > 64 || requests.some(r => usesLibrary(r.method))) throw new Error("Expected 1 to 64 CAD commands without library storage");
      boundary();
      return await execute({requests, stopOnError: options?.stopOnError}) as BatchResults<T>;
    },
    async refreshSketches(sceneId: string, ids: string[], cached: Map<string, SketchProxy>) {
      flush();
      const previous = ids.map(id => cached.get(id));
      return await execute({
        requests: ids.map(id => ({method: "sketch.getProxy", params: {sketch: {sceneId, id}}})),
        sketchRevisions: previous.map(proxy => proxy && revisions.get(proxy)),
      }, false, previous) as PromiseSettledResult<SketchProxy>[];
    },
    close() { boundary(); close(); },
  };
}
