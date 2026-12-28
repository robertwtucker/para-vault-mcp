import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { format } from "date-fns";
import {
  STAMP_MARKER,
  anchors,
  parseDay,
  stampText,
  stampVault,
  zipVault,
} from "../../scripts/stamp-demo-vault.js";

const T = parseDay("2027-01-06");
const A = anchors(T);

describe("stamp engine", () => {
  it("parses the day at local midnight", () => {
    expect([T.getFullYear(), T.getMonth(), T.getDate(), T.getHours()]).toEqual([2027, 0, 6, 0]);
  });

  it("rejects malformed days", () => {
    expect(() => parseDay("2027-1-6")).toThrow();
    expect(() => parseDay("2027-02-30")).toThrow();
  });

  it("anchors the last day on the latest weekday on or before today minus breakDays", () => {
    expect(format(A.lastDay, "yyyy-MM-dd")).toBe("2026-12-23");
    // T-14 is a Saturday
    expect(format(anchors(parseDay("2027-01-09")).lastDay, "yyyy-MM-dd")).toBe("2026-12-25");
  });

  it("stamps back and ahead tokens by weekdays", () => {
    expect(stampText("{{back:0}} {{back:2}} {{back:4}} {{ahead:0}} {{ahead:2}}", A)).toBe(
      "2026-12-23 2026-12-21 2026-12-17 2027-01-06 2027-01-08",
    );
  });

  it("stamps weekday names", () => {
    expect(stampText("{{back:2:dddd}} / {{ahead:0:dddd}}", A)).toBe("Monday / Wednesday");
  });

  it("leaves other placeholders alone", () => {
    const tpl = 'created: "{{date:YYYY-MM-DD}}"\n# {{date:YYYY-MM-DD}} — {{date:dddd}} {{title}}';
    expect(stampText(tpl, A)).toBe(tpl);
  });

  it("throws on a malformed token and names the file", () => {
    expect(() => stampText("{{back:x}}", A, "notes/a.md")).toThrow(/notes\/a\.md/);
    expect(() => stampText("{{ahead:1:MMMM}}", A, "b.md")).toThrow(/b\.md/);
  });
});

const hasZip = spawnSync("zip", ["-v"]).status === 0;

describe("stampVault and zipVault", () => {
  let tmp: string;
  let src: string;
  let out: string;
  let zipFile: string;

  beforeEach(() => {
    tmp = mkdtempSync(path.join(os.tmpdir(), "stamp-"));
    src = path.join(tmp, "src");
    out = path.join(tmp, "Waypoint Demo Vault");
    zipFile = path.join(tmp, "vault.zip");
    mkdirSync(path.join(src, "a"), { recursive: true });
    mkdirSync(path.join(src, ".obsidian"));
    writeFileSync(path.join(src, "a/{{back:0}}.md"), "{{ahead:1}}");
    writeFileSync(path.join(src, ".obsidian/daily-notes.json"), "{}");
    writeFileSync(path.join(src, ".DS_Store"), "junk");
  });

  afterEach(() => rmSync(tmp, { recursive: true, force: true }));

  it("stamps contents and paths, keeps dot-folders, skips .DS_Store", async () => {
    const written = await stampVault(src, out, { today: parseDay("2027-01-06") });
    expect(written).toEqual([".obsidian/daily-notes.json", "a/2026-12-23.md"]);
    expect(readFileSync(path.join(out, "a/2026-12-23.md"), "utf8")).toBe("2027-01-07");
    expect(existsSync(path.join(out, ".DS_Store"))).toBe(false);
    expect(existsSync(path.join(out, STAMP_MARKER))).toBe(true);
  });

  it("refuses a non-empty output folder without --force", async () => {
    mkdirSync(out);
    writeFileSync(path.join(out, "keep.md"), "x");
    await expect(stampVault(src, out, { today: T })).rejects.toThrow(/--force/);
  });

  it("refuses --force on a folder it did not stamp", async () => {
    mkdirSync(out);
    writeFileSync(path.join(out, "keep.md"), "x");
    await expect(stampVault(src, out, { today: T, force: true })).rejects.toThrow(
      /not a stamped demo vault/,
    );
    expect(existsSync(path.join(out, "keep.md"))).toBe(true);
  });

  it("replaces an earlier stamp with --force", async () => {
    await stampVault(src, out, { today: T });
    await stampVault(src, out, { today: parseDay("2027-01-04"), force: true });
    expect(existsSync(path.join(out, "a/2026-12-23.md"))).toBe(false);
    expect(existsSync(path.join(out, "a/2026-12-21.md"))).toBe(true);
  });

  it("refuses a source folder with no files instead of stamping an empty vault", async () => {
    await expect(stampVault(path.join(tmp, "missing"), out, { today: T })).rejects.toThrow(
      /no files/,
    );
    expect(existsSync(out)).toBe(false);
  });

  it.skipIf(!hasZip)("zips under the output folder's name, dot-folder included", async () => {
    await stampVault(src, out, { today: T });
    zipVault(out, zipFile);
    const listing = execFileSync("unzip", ["-l", zipFile], { encoding: "utf8" });
    expect(listing).toContain(`${path.basename(out)}/.obsidian/daily-notes.json`);
    expect(listing).not.toContain(STAMP_MARKER);
  });
});


describe("stamp demo vault CLI", () => {
  const repo = fileURLToPath(new URL("../..", import.meta.url));
  let tmp: string;

  beforeEach(() => {
    tmp = mkdtempSync(path.join(os.tmpdir(), "stamp-cli-"));
  });

  afterEach(() => rmSync(tmp, { recursive: true, force: true }));

  it.each([false, true])("accepts CLI options (separator: %s)", (separator) => {
    const out = path.join(tmp, "demo vault");
    const result = spawnSync(
      process.execPath,
      [
        "--import", "tsx", "scripts/stamp-demo-vault.ts", ...(separator ? ["--"] : []),
        "--out", out, "--today", "2027-01-06",
      ],
      { cwd: repo, encoding: "utf8" },
    );
    expect(result.status, result.stderr).toBe(0);
    expect(readFileSync(path.join(out, STAMP_MARKER), "utf8")).toContain("2027-01-06");
    expect(existsSync(path.join(out, "0-Inbox/Daily/2026-12-23.md"))).toBe(true);
  });

  it("still rejects unknown options after the separator", () => {
    const out = path.join(tmp, "demo vault");
    const result = spawnSync(
      process.execPath,
      ["--import", "tsx", "scripts/stamp-demo-vault.ts", "--", "--out", out, "--unknown"],
      { cwd: repo, encoding: "utf8" },
    );
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("Unknown option '--unknown'");
    expect(existsSync(out)).toBe(false);
  });
});
