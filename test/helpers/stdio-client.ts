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
  const pending = new Map<number, (m: JsonRpcResponse) => void>();
  let buffer = "";
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk: string) => {
    buffer += chunk;
    let newline: number;
    while ((newline = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, newline);
      buffer = buffer.slice(newline + 1);
      const msg = JSON.parse(line) as JsonRpcResponse;
      pending.get(msg.id)?.(msg);
      pending.delete(msg.id);
    }
  });
  const request = (id: number, method: string, params: Record<string, unknown>) =>
    new Promise<JsonRpcResponse>((resolve) => {
      pending.set(id, resolve);
      child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
    });
  return { child, request };
}
