/**
 * SPDX-FileCopyrightText: (c) 2026 Robert Tucker
 * SPDX-License-Identifier: MIT
 */
import { z } from "zod";
import {
  InvalidEncodingError,
  dailyNotePath,
  prependToSectionList,
  toVaultRelative,
  type SectionWriteResult,
} from "../vault/daily.js";
import type { VaultConfig } from "../vault/config.js";
import { errorMessage } from "../vault/note-io.js";
import {
  WRITE_TOOL_OUTPUT_SCHEMA,
  receiptResult,
  refusalNote,
  refusalResult,
  type WriteReceiptSuccess,
} from "./receipt.js";

const MAX_BYTES = 8 * 1024;

export const captureInputSchema = {
  content: z
    .string()
    .min(1)
    .describe(
      "Idea, URL, or note to capture for later processing. Plain text or markdown; a list bullet is added automatically.",
    ),
};

const inputObjectSchema = z.object(captureInputSchema);

export const captureTool = {
  name: "capture" as const,
  description:
    "Capture an idea, URL, or quick note into today's daily-note Captures section for later processing. " +
    refusalNote(["too_large", "invalid_encoding", "write_failed"]),
  inputSchema: captureInputSchema,
  outputSchema: WRITE_TOOL_OUTPUT_SCHEMA,
  async handler(args: z.infer<typeof inputObjectSchema>, vaultPath: string, config: VaultConfig) {
    if (Buffer.byteLength(args.content, "utf8") > MAX_BYTES) {
      return refusalResult({
        ok: false as const,
        reason: "too_large" as const,
        message: `Refusing to capture: content too large (limit is ${MAX_BYTES} bytes). Shorten the content and retry.`,
        limitBytes: MAX_BYTES,
      });
    }
    const line = args.content.startsWith("- ") ? args.content : `- ${args.content}`;
    const date = new Date();
    const notePath = toVaultRelative(vaultPath, dailyNotePath(vaultPath, date, config));
    let written: SectionWriteResult;
    try {
      written = await prependToSectionList(vaultPath, date, config.captureSection, line, config);
    } catch (e) {
      if (e instanceof InvalidEncodingError) {
        return refusalResult({
          ok: false as const,
          reason: "invalid_encoding" as const,
          message: e.message,
          path: notePath,
        });
      }
      return refusalResult({
        ok: false as const,
        reason: "write_failed" as const,
        message: `Write failed: ${errorMessage(e)}`,
        path: notePath,
      });
    }
    const receipt: WriteReceiptSuccess = {
      ok: true,
      path: notePath,
      section: config.captureSection,
      position: "prepend",
      line: written.line,
      createdDailyNote: written.createdDailyNote,
      bytes: Buffer.byteLength(written.line, "utf8"),
    };
    return receiptResult(receipt);
  },
};
