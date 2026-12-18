import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { dailyReviewStatusTool } from "../../src/tools/daily-review-status.js";
import { DEFAULT_CONFIG } from "../../src/vault/config.js";
import { makeTmpVault } from "../helpers/tmp-vault.js";
import { ensureDailyNote } from "../../src/vault/daily.js";
import { writeFileSync, mkdirSync } from "node:fs";
import path from "node:path";

describe("dailyReviewStatusTool", () => {
  let vault: { path: string; cleanup: () => void };
  beforeEach(() => (vault = makeTmpVault()));
  afterEach(() => vault.cleanup());

  it("reports dailyNoteExists=false before today's note is created", async () => {
    const result = await dailyReviewStatusTool.handler({}, vault.path, DEFAULT_CONFIG);
    const status = JSON.parse(result.content[0]!.text);
    expect(status.dailyNoteExists).toBe(false);
  });

  it("reports dailyNoteExists=true after the note is created and includes inbox count", async () => {
    await ensureDailyNote(vault.path, new Date(), DEFAULT_CONFIG);
    mkdirSync(path.join(vault.path, "0-Inbox"), { recursive: true });
    writeFileSync(path.join(vault.path, "0-Inbox/some-capture.md"), "");
    const result = await dailyReviewStatusTool.handler({}, vault.path, DEFAULT_CONFIG);
    const status = JSON.parse(result.content[0]!.text);
    expect(status.dailyNoteExists).toBe(true);
    expect(status.inboxItemCount).toBe(1);
  });

  it("includes endOfDayChecks parsed from the daily note when present", async () => {
    await ensureDailyNote(vault.path, new Date(), DEFAULT_CONFIG);
    const result = await dailyReviewStatusTool.handler({}, vault.path, DEFAULT_CONFIG);
    const status = JSON.parse(result.content[0]!.text);
    expect(Array.isArray(status.endOfDayChecks)).toBe(true);
    expect(status.endOfDayChecks.length).toBeGreaterThan(0);
    expect(status.endOfDayChecks[0]).toHaveProperty("label");
    expect(status.endOfDayChecks[0]).toHaveProperty("checked");
  });

  it("declares snake_case name", () => {
    expect(dailyReviewStatusTool.name).toBe("daily_review_status");
  });

  it("description advertises the new response fields", () => {
    expect(dailyReviewStatusTool.description).toMatch(/inbox/i);
    expect(dailyReviewStatusTool.description).toMatch(/prior daily note|previous daily/i);
  });

  it("returns inboxItems and previousDailyNotePath through the tool layer", async () => {
    await ensureDailyNote(vault.path, new Date(), DEFAULT_CONFIG);
    mkdirSync(path.join(vault.path, "0-Inbox"), { recursive: true });
    writeFileSync(path.join(vault.path, "0-Inbox/capture.md"), "");
    const daily = path.join(vault.path, DEFAULT_CONFIG.dailyNotesFolder);
    writeFileSync(path.join(daily, "2020-01-01.md"), "");
    const result = await dailyReviewStatusTool.handler({}, vault.path, DEFAULT_CONFIG);
    const status = JSON.parse(result.content[0]!.text);
    expect(Array.isArray(status.inboxItems)).toBe(true);
    expect(status.inboxItems[0]).toHaveProperty("name");
    expect(status.inboxItems[0]).toHaveProperty("path");
    expect(status.previousDailyNotePath).toBe("0-Inbox/Daily/2020-01-01.md");
  });

  it("returns dailyNoteBody through the tool layer when include_body=true", async () => {
    await ensureDailyNote(vault.path, new Date(), DEFAULT_CONFIG);
    const result = await dailyReviewStatusTool.handler(
      { include_body: true },
      vault.path,
      DEFAULT_CONFIG,
    );
    const status = JSON.parse(result.content[0]!.text);
    expect(status.dailyNoteBody).toBeDefined();
    expect(typeof status.dailyNoteBody.content).toBe("string");
    expect(status.dailyNoteBody.truncated).toBe(false);
    expect(typeof status.dailyNoteBody.totalBytes).toBe("number");
  });

  it("returns previousDailyNoteBody through the tool layer when include_previous_body=true", async () => {
    await ensureDailyNote(vault.path, new Date(), DEFAULT_CONFIG);
    const daily = path.join(vault.path, DEFAULT_CONFIG.dailyNotesFolder);
    writeFileSync(path.join(daily, "2020-01-01.md"), "old daily");
    const result = await dailyReviewStatusTool.handler(
      { include_previous_body: true },
      vault.path,
      DEFAULT_CONFIG,
    );
    const status = JSON.parse(result.content[0]!.text);
    expect(status.previousDailyNoteBody?.content).toBe("old daily");
  });

  it("omits both body fields when neither param is set (backward-compat)", async () => {
    await ensureDailyNote(vault.path, new Date(), DEFAULT_CONFIG);
    const result = await dailyReviewStatusTool.handler({}, vault.path, DEFAULT_CONFIG);
    const status = JSON.parse(result.content[0]!.text);
    expect(status.dailyNoteBody).toBeUndefined();
    expect(status.previousDailyNoteBody).toBeUndefined();
  });

  it("description advertises the new include_body and include_previous_body params", () => {
    expect(dailyReviewStatusTool.description).toMatch(/include_body/);
    expect(dailyReviewStatusTool.description).toMatch(/include_previous_body/);
  });

  describe("include_conventions_body", () => {
    const conv = (text: string) => {
      mkdirSync(path.join(vault.path, "_system"), { recursive: true });
      writeFileSync(path.join(vault.path, "_system/PARA-conventions.md"), text);
    };
    const call = async (args: { include_conventions_body?: boolean }) =>
      JSON.parse((await dailyReviewStatusTool.handler(args, vault.path, DEFAULT_CONFIG)).content[0]!.text);

    it("omits conventionsBody by default", async () => {
      conv("---\na: 1\n---\n## Daily review\n- x\n");
      expect("conventionsBody" in (await call({}))).toBe(false);
    });

    it("includes conventionsBody when requested", async () => {
      conv("---\na: 1\n---\n## Daily review\n- x\n");
      const status = await call({ include_conventions_body: true });
      expect(status.conventionsBody.content).toContain("## Daily review");
    });

    it("omits conventionsBody when the file is absent even if requested", async () => {
      expect("conventionsBody" in (await call({ include_conventions_body: true }))).toBe(false);
    });

    it("reflects edits between calls", async () => {
      conv("## Daily review\n- old\n");
      await call({ include_conventions_body: true });
      conv("## Daily review\n- new\n");
      const second = await call({ include_conventions_body: true });
      expect(second.conventionsBody.content).toBe("## Daily review\n- new\n");
    });
  });
});
