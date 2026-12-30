import { describe, expect, it } from "vitest";
import { editFrontmatter } from "../../src/vault/frontmatter-edit.js";
import { parseFrontmatter } from "../../src/vault/frontmatter.js";

const RICH = [
  "---",
  "# project header",
  "type: project",
  "",
  'status: active # keep going',
  'goal: "Ship the sample feature"',
  "tags:",
  "  - sample",
  "  - active",
  "notes: |",
  "  line one",
  "  line two",
  'area: "[[Health & Fitness]]"',
  "next-action: Write the failing test",
  "---",
  "",
  "## Tasks",
  "- [ ] Write the failing test",
  "",
].join("\n");

function edit(raw: string, set: Record<string, unknown> = {}, del: string[] = []) {
  return editFrontmatter(raw, set as never, del);
}

describe("editFrontmatter", () => {
  it("sets an existing key, adds a new key, and deletes a key without rewriting untouched bytes", () => {
    const result = edit(RICH, { status: "waiting", updated: "2026-12-28" }, ["next-action"]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.changedKeys).toEqual(["status", "updated", "next-action"]);
    expect(result.text).toBe(
      [
        "---",
        "# project header",
        "type: project",
        "",
        "status: waiting # keep going",
        'goal: "Ship the sample feature"',
        "tags:",
        "  - sample",
        "  - active",
        "notes: |",
        "  line one",
        "  line two",
        'area: "[[Health & Fitness]]"',
        'updated: "2026-12-28"',
        "---",
        "",
        "## Tasks",
        "- [ ] Write the failing test",
        "",
      ].join("\n"),
    );
    const parsed = parseFrontmatter(result.text);
    expect(parsed.error).toBeUndefined();
    expect(parsed.data.status).toBe("waiting");
    expect(parsed.data.updated).toBe("2026-12-28");
    expect(parsed.data).not.toHaveProperty("next-action");
    expect(parsed.data.area).toBe("[[Health & Fitness]]");
  });

  it("preserves CRLF line endings on untouched lines and on newly appended keys", () => {
    const raw = "---\r\nstatus: active\r\ngoal: \"Keep me\"\r\n---\r\nBody\r\n";
    const result = edit(raw, { status: "done", owner: "Ada" });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.text).toBe(
      '---\r\nstatus: done\r\ngoal: "Keep me"\r\nowner: Ada\r\n---\r\nBody\r\n',
    );
  });

  it("adds a frontmatter block and leaves the original file byte-identical after it", () => {
    const raw = "Just some notes.\n";
    const result = edit(raw, { status: "active", updated: "2026-12-28" });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.text).toBe(
      '---\nstatus: active\nupdated: "2026-12-28"\n---\nJust some notes.\n',
    );
    expect(result.text.endsWith(raw)).toBe(true);
  });

  it("treats a delete on a note with no frontmatter as a no-op", () => {
    const raw = "Just some notes.\n";
    const result = edit(raw, {}, ["status"]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.text).toBe(raw);
    expect(result.changedKeys).toEqual([]);
  });

  it("keeps empty delimiter lines when the last frontmatter key is deleted", () => {
    const raw = "---\nstatus: active\n---\nBody stays\n";
    const result = edit(raw, {}, ["status"]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.text).toBe("---\n---\nBody stays\n");
  });

  it("does not change the file when a delete names a missing key", () => {
    const raw = "---\nstatus: active\n---\nBody\n";
    const result = edit(raw, {}, ["missing"]);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.text).toBe(raw);
    expect(result.changedKeys).toEqual([]);
  });

  it("refuses when the same key is in both set and delete", () => {
    const result = edit(RICH, { status: "done" }, ["status"]);
    expect(result).toMatchObject({ ok: false, reason: "invalid_input" });
  });

  it("refuses invalid YAML and duplicate top-level keys", () => {
    expect(edit("---\n[unclosed\n---\nbody\n", { status: "done" })).toMatchObject({
      ok: false,
      reason: "invalid_frontmatter",
    });
    expect(edit("---\na: 1\na: 2\n---\nbody\n", { a: 3 })).toMatchObject({
      ok: false,
      reason: "invalid_frontmatter",
    });
  });

  it("refuses a flow mapping that puts several keys on one line", () => {
    const raw = "---\n{a: 1, b: 2}\n---\nbody\n";
    expect(edit(raw, { a: 3 })).toMatchObject({ ok: false, reason: "unsupported_edit" });
    expect(edit(raw, {}, ["b"])).toMatchObject({ ok: false, reason: "unsupported_edit" });
  });

  it("refuses a flow sequence that is not a set of keys as invalid_frontmatter", () => {
    const raw = "---\n[a, b]\n---\nbody\n";
    expect(edit(raw, { status: "active" })).toMatchObject({
      ok: false,
      reason: "invalid_frontmatter",
    });
  });

  it("refuses replacing a commented key when either value spans multiple lines", () => {
    const raw = "---\nnotes: | # keep\n  line one\n  line two\nstatus: active\n---\nbody\n";
    expect(edit(raw, { notes: "short" })).toMatchObject({
      ok: false,
      reason: "unsupported_edit",
    });
    expect(edit("---\nstatus: active # keep\n---\n", { status: "line\nbreak" })).toMatchObject({
      ok: false,
      reason: "unsupported_edit",
    });
  });

  it("keeps date strings as strings when writing them", () => {
    const result = edit("---\nstatus: active\n---\n", { updated: "2026-12-28" });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.text).toContain('updated: "2026-12-28"');
    expect(parseFrontmatter(result.text).data.updated).toBe("2026-12-28");
  });
});
