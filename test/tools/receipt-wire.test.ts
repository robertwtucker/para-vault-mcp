import { describe, it, expect, afterEach } from "vitest";
import type { ChildProcessWithoutNullStreams } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { MODERN_META, startServer as spawnServer } from "../helpers/stdio-client.js";
import { makeTmpVault } from "../helpers/tmp-vault.js";
import { WRITE_TOOL_OUTPUT_SCHEMA } from "../../src/tools/receipt.js";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

function startVaultServer(vaultPath: string) {
  return spawnServer(process.execPath, ["--import", "tsx", "src/index.ts"], {
    cwd: REPO,
    env: { ...process.env, OBSIDIAN_VAULT_PATH: vaultPath },
  });
}

function expectReceiptObject(result: Record<string, unknown> | undefined) {
  expect(result?.structuredContent).toEqual(expect.any(Object));
  expect(result?.structuredContent).not.toHaveProperty("result");
  const text = (result?.content as { text: string }[] | undefined)?.[0]?.text;
  expect(JSON.parse(text ?? "")).toEqual(result?.structuredContent);
  expect(WRITE_TOOL_OUTPUT_SCHEMA.parse(result?.structuredContent).ok).toBe(true);
}

describe("write-tool receipts on both protocol eras", () => {
  let child: ChildProcessWithoutNullStreams | undefined;
  let vault: { path: string; cleanup: () => void } | undefined;
  afterEach(() => {
    child?.kill();
    vault?.cleanup();
  });

  it("returns an object receipt to a 2025-era client", async () => {
    vault = makeTmpVault();
    const server = startVaultServer(vault.path);
    child = server.child;
    await server.request(1, "initialize", {
      protocolVersion: "2025-11-25",
      capabilities: {},
      clientInfo: { name: "receipt-wire", version: "0" },
    });
    server.child.stdin.write(
      JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n",
    );
    const capture = await server.request(2, "tools/call", {
      name: "capture",
      arguments: { content: "era 2025 capture" },
    });
    expectReceiptObject(capture.result);
    const logWork = await server.request(3, "tools/call", {
      name: "log_work",
      arguments: { content: "era 2025 log" },
    });
    expectReceiptObject(logWork.result);
    const refused = await server.request(4, "tools/call", {
      name: "capture",
      arguments: { content: "x".repeat(9000) },
    });
    expect(refused.result?.isError).toBe(true);
    expect(refused.result?.structuredContent).not.toHaveProperty("result");
    expect(WRITE_TOOL_OUTPUT_SCHEMA.parse(refused.result?.structuredContent)).toMatchObject({
      ok: false,
      reason: "too_large",
    });
  });

  it("returns an object receipt to a 2026-07-28 client", async () => {
    vault = makeTmpVault();
    const server = startVaultServer(vault.path);
    child = server.child;
    await server.request(1, "server/discover", MODERN_META);
    const capture = await server.request(2, "tools/call", {
      name: "capture",
      arguments: { content: "era 2026 capture" },
      ...MODERN_META,
    });
    expectReceiptObject(capture.result);
    const logWork = await server.request(3, "tools/call", {
      name: "log_work",
      arguments: { content: "era 2026 log" },
      ...MODERN_META,
    });
    expectReceiptObject(logWork.result);
    const refused = await server.request(4, "tools/call", {
      name: "log_work",
      arguments: { content: "y".repeat(9000) },
      ...MODERN_META,
    });
    expect(refused.result?.isError).toBe(true);
    expect(refused.result?.structuredContent).not.toHaveProperty("result");
    expect(JSON.parse(refused.result?.content[0].text)).toEqual(refused.result?.structuredContent);
    expect(WRITE_TOOL_OUTPUT_SCHEMA.parse(refused.result?.structuredContent)).toMatchObject({
      ok: false,
      reason: "too_large",
      limitBytes: 8192,
    });
  });
});
