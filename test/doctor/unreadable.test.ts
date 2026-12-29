import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { chmodSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import {
  checkDailyNotes,
  checkInbox,
  checkObsidianDailyNotes,
  checkProjects,
  checkTemplate,
} from "../../src/doctor/checks.js";
import { runDoctor } from "../../src/doctor/run.js";
import { DEFAULT_CONFIG } from "../../src/vault/config.js";
import { makeTmpVault } from "../helpers/tmp-vault.js";

const NOW = new Date(2026, 11, 14);
const asRoot = process.getuid?.() === 0;

// Permission failures (EACCES, or EPERM from macOS privacy controls on iCloud
// and Documents vaults) must produce a report line with a permissions fix —
// never a crash, and never a "missing" diagnosis whose fix is to create it.
describe.skipIf(asRoot)("doctor on unreadable paths", () => {
  let vault: { path: string; cleanup: () => void };
  const locked: string[] = [];
  beforeEach(() => (vault = makeTmpVault()));
  afterEach(() => {
    for (const p of locked.splice(0)) chmodSync(p, 0o755);
    vault.cleanup();
  });

  const at = (rel: string) => path.join(vault.path, rel);
  const lock = (rel: string) => {
    chmodSync(at(rel), 0o000);
    locked.push(at(rel));
  };

  it("fails an unreadable projects folder with a permissions fix instead of crashing", async () => {
    lock("1-Projects");
    const results = await checkProjects(vault.path, DEFAULT_CONFIG);
    expect(results[0]!.status).toBe("fail");
    expect(results[0]!.label).toMatch(/^projects folder 1-Projects could not be read: EACCES: permission denied/);
    expect(results[0]!.fix).toMatch(/permission/i);
  });

  it("keeps the full report when the projects folder is unreadable", async () => {
    lock("1-Projects");
    const results = await runDoctor({ vaultPathRaw: vault.path, nodeVersion: "22.0.0", now: NOW });
    expect(results.some((r) => /Templates\/Daily Note.md/.test(r.label))).toBe(true);
    expect(results.some((r) => /inbox/.test(r.label))).toBe(true);
  });

  it("does not call a daily-notes folder under an unreadable parent missing", async () => {
    mkdirSync(at("0-Inbox/Daily"), { recursive: true });
    lock("0-Inbox");
    const results = await checkDailyNotes(vault.path, DEFAULT_CONFIG, NOW);
    expect(results[0]!.status).toBe("fail");
    expect(results[0]!.label).not.toMatch(/create it on first write/);
    expect(results[0]!.fix).toMatch(/permission/i);
  });

  it("warns that an inbox under an unreadable path could not be checked", async () => {
    mkdirSync(at("0-Inbox/sub"), { recursive: true });
    const config = { ...DEFAULT_CONFIG, inboxFolder: "0-Inbox/sub" };
    lock("0-Inbox");
    const result = await checkInbox(vault.path, config);
    expect(result.status).toBe("warn");
    expect(result.label).toMatch(/permission/i);
  });

  it("gives an unreadable template a permissions fix, not 'create'", async () => {
    lock("Templates/Daily Note.md");
    const results = await checkTemplate(vault.path, DEFAULT_CONFIG);
    expect(results[0]!.status).toBe("fail");
    expect(results[0]!.fix).toMatch(/permission/i);
    expect(results[0]!.fix).not.toMatch(/^create/);
  });

  it("gives an unreadable conventions file a permissions fix, not 'remove it'", async () => {
    mkdirSync(at("_system"));
    writeFileSync(at("_system/PARA-conventions.md"), "---\ncapture-section: Inbox\n---\n");
    lock("_system/PARA-conventions.md");
    const results = await runDoctor({ vaultPathRaw: vault.path, nodeVersion: "22.0.0", now: NOW });
    const conventions = results.find((r) => /PARA-conventions/.test(r.label) && r.status === "fail")!;
    expect(conventions.fix).toMatch(/permission/i);
    expect(conventions.fix).not.toMatch(/remove/);
  });

  it("reports an unreadable daily-notes.json as unreadable, not absent", async () => {
    mkdirSync(at(".obsidian"));
    writeFileSync(at(".obsidian/daily-notes.json"), "{}");
    lock(".obsidian/daily-notes.json");
    const results = await checkObsidianDailyNotes(vault.path, DEFAULT_CONFIG);
    expect(results[0]!.status).toBe("info");
    expect(results[0]!.label).toMatch(/could not read/);
  });
});

describe("checkProjects fix line", () => {
  let vault: { path: string; cleanup: () => void };
  beforeEach(() => (vault = makeTmpVault()));
  afterEach(() => vault.cleanup());

  it("tells the user to move a file that sits where the projects folder should be", async () => {
    rmSync(path.join(vault.path, "1-Projects"), { recursive: true });
    writeFileSync(path.join(vault.path, "1-Projects"), "");
    const results = await checkProjects(vault.path, DEFAULT_CONFIG);
    expect(results[0]!.fix).toMatch(/remove or rename the file/);
  });
});
