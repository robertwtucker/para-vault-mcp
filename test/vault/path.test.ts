import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { resolveVaultPath, inspectVaultPath } from "../../src/vault/path.js";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import path from "node:path";

describe("resolveVaultPath", () => {
  const originalEnv = process.env.OBSIDIAN_VAULT_PATH;
  let realDir: string;

  beforeEach(() => {
    realDir = mkdtempSync(path.join(tmpdir(), "vault-path-"));
  });

  afterEach(() => {
    rmSync(realDir, { recursive: true, force: true });
    if (originalEnv === undefined) delete process.env.OBSIDIAN_VAULT_PATH;
    else process.env.OBSIDIAN_VAULT_PATH = originalEnv;
  });

  it("returns the absolute path when env var points to an existing directory", () => {
    process.env.OBSIDIAN_VAULT_PATH = realDir;
    expect(resolveVaultPath()).toBe(realDir);
  });

  it("expands a leading ~ to the user's home directory", () => {
    process.env.OBSIDIAN_VAULT_PATH = "~";
    expect(resolveVaultPath()).toBe(process.env.HOME);
  });

  it("throws a helpful error when the env var is unset", () => {
    delete process.env.OBSIDIAN_VAULT_PATH;
    expect(() => resolveVaultPath()).toThrow(/OBSIDIAN_VAULT_PATH/);
  });

  it("throws when the path does not exist", () => {
    process.env.OBSIDIAN_VAULT_PATH = path.join(realDir, "nope");
    expect(() => resolveVaultPath()).toThrow(/does not exist/);
  });

  it("throws when the path is a file, not a directory", () => {
    const filePath = path.join(realDir, "file.txt");
    writeFileSync(filePath, "");
    process.env.OBSIDIAN_VAULT_PATH = filePath;
    expect(() => resolveVaultPath()).toThrow(/not a directory/);
  });
});

describe("inspectVaultPath", () => {
  let realDir: string;
  beforeEach(() => {
    realDir = mkdtempSync(path.join(tmpdir(), "vault-path-"));
  });
  afterEach(() => rmSync(realDir, { recursive: true, force: true }));

  it("reports unset for undefined and empty values", () => {
    expect(inspectVaultPath(undefined)).toEqual({ kind: "unset" });
    expect(inspectVaultPath("")).toEqual({ kind: "unset" });
  });

  it("reports an existing absolute directory", () => {
    expect(inspectVaultPath(realDir)).toEqual({
      kind: "directory",
      raw: realDir,
      resolved: realDir,
      form: "absolute",
    });
  });

  it("expands a leading ~ and marks the form as tilde", () => {
    const result = inspectVaultPath("~");
    expect(result).toMatchObject({ kind: "directory", form: "tilde", resolved: homedir() });
  });

  it("marks a relative value and resolves it against the working directory", () => {
    expect(inspectVaultPath("some-relative-dir")).toMatchObject({
      form: "relative",
      resolved: path.resolve("some-relative-dir"),
    });
  });

  it("reports a regular file as not-directory", () => {
    const filePath = path.join(realDir, "file.txt");
    writeFileSync(filePath, "");
    expect(inspectVaultPath(filePath)).toMatchObject({ kind: "not-directory", form: "absolute" });
  });

  it("reports a nonexistent absolute path as missing", () => {
    expect(inspectVaultPath(path.join(realDir, "nope"))).toMatchObject({ kind: "missing", form: "absolute" });
  });

  it("keeps stray JSON quotes in raw so they can be shown to the user", () => {
    const quoted = `"${realDir}"`;
    expect(inspectVaultPath(quoted)).toMatchObject({ kind: "missing", form: "relative", raw: quoted });
  });
});
