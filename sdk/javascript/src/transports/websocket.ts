import type { CoreError as ErrorData } from "../generated/protocol.js";
import type { BatchResults, Request, Method, Parameters, Result, Transport } from "../transport.js";

export class CoreError extends Error {
  constructor(
    message: string,
    readonly rpcCode: number,
    readonly details?: ErrorData,
  ) {
    super(message);
    this.name = "CoreError";
  }
}

type Pending = {
  resolve(value: unknown): void;
  reject(error: Error): void;
  timer: ReturnType<typeof setTimeout>;
};

type RpcResponse = {
  jsonrpc: "2.0";
  id: number;
  result?: unknown;
  error?: { code: number; message: string; data?: ErrorData };
};

export class WebSocketTransport implements Transport {
  private nextId = 0;
  private readonly pending = new Map<number, Pending>();

  private constructor(private readonly socket: WebSocket, private readonly requestTimeoutMs: number) {
    socket.addEventListener("message", (event: MessageEvent<unknown>) => {
      try {
        if (typeof event.data !== "string") throw new Error("Expected a JSON-RPC text response");
        const data = JSON.parse(event.data) as RpcResponse | RpcResponse[];
        for (const message of Array.isArray(data) ? data : [data]) {
          if (message.jsonrpc !== "2.0" || typeof message.id !== "number") {
            throw new Error("Invalid JSON-RPC response");
          }
          const pending = this.pending.get(message.id);
          if (!pending) continue;
          this.pending.delete(message.id);
          clearTimeout(pending.timer);
          if (message.error) {
            pending.reject(new CoreError(message.error.message, message.error.code, message.error.data));
          } else if (Object.hasOwn(message, "result")) {
            pending.resolve(message.result);
          } else {
            pending.reject(new Error("JSON-RPC response has no result or error"));
          }
        }
      } catch (error) {
        this.fail(error instanceof Error ? error : new Error(String(error)));
        socket.close();
      }
    });
    socket.addEventListener("close", () => this.fail(new Error("Core connection closed")));
    socket.addEventListener("error", () => this.fail(new Error("Core connection failed")));
  }

  static connect(url: string): Promise<WebSocketTransport> {
    return new Promise((resolve, reject) => {
      const { process } = globalThis as { process?: { env?: Record<string, string | undefined> } };
      const requestTimeoutMs = Number(process?.env?.PAMATCAD_WS_REQUEST_TIMEOUT_MS ?? 30_000);
      if (!Number.isInteger(requestTimeoutMs) || requestTimeoutMs < 1 || requestTimeoutMs > 2_147_483_647) {
        throw new RangeError("PAMATCAD_WS_REQUEST_TIMEOUT_MS must be an integer from 1 to 2147483647");
      }
      const socket = new WebSocket(url);
      const cleanup = () => {
        clearTimeout(timer);
        socket.removeEventListener("open", opened);
        socket.removeEventListener("error", failed);
        socket.removeEventListener("close", failed);
      };
      const opened = () => { cleanup(); resolve(new WebSocketTransport(socket, requestTimeoutMs)); };
      const failed = () => { cleanup(); reject(new Error(`Could not connect to ${url}`)); };
      const timer = setTimeout(() => {
        cleanup();
        socket.close();
        reject(new Error(`Connection to ${url} timed out`));
      }, 10_000);
      socket.addEventListener("open", opened);
      socket.addEventListener("error", failed);
      socket.addEventListener("close", failed);
    });
  }

  request<M extends Method>(method: M, parameters: Parameters<M>): Promise<Result<M>> {
    return this.send(method, parameters);
  }

  async batch<const T extends readonly Request[]>(requests: T, options?: { stopOnError?: boolean }): Promise<BatchResults<T>> {
    if (!requests.length || requests.length > 64) throw new RangeError("Expected 1 to 64 requests");
    if (this.socket.readyState !== WebSocket.OPEN) throw new Error("Core is not connected");
    const messages: { id: number }[] = [];
    const replies = requests.map(({method, params}) => this.send(method, params, messages));
    try {
      this.socket.send(JSON.stringify(messages.map((message, index) =>
        index === 0 && options?.stopOnError ? { ...message, stopOnError: true } : message)));
    } catch (error) {
      for (const {id} of messages) {
        const pending = this.pending.get(id)!;
        clearTimeout(pending.timer);
        this.pending.delete(id);
        pending.reject(error as Error);
      }
    }
    return await Promise.allSettled(replies) as BatchResults<T>;
  }

  private send<M extends Method>(method: M, parameters: Parameters<M>, batch?: { id: number }[]): Promise<Result<M>> {
    if (this.socket.readyState !== WebSocket.OPEN) return Promise.reject(new Error("Core is not connected"));
    const id = ++this.nextId;
    const started = performance.now();
    const preview = (parameters as { preview?: boolean })?.preview;
    return new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        const elapsed = Math.round(performance.now() - started);
        // Commits can omit preview. Read-only proxy and face queries are not commits.
        const modeling = /^(solid|mesh)\.[^.]+$/.test(method) || (method.startsWith("assembly.") && method!=="assembly.interference" && method!=="assembly.inspect") || [
          "scene.parts.apply", "scene.construction.create", "scene.parameters.change", "materials.edit",
          "sketch.intersect", "sketch.primitives.add", "sketch.texts.update", "sketch.patterns.add",
          "sketch.patterns.update", "sketch.transform", "sketch.curves.modify",
        ].includes(method);
        const mode = preview ? ", preview" : modeling ? ", commit" : "";
        reject(new Error(`${method} timed out after ${elapsed} ms (request ${id}${mode}); its completion status is unknown`));
      }, this.requestTimeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      try {
        const message = { jsonrpc: "2.0", id, method, params: parameters };
        if (batch) batch.push(message);
        else this.socket.send(JSON.stringify(message));
      } catch (error) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(error);
      }
    }) as Promise<Result<M>>;
  }

  private fail(error: Error): void {
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(error);
    }
    this.pending.clear();
  }

  close(): void {
    this.fail(new Error("Core connection closed"));
    this.socket.close();
  }
}

