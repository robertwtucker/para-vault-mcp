/**
 * SPDX-FileCopyrightText: (c) 2026 Robert Tucker
 * SPDX-License-Identifier: MIT
 */
import { z } from "zod";
import type { VaultConfig } from "../vault/config.js";
import { noteBodyStart } from "../vault/frontmatter.js";
import { writeNote } from "../vault/note-io.js";
import {
  PATCH_NOTE_OUTPUT_SCHEMA,
  receiptResult,
  refusalNote,
  refusalResult,
  type PatchNoteSuccess,
} from "./receipt.js";

export const patchNoteInputSchema = {
  path: z
    .string()
    .min(1)
    .describe(
      "Vault-relative path to an existing Markdown note, for example `1-Projects/Example Project/_project.md`.",
    ),
  find: z
    .string()
    .describe(
      "Exact text to replace, matched literally including whitespace and line endings. Must match exactly once in the note body.",
    ),
  replace: z.string().describe("Literal replacement text. An empty string deletes the match."),
  expected_version: z
    .string()
    .optional()
    .describe(
      "sha256 version from read_note. The write is refused if the file changed since that read.",
    ),
};

const inputObjectSchema = z.object(patchNoteInputSchema);

interface PatchRefusal {
  ok: false;
  reason: "unreadable" | "match_not_found" | "multiple_matches" | "frontmatter_overlap";
  message: string;
  matchCount?: number;
}

export const patchNoteTool = {
  name: "patch_note" as const,
  description:
    "Replace one exact piece of text in the body of an existing vault note. Refuses text that matches zero times or more than once. Everything outside the match stays byte-identical. Use update_frontmatter for frontmatter. Returns the new sha256 version. Does not create notes. " +
    refusalNote([
      "invalid_input",
      "invalid_path",
      "not_found",
      "unreadable",
      "write_failed",
      "version_conflict",
      "match_not_found",
      "multiple_matches",
      "frontmatter_overlap",
    ]),
  inputSchema: patchNoteInputSchema,
  outputSchema: PATCH_NOTE_OUTPUT_SCHEMA,
  annotations: { readOnlyHint: false, destructiveHint: true },
  async handler(args: z.infer<typeof inputObjectSchema>, vaultPath: string, _config: VaultConfig) {
    const inputProblem = checkInput(args.find, args.replace);
    if (inputProblem !== undefined) {
      return refusalResult({
        ok: false as const,
        reason: "invalid_input" as const,
        message: inputProblem,
      });
    }

    let patchRefusal: PatchRefusal | undefined;

    const written = await writeNote(vaultPath, args.path, args.expected_version, (current) => {
      // Decoding replaces invalid bytes, so writing the text back would change
      // bytes outside the match.
      if (!Buffer.from(current.text, "utf8").equals(current.bytes)) {
        patchRefusal = {
          ok: false,
          reason: "unreadable",
          message: `Note is not valid UTF-8, so patching it would change other bytes: ${current.path}. Convert it to UTF-8 and retry.`,
        };
        return current.text;
      }
      const patched = patchBody(current.text, args.find, args.replace);
      if (!patched.ok) {
        patchRefusal = patched;
        return current.text;
      }
      return patched.text;
    });

    if (!written.ok) {
      return refusalResult({
        ok: false as const,
        reason: written.reason,
        message: written.message,
        ...(written.path !== undefined ? { path: written.path } : {}),
        ...(written.version !== undefined ? { version: written.version } : {}),
      });
    }

    if (patchRefusal) {
      return refusalResult({ ...patchRefusal, path: written.path });
    }

    const receipt: PatchNoteSuccess = {
      ok: true,
      path: written.path,
      version: written.version,
    };
    return receiptResult(receipt);
  },
};

function checkInput(find: string, replace: string): string | undefined {
  if (find === "") return "find must not be empty. Pass the exact text to replace.";
  // Half of a surrogate pair could match inside a character and split it.
  const unpairedSurrogate = /\p{Surrogate}/u;
  if (unpairedSurrogate.test(find) || unpairedSurrogate.test(replace)) {
    return "find and replace must be valid Unicode text without unpaired surrogates.";
  }
  return undefined;
}

function patchBody(
  raw: string,
  find: string,
  replace: string,
): { ok: true; text: string } | PatchRefusal {
  const bodyStart = noteBodyStart(raw);
  // The BOM is an encoding mark that read_note does not return, so it is never
  // part of a match.
  const textStart = raw.startsWith("\uFEFF") ? 1 : 0;

  const bodyMatches: number[] = [];
  let inFrontmatter = false;
  let spansBoundary = false;
  // Advance by one, not by the length of find, so overlapping matches count as
  // ambiguous.
  for (let at = raw.indexOf(find, textStart); at !== -1; at = raw.indexOf(find, at + 1)) {
    if (at >= bodyStart) bodyMatches.push(at);
    else if (at + find.length > bodyStart) spansBoundary = true;
    else inFrontmatter = true;
  }
  const matchCount = bodyMatches.length;

  if (spansBoundary) {
    return {
      ok: false,
      reason: "frontmatter_overlap",
      message:
        "find matches text that spans the frontmatter and the body, and patch_note changes only the body. Use update_frontmatter for frontmatter changes, or pass a find that starts after the closing --- line.",
      matchCount,
    };
  }
  const [start] = bodyMatches;
  if (start === undefined) {
    if (inFrontmatter) {
      return {
        ok: false,
        reason: "frontmatter_overlap",
        message:
          "find matches only in the frontmatter (0 matches in the body), and patch_note changes only the body. Use update_frontmatter for frontmatter changes.",
        matchCount,
      };
    }
    return {
      ok: false,
      reason: "match_not_found",
      message:
        "find has 0 matches in the note body. Matching is exact, including case, whitespace, and line endings. Re-read the note and retry with its current text.",
      matchCount,
    };
  }
  if (matchCount > 1) {
    return {
      ok: false,
      reason: "multiple_matches",
      message: `find has ${matchCount} matches in the note body and must have exactly one. Include more of the surrounding text and retry.`,
      matchCount,
    };
  }
  return { ok: true, text: raw.slice(0, start) + replace + raw.slice(start + find.length) };
}
