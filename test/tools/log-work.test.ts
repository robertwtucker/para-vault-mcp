import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { logWorkTool } from "../../src/tools/log-work.js";
import { WRITE_TOOL_OUTPUT_SCHEMA } from "../../src/tools/receipt.js";
import { DEFAULT_CONFIG } from "../../src/vault/config.js";
import { makeTmpVault } from "../helpers/tmp-vault.js";
import { dailyNotePath } from "../../src/vault/daily.js";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { connectClient } from "../helpers/in-memory-client.js";

describe("logWorkTool", () => {
  let vault: { path: string; cleanup: () => void };
  beforeEach(() => (vault = makeTmpVault()));
  afterEach(() => vault.cleanup());

  it("appends to the Work Log section with auto-bullet", async () => {
    const result = await logWorkTool.handler(
      { content: "Reviewed PRs and merged 3" },
      vault.path,
      DEFAULT_CONFIG,
    );
    const receipt = JSON.parse(result.content[0]!.text);
    expect(receipt).toEqual(result.structuredContent);
    expect(WRITE_TOOL_OUTPUT_SCHEMA.parse(receipt).ok).toBe(true);
    expect(receipt.section).toBe("Work Log");
    expect(receipt.position).toBe("append");
    expect(receipt.line).toBe("- Reviewed PRs and merged 3");
    expect(receipt.createdDailyNote).toBe(true);
    expect(receipt.path).toBe(
      path.relative(vault.path, dailyNotePath(vault.path, new Date(), DEFAULT_CONFIG)).split(path.sep).join("/"),
    );
    const file = dailyNotePath(vault.path, new Date(), DEFAULT_CONFIG);
    const text = readFileSync(file, "utf8");
    const wlIdx = text.indexOf("## Work Log");
    expect(text.slice(wlIdx)).toContain("- Reviewed PRs and merged 3");
  });

  it("does not double-prefix when content already starts with '- '", async () => {
    await logWorkTool.handler({ content: "- already a bullet" }, vault.path, DEFAULT_CONFIG);
    const file = dailyNotePath(vault.path, new Date(), DEFAULT_CONFIG);
    const text = readFileSync(file, "utf8");
    expect(text).toContain("- already a bullet");
    expect(text).not.toContain("- - already a bullet");
  });

  it("rejects content over 8KB", async () => {
    const huge = "x".repeat(9000);
    const result = await logWorkTool.handler({ content: huge }, vault.path, DEFAULT_CONFIG);
    expect(result.isError).toBe(true);
    const refusal = JSON.parse(result.content[0]!.text);
    expect(refusal).toEqual(result.structuredContent);
    expect(WRITE_TOOL_OUTPUT_SCHEMA.parse(refusal)).toMatchObject({
      ok: false,
      reason: "too_large",
      limitBytes: 8192,
    });
    expect(existsSync(dailyNotePath(vault.path, new Date(), DEFAULT_CONFIG))).toBe(false);
  });

  it("declares snake_case name", () => {
    expect(logWorkTool.name).toBe("log_work");
  });
});

describe("log_work line endings over tools/call", () => {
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

  const logTo = async (note: string, content: string) => {
    const file = dailyNotePath(vault.path, new Date(), DEFAULT_CONFIG);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, note);
    const res = await client.request("tools/call", { name: "log_work", arguments: { content } });
    const receipt = WRITE_TOOL_OUTPUT_SCHEMA.parse(res.result?.structuredContent);
    expect(receipt.ok).toBe(true);
    return { receipt, text: readFileSync(file, "utf8") };
  };

  it.each([
    [
      "a section before another one",
      "# Day\n\n## Work Log\n- one\n\n## Notes\n- n\n",
      "# Day\n\n## Work Log\n- one\n- two\n\n## Notes\n- n\n",
    ],
    ["no blank line before the next heading", "## Work Log\n- one\n## Notes\n", "## Work Log\n- one\n- two\n\n## Notes\n"],
    [
      "several blank lines before the next heading",
      "## Work Log\n- one\n\n\n\n## Notes\n",
      "## Work Log\n- one\n- two\n\n\n\n## Notes\n",
    ],
    [
      "blank lines that hold spaces or tabs",
      "## Work Log\n- one\n  \n\t\n## Notes\n",
      "## Work Log\n- one\n- two\n  \n\t\n## Notes\n",
    ],
    [
      "trailing spaces before several blank lines",
      "## Work Log\n- one  \n\n\n## Notes\n",
      "## Work Log\n- one  \n- two\n\n\n## Notes\n",
    ],
    [
      "a line separator before several blank lines",
      "## Work Log\n- one\u2028\n\n\n## Notes\n",
      "## Work Log\n- one\u2028\n- two\n\n\n## Notes\n",
    ],
    ["an empty section with several blank lines", "## Work Log\n\n\n## Notes\n", "## Work Log\n- two\n\n\n## Notes\n"],
    ["several blank lines at the end of the note", "## Work Log\n- one\n\n\n", "## Work Log\n- one\n- two\n\n\n"],
    ["an empty section", "## Work Log\n\n## Notes\n", "## Work Log\n- two\n\n## Notes\n"],
    [
      "an empty checkbox with a trailing space",
      "## Work Log\n- [ ] \n\n## Notes\n",
      "## Work Log\n- [ ] \n- two\n\n## Notes\n",
    ],
    ["an empty list mark with a trailing space", "## Work Log\n- \n\n## Notes\n", "## Work Log\n- \n- two\n\n## Notes\n"],
    [
      "an empty section whose heading ends in a space",
      "## Work Log \n\n## Notes\n",
      "## Work Log \n- two\n\n## Notes\n",
    ],
    ["the last section", "## Work Log\n- one\n", "## Work Log\n- one\n- two\n\n"],
    ["the last section, with a blank line after it", "## Work Log\n- one\n\n", "## Work Log\n- one\n- two\n\n"],
    ["no final line break", "# Day\n## Work Log\n- one", "# Day\n## Work Log\n- one\n- two\n\n"],
    [
      "trailing spaces and no final line break",
      "# Day\n## Work Log\n- one  ",
      "# Day\n## Work Log\n- one  \n- two\n\n",
    ],
    ["no Work Log section", "# Day\n", "# Day\n\n## Work Log\n- two\n"],
    ["no Work Log section and no final line break", "# Day\ntext", "# Day\ntext\n\n## Work Log\n- two\n"],
  ])("keeps blank lines and the note's line ending: %s", async (_name, before, after) => {
    expect((await logTo(before, "two")).text).toBe(after);
    expect((await logTo(before.replaceAll("\n", "\r\n"), "two")).text).toBe(after.replaceAll("\n", "\r\n"));
  });

  it("keeps each existing line ending in a note that mixes them", async () => {
    expect((await logTo("# Day\r\n## Work Log\r\n- one\n\r\n## Notes\n", "two")).text).toBe(
      "# Day\r\n## Work Log\r\n- one\n- two\r\n\r\n## Notes\n",
    );
    expect((await logTo("# Day\n## Work Log\n- one\r\n\n## Notes\r\n", "two")).text).toBe(
      "# Day\n## Work Log\n- one\r\n- two\n\n## Notes\r\n",
    );
    expect((await logTo("# Day\r\n## Work Log\r\n- one\r\n\n## Notes\r\n", "two")).text).toBe(
      "# Day\r\n## Work Log\r\n- one\r\n- two\r\n\n## Notes\r\n",
    );
    expect((await logTo("# Day\r\n## Work Log\r\n- one\r\n\n\r\n\n## Notes\r\n", "two")).text).toBe(
      "# Day\r\n## Work Log\r\n- one\r\n- two\r\n\n\r\n\n## Notes\r\n",
    );
  });

  it.each(["two\n  - detail", "two\r\n  - detail"])(
    "writes %j with CRLF in a CRLF note, and returns the line it wrote",
    async (content) => {
      const { receipt, text } = await logTo("## Work Log\r\n- one\r\n\r\n## Notes\r\n", content);
      expect(text).toBe("## Work Log\r\n- one\r\n- two\r\n  - detail\r\n\r\n## Notes\r\n");
      const line = "- two\r\n  - detail";
      expect(receipt).toMatchObject({ line, bytes: Buffer.byteLength(line) });
    },
  );

  it.each(["two\n  - detail", "two\r\n  - detail"])(
    "writes %j with LF in an LF note, and returns the line it wrote",
    async (content) => {
      const { receipt, text } = await logTo("## Work Log\n- one\n\n## Notes\n", content);
      expect(text).toBe("## Work Log\n- one\n- two\n  - detail\n\n## Notes\n");
      expect(text.includes("\r")).toBe(false);
      const line = "- two\n  - detail";
      expect(receipt).toMatchObject({ line, bytes: Buffer.byteLength(line) });
    },
  );

  it("keeps a mixed note's write when content has CRLF", async () => {
    const crlfFirst = await logTo("# Day\r\n## Work Log\r\n- one\n\r\n## Notes\n", "two\r\n  - detail");
    expect(crlfFirst.text).toBe("# Day\r\n## Work Log\r\n- one\n- two\r\n  - detail\r\n\r\n## Notes\n");
    expect(crlfFirst.receipt).toMatchObject({
      line: "- two\r\n  - detail",
      bytes: Buffer.byteLength("- two\r\n  - detail"),
    });

    const lfFirst = await logTo("# Day\n## Work Log\n- one\r\n\n## Notes\r\n", "two\r\n  - detail");
    expect(lfFirst.text).toBe("# Day\n## Work Log\n- one\r\n- two\r\n  - detail\n\n## Notes\r\n");
    expect(lfFirst.receipt).toMatchObject({
      line: "- two\r\n  - detail",
      bytes: Buffer.byteLength("- two\r\n  - detail"),
    });
  });
});
