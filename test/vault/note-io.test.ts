import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  atomicWrite,
  readNote,
  resolveNotePath,
  versionHash,
  withFileLock,
  writeNote,
} from "../../src/vault/note-io.js";

function sha256Version(bytes: Buffer | string): string {
  return `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
}

describe("resolveNotePath", () => {
  let vault: string;
  let outside: string;

  beforeEach(() => {
    vault = mkdtempSync(path.join(tmpdir(), "note-vault-"));
    outside = mkdtempSync(path.join(tmpdir(), "note-out-"));
    mkdirSync(path.join(vault, "1-Projects", "Sample"), { recursive: true });
    writeFileSync(path.join(vault, "1-Projects", "Sample", "_project.md"), "# note\n");
    writeFileSync(path.join(outside, "secret.md"), "secret\n");
  });

  afterEach(() => {
    rmSync(vault, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  });

  it("resolves a vault-relative Markdown note to a POSIX relative path", async () => {
    const result = await resolveNotePath(vault, "1-Projects/Sample/_project.md");
    expect(result).toMatchObject({
      ok: true,
      relativePath: "1-Projects/Sample/_project.md",
    });
    if (result.ok) {
      expect(result.absolutePath).toBe(path.join(vault, "1-Projects", "Sample", "_project.md"));
    }
  });

  it("refuses an absolute path", async () => {
    const result = await resolveNotePath(vault, path.join(vault, "1-Projects/Sample/_project.md"));
    expect(result).toMatchObject({ ok: false, reason: "invalid_path" });
  });

  it("refuses .. even when the resolved path would stay inside the vault", async () => {
    const result = await resolveNotePath(vault, "1-Projects/Sample/../Sample/_project.md");
    expect(result).toMatchObject({ ok: false, reason: "invalid_path" });
  });

  it("refuses a path that leaves the vault after joining", async () => {
    const result = await resolveNotePath(vault, "../secret.md");
    expect(result).toMatchObject({ ok: false, reason: "invalid_path" });
  });

  it("refuses a symlink that escapes the vault", async () => {
    symlinkSync(path.join(outside, "secret.md"), path.join(vault, "escape.md"));
    const result = await resolveNotePath(vault, "escape.md");
    expect(result).toMatchObject({ ok: false, reason: "invalid_path" });
  });

  it("refuses .obsidian and .git path segments in the input", async () => {
    mkdirSync(path.join(vault, ".obsidian"), { recursive: true });
    writeFileSync(path.join(vault, ".obsidian", "note.md"), "x\n");
    mkdirSync(path.join(vault, ".git"), { recursive: true });
    writeFileSync(path.join(vault, ".git", "note.md"), "x\n");
    expect(await resolveNotePath(vault, ".obsidian/note.md")).toMatchObject({
      ok: false,
      reason: "invalid_path",
    });
    expect(await resolveNotePath(vault, ".git/note.md")).toMatchObject({
      ok: false,
      reason: "invalid_path",
    });
  });

  it("refuses a symlink whose resolved path lands under .obsidian", async () => {
    mkdirSync(path.join(vault, ".obsidian"), { recursive: true });
    writeFileSync(path.join(vault, ".obsidian", "hidden.md"), "hidden\n");
    symlinkSync(path.join(vault, ".obsidian", "hidden.md"), path.join(vault, "alias.md"));
    const result = await resolveNotePath(vault, "alias.md");
    expect(result).toMatchObject({ ok: false, reason: "invalid_path" });
  });

  it("allows an in-vault symlink to a regular Markdown file", async () => {
    symlinkSync(
      path.join(vault, "1-Projects", "Sample", "_project.md"),
      path.join(vault, "alias.md"),
    );
    const result = await resolveNotePath(vault, "alias.md");
    expect(result).toMatchObject({
      ok: true,
      relativePath: "1-Projects/Sample/_project.md",
    });
  });

  it("refuses a missing file with not_found", async () => {
    const result = await resolveNotePath(vault, "1-Projects/Sample/missing.md");
    expect(result).toMatchObject({ ok: false, reason: "not_found" });
  });

  it("refuses a directory with a distinct invalid_path reason", async () => {
    const result = await resolveNotePath(vault, "1-Projects/Sample");
    expect(result).toMatchObject({ ok: false, reason: "invalid_path" });
    if (!result.ok) expect(result.message.toLowerCase()).toMatch(/director/);
  });

  it("refuses a non-Markdown file", async () => {
    writeFileSync(path.join(vault, "notes.txt"), "nope\n");
    const result = await resolveNotePath(vault, "notes.txt");
    expect(result).toMatchObject({ ok: false, reason: "invalid_path" });
  });

  it("refuses an unreadable file with unreadable", async () => {
    const file = path.join(vault, "locked.md");
    writeFileSync(file, "secret\n");
    chmodSync(file, 0);
    try {
      const result = await resolveNotePath(vault, "locked.md");
      expect(result).toMatchObject({ ok: false, reason: "unreadable" });
    } finally {
      chmodSync(file, 0o644);
    }
  });
});

describe("versionHash and readNote", () => {
  let vault: string;

  beforeEach(() => {
    vault = mkdtempSync(path.join(tmpdir(), "note-read-"));
  });

  afterEach(() => {
    rmSync(vault, { recursive: true, force: true });
  });

  it("hashes raw bytes as sha256 lowercase hex and is stable for identical bytes", () => {
    const bytes = Buffer.from("hello\n", "utf8");
    expect(versionHash(bytes)).toBe(sha256Version(bytes));
    expect(versionHash(bytes)).toBe(versionHash(Buffer.from("hello\n", "utf8")));
    expect(versionHash(bytes)).not.toBe(versionHash(Buffer.from("hello!\n", "utf8")));
  });

  it("reads raw bytes once, hashes them, and decodes the same buffer", async () => {
    const raw = Buffer.from("---\ntitle: Hi\n---\n\nBody\n", "utf8");
    writeFileSync(path.join(vault, "note.md"), raw);
    const result = await readNote(vault, "note.md");
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.version).toBe(sha256Version(raw));
    expect(result.bytes.equals(raw)).toBe(true);
    expect(result.text).toBe(raw.toString("utf8"));
  });
});

describe("atomicWrite", () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), "note-write-"));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("replaces file contents and preserves permission bits", async () => {
    const file = path.join(dir, "note.md");
    writeFileSync(file, "old\n");
    chmodSync(file, 0o640);
    await atomicWrite(file, "new\n");
    expect(readFileSync(file, "utf8")).toBe("new\n");
    expect(statSync(file).mode & 0o777).toBe(0o640);
  });

  it("renames over the resolved target so an in-vault symlink is not replaced", async () => {
    const target = path.join(dir, "real.md");
    const link = path.join(dir, "link.md");
    writeFileSync(target, "old\n");
    symlinkSync(target, link);
    await atomicWrite(link, "new\n");
    expect(lstatSync(link).isSymbolicLink()).toBe(true);
    expect(readFileSync(target, "utf8")).toBe("new\n");
  });

  it("removes the temp file and leaves the original unchanged when the write fails", async () => {
    const file = path.join(dir, "note.md");
    writeFileSync(file, "original\n");
    chmodSync(dir, 0o555);
    try {
      await expect(atomicWrite(file, "changed\n")).rejects.toThrow();
      expect(readFileSync(file, "utf8")).toBe("original\n");
      expect(readdirSync(dir).filter((name) => name.endsWith(".tmp"))).toEqual([]);
    } finally {
      chmodSync(dir, 0o755);
    }
  });
});

describe("atomicWrite cleanup", () => {
  it("removes the temp file it created when the rename fails", async () => {
    const parent = mkdtempSync(path.join(tmpdir(), "note-rename-"));
    try {
      const target = path.join(parent, "taken.md");
      mkdirSync(target);
      await expect(atomicWrite(target, "new\n")).rejects.toThrow();
      expect(readdirSync(parent)).toEqual(["taken.md"]);
    } finally {
      rmSync(parent, { recursive: true, force: true });
    }
  });
});

describe("writeNote expected_version", () => {
  let vault: string;
  const rel = "note.md";

  beforeEach(() => {
    vault = mkdtempSync(path.join(tmpdir(), "note-ver-"));
    writeFileSync(path.join(vault, rel), "alpha\n");
  });

  afterEach(() => {
    rmSync(vault, { recursive: true, force: true });
  });

  it("writes when expected_version matches the current hash", async () => {
    const current = sha256Version("alpha\n");
    const result = await writeNote(vault, rel, current, () => "beta\n");
    expect(result).toMatchObject({ ok: true, path: rel, version: sha256Version("beta\n") });
    expect(readFileSync(path.join(vault, rel), "utf8")).toBe("beta\n");
  });

  it("refuses a mismatched expected_version, leaves the file unchanged, and reports the current version", async () => {
    const result = await writeNote(vault, rel, sha256Version("other\n"), () => "beta\n");
    expect(result).toMatchObject({
      ok: false,
      reason: "version_conflict",
      version: sha256Version("alpha\n"),
    });
    expect(readFileSync(path.join(vault, rel), "utf8")).toBe("alpha\n");
  });

  it("skips the comparison when expected_version is omitted", async () => {
    const result = await writeNote(vault, rel, undefined, () => "gamma\n");
    expect(result).toMatchObject({ ok: true, version: sha256Version("gamma\n") });
    expect(readFileSync(path.join(vault, rel), "utf8")).toBe("gamma\n");
  });

  it("never creates a missing note", async () => {
    const result = await writeNote(vault, "missing.md", undefined, () => "new\n");
    expect(result).toMatchObject({ ok: false, reason: "not_found" });
    expect(existsSync(path.join(vault, "missing.md"))).toBe(false);
  });

  it("names the error code but no absolute path when the write or the vault root fails", async () => {
    chmodSync(vault, 0o555);
    try {
      const result = await writeNote(vault, rel, undefined, () => "beta\n");
      expect(result).toMatchObject({ ok: false, reason: "write_failed", path: rel });
      if (result.ok) return;
      expect(result.message).toContain("EACCES");
      expect(result.message).not.toContain(vault);
    } finally {
      chmodSync(vault, 0o755);
    }

    const goneVault = path.join(vault, "gone");
    const result = await writeNote(goneVault, rel, undefined, () => "beta\n");
    expect(result).toMatchObject({ ok: false, reason: "unreadable" });
    if (result.ok) return;
    expect(result.message).toContain("ENOENT");
    expect(result.message).not.toContain(vault);
  });

  it("does not rewrite the file when the edit returns the current bytes", async () => {
    const file = path.join(vault, rel);
    chmodSync(vault, 0o555);
    try {
      const result = await writeNote(vault, rel, undefined, (current) => current.text);
      expect(result).toMatchObject({ ok: true, path: rel, version: sha256Version("alpha\n") });
      expect(readFileSync(file, "utf8")).toBe("alpha\n");
    } finally {
      chmodSync(vault, 0o755);
    }
  });
});

describe("withFileLock", () => {
  it("serializes overlapping work on the same file", async () => {
    const order: number[] = [];
    const first = withFileLock("/tmp/lock-note.md", async () => {
      order.push(1);
      await new Promise((resolve) => setTimeout(resolve, 30));
      order.push(2);
    });
    const second = withFileLock("/tmp/lock-note.md", async () => {
      order.push(3);
    });
    await Promise.all([first, second]);
    expect(order).toEqual([1, 2, 3]);
  });
});
