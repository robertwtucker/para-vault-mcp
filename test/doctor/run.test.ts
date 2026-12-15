import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdirSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { runDoctor } from "../../src/doctor/run.js";
import { exitCodeFor } from "../../src/doctor/report.js";
import { makeTmpVault } from "../helpers/tmp-vault.js";

const NOW = new Date(2026, 11, 14);

describe("runDoctor", () => {
  let vault: { path: string; cleanup: () => void };
  beforeEach(() => (vault = makeTmpVault()));
  afterEach(() => vault.cleanup());

  const run = (vaultPathRaw: string | undefined) =>
    runDoctor({ vaultPathRaw, nodeVersion: "22.0.0", now: NOW });

  it("fails an unset vault path and skips every vault check in one line", async () => {
    const results = await run(undefined);
    const [, pathResult, ...rest] = results;
    expect(pathResult!.status).toBe("fail");
    expect(pathResult!.fix).toMatch(/OBSIDIAN_VAULT_PATH/);
    expect(rest).toHaveLength(1);
    expect(rest[0]!.status).toBe("skip");
    expect(rest[0]!.label).toMatch(/until OBSIDIAN_VAULT_PATH is fixed/);
    expect(exitCodeFor(results)).toBe(1);
  });

  it("fails a relative vault path, showing the raw value", async () => {
    const results = await run("vault");
    const pathResult = results[1]!;
    expect(pathResult.status).toBe("fail");
    expect(pathResult.label).toContain("vault");
    expect(pathResult.fix).toMatch(/absolute/);
  });

  it("says when the path is wrapped in quotes, showing the value", async () => {
    const pathResult = (await run(`"${vault.path}"`))[1]!;
    expect(pathResult.status).toBe("fail");
    expect(pathResult.label).toContain("wrapped in quotes");
    // Shown as typed: the label already names the quotes, so escaping them again only adds noise.
    expect(pathResult.label).toContain(`wrapped in quotes: "${vault.path}"`);
    expect(pathResult.label).not.toContain("\\");
    expect(pathResult.fix).toMatch(/remove the surrounding quotes/);
  });

  it("makes a trailing space visible in a path that does not exist", async () => {
    const pathResult = (await run(`${vault.path} `))[1]!;
    expect(pathResult.status).toBe("fail");
    expect(pathResult.label).toContain(`"${vault.path} "`);
  });

  it("passes a symlinked vault", async () => {
    const link = `${vault.path}-link`;
    symlinkSync(vault.path, link);
    try {
      const results = await run(link);
      expect(results[1]!.status).toBe("pass");
    } finally {
      // The link sits next to the tmp vault, so cleanup() won't remove it.
      rmSync(link, { force: true });
    }
  });

  it("warns that defaults are in use when there is no conventions file", async () => {
    const results = await run(vault.path);
    const conventions = results.find((r) => /PARA-conventions/.test(r.label))!;
    expect(conventions.status).toBe("warn");
    expect(conventions.label).toMatch(/defaults in use/);
  });

  it("fails bad conventions YAML with a fix pointing at the file", async () => {
    mkdirSync(path.join(vault.path, "_system"));
    writeFileSync(path.join(vault.path, "_system/PARA-conventions.md"), "---\nprojects-folder: [unclosed\n---\n");
    const results = await run(vault.path);
    const conventions = results.find((r) => r.status === "fail")!;
    expect(conventions.fix).toMatch(/_system\/PARA-conventions.md/);
    expect(exitCodeFor(results)).toBe(1);
  });

  it("never writes to the vault", async () => {
    const before = readdirSync(vault.path, { recursive: true }).sort();
    await run(vault.path);
    expect(readdirSync(vault.path, { recursive: true }).sort()).toEqual(before);
  });
});
