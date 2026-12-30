import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { makeTmpVault } from "../helpers/tmp-vault.js";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

function doctor(vaultPath: string, ...args: string[]) {
  return spawnSync(process.execPath, ["--import", "tsx", "src/index.ts", "doctor", ...args], {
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

  it("says that arguments are ignored in favor of OBSIDIAN_VAULT_PATH", () => {
    const result = doctor(vault.path, "/some/other/vault");
    expect(result.stdout.split("\n")[0]).toMatch(/OBSIDIAN_VAULT_PATH.*ignoring.*\/some\/other\/vault/);
    expect(result.status).toBe(0);
  });

  it("exits 1 with a fix line for a relative vault path", () => {
    const result = doctor("relative/vault");
    expect(result.stdout).toContain("fix:");
    expect(result.status).toBe(1);
  });

  const templatePath = () => path.join(vault.path, "Templates/Daily Note.md");
  const starter = path.resolve(REPO, "examples/starter-vault");

  it("exits 0 on the starter vault template", () => {
    const result = doctor(starter);
    expect(result.stdout).toMatch(/0 failed/);
    expect(result.status).toBe(0);
  });

  it("exits 1 and reports two Captures headings", () => {
    writeFileSync(
      templatePath(),
      readFileSync(templatePath(), "utf8").replace("## Captures\n", "## Captures\n\n## Captures\n"),
    );
    const result = doctor(vault.path);
    expect(result.status).toBe(1);
    expect(result.stdout).toMatch(/2 headings matched ## Captures/);
    expect(result.stdout).toContain("fix:");
  });

  it("exits 1 when the template has an unclosed comment after the section headings", () => {
    writeFileSync(templatePath(), readFileSync(templatePath(), "utf8") + "\n<!--\nstill open\n");
    const result = doctor(vault.path);
    expect(result.status).toBe(1);
    expect(result.stdout).toMatch(/comment that is not closed/);
  });

  it("exits 1 when the template has an unclosed code block after the section headings", () => {
    writeFileSync(templatePath(), readFileSync(templatePath(), "utf8") + "\n```\nstill open\n");
    const result = doctor(vault.path);
    expect(result.status).toBe(1);
    expect(result.stdout).toMatch(/code block that is not closed/);
  });

  it("still exits 1 when the Captures heading is only a near miss", () => {
    writeFileSync(
      templatePath(),
      readFileSync(templatePath(), "utf8").replace("## Captures", "## Captures (today)"),
    );
    const result = doctor(vault.path);
    expect(result.status).toBe(1);
    expect(result.stdout).toMatch(/## Captures/);
  });
});
