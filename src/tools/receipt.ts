/**
 * SPDX-FileCopyrightText: (c) 2026 Robert Tucker
 * SPDX-License-Identifier: MIT
 */
import { z } from "zod";

export type RefusalReason =
  | "too_large"
  | "invalid_input"
  | "invalid_path"
  | "not_found"
  | "unreadable"
  | "invalid_encoding"
  | "write_failed"
  | "version_conflict"
  | "invalid_frontmatter"
  | "unsupported_edit"
  | "heading_not_found"
  | "duplicate_heading"
  | "match_not_found"
  | "multiple_matches"
  | "multiple_projects"
  | "frontmatter_overlap";

export function refusalNote(reasons: readonly RefusalReason[]): string {
  return `Refusals set isError. Refusal reasons: ${reasons.join(", ")}. Treat an unknown reason as a general refusal.`;
}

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
  createdHeading: z.boolean(),
  mode: z.enum(["append", "prepend", "replace"]),
  version: z.string(),
});

export const patchNoteSuccessSchema = receiptSuccessBaseSchema.extend({
  version: z.string(),
});

// reason is published as a plain string, so that adding one later does not
// break clients. RefusalReason limits what this server can send.
export const refusalSchema = z.looseObject({
  ok: z.literal(false),
  message: z.string(),
  path: z.string().optional(),
  version: z.string().optional(),
  limitBytes: z.number().int().positive().optional(),
  matchCount: z.number().int().nonnegative().optional(),
  reason: z.string(),
});

export const WRITE_TOOL_OUTPUT_SCHEMA = z.discriminatedUnion("ok", [
  writeReceiptSuccessSchema,
  refusalSchema,
]);

export const READ_NOTE_OUTPUT_SCHEMA = z.discriminatedUnion("ok", [
  readNoteSuccessSchema,
  refusalSchema,
]);

export const UPDATE_FRONTMATTER_OUTPUT_SCHEMA = z.discriminatedUnion("ok", [
  updateFrontmatterSuccessSchema,
  refusalSchema,
]);

export const EDIT_SECTION_OUTPUT_SCHEMA = z.discriminatedUnion("ok", [
  editSectionSuccessSchema,
  refusalSchema,
]);

export const PATCH_NOTE_OUTPUT_SCHEMA = z.discriminatedUnion("ok", [
  patchNoteSuccessSchema,
  refusalSchema,
]);

export const nextActionNamedSuccessSchema = z.looseObject({
  name: z.string(),
  nextAction: z.string().nullable(),
});

export const nextActionListItemSchema = z.looseObject({
  name: z.string(),
  status: z.string().optional(),
  nextAction: z.string().nullable(),
  readError: z.string().optional(),
});

export const nextActionListSuccessSchema = z.looseObject({
  projects: z.array(nextActionListItemSchema),
});

// All three branches are objects, so the 2025-11-25 wire keeps an object
// outputSchema root. reason stays a plain string on the shared refusal.
export const NEXT_ACTION_OUTPUT_SCHEMA = z.union([
  nextActionNamedSuccessSchema,
  nextActionListSuccessSchema,
  refusalSchema,
]);

// Loose schemas infer an index signature, which would let a handler send a
// misspelled field unnoticed.
type KnownFields<T> = { [K in keyof T as string extends K ? never : K]: T[K] };

export type WriteReceiptSuccess = KnownFields<z.infer<typeof writeReceiptSuccessSchema>>;
export type WriteToolOutput = z.infer<typeof WRITE_TOOL_OUTPUT_SCHEMA>;
export type ReadNoteSuccess = KnownFields<z.infer<typeof readNoteSuccessSchema>>;
export type ReadNoteOutput = z.infer<typeof READ_NOTE_OUTPUT_SCHEMA>;
export type UpdateFrontmatterSuccess = KnownFields<z.infer<typeof updateFrontmatterSuccessSchema>>;
export type UpdateFrontmatterOutput = z.infer<typeof UPDATE_FRONTMATTER_OUTPUT_SCHEMA>;
export type EditSectionSuccess = KnownFields<z.infer<typeof editSectionSuccessSchema>>;
export type EditSectionOutput = z.infer<typeof EDIT_SECTION_OUTPUT_SCHEMA>;
export type PatchNoteSuccess = KnownFields<z.infer<typeof patchNoteSuccessSchema>>;
export type PatchNoteOutput = z.infer<typeof PATCH_NOTE_OUTPUT_SCHEMA>;
export type NextActionNamedSuccess = KnownFields<z.infer<typeof nextActionNamedSuccessSchema>>;
export type NextActionListItem = KnownFields<z.infer<typeof nextActionListItemSchema>>;
export type NextActionListSuccess = KnownFields<z.infer<typeof nextActionListSuccessSchema>>;
export type NextActionOutput = z.infer<typeof NEXT_ACTION_OUTPUT_SCHEMA>;

export type Refusal<Reason extends RefusalReason = RefusalReason> = Omit<
  KnownFields<z.infer<typeof refusalSchema>>,
  "reason"
> & { reason: Reason };

export interface ToolReceiptResult<T extends object> {
  content: { type: "text"; text: string }[];
  structuredContent: T;
  isError?: true;
}

export function receiptResult<T extends { ok: true }>(structuredContent: T): ToolReceiptResult<T> {
  return toolResult(structuredContent);
}

export function refusalResult<Reason extends RefusalReason>(
  structuredContent: Refusal<Reason>,
): ToolReceiptResult<Refusal<Reason>> {
  return { ...toolResult(structuredContent), isError: true };
}

function toolResult<T extends object>(structuredContent: T): ToolReceiptResult<T> {
  return {
    content: [{ type: "text" as const, text: JSON.stringify(structuredContent) }],
    structuredContent,
  };
}
