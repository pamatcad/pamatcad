import type { Request, Response } from "./generated/protocol.js";

export type Method = Request["method"];
export type Parameters<M extends Method> = Extract<Request, { method: M }>["params"];
export type Result<M extends Method> = Extract<Response, { method: M }>["value"];

export type { Request };
export type BatchResults<T extends readonly Request[]> = {
  [K in keyof T]: PromiseSettledResult<Result<T[K]["method"]>>;
};

export interface Transport {
  /** One ordered dispatch, up to 64 commands. Stopping skips later commands without rollback. */
  batch?<const T extends readonly Request[]>(requests: T, options?: { stopOnError?: boolean }): Promise<BatchResults<T>>;
  request<M extends Method>(method: M, parameters: Parameters<M>): Promise<Result<M>>;
  close(): void;
}

