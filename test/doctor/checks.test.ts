import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { checkDailyNotes, checkInbox, checkProjects, checkTemplate } from "../../src/doctor/checks.js";
import { runDoctor } from "../../src/doctor/run.js";
import { exitCodeFor } from "../../src/doctor/report.js";
import { DEFAULT_CONFIG } from "../../src/vault/config.js";
import { makeTmpVault } from "../helpers/tmp-vault.js";

const NOW = new Date(2026, 11, 14);

describe("doctor vault checks", () => {
  let vault: { path: string; cleanup: () => void };
  beforeEach(() => (vault = makeTmpVault()));
  afterEach(() => vault.cleanup());

  const at = (rel: string) => path.join(vault.path, rel);
  const templatePath = () => at("Templates/Daily Note.md");

  describe("checkProjects", () => {
    it("counts projects and parse failures in the fixture", async () => {
      const results = await checkProjects(vault.path, DEFAULT_CONFIG);
      expect(results).toHaveLength(1);
      expect(results[0]!.status).toBe("pass");
      expect(results[0]!.label).toMatch(/2 projects, 0 parse failures/);
    });

    it("warns with the names of projects whose frontmatter does not parse", async () => {
      writeFileSync(at("1-Projects/Sample Active/_project.md"), "---\nstatus: [unclosed\n---\n");
      const results = await checkProjects(vault.path, DEFAULT_CONFIG);
      const warn = results.find((r) => r.status === "warn")!;
      expect(warn.label).toContain("Sample Active");
    });

    it("fails when the projects folder is missing", async () => {
      rmSync(at("1-Projects"), { recursive: true });
      const results = await checkProjects(vault.path, DEFAULT_CONFIG);
      expect(results[0]!.status).toBe("fail");
      expect(results[0]!.fix).toMatch(/projects-folder/);
    });

    it("fails, without throwing, when the projects path is a file", async () => {
      rmSync(at("1-Projects"), { recursive: true });
      writeFileSync(at("1-Projects"), "");
      const results = await checkProjects(vault.path, DEFAULT_CONFIG);
      expect(results[0]!.status).toBe("fail");
    });
  });

  describe("checkDailyNotes", () => {
    it("warns about a missing daily folder and reports today's note path", async () => {
      const results = await checkDailyNotes(vault.path, DEFAULT_CONFIG, NOW);
      expect(results.map((r) => r.status)).toEqual(["warn", "info"]);
      expect(results[1]!.label).toContain("0-Inbox/Daily/2026-12-14.md");
    });

    it("fails when the daily-notes path is a file, since writes there would break", async () => {
      mkdirSync(at("0-Inbox"));
      writeFileSync(at("0-Inbox/Daily"), "");
      const results = await checkDailyNotes(vault.path, DEFAULT_CONFIG, NOW);
      expect(results[0]!.status).toBe("fail");
      expect(results[0]!.fix).toMatch(/daily-notes-folder/);
    });
  });

  describe("checkTemplate", () => {
    it("passes the fixture template", async () => {
      const results = await checkTemplate(vault.path, DEFAULT_CONFIG);
      expect(results).toEqual([expect.objectContaining({ status: "pass" })]);
    });

    it("fails a missing template, naming the section the fallback omits", async () => {
      rmSync(templatePath());
      const results = await checkTemplate(vault.path, DEFAULT_CONFIG);
      expect(results[0]!.status).toBe("fail");
      expect(results[0]!.fix).toMatch(/End-of-Day Check/);
    });

    it("fails a template missing a configured heading", async () => {
      writeFileSync(templatePath(), readFileSync(templatePath(), "utf8").replace("## Work Log", "## Log"));
      const results = await checkTemplate(vault.path, DEFAULT_CONFIG);
      expect(results).toHaveLength(1);
      expect(results[0]!.status).toBe("fail");
      expect(results[0]!.fix).toMatch(/## Work Log/);
    });

    it("fails a template whose Captures heading is only a near miss", async () => {
      writeFileSync(
        templatePath(),
        readFileSync(templatePath(), "utf8").replace("## Captures", "## Captures (today)"),
      );
      const results = await checkTemplate(vault.path, DEFAULT_CONFIG);
      expect(results.some((r) => r.status === "fail" && /## Captures/.test(r.label))).toBe(true);
    });

    it("does not count a Captures heading that appears only inside a fence", async () => {
      writeFileSync(
        templatePath(),
        "# Day\n\n```\n## Captures\n```\n\n## Work Log\n\n## End-of-Day Check\n",
      );
      const results = await checkTemplate(vault.path, DEFAULT_CONFIG);
      expect(results.some((r) => r.status === "fail" && /## Captures/.test(r.label))).toBe(true);
    });

    it("fails a template with two exact Captures headings", async () => {
      writeFileSync(
        templatePath(),
        readFileSync(templatePath(), "utf8").replace("## Captures\n", "## Captures\n\n## Captures\n"),
      );
      const results = await checkTemplate(vault.path, DEFAULT_CONFIG);
      expect(results.some((r) => r.status === "fail" && /2 headings matched ## Captures/.test(r.label))).toBe(
        true,
      );
    });

    it("fails a template with an unclosed comment after the section headings", async () => {
      writeFileSync(templatePath(), readFileSync(templatePath(), "utf8") + "\n<!--\nstill open\n");
      const results = await checkTemplate(vault.path, DEFAULT_CONFIG);
      expect(results.some((r) => r.status === "fail" && /comment that is not closed/.test(r.label))).toBe(true);
    });

    it("finds headings in a template with CRLF line endings", async () => {
      writeFileSync(templatePath(), readFileSync(templatePath(), "utf8").replace(/\n/g, "\r\n"));
      const results = await checkTemplate(vault.path, DEFAULT_CONFIG);
      expect(results).toEqual([expect.objectContaining({ status: "pass" })]);
    });

    it("warns about placeholders the server will not substitute", async () => {
      writeFileSync(
        templatePath(),
        readFileSync(templatePath(), "utf8") + "\n{{unknown}}\n<% tp.date.now() %>\n",
      );
      const results = await checkTemplate(vault.path, DEFAULT_CONFIG);
      const warn = results.find((r) => r.status === "warn")!;
      expect(warn.label).toContain("{{unknown}}");
      expect(warn.label).toContain("<%");
      expect(warn.label).toMatch(/fills .*\{\{title\}\}/);
    });

    it("does not warn about core {{date}}/{{time}}/{{title}} placeholders", async () => {
      writeFileSync(
        templatePath(),
        readFileSync(templatePath(), "utf8") + "\n{{title}} {{time}} {{date}}\n",
      );
      const results = await checkTemplate(vault.path, DEFAULT_CONFIG);
      expect(results.find((r) => r.status === "warn")).toBeUndefined();
    });

    it("skips only the heading check when config is unknown", async () => {
      const results = await checkTemplate(vault.path, undefined);
      expect(results.map((r) => r.status)).toEqual(["pass", "skip"]);
      expect(results[1]!.label).toMatch(/template headings: skipped until _system\/PARA-conventions.md is fixed/);
    });
  });

  describe("checkInbox", () => {
    it("warns when the inbox folder is missing and passes once it exists", async () => {
      expect((await checkInbox(vault.path, DEFAULT_CONFIG)).status).toBe("warn");
      mkdirSync(at("0-Inbox"));
      expect((await checkInbox(vault.path, DEFAULT_CONFIG)).status).toBe("pass");
    });
  });

  describe("runDoctor", () => {
    const run = () => runDoctor({ vaultPathRaw: vault.path, nodeVersion: "22.0.0", now: NOW });

    it("passes the fixture vault with warnings only", async () => {
      const results = await run();
      expect(results.filter((r) => r.status === "fail")).toEqual([]);
      expect(exitCodeFor(results)).toBe(0);
    });

    it("surfaces independent failures in one run and names why dependents are skipped", async () => {
      mkdirSync(at("_system"));
      writeFileSync(at("_system/PARA-conventions.md"), "---\nprojects-folder: [unclosed\n---\n");
      rmSync(templatePath());
      const results = await run();
      const fails = results.filter((r) => r.status === "fail");
      expect(fails.some((r) => /PARA-conventions/.test(r.label))).toBe(true);
      expect(fails.some((r) => /Templates\/Daily Note.md/.test(r.label))).toBe(true);
      const skips = results.filter((r) => r.status === "skip").map((r) => r.label);
      // No "template headings" skip here: the template itself is missing and has already failed.
      for (const name of ["projects folder", "daily notes", "inbox"]) {
        expect(skips).toContainEqual(
          expect.stringMatching(new RegExp(`^${name}: skipped until _system/PARA-conventions.md is fixed`)),
        );
      }
    });
  });
});
