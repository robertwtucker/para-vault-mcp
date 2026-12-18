import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { writeFileSync, mkdirSync } from "node:fs";
import path from "node:path";
import { readConventionsBody } from "../../src/vault/conventions.js";
import { BODY_MAX_BYTES } from "../../src/vault/daily.js";
import { makeTmpVault } from "../helpers/tmp-vault.js";

describe("readConventionsBody", () => {
  let vault: { path: string; cleanup: () => void };
  beforeEach(() => (vault = makeTmpVault()));
  afterEach(() => vault.cleanup());

  const file = () => path.join(vault.path, "_system/PARA-conventions.md");
  const write = (text: string) => {
    mkdirSync(path.join(vault.path, "_system"), { recursive: true });
    writeFileSync(file(), text);
  };

  it("returns the body without frontmatter", async () => {
    write("---\ncapture-section: Captures\n---\n\n## Daily review\n- check X\n");
    const env = await readConventionsBody(vault.path);
    expect(env?.content).toBe("\n## Daily review\n- check X\n");
    expect(env?.content).not.toContain("capture-section");
    expect(env?.truncated).toBe(false);
    expect(env?.error).toBeUndefined();
  });

  it("strips CRLF frontmatter", async () => {
    write("---\r\ncapture-section: Captures\r\n---\r\n\r\n## Daily review\r\n- check X\r\n");
    const env = await readConventionsBody(vault.path);
    expect(env?.content).not.toContain("capture-section");
    expect(env?.content).toContain("## Daily review");
  });

  it("returns the whole file when there is no frontmatter", async () => {
    write("## Daily review\n- a\n");
    const env = await readConventionsBody(vault.path);
    expect(env?.content).toBe("## Daily review\n- a\n");
    expect(env?.error).toBeUndefined();
  });

  it("returns undefined when the file is absent", async () => {
    expect(await readConventionsBody(vault.path)).toBeUndefined();
  });

  it("returns an error envelope when frontmatter no longer parses", async () => {
    write("---\nkey: [unclosed\n---\nbody\n");
    const env = await readConventionsBody(vault.path);
    expect(env?.error).toBeDefined();
    expect(env?.content).toBe("");
  });

  it("returns an error envelope when the path is unreadable", async () => {
    mkdirSync(file(), { recursive: true });
    const env = await readConventionsBody(vault.path);
    expect(env?.error).toBeDefined();
  });

  it("returns empty content for frontmatter only", async () => {
    write("---\na: 1\n---\n");
    const env = await readConventionsBody(vault.path);
    expect(env?.content.trim()).toBe("");
    expect(env?.error).toBeUndefined();
  });

  it("truncates a body over 128 KB", async () => {
    write("x".repeat(BODY_MAX_BYTES + 10));
    const env = await readConventionsBody(vault.path);
    expect(env?.truncated).toBe(true);
    expect(env?.totalBytes).toBeGreaterThan(BODY_MAX_BYTES);
  });
});
