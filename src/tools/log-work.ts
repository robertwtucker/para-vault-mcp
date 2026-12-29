/**
 * SPDX-FileCopyrightText: (c) 2026 Robert Tucker
 * SPDX-License-Identifier: MIT
 */
import { z } from "zod";
import { appendToSection, toVaultRelative } from "../vault/daily.js";
import type { VaultConfig } from "../vault/config.js";
import {
  WRITE_TOOL_OUTPUT_SCHEMA,
  receiptResult,
  refusalResult,
  type WriteReceiptSuccess,
} from "./receipt.js";

const MAX_BYTES = 8 * 1024;

export const logWorkInputSchema = {
  content: z
    .string()
    .min(1)
    .describe(
      "What you worked on or accomplished. Plain text or markdown; a list bullet is added automatically.",
    ),
};

const inputObjectSchema = z.object(logWorkInputSchema);

export const logWorkTool = {
  name: "log_work" as const,
  description:
    "Log a work-log entry (something done or worked on) to today's daily-note Work Log section.",
  inputSchema: logWorkInputSchema,
  outputSchema: WRITE_TOOL_OUTPUT_SCHEMA,
  async handler(args: z.infer<typeof inputObjectSchema>, vaultPath: string, config: VaultConfig) {
    if (Buffer.byteLength(args.content, "utf8") > MAX_BYTES) {
      return refusalResult({
        ok: false as const,
        reason: "too_large" as const,
        message: `Refusing to log: content too large (limit is ${MAX_BYTES} bytes). Shorten the content and retry.`,
        limitBytes: MAX_BYTES,
      });
    }
    const line = args.content.startsWith("- ") ? args.content : `- ${args.content}`;
    const written = await appendToSection(vaultPath, new Date(), config.workLogSection, line, config);
    const receipt: WriteReceiptSuccess = {
      ok: true,
      path: toVaultRelative(vaultPath, written.path),
      section: config.workLogSection,
      position: "append",
      line,
      createdDailyNote: written.createdDailyNote,
      bytes: Buffer.byteLength(line, "utf8"),
    };
    return receiptResult(receipt);
  },
};
