import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import {
  CLIENT_CAPABILITIES_META_KEY,
  CLIENT_INFO_META_KEY,
  PROTOCOL_VERSION_META_KEY,
} from "@modelcontextprotocol/server";

export interface JsonRpcResponse {
  id: number;
  result?: Record<string, any>;
  error?: { code: number; message: string };
}

/** The per-request envelope a 2026-07-28 client sends in place of an initialize handshake. */
export const MODERN_META = {
  _meta: {
    [PROTOCOL_VERSION_META_KEY]: "2026-07-28",
    [CLIENT_INFO_META_KEY]: { name: "stdio-test", version: "0" },
    [CLIENT_CAPABILITIES_META_KEY]: {},
  },
};

export class StdioServerExitError extends Error {
  readonly exitCode: number | null;
  readonly signal: NodeJS.Signals | null;
  readonly stderr: string;

  constructor(exitCode: number | null, signal: NodeJS.Signals | null, stderr: string) {
    const cause = signal !== null ? `signal ${signal}` : `exit code ${exitCode ?? "unknown"}`;
    const detail = stderr.length > 0 ? `\n${stderr}` : "";
    super(`stdio server exited with ${cause}${detail}`);
    this.name = "StdioServerExitError";
    this.exitCode = exitCode;
    this.signal = signal;
    this.stderr = stderr;
  }
}

type PendingRequest = {
  resolve: (message: JsonRpcResponse) => void;
  reject: (error: Error) => void;
};

/**
 * Spawns a server process and speaks newline-delimited JSON-RPC to it over
 * stdio, so tests cover a real entry point and not only what buildServer
 * registers.
 */
export function startServer(
  command: string,
  args: string[],
  opts: { cwd: string; env: NodeJS.ProcessEnv },
): {
  child: ChildProcessWithoutNullStreams;
  request: (id: number, method: string, params: Record<string, unknown>) => Promise<JsonRpcResponse>;
} {
  const child = spawn(command, args, { cwd: opts.cwd, env: opts.env });
  const pending = new Map<number, PendingRequest>();
  let buffer = "";
  let stderr = "";
  let exited = false;
  let closed = false;
  let exitCode: number | null = null;
  let exitSignal: NodeJS.Signals | null = null;

  const exitError = () => new StdioServerExitError(exitCode, exitSignal, stderr);

  const failPending = () => {
    const error = exitError();
    for (const waiter of pending.values()) waiter.reject(error);
    pending.clear();
  };

  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk: string) => {
    buffer += chunk;
    let newline: number;
    while ((newline = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, newline);
      buffer = buffer.slice(newline + 1);
      const msg = JSON.parse(line) as JsonRpcResponse;
      pending.get(msg.id)?.resolve(msg);
      pending.delete(msg.id);
    }
  });

  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk: string) => {
    stderr += chunk;
  });

  child.stdin.on("error", () => {});

  child.on("exit", (code, signal) => {
    exited = true;
    exitCode = code;
    exitSignal = signal;
  });

  child.on("close", (code, signal) => {
    exited = true;
    closed = true;
    if (exitCode === null && exitSignal === null) {
      exitCode = code;
      exitSignal = signal;
    }
    failPending();
  });

  const request = (id: number, method: string, params: Record<string, unknown>) =>
    new Promise<JsonRpcResponse>((resolve, reject) => {
      if (closed) {
        reject(exitError());
        return;
      }
      pending.set(id, { resolve, reject });
      if (exited) return;
      child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
    });
  return { child, request };
}
