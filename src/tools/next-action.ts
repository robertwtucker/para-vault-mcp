/**
 * SPDX-FileCopyrightText: (c) 2026 Robert Tucker
 * SPDX-License-Identifier: MIT
 */
import path from "node:path";
import { z } from "zod";
import { findProjects, type ProjectSummary } from "../vault/projects.js";
import { readNextAction } from "../vault/next-action.js";
import type { VaultConfig } from "../vault/config.js";
import {
  NEXT_ACTION_OUTPUT_SCHEMA,
  refusalNote,
  refusalResult,
  type NextActionListItem,
  type NextActionListSuccess,
  type NextActionNamedSuccess,
} from "./receipt.js";

export const nextActionInputSchema = {
  project: z
    .string()
    .optional()
    .describe(
      "Optional project name. An exact name wins, ignoring case; otherwise a case-insensitive substring. If omitted, returns next actions for every project.",
    ),
};

const inputObjectSchema = z.object(nextActionInputSchema);

type NextActionSuccess = NextActionNamedSuccess | NextActionListSuccess;

export const nextActionTool = {
  name: "next_action" as const,
  description:
    "Get the next action for a PARA project. Reads the `next-action` frontmatter field, falling back to the first unchecked task. An exact project name wins over a longer partial match, ignoring case. With no `project`, returns `{ projects }` with next actions for every project. An unreadable project stays in that list with `readError` set to the error code, such as `EACCES`. " +
    refusalNote(["not_found", "multiple_projects", "unreadable"]),
  inputSchema: nextActionInputSchema,
  outputSchema: NEXT_ACTION_OUTPUT_SCHEMA,
  async handler(args: z.infer<typeof inputObjectSchema>, vaultPath: string, config: VaultConfig) {
    const { projects } = await findProjects(vaultPath, config);
    if (args.project) {
      const resolved = resolveProject(projects, args.project);
      if (!resolved.ok) return refusalResult(resolved.refusal);
      const read = await readNextAction(path.join(vaultPath, resolved.project.path));
      if (!read.ok) {
        const notePath = `${resolved.project.path}/_project.md`;
        return refusalResult({
          ok: false as const,
          reason: "unreadable" as const,
          message: `Project note is unreadable: ${notePath} (${read.readError})`,
          path: notePath,
        });
      }
      return successResult({ name: resolved.project.name, nextAction: read.nextAction });
    }
    const projectsList = await Promise.all(projects.map((p) => listItem(vaultPath, p)));
    return successResult({ projects: projectsList });
  },
};

function resolveProject(
  projects: ProjectSummary[],
  query: string,
):
  | { ok: true; project: ProjectSummary }
  | {
      ok: false;
      refusal:
        | { ok: false; reason: "not_found"; message: string }
        | { ok: false; reason: "multiple_projects"; message: string; matchCount: number };
    } {
  const needle = query.toLowerCase();
  const exact = projects.filter((p) => p.name.toLowerCase() === needle);
  if (exact.length === 1) return { ok: true, project: exact[0]! };
  if (exact.length > 1) {
    return {
      ok: false,
      refusal: {
        ok: false,
        reason: "multiple_projects",
        message: `${exact.length} projects match "${query}". Use a more specific name.`,
        matchCount: exact.length,
      },
    };
  }
  const partial = projects.filter((p) => p.name.toLowerCase().includes(needle));
  if (partial.length === 1) return { ok: true, project: partial[0]! };
  if (partial.length === 0) {
    return {
      ok: false,
      refusal: {
        ok: false,
        reason: "not_found",
        message: `Project not found: ${query}`,
      },
    };
  }
  return {
    ok: false,
    refusal: {
      ok: false,
      reason: "multiple_projects",
      message: `${partial.length} projects match "${query}". Use a more specific name.`,
      matchCount: partial.length,
    },
  };
}

async function listItem(vaultPath: string, project: ProjectSummary): Promise<NextActionListItem> {
  if (project.readError !== undefined) {
    return {
      name: project.name,
      ...(project.status !== undefined ? { status: project.status } : {}),
      nextAction: null,
      readError: project.readError,
    };
  }
  const read = await readNextAction(path.join(vaultPath, project.path));
  if (!read.ok) {
    return {
      name: project.name,
      ...(project.status !== undefined ? { status: project.status } : {}),
      nextAction: null,
      readError: read.readError,
    };
  }
  return {
    name: project.name,
    ...(project.status !== undefined ? { status: project.status } : {}),
    nextAction: read.nextAction,
  };
}

function successResult(structuredContent: NextActionSuccess) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify(structuredContent, null, 2) }],
    structuredContent,
  };
}
