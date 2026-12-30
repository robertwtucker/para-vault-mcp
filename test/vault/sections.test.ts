import { describe, expect, it } from "vitest";
import { noteBodyStart } from "../../src/vault/frontmatter.js";
import {
  applySectionEdit,
  findAtxHeadings,
  locateSection,
  parseHeadingInput,
} from "../../src/vault/sections.js";

describe("noteBodyStart", () => {
  it("returns 0 when the note has no frontmatter", () => {
    const raw = "## Log\n- a\n";
    expect(noteBodyStart(raw)).toBe(0);
  });

  it("starts the body after a leading BOM when there is no frontmatter", () => {
    const raw = "\uFEFF## Log\n- a\n";
    expect(noteBodyStart(raw)).toBe(1);
    expect(raw.slice(noteBodyStart(raw))).toBe("## Log\n- a\n");
  });

  it("skips a closed frontmatter block, including CRLF", () => {
    const lf = "---\ntitle: x\n---\n## Log\n";
    expect(lf.slice(noteBodyStart(lf))).toBe("## Log\n");
    const crlf = "---\r\ntitle: x\r\n---\r\n## Log\r\n";
    expect(crlf.slice(noteBodyStart(crlf))).toBe("## Log\r\n");
  });
});

describe("parseHeadingInput", () => {
  it("reads the level from an ATX heading and defaults a bare title to level 2", () => {
    expect(parseHeadingInput("## Log")).toEqual({ ok: true, level: 2, title: "Log" });
    expect(parseHeadingInput("Log")).toEqual({ ok: true, level: 2, title: "Log" });
    expect(parseHeadingInput("Current Status", 3)).toEqual({
      ok: true,
      level: 3,
      title: "Current Status",
    });
    expect(parseHeadingInput("# Title", 1)).toEqual({ ok: true, level: 1, title: "Title" });
  });

  it("refuses an ATX heading whose marks disagree with level", () => {
    const parsed = parseHeadingInput("## Log", 1);
    expect(parsed.ok).toBe(false);
    if (parsed.ok) return;
    expect(parsed.message).toMatch(/level/i);
  });

  it("refuses an empty title, a line break, and a level outside 1-6", () => {
    expect(parseHeadingInput("").ok).toBe(false);
    expect(parseHeadingInput("## ").ok).toBe(false);
    expect(parseHeadingInput("Log\nMore").ok).toBe(false);
    expect(parseHeadingInput("Log", 0).ok).toBe(false);
    expect(parseHeadingInput("Log", 7).ok).toBe(false);
  });
});

describe("findAtxHeadings", () => {
  it("matches level and full title exactly, case-sensitively, after trimming", () => {
    const raw = ["## Log", "## Logs", "## log", "##  Log  ", "## Log extra", "# Log", ""].join("\n");
    const headings = findAtxHeadings(raw, 0);
    expect(headings.map((h) => ({ level: h.level, title: h.title, line: h.line }))).toEqual([
      { level: 2, title: "Log", line: 1 },
      { level: 2, title: "Logs", line: 2 },
      { level: 2, title: "log", line: 3 },
      { level: 2, title: "Log", line: 4 },
      { level: 2, title: "Log extra", line: 5 },
      { level: 1, title: "Log", line: 6 },
    ]);
  });

  it("allows up to 3 leading spaces and strips a closing hash sequence", () => {
    const raw = ["   ## Log ##", "    ## Indented", "## Closed##", ""].join("\n");
    const headings = findAtxHeadings(raw, 0);
    expect(headings).toEqual([
      expect.objectContaining({ level: 2, title: "Log", line: 1 }),
      expect.objectContaining({ level: 2, title: "Closed##", line: 3 }),
    ]);
  });

  it("does not treat setext underlines as headings", () => {
    const raw = "Log\n===\n\nStatus\n---\n";
    expect(findAtxHeadings(raw, 0)).toEqual([]);
  });

  it("ignores heading-like lines inside backtick and tilde fences", () => {
    const raw = [
      "## Real",
      "```md",
      "## Fenced",
      "```",
      "~~~",
      "## Also fenced",
      "~~~",
      "## After",
      "",
    ].join("\n");
    expect(findAtxHeadings(raw, 0).map((h) => h.title)).toEqual(["Real", "After"]);
  });

  it("treats an unclosed fence as running to the end of the note", () => {
    const raw = ["## Real", "```", "## Hidden", "## Still hidden", ""].join("\n");
    expect(findAtxHeadings(raw, 0).map((h) => h.title)).toEqual(["Real"]);
  });

  it("does not open a backtick fence whose info string contains a backtick", () => {
    const raw = ["``` `nope`", "## Visible", ""].join("\n");
    expect(findAtxHeadings(raw, 0).map((h) => h.title)).toEqual(["Visible"]);
  });

  it("closes a fence only with the same character and at least the opening length", () => {
    const raw = ["````", "## Hidden", "```", "## Still hidden", "````", "## Visible", ""].join("\n");
    expect(findAtxHeadings(raw, 0).map((h) => h.title)).toEqual(["Visible"]);
  });

  it("ignores heading-like lines inside a closed HTML comment", () => {
    const raw = ["## Real", "<!--", "## Hidden", "-->", "## After", ""].join("\n");
    expect(findAtxHeadings(raw, 0).map((h) => h.title)).toEqual(["Real", "After"]);
  });
});

describe("locateSection", () => {
  it("ends a section at the next heading of the same or higher level", () => {
    const raw = ["# Title", "", "## Log", "- a", "### Nested", "- b", "## Next", "- c", ""].join(
      "\n",
    );
    const located = locateSection(raw, { level: 2, title: "Log" });
    expect(located.ok).toBe(true);
    if (!located.ok) return;
    expect(raw.slice(located.section.bodyStart, located.section.bodyEnd)).toBe(
      "- a\n### Nested\n- b\n",
    );
  });

  it("runs the last section to the end of the note", () => {
    const raw = "## Tasks\n- a\n\n## Log\n- last\n";
    const located = locateSection(raw, { level: 2, title: "Log" });
    expect(located.ok).toBe(true);
    if (!located.ok) return;
    expect(raw.slice(located.section.bodyStart, located.section.bodyEnd)).toBe("- last\n");
  });

  it("scans only the body and ignores an ATX heading line in frontmatter", () => {
    const raw = "---\n## Log\ntitle: x\n---\n## Tasks\n- a\n";
    expect(locateSection(raw, { level: 2, title: "Log" })).toMatchObject({
      ok: false,
      reason: "heading_not_found",
    });
    expect(locateSection(raw, { level: 2, title: "Tasks" }).ok).toBe(true);
  });

  it("finds a first-line heading after a leading BOM", () => {
    const raw = "\uFEFF## Log\n- a\n";
    const located = locateSection(raw, { level: 2, title: "Log" });
    expect(located.ok).toBe(true);
    const created = applySectionEdit(raw, {
      heading: "## Log",
      mode: "append",
      content: "- b",
      createIfMissing: true,
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    expect(created.text).toBe("\uFEFF## Log\n- a\n- b\n");
  });

  it("refuses duplicate headings with the match count and line numbers", () => {
    const raw = "## Log\n- a\n\n## Other\n\n## Log\n- b\n";
    const located = locateSection(raw, { level: 2, title: "Log" });
    expect(located.ok).toBe(false);
    if (located.ok) return;
    expect(located.reason).toBe("duplicate_heading");
    expect(located.matchCount).toBe(2);
    expect(located.message).toMatch(/2/);
    expect(located.message).toMatch(/1/);
    expect(located.message).toMatch(/6/);
  });

  it("does not count the same title at a different level as a duplicate", () => {
    const raw = "# Log\n\n## Log\n- a\n";
    const located = locateSection(raw, { level: 2, title: "Log" });
    expect(located.ok).toBe(true);
  });

  it("does not treat a heading that appears only inside a fence as found", () => {
    const raw = "```\n## Log\n```\n";
    expect(locateSection(raw, { level: 2, title: "Log" })).toMatchObject({
      ok: false,
      reason: "heading_not_found",
    });
  });
});

describe("applySectionEdit", () => {
  const note = ["## Tasks", "- a", "", "## Log", "- old", "", "## Next", "- n", ""].join("\n");

  it("appends after the last non-blank line of the section and leaves the rest unchanged", () => {
    const edited = applySectionEdit(note, {
      heading: "## Log",
      mode: "append",
      content: "- new",
    });
    expect(edited.ok).toBe(true);
    if (!edited.ok) return;
    expect(edited.text).toBe(
      ["## Tasks", "- a", "", "## Log", "- old", "- new", "", "## Next", "- n", ""].join("\n"),
    );
  });

  it("prepends right after the heading", () => {
    const edited = applySectionEdit(note, {
      heading: "## Log",
      mode: "prepend",
      content: "- first",
    });
    expect(edited.ok).toBe(true);
    if (!edited.ok) return;
    expect(edited.text).toBe(
      ["## Tasks", "- a", "", "## Log", "- first", "- old", "", "## Next", "- n", ""].join("\n"),
    );
  });

  it("replaces the section body and keeps the heading line", () => {
    const edited = applySectionEdit(note, {
      heading: "## Log",
      mode: "replace",
      content: "- only",
    });
    expect(edited.ok).toBe(true);
    if (!edited.ok) return;
    expect(edited.text).toBe(
      ["## Tasks", "- a", "", "## Log", "- only", "## Next", "- n", ""].join("\n"),
    );
  });

  it("prepends and replaces the last section without touching earlier text", () => {
    const last = ["## Tasks", "- a", "", "## Log", "- last", ""].join("\n");
    const prepended = applySectionEdit(last, {
      heading: "## Log",
      mode: "prepend",
      content: "- first",
    });
    expect(prepended.ok).toBe(true);
    if (!prepended.ok) return;
    expect(prepended.text).toBe(["## Tasks", "- a", "", "## Log", "- first", "- last", ""].join("\n"));

    const replaced = applySectionEdit(last, {
      heading: "## Log",
      mode: "replace",
      content: "- only",
    });
    expect(replaced.ok).toBe(true);
    if (!replaced.ok) return;
    expect(replaced.text).toBe(["## Tasks", "- a", "", "## Log", "- only", ""].join("\n"));
  });

  it("keeps CRLF when inserting line breaks", () => {
    const raw = "## Log\r\n- old\r\n";
    const edited = applySectionEdit(raw, {
      heading: "Log",
      mode: "append",
      content: "- new",
    });
    expect(edited.ok).toBe(true);
    if (!edited.ok) return;
    expect(edited.text).toBe("## Log\r\n- old\r\n- new\r\n");
  });

  it("refuses a missing heading unless create_if_missing adds it at the end", () => {
    const raw = "## Tasks\n- a\n";
    const refused = applySectionEdit(raw, {
      heading: "## Log",
      mode: "append",
      content: "- new",
    });
    expect(refused).toMatchObject({ ok: false, reason: "heading_not_found" });

    const created = applySectionEdit(raw, {
      heading: "## Log",
      mode: "append",
      content: "- new",
      createIfMissing: true,
    });
    expect(created.ok).toBe(true);
    if (!created.ok) return;
    expect(created.text).toBe("## Tasks\n- a\n## Log\n- new\n");
  });

  it("still refuses duplicates when create_if_missing is true", () => {
    const raw = "## Log\n- a\n## Log\n- b\n";
    const edited = applySectionEdit(raw, {
      heading: "## Log",
      mode: "append",
      content: "- c",
      createIfMissing: true,
    });
    expect(edited).toMatchObject({ ok: false, reason: "duplicate_heading", matchCount: 2 });
  });

  it("does not rewrite frontmatter when editing a body section", () => {
    const raw = "---\ntitle: Keep\n---\n## Log\n- old\n";
    const edited = applySectionEdit(raw, {
      heading: "## Log",
      mode: "append",
      content: "- new",
    });
    expect(edited.ok).toBe(true);
    if (!edited.ok) return;
    expect(edited.text.startsWith("---\ntitle: Keep\n---\n")).toBe(true);
  });
});
