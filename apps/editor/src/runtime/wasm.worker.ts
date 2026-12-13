interface Module {
  stringToNewUTF8(text: string): number;
  UTF8ToString(ptr: number): string;
  _pamatcad_execute(input: number): number;
  _pamatcad_execute_with_library(input: number, stored: number): number;
  _pamatcad_release(result: number): void;
  _free(input: number): void;
}

let moduleReady: Promise<Module>;
self.onmessage = async ({ data }) => {
  try {
    if (data.moduleUrl) {
      moduleReady = import(/* @vite-ignore */ data.moduleUrl).then((m) => m.default());
      await moduleReady;
      return;
    }
    const wasm = await moduleReady;
    const stored = typeof data.storage === "string" ? wasm.stringToNewUTF8(data.storage) : 0;
    const input = wasm.stringToNewUTF8(JSON.stringify(data.request));
    try {
      const result = data.storage === undefined ? wasm._pamatcad_execute(input)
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
      if (stored) wasm._free(stored);
      wasm._free(input);
    }
  } catch (error) {
    self.postMessage({ id: data.id, error: { message: String(error) } });
  }
};
