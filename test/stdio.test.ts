import { describe, it, expect, afterEach } from "vitest";
import { spawnSync } from "node:child_process";
import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { MODERN_META, startServer as spawnServer } from "./helpers/stdio-client.js";
import { makeTmpVault } from "./helpers/tmp-vault.js";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const FIXTURE = path.join(REPO, "test/fixtures/vault");

/** Runs src/index.ts through tsx, so the test covers how it wires the transport. */
const startServer = () =>
  spawnServer(process.execPath, ["--import", "tsx", "src/index.ts"], {
    cwd: REPO,
    env: { ...process.env, OBSIDIAN_VAULT_PATH: FIXTURE },
  });

function startAndWait(vaultPath: string) {
  return spawnSync(process.execPath, ["--import", "tsx", "src/index.ts"], {
    cwd: REPO,
    env: { ...process.env, OBSIDIAN_VAULT_PATH: vaultPath },
    encoding: "utf8",
    timeout: 5_000,
  });
}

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

describe("stdio startup conventions check", () => {
  let vault: { path: string; cleanup: () => void } | undefined;
  afterEach(() => vault?.cleanup());

  const writeConventions = (body: string) => {
    vault = makeTmpVault();
    mkdirSync(path.join(vault.path, "_system"), { recursive: true });
    writeFileSync(path.join(vault.path, "_system/PARA-conventions.md"), body);
    return vault.path;
  };

  it("exits 1 with the named error when work-log-section is only spaces", () => {
    const result = startAndWait(writeConventions(`---\nwork-log-section: "   "\n---\n`));
    expect(result.status).toBe(1);
    expect(result.stdout).toBe("");
    expect(result.stderr).toMatch(
      /`work-log-section` in `_system\/PARA-conventions.md` must be a non-empty name that does not start with `#` and does not contain a line break or a tab/,
    );
  });

  it("exits 1 with an error that names an unknown conventions key", () => {
    const result = startAndWait(writeConventions(`---\nnot-a-conventions-key: Inbox\n---\n`));
    expect(result.status).toBe(1);
    expect(result.stdout).toBe("");
    expect(result.stderr).toMatch(/not-a-conventions-key/);
  });
});
