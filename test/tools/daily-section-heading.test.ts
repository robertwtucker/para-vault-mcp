import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { WRITE_TOOL_OUTPUT_SCHEMA } from "../../src/tools/receipt.js";
import { DEFAULT_CONFIG } from "../../src/vault/config.js";
import { makeTmpVault } from "../helpers/tmp-vault.js";
import { dailyNotePath } from "../../src/vault/daily.js";
import { connectClient } from "../helpers/in-memory-client.js";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

describe("daily section headings over tools/call", () => {
  let vault: { path: string; cleanup: () => void };
  let client: Awaited<ReturnType<typeof connectClient>>;
  beforeEach(async () => {
    vault = makeTmpVault();
    client = await connectClient(vault.path);
  });
  afterEach(async () => {
    await client.close();
    vault.cleanup();
  });

  const writeNote = (note: string) => {
    const file = dailyNotePath(vault.path, new Date(), DEFAULT_CONFIG);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, note);
    return file;
  };

  const call = async (name: "capture" | "log_work", content: string) => {
    const res = await client.request("tools/call", { name, arguments: { content } });
    const receipt = WRITE_TOOL_OUTPUT_SCHEMA.parse(res.result?.structuredContent);
    return { res, receipt };
  };

  it.each([
    [
      "log_work",
      "## Work Log Archive\n- a\n\n## Work Log\n- one\n",
      "## Work Log Archive\n- a\n\n## Work Log\n- one\n- Example work\n\n",
    ],
    [
      "log_work",
      "### Work Log\n- a\n\n## Work Log\n- one\n",
      "### Work Log\n- a\n\n## Work Log\n- one\n- Example work\n\n",
    ],
    [
      "capture",
      "## Captures Archive\n- a\n\n## Captures\n- one\n",
      "## Captures Archive\n- a\n\n## Captures\n- Example idea\n- one\n",
    ],
    [
      "capture",
      "### Captures\n- a\n\n## Captures\n- one\n",
      "### Captures\n- a\n\n## Captures\n- Example idea\n- one\n",
    ],
  ] as const)("%s writes under the exact heading when a near miss comes first", async (tool, before, after) => {
    const file = writeNote(before);
    const content = tool === "capture" ? "Example idea" : "Example work";
    const { receipt } = await call(tool, content);
    expect(receipt.ok).toBe(true);
    expect(readFileSync(file, "utf8")).toBe(after);
  });

  it.each([
    ["a sentence", "Notes go under ## Work Log every day.\n\n## Work Log\n- one\n"],
    ["frontmatter", "---\nheading: ## Work Log\n---\n## Work Log\n- one\n"],
    ["a closed fence", "```\n## Work Log\n```\n\n## Work Log\n- one\n"],
    ["a closed comment", "<!--\n## Work Log\n-->\n\n## Work Log\n- one\n"],
  ])("log_work ignores ## Work Log in %s", async (_name, before) => {
    const file = writeNote(before);
    const { receipt } = await call("log_work", "Example work");
    expect(receipt.ok).toBe(true);
    const text = readFileSync(file, "utf8");
    expect(text).toContain("## Work Log\n- one\n- Example work\n");
    expect(text.indexOf("- Example work")).toBeGreaterThan(text.lastIndexOf("## Work Log\n"));
  });

  it("log_work writes after a fenced line that starts with ##", async () => {
    const before = "## Work Log\n- one\n\n```sh\n## build\nmake\n```\n\n## Next\n";
    const file = writeNote(before);
    const { receipt } = await call("log_work", "Example work");
    expect(receipt.ok).toBe(true);
    expect(readFileSync(file, "utf8")).toBe(
      "## Work Log\n- one\n\n```sh\n## build\nmake\n```\n- Example work\n\n## Next\n",
    );
  });

  it("log_work stops at a level-1 heading", async () => {
    const file = writeNote("## Work Log\n- one\n\n# Reference\n- r\n");
    const { receipt } = await call("log_work", "Example work");
    expect(receipt.ok).toBe(true);
    expect(readFileSync(file, "utf8")).toBe("## Work Log\n- one\n- Example work\n\n# Reference\n- r\n");
  });

  it("capture stops at a level-1 heading", async () => {
    const file = writeNote("## Captures\n\n# Reference\n- r\n");
    const { receipt } = await call("capture", "Example idea");
    expect(receipt.ok).toBe(true);
    expect(readFileSync(file, "utf8")).toBe("## Captures\n- Example idea\n\n# Reference\n- r\n");
  });

  it("keeps a ### subheading inside the Work Log section", async () => {
    const file = writeNote("## Work Log\n- one\n\n### Later\n- two\n\n## Next\n");
    const { receipt } = await call("log_work", "Example work");
    expect(receipt.ok).toBe(true);
    expect(readFileSync(file, "utf8")).toBe(
      "## Work Log\n- one\n\n### Later\n- two\n- Example work\n\n## Next\n",
    );
  });

  it("log_work stops at a bare ##", async () => {
    const file = writeNote("## Work Log\n- one\n\n##\n- after\n");
    const { receipt } = await call("log_work", "Example work");
    expect(receipt.ok).toBe(true);
    expect(readFileSync(file, "utf8")).toBe("## Work Log\n- one\n- Example work\n\n##\n- after\n");
  });

  it.each([
    ["## Work Log (today)", "## Work Log (today)\n- one\n"],
    ["## work log", "## work log\n- one\n"],
    ["### Work Log", "### Work Log\n- one\n"],
    ["## Work Log Archive", "## Work Log Archive\n- one\n"],
  ])("log_work refuses the near miss %s and leaves the note unchanged", async (_name, note) => {
    const file = writeNote(note);
    const { res, receipt } = await call("log_work", "Example work");
    expect(res.result?.isError).toBe(true);
    expect(receipt).toMatchObject({ ok: false, reason: "heading_not_found" });
    if (!receipt.ok) {
      expect(receipt.message).toMatch(/## Work Log/);
      expect(receipt.message.length).toBeGreaterThan(0);
    }
    expect(readFileSync(file, "utf8")).toBe(note);
  });

  it("capture refuses ## Captures (today) and leaves the note unchanged", async () => {
    const note = "## Captures (today)\n\n## Work Log\n";
    const file = writeNote(note);
    const { res, receipt } = await call("capture", "Example idea");
    expect(res.result?.isError).toBe(true);
    expect(receipt).toMatchObject({ ok: false, reason: "heading_not_found" });
    if (!receipt.ok) expect(receipt.message).toMatch(/## Captures/);
    expect(readFileSync(file, "utf8")).toBe(note);
  });

  it.each(["capture", "log_work"] as const)("%s refuses two exact headings", async (tool) => {
    const note =
      tool === "capture"
        ? "## Captures\n- a\n\n## Captures\n- b\n"
        : "## Work Log\n- a\n\n## Work Log\n- b\n";
    const file = writeNote(note);
    const { res, receipt } = await call(tool, tool === "capture" ? "Example idea" : "Example work");
    expect(res.result?.isError).toBe(true);
    expect(receipt).toMatchObject({ ok: false, reason: "duplicate_heading", matchCount: 2 });
    expect(readFileSync(file, "utf8")).toBe(note);
  });

  it("adds ## Work Log when nothing similar is present", async () => {
    const file = writeNote("# Day\n");
    const { receipt } = await call("log_work", "Example work");
    expect(receipt.ok).toBe(true);
    expect(readFileSync(file, "utf8")).toBe("# Day\n\n## Work Log\n- Example work\n");
  });

  it("adds ## Captures when nothing similar is present", async () => {
    const file = writeNote("# Day\n");
    const { receipt } = await call("capture", "Example idea");
    expect(receipt.ok).toBe(true);
    expect(readFileSync(file, "utf8")).toBe("# Day\n\n## Captures\n- Example idea\n");
  });

  it.each([
    ["an unclosed comment", "## Work Log\n<!--\nstill open\n"],
    ["an unclosed code block", "## Work Log\n```\nstill open\n"],
    ["a comment that starts partway through a line and runs on", "## Work Log\nSee <!--\nstill open\n-->\n"],
  ])("log_work refuses %s and leaves the note unchanged", async (_name, note) => {
    const file = writeNote(note);
    const { res, receipt } = await call("log_work", "Example work");
    expect(res.result?.isError).toBe(true);
    expect(receipt).toMatchObject({ ok: false, reason: "unsupported_edit" });
    expect(readFileSync(file, "utf8")).toBe(note);
  });

  it("uses the conventions override as the exact section name", async () => {
    await client.close();
    client = await connectClient(vault.path, { ...DEFAULT_CONFIG, workLogSection: "Done Today" });
    const file = writeNote("## Done Today\n- one\n");
    const { receipt } = await call("log_work", "Example work");
    expect(receipt.ok).toBe(true);
    expect(readFileSync(file, "utf8")).toBe("## Done Today\n- one\n- Example work\n\n");
  });

  const writeTemplate = (content: string) => {
    writeFileSync(path.join(vault.path, DEFAULT_CONFIG.dailyNoteTemplate), content);
  };

  it("capture refuses a near-miss template without creating today's note", async () => {
    writeTemplate("# {{date:YYYY-MM-DD}}\n\n## Captures (today)\n\n## Work Log\n");
    const file = dailyNotePath(vault.path, new Date(), DEFAULT_CONFIG);
    const { res, receipt } = await call("capture", "Example idea");
    expect(res.result?.isError).toBe(true);
    expect(receipt).toMatchObject({ ok: false, reason: "heading_not_found" });
    if (!receipt.ok) expect(receipt.message).toContain(DEFAULT_CONFIG.dailyNoteTemplate);
    expect(existsSync(file)).toBe(false);
  });

  it("log_work refuses a near-miss template without creating today's note", async () => {
    writeTemplate("# {{date:YYYY-MM-DD}}\n\n## Captures\n\n## Work Log (today)\n");
    const file = dailyNotePath(vault.path, new Date(), DEFAULT_CONFIG);
    const { res, receipt } = await call("log_work", "Example work");
    expect(res.result?.isError).toBe(true);
    expect(receipt).toMatchObject({ ok: false, reason: "heading_not_found" });
    if (!receipt.ok) expect(receipt.message).toContain(DEFAULT_CONFIG.dailyNoteTemplate);
    expect(existsSync(file)).toBe(false);
  });

  it.each(["capture", "log_work"] as const)("%s refuses a template with two exact headings", async (tool) => {
    writeTemplate(
      tool === "capture"
        ? "# Day\n\n## Captures\n\n## Captures\n\n## Work Log\n"
        : "# Day\n\n## Captures\n\n## Work Log\n\n## Work Log\n",
    );
    const file = dailyNotePath(vault.path, new Date(), DEFAULT_CONFIG);
    const { res, receipt } = await call(tool, tool === "capture" ? "Example idea" : "Example work");
    expect(res.result?.isError).toBe(true);
    expect(receipt).toMatchObject({ ok: false, reason: "duplicate_heading", matchCount: 2 });
    if (!receipt.ok) expect(receipt.message).toContain(DEFAULT_CONFIG.dailyNoteTemplate);
    expect(existsSync(file)).toBe(false);
  });

  it("capture refuses a template with an unclosed comment and creates no note", async () => {
    writeTemplate("# Day\n\n## Captures\n<!--\nstill open\n\n## Work Log\n");
    const file = dailyNotePath(vault.path, new Date(), DEFAULT_CONFIG);
    const { receipt } = await call("capture", "Example idea");
    expect(receipt).toMatchObject({ ok: false, reason: "unsupported_edit" });
    if (!receipt.ok) expect(receipt.message).toContain(DEFAULT_CONFIG.dailyNoteTemplate);
    expect(existsSync(file)).toBe(false);
  });

  it("log_work refuses a near-miss Captures template without creating today's note", async () => {
    writeTemplate("# Day\n\n## Captures (today)\n\n## Work Log\n");
    const file = dailyNotePath(vault.path, new Date(), DEFAULT_CONFIG);
    const { res, receipt } = await call("log_work", "Example work");
    expect(res.result?.isError).toBe(true);
    expect(receipt).toMatchObject({ ok: false, reason: "heading_not_found" });
    if (!receipt.ok) expect(receipt.message).toContain(DEFAULT_CONFIG.dailyNoteTemplate);
    expect(existsSync(file)).toBe(false);
  });

  it("log_work refuses a template with two Captures headings without creating today's note", async () => {
    writeTemplate("# Day\n\n## Captures\n\n## Captures\n\n## Work Log\n");
    const file = dailyNotePath(vault.path, new Date(), DEFAULT_CONFIG);
    const { res, receipt } = await call("log_work", "Example work");
    expect(res.result?.isError).toBe(true);
    expect(receipt).toMatchObject({ ok: false, reason: "duplicate_heading", matchCount: 2 });
    if (!receipt.ok) expect(receipt.message).toContain(DEFAULT_CONFIG.dailyNoteTemplate);
    expect(existsSync(file)).toBe(false);
  });

  it("capture refuses a near-miss Work Log template without creating today's note", async () => {
    writeTemplate("# Day\n\n## Captures\n\n## Work Log (today)\n");
    const file = dailyNotePath(vault.path, new Date(), DEFAULT_CONFIG);
    const { res, receipt } = await call("capture", "Example idea");
    expect(res.result?.isError).toBe(true);
    expect(receipt).toMatchObject({ ok: false, reason: "heading_not_found" });
    if (!receipt.ok) expect(receipt.message).toContain(DEFAULT_CONFIG.dailyNoteTemplate);
    expect(existsSync(file)).toBe(false);
  });

  it("keeps the current note refusal when today's note already exists", async () => {
    writeTemplate("# Day\n\n## Captures (today)\n\n## Work Log\n");
    const note = "## Captures (today)\n\n## Work Log\n";
    const file = writeNote(note);
    const { receipt } = await call("capture", "Example idea");
    expect(receipt).toMatchObject({ ok: false, reason: "heading_not_found" });
    if (!receipt.ok) expect(receipt.message).not.toContain(DEFAULT_CONFIG.dailyNoteTemplate);
    expect(readFileSync(file, "utf8")).toBe(note);
  });

  it("still adds a missing section when the template has no similar heading", async () => {
    writeTemplate("# Day\n\n## Work Log\n");
    const { receipt } = await call("capture", "Example idea");
    expect(receipt.ok).toBe(true);
    const text = readFileSync(dailyNotePath(vault.path, new Date(), DEFAULT_CONFIG), "utf8");
    expect(text).toContain("## Captures\n- Example idea\n");
  });

  it("refuses a near miss of the conventions override", async () => {
    await client.close();
    client = await connectClient(vault.path, { ...DEFAULT_CONFIG, workLogSection: "Done Today" });
    const note = "## Done Today Archive\n- one\n";
    const file = writeNote(note);
    const { receipt } = await call("log_work", "Example work");
    expect(receipt).toMatchObject({ ok: false, reason: "heading_not_found" });
    expect(readFileSync(file, "utf8")).toBe(note);
  });

  it("writes two Log # entries under the heading the parser reads back", async () => {
    await client.close();
    client = await connectClient(vault.path, { ...DEFAULT_CONFIG, workLogSection: "Log #" });
    const file = writeNote("# Day\n");
    expect((await call("log_work", "one")).receipt.ok).toBe(true);
    expect(readFileSync(file, "utf8")).toBe("# Day\n\n## Log # #\n- one\n");
    expect((await call("log_work", "two")).receipt.ok).toBe(true);
    expect(readFileSync(file, "utf8")).toBe("# Day\n\n## Log # #\n- one\n- two\n\n");
  });

  it("finds an existing ## Log # # heading on the next call", async () => {
    await client.close();
    client = await connectClient(vault.path, { ...DEFAULT_CONFIG, workLogSection: "Log #" });
    const file = writeNote("## Log # #\n- one\n");
    expect((await call("log_work", "two")).receipt.ok).toBe(true);
    expect(readFileSync(file, "utf8")).toBe("## Log # #\n- one\n- two\n\n");
  });

  it("still matches Inbox #1, where the hash is not a closing mark", async () => {
    await client.close();
    client = await connectClient(vault.path, { ...DEFAULT_CONFIG, workLogSection: "Inbox #1" });
    const file = writeNote("## Inbox #1\n- one\n");
    expect((await call("log_work", "two")).receipt.ok).toBe(true);
    expect(readFileSync(file, "utf8")).toBe("## Inbox #1\n- one\n- two\n\n");
  });

  it("writes two capture entries under a Log # section the parser reads back", async () => {
    await client.close();
    client = await connectClient(vault.path, { ...DEFAULT_CONFIG, captureSection: "Log #" });
    const file = writeNote("# Day\n");
    expect((await call("capture", "one")).receipt.ok).toBe(true);
    expect(readFileSync(file, "utf8")).toBe("# Day\n\n## Log # #\n- one\n");
    expect((await call("capture", "two")).receipt.ok).toBe(true);
    expect(readFileSync(file, "utf8")).toBe("# Day\n\n## Log # #\n- two\n- one\n");
  });
});

describe("daily_review_status heading rule over tools/call", () => {
  let vault: { path: string; cleanup: () => void };
  let client: Awaited<ReturnType<typeof connectClient>>;
  beforeEach(async () => {
    vault = makeTmpVault();
    client = await connectClient(vault.path);
  });
  afterEach(async () => {
    await client.close();
    vault.cleanup();
  });

  const writeNote = (note: string) => {
    const file = dailyNotePath(vault.path, new Date(), DEFAULT_CONFIG);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, note);
  };

  it("reads checks from the exact End-of-Day heading and ignores a near miss", async () => {
    writeNote(
      "## End-of-Day Check Archive\n- [x] archived\n\n## End-of-Day Check\n- [ ] Inbox processed\n",
    );
    const res = await client.request("tools/call", { name: "daily_review_status", arguments: {} });
    const status = JSON.parse(String((res.result?.content as { text: string }[])[0]?.text)) as {
      endOfDayChecks?: { label: string; checked: boolean }[];
    };
    expect(status.endOfDayChecks).toEqual([{ label: "Inbox processed", checked: false }]);
  });

  it("does not read checks from a heading inside a closed fence", async () => {
    writeNote("```\n## End-of-Day Check\n- [x] hidden\n```\n\n## Notes\n");
    const res = await client.request("tools/call", { name: "daily_review_status", arguments: {} });
    const status = JSON.parse(String((res.result?.content as { text: string }[])[0]?.text)) as {
      endOfDayChecks?: { label: string }[];
    };
    expect(status.endOfDayChecks).toEqual([]);
  });
});
