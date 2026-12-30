import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { captureTool } from "../../src/tools/capture.js";
import { WRITE_TOOL_OUTPUT_SCHEMA } from "../../src/tools/receipt.js";
import { DEFAULT_CONFIG } from "../../src/vault/config.js";
import { makeTmpVault } from "../helpers/tmp-vault.js";
import { dailyNotePath } from "../../src/vault/daily.js";
import { connectClient } from "../helpers/in-memory-client.js";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

describe("captureTool", () => {
  let vault: { path: string; cleanup: () => void };
  beforeEach(() => (vault = makeTmpVault()));
  afterEach(() => vault.cleanup());

  it("appends to the Captures section with auto-bullet", async () => {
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
    ["an empty section", "## Captures\n\n## Work Log\n", "## Captures\n\n- two\n## Work Log\n"],
    ["an empty section with no blank line", "## Captures\n## Work Log\n", "## Captures\n- two\n## Work Log\n"],
    ["an empty last section", "# Day\n## Captures\n", "# Day\n## Captures\n\n- two"],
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
      "# Day\r\n## Captures\r\n\n- two\r\n## Work Log\n",
    );
    expect((await captureTo("# Day\n## Captures\r\n\r\n## Work Log\r\n", "two")).text).toBe(
      "# Day\n## Captures\r\n\r\n- two\n## Work Log\r\n",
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

  it.each([
    [
      "an empty section",
      "## Captures (today)\n\n## Work Log\n",
      "## Captures (today)\n\n- one\n## Work Log\n",
    ],
    ["a closing mark", "## Captures ##\n\n## Work Log\n", "## Captures ##\n\n- one\n## Work Log\n"],
    ["a tag", "## Captures #inbox\n\n## Work Log\n", "## Captures #inbox\n\n- one\n## Work Log\n"],
    ["a colon", "## Captures: ideas\n\n## Work Log\n", "## Captures: ideas\n\n- one\n## Work Log\n"],
    ["a hyphen", "## Captures- ideas\n\n## Work Log\n", "## Captures- ideas\n\n- one\n## Work Log\n"],
    [
      "a hyphen, in a section with an entry",
      "## Captures- ideas\n- old\n\n## Work Log\n",
      "## Captures- ideas\n- one\n- old\n\n## Work Log\n",
    ],
    ["a star", "## Captures* ideas\n\n## Work Log\n", "## Captures* ideas\n\n- one\n## Work Log\n"],
    [
      "three marks and a subheading",
      "## Captures### ideas\n\n### Sub\n",
      "## Captures### ideas\n\n- one\n### Sub\n",
    ],
    ["a longer word", "## CapturesOld\n\n## Work Log\n", "## CapturesOld\n\n- one\n## Work Log\n"],
    [
      "no blank line before the next heading",
      "## Captures (today)\n## Work Log\n",
      "## Captures (today)\n- one\n## Work Log\n",
    ],
    [
      "only a paragraph",
      "## Captures (today)\nSome text.\n\n## Work Log\n",
      "## Captures (today)\n- one\nSome text.\n\n## Work Log\n",
    ],
    [
      "only a comment",
      "## Captures (today)\n<!-- ideas -->\n\n## Work Log\n",
      "## Captures (today)\n<!-- ideas -->\n\n- one\n## Work Log\n",
    ],
    ["the last line of the note", "# Day\n## Captures (today)\n", "# Day\n## Captures (today)\n\n- one"],
    ["no final line break", "# Day\n## Captures (today)", "# Day\n## Captures (today)\n- one"],
    [
      "a sentence with the section name before the heading",
      "Notes go under ## Captures every day.\n\n## Captures\n",
      "Notes go under ## Captures every day.\n\n- one\n## Captures\n",
    ],
  ])("keeps the heading line whole when text follows the name: %s", async (_name, before, after) => {
    const second = after.replace("- one", "- two\n- one");
    for (const eol of ["\n", "\r\n"]) {
      const first = (await captureTo(before.replaceAll("\n", eol), "one")).text;
      expect(first).toBe(after.replaceAll("\n", eol));
      expect((await captureTo(first, "two")).text).toBe(second.replaceAll("\n", eol));
    }
  });

  it("keeps a template's heading with text after the name in a new note", async () => {
    writeFileSync(
      path.join(vault.path, DEFAULT_CONFIG.dailyNoteTemplate),
      "# {{date:YYYY-MM-DD}}\n\n## Captures (today)\n\n## Work Log\n",
    );
    const res = await client.request("tools/call", { name: "capture", arguments: { content: "one" } });
    expect(res.result?.structuredContent).toMatchObject({ ok: true, createdDailyNote: true });
    const text = readFileSync(dailyNotePath(vault.path, new Date(), DEFAULT_CONFIG), "utf8");
    expect(text).toMatch(/^# \d{4}-\d{2}-\d{2}\n\n## Captures \(today\)\n\n- one\n## Work Log\n$/);
  });
});
