import { CoreError, type Method, type Parameters, type Result, type Transport } from "@pamatcad/sdk";

type Response = { method: Method; value: unknown; storage?: string };
type Pending = { resolve(value: Response): void; reject(error: Error): void };
type Dispatch = (method: Method, params: unknown) => Promise<Response>;
const libraryKey = "pamatcad.materials.collections";
const usesLibrary = (method: Method) => method === "materials.collections" || method === "materials.edit";

export function editorTransport(onCommand: (method: Method, params: unknown) => void | ((elapsedMs: number) => void), onSuccess?: (method: Method, params: unknown, result: unknown) => void, onPending?: (count: number) => void): Transport {
  let dispatch: Dispatch;
  let close = () => {};
  let pendingRequests = 0;
  if (import.meta.env.MODE === "desktop") {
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
    const send = (method:Method, params:unknown, storage?:string|null) =>
      new Promise<Response>((resolve, reject) => {
        if (stopped) return reject(stopped);
        const id = ++next;
        pending.set(id, { resolve, reject });
        worker.postMessage({ id, request: { method, params }, storage });
      });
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
  return {
    async request<M extends Method>(method: M, params: Parameters<M>): Promise<Result<M>> {
      const finish = onCommand(method, params);
      const started = performance.now();
      pendingRequests++;
      try {
        onPending?.(pendingRequests);
        const result = await dispatch(method, params);
        if (result.method !== method) throw new Error("Unexpected CAD response");
        onSuccess?.(method, params, result.value);
        return result.value as Result<M>;
      } finally {
        try { finish?.(performance.now() - started); }
        finally { pendingRequests--; onPending?.(pendingRequests); }
      }
    },
    close,
  };
}
