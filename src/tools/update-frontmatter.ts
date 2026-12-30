/**
 * SPDX-FileCopyrightText: (c) 2026 Robert Tucker
 * SPDX-License-Identifier: MIT
 */
import { z } from "zod";
import {
  editFrontmatter,
  type FrontmatterEditResult,
  type FrontmatterValue,
} from "../vault/frontmatter-edit.js";
import { writeNote } from "../vault/note-io.js";
import type { VaultConfig } from "../vault/config.js";
import {
  UPDATE_FRONTMATTER_OUTPUT_SCHEMA,
  receiptResult,
  refusalNote,
  refusalResult,
  type UpdateFrontmatterSuccess,
} from "./receipt.js";

const frontmatterValueSchema: z.ZodType<FrontmatterValue> = z.lazy(() =>
  z.union([
    z.string(),
    z.number(),
    z.boolean(),
    z.null(),
    z.array(frontmatterValueSchema),
    z.record(z.string(), frontmatterValueSchema),
  ]),
);

export const updateFrontmatterInputSchema = {
  path: z
    .string()
    .min(1)
    .describe(
      "Vault-relative path to an existing Markdown note, for example `1-Projects/Example Project/_project.md`.",
    ),
  set: z
    .record(z.string().min(1), frontmatterValueSchema)
    .optional()
    .describe(
      "Top-level frontmatter keys to set or add. Date strings stay strings. New keys are appended in this order.",
    ),
  delete: z
    .array(z.string().min(1))
    .optional()
    .describe("Top-level frontmatter keys to remove. A missing key is a no-op."),
  expected_version: z
    .string()
    .optional()
    .describe(
      "sha256 version from read_note. The write is refused if the file changed since that read.",
    ),
};

const inputObjectSchema = z.object(updateFrontmatterInputSchema);

export const updateFrontmatterTool = {
  name: "update_frontmatter" as const,
  description:
    "Set or delete YAML frontmatter keys on an existing vault note. Untouched keys, comments, and the body stay byte-identical. Returns the keys that changed and the new sha256 version. " +
    refusalNote([
      "invalid_input",
      "invalid_path",
      "not_found",
      "unreadable",
      "invalid_encoding",
      "write_failed",
      "version_conflict",
      "invalid_frontmatter",
      "unsupported_edit",
    ]),
  inputSchema: updateFrontmatterInputSchema,
  outputSchema: UPDATE_FRONTMATTER_OUTPUT_SCHEMA,
  annotations: { readOnlyHint: false, destructiveHint: true },
  async handler(args: z.infer<typeof inputObjectSchema>, vaultPath: string, _config: VaultConfig) {
    const set = args.set ?? {};
    const del = args.delete ?? [];
    const overlap = Object.keys(set).filter((key) => del.includes(key));
    if (overlap.length > 0) {
      return refusalResult({
        ok: false as const,
        reason: "invalid_input" as const,
        message: `The same key cannot be in both set and delete: ${overlap.join(", ")}. Remove it from one of them and retry.`,
      });
    }

    let editRefusal: Extract<FrontmatterEditResult, { ok: false }> | undefined;
    let changedKeys: string[] = [];

    const written = await writeNote(vaultPath, args.path, args.expected_version, (current) => {
      const edited = editFrontmatter(current.text, set, del);
      if (!edited.ok) {
        editRefusal = edited;
        return current.text;
      }
      changedKeys = edited.changedKeys;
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
      });
    }

    const receipt: UpdateFrontmatterSuccess = {
      ok: true,
      path: written.path,
      changedKeys,
      version: written.version,
    };
    return receiptResult(receipt);
  },
};
