/**
 * SPDX-FileCopyrightText: (c) 2026 Robert Tucker
 * SPDX-License-Identifier: MIT
 */
import { z } from "zod";
import { applySectionEdit, formatHeading, parseHeadingInput } from "../vault/sections.js";
import { writeNote } from "../vault/note-io.js";
import type { VaultConfig } from "../vault/config.js";
import {
  EDIT_SECTION_OUTPUT_SCHEMA,
  receiptResult,
  refusalNote,
  refusalResult,
  type EditSectionSuccess,
} from "./receipt.js";

export const editSectionInputSchema = {
  path: z
    .string()
    .min(1)
    .describe(
      "Vault-relative path to an existing Markdown note, for example `1-Projects/Example Project/_project.md`.",
    ),
  heading: z
    .string()
    .describe(
      "ATX heading such as `## Log`, or a bare title such as `Log`. Leading whitespace is ignored. `#` marks need a space or tab after them. A title is required: `#` marks alone are refused.",
    ),
  mode: z.enum(["append", "prepend", "replace"]).describe("How to change the section body."),
  content: z
    .string()
    .describe(
      "Markdown to insert or substitute in the section. `append` puts it on the line right after the section's last text, so plain text joins a paragraph or list item right before it. To keep them apart, start `content` with a blank line (a leading line break).",
    ),
  level: z
    .number()
    .int()
    .optional()
    .describe("Heading level 1-6. Defaults to 2 for a bare title. Must match ATX marks when both are given."),
  create_if_missing: z
    .boolean()
    .optional()
    .describe("When true, add the heading at the end of the note if it is missing. Default false."),
  expected_version: z
    .string()
    .optional()
    .describe(
      "sha256 version from read_note. The write is refused if the file changed since that read.",
    ),
};

const inputObjectSchema = z.object(editSectionInputSchema);

export const editSectionTool = {
  name: "edit_section" as const,
  description:
    "Append, prepend, or replace Markdown under a heading in an existing vault note. A heading with no title, such as `##`, ends a section and cannot be the heading a call edits. Returns the heading it edited, such as `## Log`, whether this call added that heading, the mode, and the new sha256 version. The returned heading can be passed back as `heading` without `level`. Does not create notes. " +
    refusalNote([
      "invalid_input",
      "invalid_path",
      "not_found",
      "unreadable",
      "invalid_encoding",
      "write_failed",
      "version_conflict",
      "heading_not_found",
      "duplicate_heading",
    ]),
  inputSchema: editSectionInputSchema,
  outputSchema: EDIT_SECTION_OUTPUT_SCHEMA,
  annotations: { readOnlyHint: false, destructiveHint: true },
  async handler(args: z.infer<typeof inputObjectSchema>, vaultPath: string, _config: VaultConfig) {
    const parsed = parseHeadingInput(args.heading, args.level);
    if (!parsed.ok) {
      return refusalResult({
        ok: false as const,
        reason: "invalid_input" as const,
        message: parsed.message,
      });
    }

    let editRefusal:
      | {
          ok: false;
          reason: "invalid_input" | "heading_not_found" | "duplicate_heading";
          message: string;
          matchCount?: number;
        }
      | undefined;
    let createdHeading = false;

    const written = await writeNote(vaultPath, args.path, args.expected_version, (current) => {
      const edited = applySectionEdit(current.text, {
        heading: args.heading,
        level: args.level,
        mode: args.mode,
        content: args.content,
        createIfMissing: args.create_if_missing === true,
      });
      if (!edited.ok) {
        editRefusal = edited;
        return current.text;
      }
      createdHeading = edited.createdHeading;
      return edited.text;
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

    if (editRefusal) {
      return refusalResult({
        ok: false as const,
        reason: editRefusal.reason,
        message: editRefusal.message,
        path: written.path,
        ...(editRefusal.matchCount !== undefined ? { matchCount: editRefusal.matchCount } : {}),
      });
    }

    const receipt: EditSectionSuccess = {
      ok: true,
      path: written.path,
      heading: formatHeading(parsed),
      createdHeading,
      mode: args.mode,
      version: written.version,
    };
    return receiptResult(receipt);
  },
};
