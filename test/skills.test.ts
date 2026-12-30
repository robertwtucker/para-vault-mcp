import { describe, it, expect, vi, afterEach } from "vitest";
import { SKILLS_ROOT, loadBundledSkills } from "../src/skills.js";
import { readdirSync, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SKILL_DIR = path.resolve(__dirname, "../skills/daily-review");

function readSkillText(): string {
  const files = readdirSync(SKILL_DIR, { recursive: true, withFileTypes: true }).filter((e) => e.isFile());
  return files.map((e) => readFileSync(path.join(e.parentPath, e.name), "utf8")).join("\n");
}

describe("bundled skills", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("SKILLS_ROOT is the package's skills folder", async () => {
    const expected = path.resolve(__dirname, "../skills");
    expect(SKILLS_ROOT).toBe(expected);

    const cwd = process.cwd();
    try {
      process.chdir(os.tmpdir());
      vi.resetModules();
      const fresh = await import("../src/skills.js");
      expect(fresh.SKILLS_ROOT).toBe(expected);
    } finally {
      process.chdir(cwd);
    }
  });

  it("loads exactly one skill, daily-review, under strict", async () => {
    const warn = vi.spyOn(console, "warn");
    const catalog = await loadBundledSkills();
    expect(catalog.entries.map((s) => ({ name: s.frontmatter.name, uri: s.uri }))).toEqual([
      { name: "daily-review", uri: "skill://daily-review/SKILL.md" },
    ]);
    expect(warn).not.toHaveBeenCalled();
  });

  it("a missing skills folder fails with the path and a reinstall hint", async () => {
    const root = path.join(os.tmpdir(), "para-vault-mcp-no-such-skills-dir");
    await expect(loadBundledSkills(root)).rejects.toThrow(/Bundled skills failed to load/);
    await expect(loadBundledSkills(root)).rejects.toThrow(root);
  });

  it("SKILL.md stays vault-agnostic", () => {
    expect(readSkillText()).not.toMatch(/~\/vault|\/Users\/|Robert/);
  });

  it("SKILL.md walks the documented opener", () => {
    const text = readFileSync(path.join(SKILL_DIR, "SKILL.md"), "utf8");
    for (const needle of [
      "daily_review_status",
      "include_conventions_body",
      "find_project",
      "parseFailures",
      "dateErrors",
      "doctor",
      "## Daily review",
      "instead of writing scripts or shell commands",
      "write to the vault only when the user says to",
      "update_frontmatter",
      "next-action",
      "No para-vault tool moves or files inbox items",
    ]) {
      expect(text).toContain(needle);
    }
  });
});
