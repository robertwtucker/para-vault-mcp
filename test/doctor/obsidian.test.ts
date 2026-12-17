import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { checkObsidianDailyNotes } from "../../src/doctor/checks.js";
import { runDoctor } from "../../src/doctor/run.js";
import { DEFAULT_CONFIG } from "../../src/vault/config.js";
import { makeTmpVault } from "../helpers/tmp-vault.js";

describe("checkObsidianDailyNotes", () => {
  let vault: { path: string; cleanup: () => void };
  beforeEach(() => (vault = makeTmpVault()));
  afterEach(() => vault.cleanup());

  const writeObsidian = (file: string, content: string) => {
    mkdirSync(path.join(vault.path, ".obsidian"), { recursive: true });
    writeFileSync(path.join(vault.path, ".obsidian", file), content);
  };
  const statuses = async (config = DEFAULT_CONFIG as typeof DEFAULT_CONFIG | undefined) =>
    (await checkObsidianDailyNotes(vault.path, config)).map((r) => r.status);

  it("reports info when there are no Obsidian Daily Notes settings", async () => {
    expect(await statuses()).toEqual(["info"]);
  });

  it("passes when Obsidian settings are present and supported", async () => {
    writeObsidian(
      "daily-notes.json",
      JSON.stringify({ folder: "0-Inbox/Daily", template: "Templates/Daily Note" }),
    );
    expect(await statuses()).toEqual(["pass"]);
  });

  it("normalizes slashes, an empty format, and a .md template suffix", async () => {
    writeObsidian(
      "daily-notes.json",
      JSON.stringify({ folder: "/0-Inbox/Daily/", format: "", template: "Templates/Daily Note.md" }),
    );
    expect(await statuses()).toEqual(["pass"]);
  });

  it("uses a nested Obsidian format instead of warning about format drift", async () => {
    writeObsidian(
      "daily-notes.json",
      JSON.stringify({ folder: "Journal", format: "YYYY/MM/DD", template: "tpl/Day" }),
    );
    const results = await checkObsidianDailyNotes(vault.path, DEFAULT_CONFIG);
    expect(results.map((r) => r.status).sort()).toEqual(["pass", "warn"]);
    expect(results.find((r) => r.status === "pass")!.label).toContain("YYYY/MM/DD");
    expect(results.find((r) => r.status === "pass")!.label).toContain("Journal");
    expect(results.find((r) => r.status === "pass")!.label).toContain("tpl/Day.md");
    expect(results.find((r) => r.status === "warn")!.label).toMatch(/daily-notes-folder/);
  });

  it("fails an unsupported Obsidian format with a fix line", async () => {
    writeObsidian("daily-notes.json", JSON.stringify({ format: "YYYY-[W]ww" }));
    const results = await checkObsidianDailyNotes(vault.path, DEFAULT_CONFIG);
    expect(results[0]).toMatchObject({ status: "fail", fix: expect.stringMatching(/Date format/) });
    expect(results[0]!.label).toMatch(/ww/);
  });

  it("warns when conventions daily-notes-folder is overridden by Obsidian", async () => {
    writeObsidian("daily-notes.json", JSON.stringify({ folder: "" }));
    const results = await checkObsidianDailyNotes(vault.path, DEFAULT_CONFIG);
    expect(results.map((r) => r.status).sort()).toEqual(["pass", "warn"]);
    expect(results.find((r) => r.status === "warn")!.label).toMatch(/daily-notes-folder/);
  });

  it("reports info when daily-notes.json is not valid JSON", async () => {
    writeObsidian("daily-notes.json", "{not json");
    expect(await statuses()).toEqual(["info"]);
  });

  it("warns when Periodic Notes is enabled", async () => {
    writeObsidian("daily-notes.json", JSON.stringify({ folder: "0-Inbox/Daily" }));
    writeObsidian("community-plugins.json", JSON.stringify(["dataview", "periodic-notes"]));
    const results = await checkObsidianDailyNotes(vault.path, DEFAULT_CONFIG);
    expect(results).toContainEqual(
      expect.objectContaining({ status: "warn", label: expect.stringMatching(/Periodic Notes/) }),
    );
  });

  it("skips when config is unknown", async () => {
    writeObsidian("daily-notes.json", JSON.stringify({ folder: "Journal", format: "YYYY/MM/DD" }));
    const results = await checkObsidianDailyNotes(vault.path, undefined);
    expect(results.map((r) => r.status)).toEqual(["skip"]);
  });

  it("runs as part of the doctor between the template and inbox checks", async () => {
    writeObsidian("daily-notes.json", JSON.stringify({ folder: "Journal" }));
    const labels = (await runDoctor({ vaultPathRaw: vault.path, nodeVersion: "22.0.0", now: new Date() })).map(
      (r) => r.label,
    );
    const obsidian = labels.findIndex((l) => l.includes("Obsidian Daily Notes"));
    expect(obsidian).toBeGreaterThan(labels.findIndex((l) => l.includes("Templates/Daily Note.md")));
    expect(obsidian).toBeLessThan(labels.findIndex((l) => l.includes("inbox")));
  });
});

// #97: a containment failure needs a containment fix, not "use supported tokens".
describe("checkObsidianDailyNotes fix lines (#97)", () => {
  let vault: { path: string; cleanup: () => void };
  beforeEach(() => (vault = makeTmpVault()));
  afterEach(() => vault.cleanup());

  const failFix = async (settings: object) => {
    mkdirSync(path.join(vault.path, ".obsidian"), { recursive: true });
    writeFileSync(path.join(vault.path, ".obsidian/daily-notes.json"), JSON.stringify(settings));
    return (await checkObsidianDailyNotes(vault.path, DEFAULT_CONFIG)).find((r) => r.status === "fail")?.fix;
  };

  it("tells the user to keep an escaping format inside the vault", async () => {
    const fix = await failFix({ format: "[../../escape/]YYYY-MM-DD" });
    expect(fix).toMatch(/inside the vault/);
    expect(fix).not.toMatch(/moment tokens/);
  });

  it("gives an escaping folder the same containment fix", async () => {
    expect(await failFix({ folder: "../outside" })).toMatch(/inside the vault/);
  });

  it("keeps the token fix for an unsupported format token", async () => {
    expect(await failFix({ format: "YYYY-[W]ww" })).toMatch(/moment tokens/);
  });
});
