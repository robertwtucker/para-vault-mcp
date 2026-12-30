/**
 * SPDX-FileCopyrightText: (c) 2026 Robert Tucker
 * SPDX-License-Identifier: MIT
 */
import { readFile } from "node:fs/promises";
import path from "node:path";
import { parseFrontmatter } from "./frontmatter.js";
import { errorMessage } from "./note-io.js";

const TASK_LINE = /^\s*-\s*\[\s\]\s+(.+?)\s*$/;
const WAITING_SUFFIX = /\s*→\s*waiting on\s.+$/i;

export type NextActionRead =
  | { ok: true; nextAction: string | null }
  | { ok: false; readError: string };

export async function readNextAction(projectPath: string): Promise<NextActionRead> {
  let raw: string;
  try {
    raw = await readFile(path.join(projectPath, "_project.md"), "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") {
      return { ok: true, nextAction: null };
    }
    return { ok: false, readError: errorMessage(e) };
  }
  const { data, body } = parseFrontmatter(raw);
  const fm = data["next-action"];
  if (typeof fm === "string" && fm.trim().length > 0) {
    return { ok: true, nextAction: stripWaiting(fm.trim()) };
  }
  for (const line of body.split("\n")) {
    const match = line.match(TASK_LINE);
    if (match) return { ok: true, nextAction: stripWaiting(match[1]!.trim()) };
  }
  return { ok: true, nextAction: null };
}

export async function getNextAction(projectPath: string): Promise<string | null> {
  const result = await readNextAction(projectPath);
  return result.ok ? result.nextAction : null;
}

function stripWaiting(s: string): string {
  return s.replace(WAITING_SUFFIX, "").trim();
}
