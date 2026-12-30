import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { captureTool } from "../../src/tools/capture.js";
import { WRITE_TOOL_OUTPUT_SCHEMA } from "../../src/tools/receipt.js";
import { DEFAULT_CONFIG } from "../../src/vault/config.js";
import { makeTmpVault } from "../helpers/tmp-vault.js";
import { dailyNotePath } from "../../src/vault/daily.js";
import { connectClient } from "../helpers/in-memory-client.js";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";

describe("captureTool", () => {
  let vault: { path: string; cleanup: () => void };
  beforeEach(() => (vault = makeTmpVault()));
  afterEach(() => vault.cleanup());

  it("prepends to the Captures section with auto-bullet", async () => {
    const result = await captureTool.handler(
      { content: "Saw an interesting MCP pattern today" },
      vault.path,
      DEFAULT_CONFIG,
    );
    expect(result.content[0]?.type).toBe("text");
    const receipt = JSON.parse(result.content[0]!.text);
    expect(receipt).toEqual(result.structuredContent);
    expect(WRITE_TOOL_OUTPUT_SCHEMA.parse(receipt).ok).toBe(true);
    expect(receipt.section).toBe("Captures");
    expect(receipt.position).toBe("prepend");
    expect(receipt.line).toBe("- Saw an interesting MCP pattern today");
    expect(receipt.createdDailyNote).toBe(true);
    expect(receipt.path).toBe(
      path.relative(vault.path, dailyNotePath(vault.path, new Date(), DEFAULT_CONFIG)).split(path.sep).join("/"),
    );
    expect(receipt.bytes).toBe(Buffer.byteLength(receipt.line, "utf8"));
    const file = dailyNotePath(vault.path, new Date(), DEFAULT_CONFIG);
    const text = readFileSync(file, "utf8");
    const capIdx = text.indexOf("## Captures");
    expect(text.slice(capIdx)).toContain("- Saw an interesting MCP pattern today");
  });

  it("reports createdDailyNote false when today's note already exists", async () => {
    await captureTool.handler({ content: "first" }, vault.path, DEFAULT_CONFIG);
    const result = await captureTool.handler({ content: "second" }, vault.path, DEFAULT_CONFIG);
    const receipt = WRITE_TOOL_OUTPUT_SCHEMA.parse(result.structuredContent);
    expect(receipt.ok).toBe(true);
    if (receipt.ok) expect(receipt.createdDailyNote).toBe(false);
  });

  it("does not double-prefix when content already starts with '- '", async () => {
    await captureTool.handler({ content: "- already a bullet" }, vault.path, DEFAULT_CONFIG);
    const file = dailyNotePath(vault.path, new Date(), DEFAULT_CONFIG);
    const text = readFileSync(file, "utf8");
    expect(text).toContain("- already a bullet");
    expect(text).not.toContain("- - already a bullet");
  });

  it("rejects content over 8KB to prevent runaway writes", async () => {
    const huge = "x".repeat(9000);
    const result = await captureTool.handler({ content: huge }, vault.path, DEFAULT_CONFIG);
    expect(result.isError).toBe(true);
    const refusal = JSON.parse(result.content[0]!.text);
    expect(refusal).toEqual(result.structuredContent);
    expect(WRITE_TOOL_OUTPUT_SCHEMA.parse(refusal)).toMatchObject({
      ok: false,
      reason: "too_large",
      limitBytes: 8192,
    });
    expect(typeof refusal.message).toBe("string");
    expect(refusal.message.length).toBeGreaterThan(0);
    expect(existsSync(dailyNotePath(vault.path, new Date(), DEFAULT_CONFIG))).toBe(false);
  });

  it("inserts new captures at the top of the section's bullet list", async () => {
    await captureTool.handler({ content: "first" }, vault.path, DEFAULT_CONFIG);
    await captureTool.handler({ content: "second" }, vault.path, DEFAULT_CONFIG);
    const content = readFileSync(dailyNotePath(vault.path, new Date(), DEFAULT_CONFIG), "utf8");
    expect(content.indexOf("- second")).toBeLessThan(content.indexOf("- first"));
  });

  it("declares snake_case name", () => {
    expect(captureTool.name).toBe("capture");
  });
});

describe("capture over tools/call", () => {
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

  const captureTo = async (note: string, content: string) => {
    const file = dailyNotePath(vault.path, new Date(), DEFAULT_CONFIG);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, note);
    const res = await client.request("tools/call", { name: "capture", arguments: { content } });
    const receipt = WRITE_TOOL_OUTPUT_SCHEMA.parse(res.result?.structuredContent);
    expect(receipt.ok).toBe(true);
    return { receipt, text: readFileSync(file, "utf8") };
  };

  it.each([
    [
      "a section with entries",
      "# Day\n\n## Captures\n- one\n\n## Work Log\n",
      "# Day\n\n## Captures\n- two\n- one\n\n## Work Log\n",
    ],
    [
      "a comment before the entries",
      "## Captures\n<!-- ideas -->\n\n- one\n\n## Work Log\n",
      "## Captures\n<!-- ideas -->\n\n- two\n- one\n\n## Work Log\n",
    ],
    ["a subheading", "## Captures\n\n### Sub\n- one\n", "## Captures\n\n- two\n### Sub\n- one\n"],
    ["an empty section", "## Captures\n\n## Work Log\n", "## Captures\n- two\n\n## Work Log\n"],
    ["an empty section with no blank line", "## Captures\n## Work Log\n", "## Captures\n- two\n## Work Log\n"],
    ["an empty last section", "# Day\n## Captures\n", "# Day\n## Captures\n- two\n"],
    ["an empty last section with no final line break", "# Day\n## Captures", "# Day\n## Captures\n- two"],
    ["no final line break", "# Day\n## Captures\n- one", "# Day\n## Captures\n- two\n- one"],
    ["no Captures section", "# Day\n", "# Day\n\n## Captures\n- two\n"],
    ["no Captures section and no final line break", "# Day\ntext", "# Day\ntext\n\n## Captures\n- two\n"],
  ])("uses the note's line ending: %s", async (_name, before, after) => {
    expect((await captureTo(before, "two")).text).toBe(after);
    expect((await captureTo(before.replaceAll("\n", "\r\n"), "two")).text).toBe(after.replaceAll("\n", "\r\n"));
  });

  it("keeps each existing line ending in a note that mixes them", async () => {
    expect((await captureTo("# Day\r\n## Captures\n- one\n\r\n## Work Log\n", "two")).text).toBe(
      "# Day\r\n## Captures\n- two\r\n- one\n\r\n## Work Log\n",
    );
    expect((await captureTo("# Day\r\n## Captures\r\n\n## Work Log\n", "two")).text).toBe(
      "# Day\r\n## Captures\r\n- two\r\n\n## Work Log\n",
    );
    expect((await captureTo("# Day\n## Captures\r\n\r\n## Work Log\r\n", "two")).text).toBe(
      "# Day\n## Captures\r\n- two\n\r\n## Work Log\r\n",
    );
  });

  it.each(["two\n  - detail", "two\r\n  - detail"])(
    "writes %j with CRLF in a CRLF note, and returns the line it wrote",
    async (content) => {
      const { receipt, text } = await captureTo("## Captures\r\n- one\r\n", content);
      expect(text).toBe("## Captures\r\n- two\r\n  - detail\r\n- one\r\n");
      const line = "- two\r\n  - detail";
      expect(receipt).toMatchObject({ line, bytes: Buffer.byteLength(line) });
    },
  );

  it.each(["two\n  - detail", "two\r\n  - detail"])(
    "writes %j with LF in an LF note, and returns the line it wrote",
    async (content) => {
      const { receipt, text } = await captureTo("## Captures\n- one\n", content);
      expect(text).toBe("## Captures\n- two\n  - detail\n- one\n");
      expect(text.includes("\r")).toBe(false);
      const line = "- two\n  - detail";
      expect(receipt).toMatchObject({ line, bytes: Buffer.byteLength(line) });
    },
  );

  it("keeps a mixed note's write when content has CRLF", async () => {
    const crlfFirst = await captureTo("# Day\r\n## Captures\n- one\n\r\n## Work Log\n", "two\r\n  - detail");
    expect(crlfFirst.text).toBe("# Day\r\n## Captures\n- two\r\n  - detail\r\n- one\n\r\n## Work Log\n");
    expect(crlfFirst.receipt).toMatchObject({
      line: "- two\r\n  - detail",
      bytes: Buffer.byteLength("- two\r\n  - detail"),
    });

    const lfFirst = await captureTo("# Day\n## Captures\r\n- one\r\n\r\n## Work Log\r\n", "two\r\n  - detail");
    expect(lfFirst.text).toBe("# Day\n## Captures\r\n- two\r\n  - detail\n- one\r\n\r\n## Work Log\r\n");
    expect(lfFirst.receipt).toMatchObject({
      line: "- two\r\n  - detail",
      bytes: Buffer.byteLength("- two\r\n  - detail"),
    });
  });

  it("keeps a closing-mark Captures heading whole", async () => {
    const before = "## Captures ##\n\n## Work Log\n";
    const after = "## Captures ##\n- one\n\n## Work Log\n";
    const second = after.replace("- one", "- two\n- one");
    for (const eol of ["\n", "\r\n"]) {
      const first = (await captureTo(before.replaceAll("\n", eol), "one")).text;
      expect(first).toBe(after.replaceAll("\n", eol));
      expect((await captureTo(first, "two")).text).toBe(second.replaceAll("\n", eol));
    }
  });

  it.each([
    ["a tag", "## Captures #inbox\n\n## Work Log\n"],
    ["a colon", "## Captures: ideas\n\n## Work Log\n"],
    ["a hyphen", "## Captures- ideas\n\n## Work Log\n"],
    ["a star", "## Captures* ideas\n\n## Work Log\n"],
    ["three marks and a subheading", "## Captures### ideas\n\n### Sub\n"],
    ["text after the name", "## Captures (today)\n\n## Work Log\n"],
  ])("refuses a Captures heading with text after the name: %s", async (_name, note) => {
    const file = dailyNotePath(vault.path, new Date(), DEFAULT_CONFIG);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, note);
    const res = await client.request("tools/call", { name: "capture", arguments: { content: "one" } });
    expect(res.result?.isError).toBe(true);
    const receipt = WRITE_TOOL_OUTPUT_SCHEMA.parse(res.result?.structuredContent);
    expect(receipt).toMatchObject({ ok: false, reason: "heading_not_found" });
    expect(readFileSync(file, "utf8")).toBe(note);
  });

  it("writes under the real Captures heading when a sentence names it first", async () => {
    expect((await captureTo("Notes go under ## Captures every day.\n\n## Captures\n", "one")).text).toBe(
      "Notes go under ## Captures every day.\n\n## Captures\n- one\n",
    );
  });

  it("refuses a new note whose template heading has text after the name", async () => {
    writeFileSync(
      path.join(vault.path, DEFAULT_CONFIG.dailyNoteTemplate),
      "# {{date:YYYY-MM-DD}}\n\n## Captures (today)\n\n## Work Log\n",
    );
    const file = dailyNotePath(vault.path, new Date(), DEFAULT_CONFIG);
    const res = await client.request("tools/call", { name: "capture", arguments: { content: "one" } });
    expect(res.result?.isError).toBe(true);
    const receipt = WRITE_TOOL_OUTPUT_SCHEMA.parse(res.result?.structuredContent);
    expect(receipt).toMatchObject({ ok: false, reason: "heading_not_found" });
    if (!receipt.ok) expect(receipt.message).toContain(DEFAULT_CONFIG.dailyNoteTemplate);
    expect(existsSync(file)).toBe(false);
  });

  it.each([
    [
      "a comment of several lines",
      "## Captures\n<!--\nQuick thoughts,\nprocess during review\n-->\n\n## Work Log\n",
      "## Captures\n<!--\nQuick thoughts,\nprocess during review\n-->\n- Example idea\n\n## Work Log\n",
    ],
    [
      "text that starts on the comment line",
      "## Captures\n<!-- Quick thoughts,\nprocess during review\n-->\n\n## Work Log\n",
      "## Captures\n<!-- Quick thoughts,\nprocess during review\n-->\n- Example idea\n\n## Work Log\n",
    ],
    [
      "a list line inside a comment, with a real entry below",
      "## Captures\n<!--\n- hidden\n-->\n- one\n\n## Work Log\n",
      "## Captures\n<!--\n- hidden\n-->\n- Example idea\n- one\n\n## Work Log\n",
    ],
    [
      "a list line inside a comment, with no real entry",
      "## Captures\n<!--\n- hidden\n-->\n\n## Work Log\n",
      "## Captures\n<!--\n- hidden\n-->\n- Example idea\n\n## Work Log\n",
    ],
    [
      "a ## line inside a closed comment, with no real entry",
      "## Captures\n<!--\n## not a heading\n-->\n\n## Work Log\n",
      "## Captures\n<!--\n## not a heading\n-->\n- Example idea\n\n## Work Log\n",
    ],
    [
      "a ## line inside a closed comment, with a real entry below",
      "## Captures\n<!--\n## not a heading\n-->\n- one\n\n## Work Log\n",
      "## Captures\n<!--\n## not a heading\n-->\n- Example idea\n- one\n\n## Work Log\n",
    ],
    [
      "a ## Work Log line inside a closed comment, before the real Work Log heading",
      "## Captures\n<!--\n## Work Log\n-->\n- one\n\n## Work Log\n",
      "## Captures\n<!--\n## Work Log\n-->\n- Example idea\n- one\n\n## Work Log\n",
    ],
    [
      "a ## Notes line inside a closed comment",
      "## Captures\n<!--\n## Notes\n-->\n- one\n\n## Work Log\n",
      "## Captures\n<!--\n## Notes\n-->\n- Example idea\n- one\n\n## Work Log\n",
    ],
    [
      "a ## Notes line inside a closed comment, after another comment line",
      "## Captures\n<!--\nthoughts\n## Notes\n-->\n- one\n\n## Work Log\n",
      "## Captures\n<!--\nthoughts\n## Notes\n-->\n- Example idea\n- one\n\n## Work Log\n",
    ],
    [
      "a closed comment with a blank line before ## Notes",
      "## Captures\n<!--\n\n## Notes\n-->\n- one\n\n## Work Log\n",
      "## Captures\n<!--\n\n## Notes\n-->\n- Example idea\n- one\n\n## Work Log\n",
    ],
    [
      "a closed comment whose closer is notes -->",
      "## Captures\n<!--\n## Notes\nnotes -->\n- one\n\n## Work Log\n",
      "## Captures\n<!--\n## Notes\nnotes -->\n- Example idea\n- one\n\n## Work Log\n",
    ],
    [
      "a closed comment whose closer is thoughts -->",
      "## Captures\n<!--\n## not a heading\nthoughts -->\n- one\n\n## Work Log\n",
      "## Captures\n<!--\n## not a heading\nthoughts -->\n- Example idea\n- one\n\n## Work Log\n",
    ],
    [
      "a closed comment with a blank line before ## not a heading",
      "## Captures\n<!--\n\n## not a heading\n-->\n- one\n\n## Work Log\n",
      "## Captures\n<!--\n\n## not a heading\n-->\n- Example idea\n- one\n\n## Work Log\n",
    ],
    [
      "a closed comment with a blank line before an inner ## Work Log",
      "## Captures\n<!--\n\n## Work Log\n-->\n- one\n\n## Work Log\n",
      "## Captures\n<!--\n\n## Work Log\n-->\n- Example idea\n- one\n\n## Work Log\n",
    ],
    [
      "a closed fence with a blank line before the inner heading",
      "## Captures\n```\n\n## not a heading\n- code\n```\n- one\n\n## Work Log\n",
      "## Captures\n```\n\n## not a heading\n- code\n```\n- Example idea\n- one\n\n## Work Log\n",
    ],
    [
      "a closed comment with thoughts, a blank line, ## Notes, and -->",
      "## Captures\n<!--\nthoughts\n\n## Notes\n-->\n- one\n\n## Work Log\n",
      "## Captures\n<!--\nthoughts\n\n## Notes\n-->\n- Example idea\n- one\n\n## Work Log\n",
    ],
    [
      "a closed comment with thoughts, a blank line, and ## Notes, with no entry yet",
      "## Captures\n<!--\nthoughts\n\n## Notes\n-->\n\n## Work Log\n",
      "## Captures\n<!--\nthoughts\n\n## Notes\n-->\n- Example idea\n\n## Work Log\n",
    ],
    [
      "a closed fence with a code line, a blank line, and ## not a heading",
      "## Captures\n```\n- code\n\n## not a heading\n```\n- one\n\n## Work Log\n",
      "## Captures\n```\n- code\n\n## not a heading\n```\n- Example idea\n- one\n\n## Work Log\n",
    ],
    [
      "a closed comment with two inner ## lines after a blank line",
      "## Captures\n<!--\nthoughts\n\n## Notes\n## Also notes\n-->\n- one\n\n## Work Log\n",
      "## Captures\n<!--\nthoughts\n\n## Notes\n## Also notes\n-->\n- Example idea\n- one\n\n## Work Log\n",
    ],
    [
      "a closed comment with two inner ## lines and no blank line before them",
      "## Captures\n<!--\nthoughts\n## Notes\n## Also notes\n-->\n- one\n\n## Work Log\n",
      "## Captures\n<!--\nthoughts\n## Notes\n## Also notes\n-->\n- Example idea\n- one\n\n## Work Log\n",
    ],
    [
      "a closed comment with a blank line only between two inner ## lines",
      "## Captures\n<!--\nthoughts\n## Notes\n\n## Also notes\n-->\n- one\n\n## Work Log\n",
      "## Captures\n<!--\nthoughts\n## Notes\n\n## Also notes\n-->\n- Example idea\n- one\n\n## Work Log\n",
    ],
    [
      "a closed fence with two inner ## lines after a blank line",
      "## Captures\n```\n- code\n\n## not a heading\n## also not\n```\n- one\n\n## Work Log\n",
      "## Captures\n```\n- code\n\n## not a heading\n## also not\n```\n- Example idea\n- one\n\n## Work Log\n",
    ],
    [
      "a closed comment whose inner ## Notes follows another line",
      "## Captures\n<!--\nstill open\n## Notes\nnotes -->\n\n## Work Log\n",
      "## Captures\n<!--\nstill open\n## Notes\nnotes -->\n- Example idea\n\n## Work Log\n",
    ],
    [
      "a closed fence whose inner ## Notes follows another line",
      "## Captures\n```\nstill open\n## Notes\n```\n\n## Work Log\n",
      "## Captures\n- Example idea\n\n```\nstill open\n## Notes\n```\n\n## Work Log\n",
    ],
    [
      "a closed comment whose closer follows ## Work Log",
      "## Captures\n<!--\nstill open\n\n## Work Log\nnotes -->\n",
      "## Captures\n<!--\nstill open\n\n## Work Log\nnotes -->\n- Example idea\n",
    ],
    [
      "a closed comment whose closer is on a Work Log entry",
      "## Captures\n<!--\nstill open\n\n## Work Log\n- logged -->\n",
      "## Captures\n<!--\nstill open\n\n## Work Log\n- logged -->\n- Example idea\n",
    ],
    [
      "a closed fence whose closer follows ## Work Log",
      "## Captures\n```\nstill open\n\n## Work Log\n```\n",
      "## Captures\n- Example idea\n\n```\nstill open\n\n## Work Log\n```\n",
    ],
    [
      "a closed fence whose closer follows a Work Log entry",
      "## Captures\n```\nstill open\n\n## Work Log\n- logged\n```\n",
      "## Captures\n- Example idea\n\n```\nstill open\n\n## Work Log\n- logged\n```\n",
    ],
    [
      "a closed comment whose closer follows ## Work Log, before End-of-Day",
      "## Captures\n<!--\nstill open\n\n## Work Log\nnotes -->\n\n## End-of-Day Check\n",
      "## Captures\n<!--\nstill open\n\n## Work Log\nnotes -->\n- Example idea\n\n## End-of-Day Check\n",
    ],
    [
      "a closed fence whose closer follows ## Work Log, before End-of-Day",
      "## Captures\n```\nstill open\n\n## Work Log\n```\n\n## End-of-Day Check\n",
      "## Captures\n- Example idea\n\n```\nstill open\n\n## Work Log\n```\n\n## End-of-Day Check\n",
    ],
    [
      "a closed comment with a blank line before ## Notes",
      "## Captures\n<!--\nstill open\n\n## Notes\nnotes -->\n\n## Work Log\n",
      "## Captures\n<!--\nstill open\n\n## Notes\nnotes -->\n- Example idea\n\n## Work Log\n",
    ],
    [
      "a closed comment whose closer follows ## work log",
      "## Captures\n<!--\nstill open\n\n## work log\nnotes -->\n",
      "## Captures\n<!--\nstill open\n\n## work log\nnotes -->\n- Example idea\n",
    ],
    [
      "a closed fence with a blank line before ## Notes",
      "## Captures\n```\nstill open\n\n## Notes\n```\n\n## Work Log\n",
      "## Captures\n- Example idea\n\n```\nstill open\n\n## Notes\n```\n\n## Work Log\n",
    ],
    [
      "a closed comment whose closer follows ## Notes, with no later heading",
      "## Captures\n<!--\nstill open\n\n## Notes\nnotes -->\n",
      "## Captures\n<!--\nstill open\n\n## Notes\nnotes -->\n- Example idea\n",
    ],
    [
      "a closed comment with a bare closer after ## Notes",
      "## Captures\n<!--\nstill open\n\n## Notes\n-->\n\n## Work Log\n",
      "## Captures\n<!--\nstill open\n\n## Notes\n-->\n- Example idea\n\n## Work Log\n",
    ],
    [
      "a closed tilde fence with a blank line before ## Notes",
      "## Captures\n~~~\nstill open\n\n## Notes\n~~~\n\n## Work Log\n",
      "## Captures\n- Example idea\n\n~~~\nstill open\n\n## Notes\n~~~\n\n## Work Log\n",
    ],
    [
      "a list line inside a backtick code block",
      "## Captures\n```md\n- code\n```\n- one\n",
      "## Captures\n```md\n- code\n```\n- Example idea\n- one\n",
    ],
    [
      "a ## line inside a closed fence",
      "## Captures\n```\n## not a heading\n- code\n```\n- one\n",
      "## Captures\n```\n## not a heading\n- code\n```\n- Example idea\n- one\n",
    ],
    [
      "a ## line inside a closed fence, with Work Log after the fence",
      "## Captures\n```\n## not a heading\n- code\n```\n- one\n\n## Work Log\n",
      "## Captures\n```\n## not a heading\n- code\n```\n- Example idea\n- one\n\n## Work Log\n",
    ],
    [
      "a ## line inside a closed fence, with Work Log right after the fence",
      "## Captures\n```\n## not a heading\n- code\n```\n\n## Work Log\n",
      "## Captures\n- Example idea\n\n```\n## not a heading\n- code\n```\n\n## Work Log\n",
    ],
    [
      "a list line inside a tilde code block",
      "## Captures\n~~~md\n- code\n~~~\n- one\n",
      "## Captures\n~~~md\n- code\n~~~\n- Example idea\n- one\n",
    ],
    [
      "a longer backtick fence, with no entry yet",
      "## Captures\n````\n- code\n````\n\n## Work Log\n",
      "## Captures\n- Example idea\n\n````\n- code\n````\n\n## Work Log\n",
    ],
    [
      "two blank lines in an empty section",
      "## Captures\n\n\n## Work Log\n",
      "## Captures\n- Example idea\n\n\n## Work Log\n",
    ],
    [
      "a paragraph and no entry yet",
      "## Captures\nCall the dentist this week.\n\n## Work Log\n",
      "## Captures\n- Example idea\n\nCall the dentist this week.\n\n## Work Log\n",
    ],
    [
      "a paragraph after a one-line comment",
      "## Captures\n<!-- ideas -->\nCall the dentist this week.\n\n## Work Log\n",
      "## Captures\n<!-- ideas -->\n- Example idea\n\nCall the dentist this week.\n\n## Work Log\n",
    ],
    [
      "a paragraph after a comment of several lines",
      "## Captures\n<!--\nideas\n-->\nCall the dentist this week.\n\n## Work Log\n",
      "## Captures\n<!--\nideas\n-->\n- Example idea\n\nCall the dentist this week.\n\n## Work Log\n",
    ],
    [
      "a table",
      "## Captures\n| a | b |\n| --- | --- |\n\n## Work Log\n",
      "## Captures\n- Example idea\n\n| a | b |\n| --- | --- |\n\n## Work Log\n",
    ],
    [
      "a quote",
      "## Captures\n> quoted\n\n## Work Log\n",
      "## Captures\n- Example idea\n\n> quoted\n\n## Work Log\n",
    ],
    [
      "a code block with no list line",
      "## Captures\n```\ncode\n```\n\n## Work Log\n",
      "## Captures\n- Example idea\n\n```\ncode\n```\n\n## Work Log\n",
    ],
    [
      "HTML",
      "## Captures\n<div>block</div>\n\n## Work Log\n",
      "## Captures\n- Example idea\n\n<div>block</div>\n\n## Work Log\n",
    ],
    [
      "a blank line already before the paragraph",
      "## Captures\n\nCall the dentist this week.\n\n## Work Log\n",
      "## Captures\n- Example idea\n\nCall the dentist this week.\n\n## Work Log\n",
    ],
    [
      "text above an existing entry",
      "## Captures\nIntro.\n- one\n\n## Work Log\n",
      "## Captures\nIntro.\n- Example idea\n- one\n\n## Work Log\n",
    ],
    [
      "text on the last line of the note",
      "## Captures\nCall the dentist this week.",
      "## Captures\n- Example idea\n\nCall the dentist this week.",
    ],
    [
      "text on the last line, with a final line break",
      "## Captures\nCall the dentist this week.\n",
      "## Captures\n- Example idea\n\nCall the dentist this week.\n",
    ],
  ])("places the first entry: %s", async (_name, before, after) => {
    for (const eol of ["\n", "\r\n"]) {
      expect((await captureTo(before.replaceAll("\n", eol), "Example idea")).text).toBe(after.replaceAll("\n", eol));
    }
  });

  it("puts a second capture directly above the first, with no extra blank line", async () => {
    const first = (
      await captureTo("## Captures\nCall the dentist this week.\n\n## Work Log\n", "Example idea")
    ).text;
    expect(first).toBe("## Captures\n- Example idea\n\nCall the dentist this week.\n\n## Work Log\n");
    expect((await captureTo(first, "Second idea")).text).toBe(
      "## Captures\n- Second idea\n- Example idea\n\nCall the dentist this week.\n\n## Work Log\n",
    );
  });

  it("leaves the receipt line and bytes without the added blank line", async () => {
    const { receipt } = await captureTo("## Captures\nCall the dentist this week.\n", "Example idea");
    expect(receipt).toMatchObject({
      line: "- Example idea",
      bytes: Buffer.byteLength("- Example idea"),
    });
  });

  it("keeps the blank lines before Work Log on the first capture of a new built-in note", async () => {
    rmSync(path.join(vault.path, DEFAULT_CONFIG.dailyNoteTemplate));
    const res = await client.request("tools/call", { name: "capture", arguments: { content: "Example idea" } });
    expect(res.result?.structuredContent).toMatchObject({ ok: true, createdDailyNote: true });
    const text = readFileSync(dailyNotePath(vault.path, new Date(), DEFAULT_CONFIG), "utf8");
    expect(text).toContain("## Captures\n- Example idea\n\n## Work Log\n");
  });

  it("puts the first capture of a new template note right after the Captures comment", async () => {
    const res = await client.request("tools/call", { name: "capture", arguments: { content: "Example idea" } });
    expect(res.result?.structuredContent).toMatchObject({ ok: true, createdDailyNote: true });
    const text = readFileSync(dailyNotePath(vault.path, new Date(), DEFAULT_CONFIG), "utf8");
    expect(text).toContain(
      "## Captures\n<!-- Quick thoughts, ideas, links — process during review -->\n- Example idea\n\n\n## Work Log\n",
    );
  });

  it.each([
    [
      "an unclosed comment",
      "## Captures\n<!--\nQuick thoughts\n\n## Work Log\n",
    ],
    [
      "an unclosed code block",
      "## Captures\n```md\n- code\n\n## Work Log\n",
    ],
    [
      "a comment that starts partway through a line and runs on",
      "## Captures\nSee <!--\nstill open\n-->\n\n## Work Log\n",
    ],
    [
      "a closer on the heading line",
      "## Captures\n<!--\nstill open\n## Work Log -->\n- logged\n",
    ],
    [
      "a closer on a Notes heading line",
      "## Captures\n<!--\nstill open\n## Notes -->\n- kept\n",
    ],
  ])("refuses %s and leaves the note unchanged", async (_name, note) => {
    const file = dailyNotePath(vault.path, new Date(), DEFAULT_CONFIG);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, note);
    const res = await client.request("tools/call", { name: "capture", arguments: { content: "Example idea" } });
    expect(res.result?.isError).toBe(true);
    const receipt = WRITE_TOOL_OUTPUT_SCHEMA.parse(res.result?.structuredContent);
    expect(receipt).toMatchObject({ ok: false, reason: "unsupported_edit" });
    if (!receipt.ok) expect(receipt.message.length).toBeGreaterThan(0);
    expect(readFileSync(file, "utf8")).toBe(note);
  });
});
