import { describe, it, expect, beforeAll, afterAll } from "vitest";
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { format } from "date-fns";
import { globbySync } from "globby";
import { parseDay, stampVault } from "../../scripts/stamp-demo-vault.js";
import { runDoctor } from "../../src/doctor/run.js";
import { exitCodeFor } from "../../src/doctor/report.js";
import { loadVaultConfig, type VaultConfig } from "../../src/vault/config.js";
import { findProjects } from "../../src/vault/projects.js";
import { resolveDailyNoteSettings } from "../../src/vault/daily-settings.js";
import { appendToSection } from "../../src/vault/daily.js";
import { parseFrontmatter } from "../../src/vault/frontmatter.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const SRC = path.resolve(here, "../../examples/demo-vault");
const TEMPLATE = "Templates/Daily Note.md";
const TEMPLATES = ["Area", "Idea", "Meeting", "Project", "Resource"];
const T = parseDay("2027-01-06");

let tmp: string;
let VAULT: string;
let cfg: VaultConfig;

const allFiles = (dir: string) => globbySync("**/*", { cwd: dir, dot: true, onlyFiles: true }).sort();
const read = (rel: string) => readFileSync(path.join(VAULT, rel), "utf8");

beforeAll(async () => {
  tmp = mkdtempSync(path.join(os.tmpdir(), "demo-vault-"));
  VAULT = path.join(tmp, "Waypoint Demo Vault");
  await stampVault(SRC, VAULT, { today: T });
  cfg = await loadVaultConfig(VAULT);
});

afterAll(() => rmSync(tmp, { recursive: true, force: true }));

describe("examples/demo-vault, stamped for 2027-01-06", () => {
  it("leaves no unstamped tokens in paths or contents", () => {
    for (const rel of allFiles(VAULT)) {
      expect(rel).not.toMatch(/\{\{(back|ahead):/);
      expect(read(rel), rel).not.toMatch(/\{\{(back|ahead):/);
    }
  });

  // The zip carries no UTF-8 name flag (macOS zip can't set it, Info-ZIP doesn't
  // by default), so a non-ASCII name arrives garbled in Windows' extractor.
  it("keeps every file name ASCII so any unzip tool reads it", () => {
    for (const rel of allFiles(VAULT)) expect(rel).toMatch(/^[\x20-\x7e]+$/);
  });

  // The release copy is stamped for any day of the year, so the prose can't
  // name a month, weekday or season that the tokens don't produce.
  it("names no calendar month, weekday or holiday in the source prose", () => {
    const calendar =
      /\b(January|February|March|April|May|June|July|August|September|October|November|December|Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday|new year|holidays?|Christmas|quarter)\b/i;
    for (const rel of allFiles(SRC)) {
      const prose = readFileSync(path.join(SRC, rel), "utf8").replace(/\{\{[^}]*\}\}/g, "");
      expect(prose.match(calendar)?.[0], rel).toBeUndefined();
    }
  });

  it("passes doctor with no warnings", async () => {
    const r = await runDoctor({ vaultPathRaw: VAULT, nodeVersion: "22.0.0", now: T });
    expect(r.filter((x) => x.status === "warn").map((x) => x.label)).toEqual([]);
    expect(exitCodeFor(r)).toBe(0);
  });

  it("has three active projects, each with a next action", async () => {
    const { projects } = await findProjects(VAULT, cfg, { status: "active", now: T });
    expect(projects.map((p) => p.name).sort()).toEqual([
      "Maps API Migration Spike",
      "Offline Mode Spec",
      "Route Insights Launch Brief",
    ]);
    for (const p of projects) expect(p.nextAction).toBeTruthy();
  });

  it("pins the role-specific facts", async () => {
    const { projects } = await findProjects(VAULT, cfg, { status: "active", now: T });
    const by = Object.fromEntries(projects.map((p) => [p.name, p]));
    expect(by["Offline Mode Spec"]?.nextAction).toBe(
      "Nudge Dana for her review of the offline mode spec",
    );
    expect(by["Route Insights Launch Brief"]?.nextAction).toBe(
      "Draft the positioning section of the launch brief",
    );
    expect(by["Maps API Migration Spike"]?.nextAction).toBe(
      "Find out whether batch geocoding stays under the new API's rate limit",
    );
    expect(read("1-Projects/Offline Mode Spec/_project.md")).toContain(
      "- [ ] Spec review sign-off → waiting on Dana (Support lead)",
    );
    expect(by["Route Insights Launch Brief"]?.due).toBe("2027-01-08");
    expect(read("1-Projects/Maps API Migration Spike/_project.md")).toMatch(/^## Open question$/m);
    expect(read("_system/PARA-conventions.md")).toContain(
      "copy `Templates/Project.md` to `1-Projects/<Name>/_project.md`, put the project name in its heading",
    );
    // The server's tools can't create files; an agent with only these tools
    // must hand the steps to the user, not write the template elsewhere.
    expect(read("_system/PARA-conventions.md")).toContain(
      "If you can't write files, give the user these steps instead of writing the template anywhere else.",
    );
  });

  it("has five weekday daily notes, back:4 through back:0, with matching weekday headers", () => {
    const names = readdirSync(path.join(VAULT, "0-Inbox/Daily")).sort();
    expect(names).toEqual([
      "2026-12-17.md",
      "2026-12-18.md",
      "2026-12-21.md",
      "2026-12-22.md",
      "2026-12-23.md",
    ]);
    for (const name of names) {
      const date = name.replace(/\.md$/, "");
      const h1 = read(`0-Inbox/Daily/${name}`).match(/^# (.+)$/m)?.[1];
      expect(h1).toBe(`${date} — ${format(parseDay(date), "EEEE")}`);
    }
  });

  it("puts something in every PARA folder and the inbox", () => {
    for (const folder of ["2-Areas", "3-Resources", "4-Archive"]) {
      expect(allFiles(path.join(VAULT, folder)).length, folder).toBeGreaterThan(0);
    }
    const inbox = allFiles(path.join(VAULT, "0-Inbox")).filter((f) => !f.startsWith("Daily/"));
    expect(inbox.length).toBeGreaterThan(0);
  });

  it("ships daily-notes.json that the server resolves to the conventions defaults", async () => {
    const s = await resolveDailyNoteSettings(VAULT, cfg);
    expect([s.source, s.folder, s.template, s.momentFormat]).toEqual([
      "obsidian",
      "0-Inbox/Daily",
      "Templates/Daily Note.md",
      "YYYY-MM-DD",
    ]);
  });

  // Opening the source folder in Obsidian writes workspace.json and others, and
  // rewrites app.json whenever a setting changes; only these exact files may
  // ship (#121). app.json sends new notes to the inbox, where the daily review
  // looks, instead of the vault root.
  it("ships only the exact app.json, daily-notes.json and templates.json in the source's .obsidian folder", () => {
    const dir = path.join(SRC, ".obsidian");
    expect(readdirSync(dir).sort()).toEqual(["app.json", "daily-notes.json", "templates.json"]);
    expect(JSON.parse(readFileSync(path.join(dir, "app.json"), "utf8"))).toEqual({
      newFileLocation: "folder",
      newFileFolderPath: "0-Inbox",
    });
    expect(JSON.parse(readFileSync(path.join(dir, "daily-notes.json"), "utf8"))).toEqual({
      folder: "0-Inbox/Daily",
      format: "YYYY-MM-DD",
      template: "Templates/Daily Note",
    });
    expect(JSON.parse(readFileSync(path.join(dir, "templates.json"), "utf8"))).toEqual({ folder: "Templates" });
  });

  it("keeps the daily-note template byte-identical to the fixture", () => {
    const fixture = path.resolve(here, "../fixtures/vault", TEMPLATE);
    expect(readFileSync(path.join(VAULT, TEMPLATE)).equals(readFileSync(fixture))).toBe(true);
  });

  it("ships the five note templates", () => {
    expect(readdirSync(path.join(SRC, "Templates")).sort()).toEqual([
      "Area.md",
      "Daily Note.md",
      "Idea.md",
      "Meeting.md",
      "Project.md",
      "Resource.md",
    ]);
  });

  it("gives the project template every key the server reads", () => {
    const { data, error } = parseFrontmatter(readFileSync(path.join(SRC, "Templates/Project.md"), "utf8"));
    expect(error).toBeUndefined();
    for (const key of ["status", "next-action", "due", "goal", "area", "updated"]) {
      expect(Object.keys(data), key).toContain(key);
    }
  });

  // {{title}} is the file name: `_project` for a project and `<date> - <Title>`
  // for a meeting note, neither of which is the heading a person wants.
  it("leaves the project and meeting headings for the person to fill in", () => {
    for (const name of ["Project", "Meeting"]) {
      const text = readFileSync(path.join(SRC, `Templates/${name}.md`), "utf8");
      expect(text, name).not.toContain("{{title}}");
      expect(text, name).toMatch(/^# \n<!-- .+ -->$/m);
    }
  });

  it("uses no Templater code in any template", () => {
    for (const name of [...TEMPLATES, "Daily Note"]) {
      const rel = `Templates/${name}.md`;
      expect(readFileSync(path.join(SRC, rel), "utf8"), rel).not.toContain("<%");
    }
  });

  it("leaves the templates unchanged by stamping", () => {
    for (const name of TEMPLATES) {
      const rel = `Templates/${name}.md`;
      expect(readFileSync(path.join(VAULT, rel)).equals(readFileSync(path.join(SRC, rel))), rel).toBe(true);
    }
  });

  it("keeps the meeting note's frontmatter keys the same as the meeting template's", () => {
    const keys = (file: string) => Object.keys(parseFrontmatter(readFileSync(file, "utf8")).data).sort();
    const meetings = path.join(VAULT, "3-Resources/Meetings");
    const [note] = readdirSync(meetings);
    expect(keys(path.join(meetings, note!))).toEqual(keys(path.join(VAULT, "Templates/Meeting.md")));
    expect(keys(path.join(VAULT, "Templates/Meeting.md"))).toEqual(["created", "tags", "type"]);
  });

  // What the conventions file tells an agent to do outside Obsidian: copy the
  // template as is. Its unexpanded placeholders must not break anything.
  it("lists a hand-copied project template as a project, without errors", async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "demo-vault-copy-"));
    try {
      cpSync(VAULT, dir, { recursive: true });
      mkdirSync(path.join(dir, "1-Projects/New Project"));
      copyFileSync(path.join(dir, "Templates/Project.md"), path.join(dir, "1-Projects/New Project/_project.md"));
      const { projects, parseFailures } = await findProjects(dir, cfg, { now: T });
      const row = projects.find((p) => p.name === "New Project");
      expect(row?.status).toBe("active");
      expect(row?.frontmatterError).toBeUndefined();
      expect(parseFailures).toEqual([]);
      const r = await runDoctor({ vaultPathRaw: dir, nodeVersion: "22.0.0", now: T });
      expect(r.filter((x) => x.status === "warn").map((x) => x.label)).toEqual([]);
      expect(exitCodeFor(r)).toBe(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("stamps deterministically", async () => {
    const again = path.join(tmp, "again");
    await stampVault(SRC, again, { today: T });
    const files = allFiles(VAULT);
    expect(allFiles(again)).toEqual(files);
    for (const rel of files) {
      expect(readFileSync(path.join(again, rel)).equals(readFileSync(path.join(VAULT, rel))), rel).toBe(
        true,
      );
    }
  });

  // Last: it writes today's note into the stamped vault.
  it("lets log_work create today's note in the daily folder", async () => {
    await appendToSection(VAULT, T, cfg.workLogSection, "- demo", cfg);
    expect(existsSync(path.join(VAULT, "0-Inbox/Daily/2027-01-06.md"))).toBe(true);
  });
});
