/**
 * SPDX-FileCopyrightText: (c) 2026 Robert Tucker
 * SPDX-License-Identifier: MIT
 */
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { nextActionTool } from "../../src/tools/next-action.js";
import { connectClient } from "../helpers/in-memory-client.js";
import { makeTmpVault } from "../helpers/tmp-vault.js";

const asRoot = process.getuid?.() === 0;

interface ToolCallResult {
  isError?: boolean;
  content?: { type: string; text: string }[];
  structuredContent?: Record<string, unknown> | unknown[];
}

function writeProject(vault: string, name: string, nextAction: string): string {
  const dir = path.join(vault, "1-Projects", name);
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, "_project.md");
  writeFileSync(file, `---\nstatus: active\nnext-action: "${nextAction}"\n---\n\n## Tasks\n- [ ] ${nextAction}\n`);
  return file;
}

function makeVault(): { path: string; cleanup: () => void } {
  const vault = mkdtempSync(path.join(tmpdir(), "next-action-"));
  mkdirSync(path.join(vault, "1-Projects"), { recursive: true });
  return {
    path: vault,
    cleanup: () => {
      for (const name of readdirSync(path.join(vault, "1-Projects"))) {
        const file = path.join(vault, "1-Projects", name, "_project.md");
        try {
          chmodSync(file, 0o644);
        } catch {
          // Directory-as-file and already-removed paths need no restore.
        }
      }
      rmSync(vault, { recursive: true, force: true });
    },
  };
}

async function callNextAction(vaultPath: string, args: Record<string, unknown> = {}) {
  const { request, close } = await connectClient(vaultPath);
  try {
    const res = await request("tools/call", { name: "next_action", arguments: args });
    return res.result as ToolCallResult;
  } finally {
    await close();
  }
}

function textOf(result: ToolCallResult): string {
  return result.content?.[0]?.text ?? "";
}

function parseJson(result: ToolCallResult): unknown {
  return JSON.parse(textOf(result));
}

function caseSensitiveFilesystem(): boolean {
  const probe = mkdtempSync(path.join(tmpdir(), "next-action-case-"));
  try {
    mkdirSync(path.join(probe, "CaseProbe"), { recursive: true });
    mkdirSync(path.join(probe, "caseprobe"), { recursive: true });
    const names = readdirSync(probe);
    return names.includes("CaseProbe") && names.includes("caseprobe");
  } finally {
    rmSync(probe, { recursive: true, force: true });
  }
}

const caseInsensitiveFs = !caseSensitiveFilesystem();

describe("next_action over tools/call", () => {
  let vault: { path: string; cleanup: () => void } | undefined;
  afterEach(() => {
    vault?.cleanup();
    vault = undefined;
  });

  it("returns the next action for a named project", async () => {
    vault = makeTmpVault();
    const result = await callNextAction(vault.path, { project: "Sample Active" });
    expect(result.isError).not.toBe(true);
    expect(result.structuredContent).toEqual({
      name: "Sample Active",
      nextAction: "Write the failing test",
    });
    expect(parseJson(result)).toEqual(result.structuredContent);
  });

  it("returns next actions for every project when no project name is provided", async () => {
    vault = makeTmpVault();
    const result = await callNextAction(vault.path);
    expect(result.isError).not.toBe(true);
    expect(result.structuredContent).toEqual(parseJson(result));
    const parsed = result.structuredContent as { projects: { name: string }[] };
    expect(Array.isArray(parsed.projects)).toBe(true);
    expect(parsed.projects.find((p) => p.name === "Sample Active")).toEqual({
      name: "Sample Active",
      status: "active",
      nextAction: "Write the failing test",
    });
    expect(parsed.projects.find((p) => p.name === "Sample Waiting")).toEqual({
      name: "Sample Waiting",
      status: "waiting",
      nextAction: "Follow up with legal",
    });
    expect(parsed.projects.find((p) => p.name === "Bare Project")).toEqual({
      name: "Bare Project",
      nextAction: null,
    });
  });

  it("refuses a missing project with isError and not_found", async () => {
    vault = makeVault();
    writeProject(vault.path, "Example Project", "Do the first thing");
    const result = await callNextAction(vault.path, { project: "Nope" });
    expect(result.isError).toBe(true);
    expect(result.structuredContent).toMatchObject({
      ok: false,
      reason: "not_found",
    });
    expect(String((result.structuredContent as { message?: string }).message)).toMatch(/Nope/);
    expect(JSON.stringify(result)).not.toContain(vault.path);
  });

  it("refuses several partial matches with no exact name", async () => {
    vault = makeVault();
    writeProject(vault.path, "Example Project", "Do the first thing");
    writeProject(vault.path, "Example Project Two", "Do the second thing");
    const result = await callNextAction(vault.path, { project: "project" });
    expect(result.isError).toBe(true);
    expect(result.structuredContent).toMatchObject({
      ok: false,
      reason: "multiple_projects",
      matchCount: 2,
    });
  });

  it("prefers an exact name over a longer partial match, ignoring case", async () => {
    vault = makeVault();
    writeProject(vault.path, "Example Project Two", "Do the second thing");
    writeProject(vault.path, "Example Project", "Do the first thing");
    for (const project of ["Example Project", "example project"]) {
      const result = await callNextAction(vault.path, { project });
      expect(result.isError).not.toBe(true);
      expect(result.structuredContent).toEqual({
        name: "Example Project",
        nextAction: "Do the first thing",
      });
      expect(parseJson(result)).toEqual(result.structuredContent);
    }
  });

  it("prefers an exact name even when a partial match sorts first", async () => {
    vault = makeVault();
    writeProject(vault.path, "Alpha Beta", "Partial");
    writeProject(vault.path, "Beta", "Exact");
    const result = await callNextAction(vault.path, { project: "Beta" });
    expect(result.isError).not.toBe(true);
    expect(result.structuredContent).toEqual({ name: "Beta", nextAction: "Exact" });
    expect(parseJson(result)).toEqual(result.structuredContent);
  });

  it("returns a single partial match", async () => {
    vault = makeVault();
    writeProject(vault.path, "Example Project", "Do the first thing");
    writeProject(vault.path, "Other Work", "Something else");
    const result = await callNextAction(vault.path, { project: "example" });
    expect(result.isError).not.toBe(true);
    expect(result.structuredContent).toEqual({
      name: "Example Project",
      nextAction: "Do the first thing",
    });
    expect(parseJson(result)).toEqual(result.structuredContent);
  });

  it.skipIf(caseInsensitiveFs)("refuses two folders whose names differ only by case", async () => {
    vault = makeVault();
    writeProject(vault.path, "Example Project", "Case A");
    writeProject(vault.path, "example project", "Case B");
    const result = await callNextAction(vault.path, { project: "Example Project" });
    expect(result.isError).toBe(true);
    expect(result.structuredContent).toMatchObject({
      ok: false,
      reason: "multiple_projects",
      matchCount: 2,
    });
  });

  it.skipIf(asRoot)("refuses an unreadable project without an absolute path", async () => {
    vault = makeVault();
    writeProject(vault.path, "Example Project", "Do the first thing");
    const locked = writeProject(vault.path, "Locked", "Do the locked thing");
    chmodSync(locked, 0);
    const result = await callNextAction(vault.path, { project: "Locked" });
    expect(result.isError).toBe(true);
    expect(result.structuredContent).toMatchObject({
      ok: false,
      reason: "unreadable",
    });
    expect(JSON.stringify(result)).not.toContain(vault.path);
    expect(String((result.structuredContent as { message?: string }).message)).toMatch(/EACCES/);
  });

  it.skipIf(asRoot)("lists an unreadable project with readError and leaves the call successful", async () => {
    vault = makeVault();
    writeProject(vault.path, "Example Project", "Do the first thing");
    const locked = writeProject(vault.path, "Locked", "Do the locked thing");
    chmodSync(locked, 0);
    const result = await callNextAction(vault.path);
    expect(result.isError).not.toBe(true);
    expect(result.structuredContent).toEqual(parseJson(result));
    const parsed = result.structuredContent as { projects: Record<string, unknown>[] };
    expect(parsed.projects.find((p) => p.name === "Example Project")).toEqual({
      name: "Example Project",
      status: "active",
      nextAction: "Do the first thing",
    });
    const lockedRow = parsed.projects.find((p) => p.name === "Locked");
    expect(lockedRow).toMatchObject({ name: "Locked", nextAction: null, readError: "EACCES" });
    expect(JSON.stringify(result)).not.toContain(vault.path);
    expect(parsed.projects.find((p) => p.name === "Example Project")).not.toHaveProperty("readError");
  });

  it("returns nextAction null for a readable project with no next action", async () => {
    vault = makeVault();
    const dir = path.join(vault.path, "1-Projects", "Quiet Project");
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, "_project.md"), "---\nstatus: active\n---\n\n## Tasks\n- [x] Done\n");
    const named = await callNextAction(vault.path, { project: "Quiet Project" });
    expect(named.isError).not.toBe(true);
    expect(named.structuredContent).toEqual({ name: "Quiet Project", nextAction: null });
    expect(parseJson(named)).toEqual(named.structuredContent);
  });

  it("returns nextAction null for a project folder with no _project.md", async () => {
    vault = makeTmpVault();
    const named = await callNextAction(vault.path, { project: "Bare Project" });
    expect(named.isError).not.toBe(true);
    expect(named.structuredContent).toEqual({ name: "Bare Project", nextAction: null });
    expect(parseJson(named)).toEqual(named.structuredContent);
  });

  it("declares snake_case name", () => {
    expect(nextActionTool.name).toBe("next_action");
  });
});
