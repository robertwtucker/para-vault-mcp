import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { writeFileSync, mkdirSync, chmodSync } from "node:fs";
import path from "node:path";
import { loadVaultConfig, inspectVaultConfig, DEFAULT_CONFIG } from "../../src/vault/config.js";
import { makeTmpVault } from "../helpers/tmp-vault.js";

describe("loadVaultConfig", () => {
  let vault: { path: string; cleanup: () => void };
  beforeEach(() => (vault = makeTmpVault()));
  afterEach(() => vault.cleanup());

  it("returns defaults when _system/PARA-conventions.md is missing", async () => {
    const config = await loadVaultConfig(vault.path);
    expect(config).toEqual(DEFAULT_CONFIG);
  });

  it("overlays Obsidian daily-notes.json onto the loaded config", async () => {
    mkdirSync(path.join(vault.path, ".obsidian"), { recursive: true });
    writeFileSync(
      path.join(vault.path, ".obsidian/daily-notes.json"),
      JSON.stringify({ folder: "Journal", format: "YYYY/MM/DD", template: "Templates/Day" }),
    );
    const config = await loadVaultConfig(vault.path);
    expect(config.dailyNotesFolder).toBe("Journal");
    expect(config.dailyNoteFormat).toBe("yyyy/MM/dd");
    expect(config.dailyNoteTemplate).toBe("Templates/Day.md");
  });

  it("overrides defaults with values from _system/PARA-conventions.md frontmatter", async () => {
    mkdirSync(path.join(vault.path, "_system"), { recursive: true });
    writeFileSync(
      path.join(vault.path, "_system/PARA-conventions.md"),
      [
        "---",
        "capture-section: Inbox",
        "work-log-section: Done",
        "projects-folder: Projects",
        "---",
        "",
        "body ignored",
      ].join("\n"),
    );
    const config = await loadVaultConfig(vault.path);
    expect(config.captureSection).toBe("Inbox");
    expect(config.workLogSection).toBe("Done");
    expect(config.projectsFolder).toBe("Projects");
    expect(config.endOfDayCheckSection).toBe(DEFAULT_CONFIG.endOfDayCheckSection);
    expect(config.dailyNotesFolder).toBe(DEFAULT_CONFIG.dailyNotesFolder);
    expect(config.inboxFolder).toBe(DEFAULT_CONFIG.inboxFolder);
  });

  it("rejects an absolute folder path", async () => {
    mkdirSync(path.join(vault.path, "_system"), { recursive: true });
    writeFileSync(
      path.join(vault.path, "_system/PARA-conventions.md"),
      `---\nprojects-folder: /etc\n---\n`,
    );
    await expect(loadVaultConfig(vault.path)).rejects.toThrow(/must be a vault-relative path/);
  });

  it("rejects a folder path that escapes the vault via ..", async () => {
    mkdirSync(path.join(vault.path, "_system"), { recursive: true });
    writeFileSync(
      path.join(vault.path, "_system/PARA-conventions.md"),
      `---\nprojects-folder: ../escape\n---\n`,
    );
    await expect(loadVaultConfig(vault.path)).rejects.toThrow(/resolves outside vault root/);
  });

  it("throws a clear error when the config file has malformed YAML", async () => {
    mkdirSync(path.join(vault.path, "_system"), { recursive: true });
    writeFileSync(
      path.join(vault.path, "_system/PARA-conventions.md"),
      `---\n[unclosed\n---\n`,
    );
    await expect(loadVaultConfig(vault.path)).rejects.toThrow(/Failed to parse .* frontmatter/);
  });

  it("allows created and updated and ignores them", async () => {
    mkdirSync(path.join(vault.path, "_system"), { recursive: true });
    writeFileSync(
      path.join(vault.path, "_system/PARA-conventions.md"),
      `---\ncapture-section: Inbox\ncreated: 2026-12-01\nupdated: 2026-12-02\n---\n`,
    );
    const config = await loadVaultConfig(vault.path);
    expect(config.captureSection).toBe("Inbox");
    expect(config.workLogSection).toBe(DEFAULT_CONFIG.workLogSection);
  });

  it("rejects an unknown frontmatter key and names the key", async () => {
    mkdirSync(path.join(vault.path, "_system"), { recursive: true });
    writeFileSync(
      path.join(vault.path, "_system/PARA-conventions.md"),
      `---\ncapture-section: Inbox\nfuture-key: whatever\n---\n`,
    );
    await expect(loadVaultConfig(vault.path)).rejects.toThrow(/future-key/);
  });

  it("trims spaces around capture-section and work-log-section", async () => {
    mkdirSync(path.join(vault.path, "_system"), { recursive: true });
    writeFileSync(
      path.join(vault.path, "_system/PARA-conventions.md"),
      `---\ncapture-section: "  Inbox  "\nwork-log-section: "  Done  "\n---\n`,
    );
    const config = await loadVaultConfig(vault.path);
    expect(config.captureSection).toBe("Inbox");
    expect(config.workLogSection).toBe("Done");
  });

  it("accepts a # later in capture-section and work-log-section", async () => {
    mkdirSync(path.join(vault.path, "_system"), { recursive: true });
    writeFileSync(
      path.join(vault.path, "_system/PARA-conventions.md"),
      `---\ncapture-section: "Inbox #1"\nwork-log-section: "Done #today"\n---\n`,
    );
    const config = await loadVaultConfig(vault.path);
    expect(config.captureSection).toBe("Inbox #1");
    expect(config.workLogSection).toBe("Done #today");
  });

  it.each([
    ["empty string", '""'],
    ["only spaces", '"   "'],
    ["only a tab", '"\\t"'],
    ["a name that starts with #", '"#Log"'],
    ["a name that contains a line break", '"Work\\nLog"'],
    ["a name that contains a tab", '"Work\\tLog"'],
    ["a number", "1"],
    ["a list", "[Work Log]"],
    ["null", "null"],
    ["true", "true"],
  ] as const)("rejects work-log-section when it is %s", async (_label, yamlValue) => {
    mkdirSync(path.join(vault.path, "_system"), { recursive: true });
    writeFileSync(
      path.join(vault.path, "_system/PARA-conventions.md"),
      `---\nwork-log-section: ${yamlValue}\n---\n`,
    );
    await expect(loadVaultConfig(vault.path)).rejects.toThrow(
      /`work-log-section` in `_system\/PARA-conventions.md` must be a non-empty name that does not start with `#` and does not contain a line break or a tab/,
    );
  });

  it.each([
    ["empty string", '""'],
    ["only spaces", '"   "'],
    ["a name that starts with #", '"#Inbox"'],
    ["a number", "2"],
    ["true", "true"],
  ] as const)("rejects capture-section when it is %s", async (_label, yamlValue) => {
    mkdirSync(path.join(vault.path, "_system"), { recursive: true });
    writeFileSync(
      path.join(vault.path, "_system/PARA-conventions.md"),
      `---\ncapture-section: ${yamlValue}\n---\n`,
    );
    await expect(loadVaultConfig(vault.path)).rejects.toThrow(
      /`capture-section` in `_system\/PARA-conventions.md` must be a non-empty name that does not start with `#` and does not contain a line break or a tab/,
    );
  });
});

describe("inspectVaultConfig", () => {
  let vault: { path: string; cleanup: () => void };
  beforeEach(() => (vault = makeTmpVault()));
  afterEach(() => vault.cleanup());

  const conventions = () => path.join(vault.path, "_system/PARA-conventions.md");
  const writeConventions = (body: string) => {
    mkdirSync(path.join(vault.path, "_system"), { recursive: true });
    writeFileSync(conventions(), body);
  };

  it("reports defaults when the conventions file is missing", async () => {
    expect(await inspectVaultConfig(vault.path)).toEqual({ source: "defaults", config: DEFAULT_CONFIG });
  });

  it("reports the file as the source when it parses", async () => {
    writeConventions(`---\nprojects-folder: Projects\n---\n`);
    const result = await inspectVaultConfig(vault.path);
    expect(result.source).toBe("file");
    expect(result.source === "file" && result.config.projectsFolder).toBe("Projects");
  });

  it("reports a parse error instead of throwing", async () => {
    writeConventions(`---\nprojects-folder: [unclosed\n---\n`);
    const result = await inspectVaultConfig(vault.path);
    expect(result.source).toBe("error");
    expect(result.source === "error" && result.error).toMatch(
      /Failed to parse _system\/PARA-conventions.md frontmatter/,
    );
  });

  it("reports a folder that escapes the vault as an error", async () => {
    writeConventions(`---\nprojects-folder: ../outside\n---\n`);
    const result = await inspectVaultConfig(vault.path);
    expect(result.source === "error" && result.error).toMatch(/resolves outside vault root/);
  });

  it("reports a spaces-only work-log-section as an error", async () => {
    writeConventions(`---\nwork-log-section: "   "\n---\n`);
    const result = await inspectVaultConfig(vault.path);
    expect(result.source).toBe("error");
    expect(result.source === "error" && result.error).toMatch(
      /`work-log-section` in `_system\/PARA-conventions.md` must be a non-empty name/,
    );
  });

  it("reports an unknown key as an error that names the key", async () => {
    writeConventions(`---\nnot-a-conventions-key: Inbox\n---\n`);
    const result = await inspectVaultConfig(vault.path);
    expect(result.source).toBe("error");
    expect(result.source === "error" && result.error).toMatch(/not-a-conventions-key/);
  });

  it("treats _system being a file (ENOTDIR) as absent", async () => {
    writeFileSync(path.join(vault.path, "_system"), "not a folder");
    expect((await inspectVaultConfig(vault.path)).source).toBe("defaults");
  });

  it.skipIf(process.getuid?.() === 0)("reports an unreadable conventions file as an error", async () => {
    writeConventions(`---\ncapture-section: Inbox\n---\n`);
    chmodSync(conventions(), 0o000);
    try {
      const result = await inspectVaultConfig(vault.path);
      expect(result.source).toBe("error");
      expect(result.source === "error" && result.error).toMatch(/Failed to read _system\/PARA-conventions.md/);
      await expect(loadVaultConfig(vault.path)).rejects.toThrow(/Failed to read _system\/PARA-conventions.md/);
    } finally {
      chmodSync(conventions(), 0o644);
    }
  });
});
