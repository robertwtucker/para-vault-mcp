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

  it("passes settings that match the server's", async () => {
    writeObsidian("daily-notes.json", JSON.stringify({ folder: "0-Inbox/Daily", template: "Templates/Daily Note" }));
    expect(await statuses()).toEqual(["pass"]);
  });

  it("normalizes slashes, an empty format, and a .md template suffix", async () => {
    writeObsidian(
      "daily-notes.json",
      JSON.stringify({ folder: "/0-Inbox/Daily/", format: "", template: "Templates/Daily Note.md" }),
    );
    expect(await statuses()).toEqual(["pass"]);
  });

  it("normalizes a template with a trailing slash or ./ prefix before adding .md", async () => {
    writeObsidian("daily-notes.json", JSON.stringify({ folder: "0-Inbox/Daily", template: "Templates/Daily Note/" }));
    expect(await statuses()).toEqual(["pass"]);
    writeObsidian("daily-notes.json", JSON.stringify({ folder: "./0-Inbox/Daily", template: "./Templates/Daily Note" }));
    expect(await statuses()).toEqual(["pass"]);
  });

  it("warns once per mismatched setting, showing Obsidian's value", async () => {
    writeObsidian("daily-notes.json", JSON.stringify({ folder: "Journal", format: "YYYY/MM/DD", template: "tpl/Day" }));
    const results = await checkObsidianDailyNotes(vault.path, DEFAULT_CONFIG);
    expect(results.map((r) => r.status)).toEqual(["warn", "warn", "warn"]);
    const labels = results.map((r) => r.label).join("\n");
    expect(labels).toContain("Journal");
    expect(labels).toContain("YYYY/MM/DD");
    expect(labels).toContain("tpl/Day.md");
  });

  it("treats an empty folder as the vault root", async () => {
    writeObsidian("daily-notes.json", JSON.stringify({ folder: "" }));
    expect(await statuses()).toEqual(["warn"]);
  });

  it("reports info when daily-notes.json is not valid JSON", async () => {
    writeObsidian("daily-notes.json", "{not json");
    expect(await statuses()).toEqual(["info"]);
  });

  it("warns when Periodic Notes is enabled", async () => {
    writeObsidian("daily-notes.json", JSON.stringify({ folder: "0-Inbox/Daily" }));
    writeObsidian("community-plugins.json", JSON.stringify(["dataview", "periodic-notes"]));
    const results = await checkObsidianDailyNotes(vault.path, DEFAULT_CONFIG);
    expect(results).toContainEqual(expect.objectContaining({ status: "warn", label: expect.stringMatching(/Periodic Notes/) }));
  });

  it("skips only the folder comparison when config is unknown", async () => {
    writeObsidian("daily-notes.json", JSON.stringify({ folder: "Journal", format: "YYYY/MM/DD" }));
    const results = await checkObsidianDailyNotes(vault.path, undefined);
    expect(results.map((r) => r.status).sort()).toEqual(["skip", "warn"]);
    expect(results.find((r) => r.status === "warn")!.label).toContain("YYYY/MM/DD");
  });

  it("runs as part of the doctor between the template and inbox checks", async () => {
    writeObsidian("daily-notes.json", JSON.stringify({ folder: "Journal" }));
    const labels = (await runDoctor({ vaultPathRaw: vault.path, nodeVersion: "22.0.0", now: new Date() })).map(
      (r) => r.label,
    );
    const obsidian = labels.findIndex((l) => l.includes("Journal"));
    expect(obsidian).toBeGreaterThan(labels.findIndex((l) => l.includes("Templates/Daily Note.md")));
    expect(obsidian).toBeLessThan(labels.findIndex((l) => l.includes("inbox")));
  });
});
