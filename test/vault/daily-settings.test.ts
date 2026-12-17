import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { DEFAULT_CONFIG } from "../../src/vault/config.js";
import {
  applyDailyNoteSettings,
  resolveDailyNoteSettings,
} from "../../src/vault/daily-settings.js";
import { makeTmpVault } from "../helpers/tmp-vault.js";

describe("resolveDailyNoteSettings", () => {
  let vault: { path: string; cleanup: () => void };
  beforeEach(() => (vault = makeTmpVault()));
  afterEach(() => vault.cleanup());

  const writeObsidian = (file: string, content: string) => {
    mkdirSync(path.join(vault.path, ".obsidian"), { recursive: true });
    writeFileSync(path.join(vault.path, ".obsidian", file), content);
  };

  it("falls back to conventions defaults when daily-notes.json is absent", async () => {
    const resolved = await resolveDailyNoteSettings(vault.path, DEFAULT_CONFIG);
    expect(resolved.source).toBe("fallback");
    expect(resolved.folder).toBe("0-Inbox/Daily");
    expect(resolved.momentFormat).toBe("YYYY-MM-DD");
    expect(resolved.dateFnsFormat).toBe("yyyy-MM-dd");
    expect(resolved.template).toBe("Templates/Daily Note.md");
  });

  it("reads folder, format, and template from daily-notes.json", async () => {
    writeObsidian(
      "daily-notes.json",
      JSON.stringify({ folder: "Journal", format: "YYYY/MM/DD", template: "tpl/Day" }),
    );
    const resolved = await resolveDailyNoteSettings(vault.path, DEFAULT_CONFIG);
    expect(resolved.source).toBe("obsidian");
    expect(resolved.folder).toBe("Journal");
    expect(resolved.momentFormat).toBe("YYYY/MM/DD");
    expect(resolved.dateFnsFormat).toBe("yyyy/MM/dd");
    expect(resolved.template).toBe("tpl/Day.md");
  });

  it("lets Obsidian folder win over daily-notes-folder in conventions", async () => {
    writeObsidian("daily-notes.json", JSON.stringify({ folder: "FromObsidian" }));
    const config = { ...DEFAULT_CONFIG, dailyNotesFolder: "FromConventions" };
    const resolved = await resolveDailyNoteSettings(vault.path, config);
    expect(resolved.folder).toBe("FromObsidian");
    expect(resolved.conventionsFolderOverridden).toBe("FromConventions");
  });

  it("treats an empty Obsidian folder as the vault root", async () => {
    writeObsidian("daily-notes.json", JSON.stringify({ folder: "" }));
    const resolved = await resolveDailyNoteSettings(vault.path, DEFAULT_CONFIG);
    expect(resolved.folder).toBe("");
  });

  it("treats an empty template as no template", async () => {
    writeObsidian("daily-notes.json", JSON.stringify({ folder: "0-Inbox/Daily", template: "" }));
    const resolved = await resolveDailyNoteSettings(vault.path, DEFAULT_CONFIG);
    expect(resolved.template).toBe("");
  });

  it("records an error for unsupported format tokens without throwing", async () => {
    writeObsidian("daily-notes.json", JSON.stringify({ format: "YYYY-[W]ww" }));
    const resolved = await resolveDailyNoteSettings(vault.path, DEFAULT_CONFIG);
    expect(resolved.dateFnsFormat).toBeUndefined();
    expect(resolved.formatError).toMatch(/ww/);
  });

  it("falls back when the core Daily Notes plugin is disabled", async () => {
    writeObsidian("daily-notes.json", JSON.stringify({ folder: "Journal" }));
    writeObsidian("core-plugins.json", JSON.stringify({ "daily-notes": false }));
    const resolved = await resolveDailyNoteSettings(vault.path, DEFAULT_CONFIG);
    expect(resolved.source).toBe("fallback");
    expect(resolved.folder).toBe("0-Inbox/Daily");
    expect(resolved.corePluginDisabled).toBe(true);
  });

  it("detects Periodic Notes without reading its settings", async () => {
    writeObsidian("daily-notes.json", JSON.stringify({ folder: "0-Inbox/Daily" }));
    writeObsidian("community-plugins.json", JSON.stringify(["periodic-notes"]));
    const resolved = await resolveDailyNoteSettings(vault.path, DEFAULT_CONFIG);
    expect(resolved.periodicNotesEnabled).toBe(true);
    expect(resolved.source).toBe("obsidian");
  });
});

describe("applyDailyNoteSettings", () => {
  let vault: { path: string; cleanup: () => void };
  beforeEach(() => (vault = makeTmpVault()));
  afterEach(() => vault.cleanup());

  it("overlays Obsidian settings onto VaultConfig", async () => {
    mkdirSync(path.join(vault.path, ".obsidian"), { recursive: true });
    writeFileSync(
      path.join(vault.path, ".obsidian/daily-notes.json"),
      JSON.stringify({ folder: "Journal", format: "DD-MM-YYYY", template: "Templates/Day" }),
    );
    const config = await applyDailyNoteSettings(vault.path, DEFAULT_CONFIG);
    expect(config.dailyNotesFolder).toBe("Journal");
    expect(config.dailyNoteFormat).toBe("dd-MM-yyyy");
    expect(config.dailyNoteTemplate).toBe("Templates/Day.md");
  });

  it("throws when the Obsidian format is unsupported", async () => {
    mkdirSync(path.join(vault.path, ".obsidian"), { recursive: true });
    writeFileSync(
      path.join(vault.path, ".obsidian/daily-notes.json"),
      JSON.stringify({ format: "GGGG-[W]ww" }),
    );
    await expect(applyDailyNoteSettings(vault.path, DEFAULT_CONFIG)).rejects.toThrow(/ww|GGGG/);
  });

  // #97: a format whose literal text climbs out of the daily-notes folder must
  // be rejected the same way an escaping folder or template is.
  describe("format containment (#97)", () => {
    let vault: { path: string; cleanup: () => void };
    beforeEach(() => (vault = makeTmpVault()));
    afterEach(() => vault.cleanup());
    const writeObsidian = (file: string, content: string) => {
      mkdirSync(path.join(vault.path, ".obsidian"), { recursive: true });
      writeFileSync(path.join(vault.path, ".obsidian", file), content);
    };

    const formatError = async (format: string) => {
      writeObsidian("daily-notes.json", JSON.stringify({ folder: "0-Inbox/Daily", format }));
      return (await resolveDailyNoteSettings(vault.path, DEFAULT_CONFIG)).formatError;
    };

    it("rejects .. segments in plain format text", async () => {
      expect(await formatError("../../../../YYYY-MM-DD")).toMatch(/format .*outside the daily-notes folder/);
    });

    it("rejects .. segments hidden in a bracket literal", async () => {
      expect(await formatError("[../../escape/]YYYY-MM-DD")).toMatch(/outside the daily-notes folder/);
    });

    it("rejects a format that starts with a slash", async () => {
      expect(await formatError("[/tmp/]YYYY-MM-DD")).toMatch(/outside the daily-notes folder/);
    });

    it("rejects a backslash .. segment, which is traversal on Windows", async () => {
      expect(await formatError("[..\\]YYYY-MM-DD")).toMatch(/outside the daily-notes folder/);
    });

    it("still allows nested folders and dots that aren't a whole segment", async () => {
      expect(await formatError("YYYY/MM/YYYY-MM-DD")).toBeUndefined();
      expect(await formatError("[..]YYYY-MM-DD")).toBeUndefined();
      expect(await formatError("YYYY.MM.DD")).toBeUndefined();
    });

    it("makes applyDailyNoteSettings refuse the escaping format", async () => {
      writeObsidian("daily-notes.json", JSON.stringify({ format: "[../../escape/]YYYY-MM-DD" }));
      await expect(applyDailyNoteSettings(vault.path, DEFAULT_CONFIG)).rejects.toThrow(/outside the daily-notes folder/);
    });
  });
});
