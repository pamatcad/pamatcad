interface Module {
  onOpenProgress?: (command: string | null, current: number, total: number) => void;
  stringToNewUTF8(text: string): number;
  UTF8ToString(ptr: number): string;
  _pamatcad_execute_batch(input: number): number;
  _pamatcad_execute(input: number): number;
  _pamatcad_execute_with_library(input: number, stored: number): number;
  _pamatcad_release(result: number): void;
  _free(input: number): void;
}

let moduleReady: Promise<Module>;
self.onmessage = async ({ data }) => {
  try {
    if (data.moduleUrl || data.module) {
      // Local files have opaque origins. Create blob URLs in the worker that consumes them.
      const url = data.moduleUrl ?? URL.createObjectURL(data.module);
      const wasmUrl = data.wasm && URL.createObjectURL(data.wasm);
      moduleReady = import(/* @vite-ignore */ url).then((m) =>
        m.default(wasmUrl ? {locateFile: () => wasmUrl} : {}));
      await moduleReady;
      return;
    }
    const wasm = await moduleReady;
    const stored = typeof data.storage === "string" ? wasm.stringToNewUTF8(data.storage) : 0;
    const input = wasm.stringToNewUTF8(JSON.stringify(data.batch ?? data.request));
    try {
      if (data.reportProgress) {
        wasm.onOpenProgress = (command, current, total) => {
          self.postMessage({ id: data.id, progress: [command, current, total] });
        };
      }
      const result = data.batch ? wasm._pamatcad_execute_batch(input)
        : data.storage === undefined ? wasm._pamatcad_execute(input)
        : wasm._pamatcad_execute_with_library(input, stored);
      try {
        const envelope = JSON.parse(wasm.UTF8ToString(result));
        const response = data.storage === undefined ? envelope.Ok : envelope.Ok?.[0];
        if (data.storage !== undefined && envelope.Ok?.[1] != null) response.storage = envelope.Ok[1];
        self.postMessage({ id: data.id, response, error: envelope.Err });
      } finally {
        wasm._pamatcad_release(result);
      }
    } finally {
      wasm.onOpenProgress = undefined;
      if (stored) wasm._free(stored);
      wasm._free(input);
    }
  } catch (error) {
    self.postMessage({ id: data.id, error: { message: String(error) } });
  }
};
