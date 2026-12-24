import { describe, it, expect, afterEach } from "vitest";
import type { ChildProcessWithoutNullStreams } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { MODERN_META, startServer as spawnServer } from "./helpers/stdio-client.js";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const FIXTURE = path.join(REPO, "test/fixtures/vault");

/** Runs src/index.ts through tsx, so the test covers how it wires the transport. */
const startServer = () =>
  spawnServer(process.execPath, ["--import", "tsx", "src/index.ts"], {
    cwd: REPO,
    env: { ...process.env, OBSIDIAN_VAULT_PATH: FIXTURE },
  });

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
