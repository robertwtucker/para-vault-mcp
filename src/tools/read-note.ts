/**
 * SPDX-FileCopyrightText: (c) 2026 Robert Tucker
 * SPDX-License-Identifier: MIT
 */
import { z } from "zod";
import { parseFrontmatter, splitNote } from "../vault/frontmatter.js";
import { readNote } from "../vault/note-io.js";
import type { VaultConfig } from "../vault/config.js";
import {
  READ_NOTE_OUTPUT_SCHEMA,
  receiptResult,
  refusalResult,
  type ReadNoteSuccess,
} from "./receipt.js";

export const readNoteInputSchema = {
  path: z
    .string()
    .min(1)
    .describe(
      "Vault-relative path to a Markdown note, for example `1-Projects/Example Project/_project.md`.",
    ),
};

const NOT_KEYS_MESSAGE =
  "The text between the opening and closing --- lines is not a set of YAML keys. It is returned unchanged in rawFrontmatter.";

const inputObjectSchema = z.object(readNoteInputSchema);

export const readNoteTool = {
  name: "read_note" as const,
  description:
    "Read a vault Markdown note: parsed frontmatter, the raw frontmatter block, the body, and a sha256 version hash of the file's raw bytes for expected_version on later writes.",
  inputSchema: readNoteInputSchema,
  outputSchema: READ_NOTE_OUTPUT_SCHEMA,
  annotations: { readOnlyHint: true },
  async handler(args: z.infer<typeof inputObjectSchema>, vaultPath: string, _config: VaultConfig) {
    const read = await readNote(vaultPath, args.path);
    if (!read.ok) {
      const reason =
        read.reason === "not_found" || read.reason === "unreadable" || read.reason === "invalid_path"
          ? read.reason
          : "invalid_path";
      return refusalResult({
        ok: false as const,
        reason,
        message: read.message,
        ...(read.path !== undefined ? { path: read.path } : {}),
      });
    }

    const parsed = parseFrontmatter(read.text);
    const { block, bodyStart, delimiterText } = splitNote(read.text);
    const hasKeys = isKeyedObject(parsed.data);
    const problems = [
      parsed.error ?? (block !== undefined && !hasKeys ? NOT_KEYS_MESSAGE : undefined),
      ...delimiterText.map(
        (text) => `A --- line also has text, which is not in rawFrontmatter or body: "${text}".`,
      ),
    ].filter((problem) => problem !== undefined);
    const receipt: ReadNoteSuccess = {
      ok: true,
      path: read.path,
      frontmatter: block !== undefined && hasKeys ? jsonFrontmatter(parsed.data) : {},
      rawFrontmatter: block ?? "",
      body: read.text.slice(bodyStart),
      version: read.version,
      ...(problems.length > 0 ? { frontmatterError: problems.join("\n") } : {}),
    };
    return receiptResult(receipt);
  },
};

// YAML between two --- rules can parse to a string, number, or list.
function isKeyedObject(data: unknown): boolean {
  return typeof data === "object" && data !== null && !Array.isArray(data);
}

function jsonFrontmatter(data: Record<string, unknown>): Record<string, unknown> {
  return JSON.parse(JSON.stringify(data)) as Record<string, unknown>;
}
