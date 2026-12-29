import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { logWorkTool } from "../../src/tools/log-work.js";
import { WRITE_TOOL_OUTPUT_SCHEMA } from "../../src/tools/receipt.js";
import { DEFAULT_CONFIG } from "../../src/vault/config.js";
import { makeTmpVault } from "../helpers/tmp-vault.js";
import { dailyNotePath } from "../../src/vault/daily.js";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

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
