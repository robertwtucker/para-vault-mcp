import { describe, it, expect, afterEach } from "vitest";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  CLIENT_CAPABILITIES_META_KEY,
  CLIENT_INFO_META_KEY,
  PROTOCOL_VERSION_META_KEY,
} from "@modelcontextprotocol/server";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const FIXTURE = path.join(REPO, "test/fixtures/vault");

interface JsonRpcResponse {
  id: number;
  result?: Record<string, any>;
  error?: { code: number; message: string };
}

/**
 * Spawns the real entry point over stdio, so the test covers how src/index.ts
 * wires the transport and not only what buildServer registers.
 */
function startServer() {
  const child = spawn(process.execPath, ["--import", "tsx", "src/index.ts"], {
    cwd: REPO,
    env: { ...process.env, OBSIDIAN_VAULT_PATH: FIXTURE },
  });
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

/** The per-request envelope a 2026-07-28 client sends in place of an initialize handshake. */
const MODERN_META = {
  _meta: {
    [PROTOCOL_VERSION_META_KEY]: "2026-07-28",
    [CLIENT_INFO_META_KEY]: { name: "stdio-test", version: "0" },
    [CLIENT_CAPABILITIES_META_KEY]: {},
  },
};

describe("stdio entry point", () => {
  let child: ChildProcessWithoutNullStreams | undefined;
  afterEach(() => child?.kill());

  it("serves a 2026-07-28 client: server/discover advertises the revision and the skills extension", async () => {
    const server = startServer();
    child = server.child;
    const res = await server.request(1, "server/discover", MODERN_META);
    expect(res.error).toBeUndefined();
    expect(res.result?.supportedVersions).toContain("2026-07-28");
    expect(res.result?.capabilities?.extensions).toHaveProperty("io.modelcontextprotocol/skills");
  });

  it("lists the bundled skill to a 2026-07-28 client", async () => {
    const server = startServer();
    child = server.child;
    await server.request(1, "server/discover", MODERN_META);
    const res = await server.request(2, "skills/list", MODERN_META);
    expect(res.error).toBeUndefined();
    expect(res.result?.skills.map((s: { uri: string }) => s.uri)).toContain("skill://daily-review/SKILL.md");
  });

  it("still serves a 2025-era client through initialize", async () => {
    const server = startServer();
    child = server.child;
    const res = await server.request(1, "initialize", {
      protocolVersion: "2025-11-25",
      capabilities: {},
      clientInfo: { name: "stdio-test", version: "0" },
    });
    expect(res.error).toBeUndefined();
    expect(res.result?.protocolVersion).toBe("2025-11-25");
  });
});
