/**
 * SPDX-FileCopyrightText: (c) 2026 Robert Tucker
 * SPDX-License-Identifier: MIT
 */
import { z } from "zod";

export const REFUSAL_REASONS = [
  "too_large",
  "invalid_input",
  "invalid_path",
  "not_found",
  "unreadable",
  "write_failed",
  "version_conflict",
  "invalid_frontmatter",
  "heading_not_found",
  "duplicate_heading",
  "match_not_found",
  "multiple_matches",
  "frontmatter_overlap",
] as const;

export type RefusalReason = (typeof REFUSAL_REASONS)[number];

// z.object is not enough: for output schemas Zod publishes it with
// additionalProperties: false, so clients would reject fields added later.
export const receiptSuccessBaseSchema = z.looseObject({
  ok: z.literal(true),
  path: z.string(),
});

export const writeReceiptSuccessSchema = receiptSuccessBaseSchema.extend({
  section: z.string(),
  position: z.enum(["prepend", "append"]),
  line: z.string(),
  createdDailyNote: z.boolean(),
  bytes: z.number().int().nonnegative(),
});

export const readNoteSuccessSchema = receiptSuccessBaseSchema.extend({
  frontmatter: z.record(z.string(), z.unknown()),
  rawFrontmatter: z.string(),
  body: z.string(),
  version: z.string(),
  frontmatterError: z.string().optional(),
});

export const updateFrontmatterSuccessSchema = receiptSuccessBaseSchema.extend({
  changedKeys: z.array(z.string()),
  version: z.string(),
});

export const editSectionSuccessSchema = receiptSuccessBaseSchema.extend({
  heading: z.string(),
  mode: z.enum(["append", "prepend", "replace"]),
  version: z.string(),
});

export const patchNoteSuccessSchema = receiptSuccessBaseSchema.extend({
  version: z.string(),
});

const refusalFields = {
  ok: z.literal(false as const),
  message: z.string(),
  path: z.string().optional(),
  version: z.string().optional(),
  limitBytes: z.number().int().positive().optional(),
  matchCount: z.number().int().nonnegative().optional(),
};

export function refusalSchemaFor<const Reasons extends readonly [RefusalReason, ...RefusalReason[]]>(
  reasons: Reasons,
) {
  return z.looseObject({
    ...refusalFields,
    reason: z.enum(reasons),
  });
}

export const writeToolRefusalSchema = refusalSchemaFor(["too_large", "write_failed"]);

export const WRITE_TOOL_OUTPUT_SCHEMA = z.discriminatedUnion("ok", [
  writeReceiptSuccessSchema,
  writeToolRefusalSchema,
]);

export const readNoteRefusalSchema = refusalSchemaFor(["invalid_path", "not_found", "unreadable"]);

export const READ_NOTE_OUTPUT_SCHEMA = z.discriminatedUnion("ok", [
  readNoteSuccessSchema,
  readNoteRefusalSchema,
]);

export const updateFrontmatterRefusalSchema = refusalSchemaFor([
  "invalid_input",
  "invalid_path",
  "not_found",
  "unreadable",
  "write_failed",
  "version_conflict",
  "invalid_frontmatter",
]);

export const UPDATE_FRONTMATTER_OUTPUT_SCHEMA = z.discriminatedUnion("ok", [
  updateFrontmatterSuccessSchema,
  updateFrontmatterRefusalSchema,
]);

export const editSectionRefusalSchema = refusalSchemaFor([
  "invalid_input",
  "invalid_path",
  "not_found",
  "unreadable",
  "write_failed",
  "version_conflict",
  "heading_not_found",
  "duplicate_heading",
]);

export const EDIT_SECTION_OUTPUT_SCHEMA = z.discriminatedUnion("ok", [
  editSectionSuccessSchema,
  editSectionRefusalSchema,
]);

export const patchNoteRefusalSchema = refusalSchemaFor([
  "invalid_input",
  "invalid_path",
  "not_found",
  "unreadable",
  "write_failed",
  "version_conflict",
  "match_not_found",
  "multiple_matches",
  "frontmatter_overlap",
]);

export const PATCH_NOTE_OUTPUT_SCHEMA = z.discriminatedUnion("ok", [
  patchNoteSuccessSchema,
  patchNoteRefusalSchema,
]);

// Loose schemas infer an index signature, which would let a handler send a
// misspelled field unnoticed.
type KnownFields<T> = { [K in keyof T as string extends K ? never : K]: T[K] };

export type WriteReceiptSuccess = KnownFields<z.infer<typeof writeReceiptSuccessSchema>>;
export type WriteToolRefusal = z.infer<typeof writeToolRefusalSchema>;
export type WriteToolOutput = z.infer<typeof WRITE_TOOL_OUTPUT_SCHEMA>;
export type ReadNoteSuccess = KnownFields<z.infer<typeof readNoteSuccessSchema>>;
export type ReadNoteOutput = z.infer<typeof READ_NOTE_OUTPUT_SCHEMA>;
export type UpdateFrontmatterSuccess = KnownFields<z.infer<typeof updateFrontmatterSuccessSchema>>;
export type UpdateFrontmatterOutput = z.infer<typeof UPDATE_FRONTMATTER_OUTPUT_SCHEMA>;
export type EditSectionSuccess = KnownFields<z.infer<typeof editSectionSuccessSchema>>;
export type EditSectionOutput = z.infer<typeof EDIT_SECTION_OUTPUT_SCHEMA>;
export type PatchNoteSuccess = KnownFields<z.infer<typeof patchNoteSuccessSchema>>;
export type PatchNoteOutput = z.infer<typeof PATCH_NOTE_OUTPUT_SCHEMA>;

export interface ToolReceiptResult<T extends object> {
  content: { type: "text"; text: string }[];
  structuredContent: T;
  isError?: true;
}

export function receiptResult<T extends object>(structuredContent: T): ToolReceiptResult<T> {
  return {
    content: [{ type: "text" as const, text: JSON.stringify(structuredContent) }],
    structuredContent,
  };
}

export function refusalResult<T extends { ok: false }>(structuredContent: T): ToolReceiptResult<T> {
  return {
    ...receiptResult(structuredContent),
    isError: true,
  };
}
