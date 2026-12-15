import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { makeTmpVault } from "../helpers/tmp-vault.js";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

function doctor(vaultPath: string) {
  return spawnSync(process.execPath, ["--import", "tsx", "src/index.ts", "doctor"], {
    cwd: REPO,
    env: { ...process.env, OBSIDIAN_VAULT_PATH: vaultPath },
    encoding: "utf8",
    timeout: 10_000,
  });
}

describe("para-vault-mcp doctor (CLI)", () => {
  let vault: { path: string; cleanup: () => void };
  beforeEach(() => (vault = makeTmpVault()));
  afterEach(() => vault.cleanup());

  it("exits 0 on the fixture vault", () => {
    const result = doctor(vault.path);
    expect(result.stdout).toMatch(/0 failed/);
    expect(result.status).toBe(0);
  });

  it("exits 1 with fix lines on a broken vault", () => {
    rmSync(path.join(vault.path, "Templates/Daily Note.md"));
    mkdirSync(path.join(vault.path, "_system"));
    writeFileSync(path.join(vault.path, "_system/PARA-conventions.md"), "---\nprojects-folder: [unclosed\n---\n");
    const result = doctor(vault.path);
    expect(result.stdout).toContain("fix:");
    expect(result.status).toBe(1);
  });

  it("exits 1 with a fix line for a relative vault path", () => {
    const result = doctor("relative/vault");
    expect(result.stdout).toContain("fix:");
    expect(result.status).toBe(1);
  });
});
