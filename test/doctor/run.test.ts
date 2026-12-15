import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { runDoctor } from "../../src/doctor/run.js";
import { checkNode, MIN_NODE_MAJOR } from "../../src/doctor/checks.js";
import { exitCodeFor } from "../../src/doctor/report.js";
import { makeTmpVault } from "../helpers/tmp-vault.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const NOW = new Date(2026, 11, 14);

describe("checkNode", () => {
  it("matches the engines floor in package.json", () => {
    const pkg = JSON.parse(readFileSync(path.resolve(__dirname, "../../package.json"), "utf8"));
    expect(MIN_NODE_MAJOR).toBe(Number(String(pkg.engines.node).replace(/^>=\s*/, "")));
  });

  it("fails below the floor and passes at it", () => {
    expect(checkNode("20.11.0").status).toBe("fail");
    expect(checkNode("22.0.0").status).toBe("pass");
  });
});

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
