/**
 * SPDX-FileCopyrightText: (c) 2026 Robert Tucker
 * SPDX-License-Identifier: MIT
 */
import { InvalidEncodingError, UnreadableDailyNoteError } from "../vault/daily.js";
import { errorMessage } from "../vault/note-io.js";
import { refusalResult } from "./receipt.js";

export function dailyWriteRefusal(error: unknown, notePath: string) {
  if (error instanceof UnreadableDailyNoteError) {
    return refusalResult({
      ok: false as const,
      reason: "unreadable" as const,
      message: error.message,
      path: notePath,
    });
  }
  if (error instanceof InvalidEncodingError) {
    return refusalResult({
      ok: false as const,
      reason: "invalid_encoding" as const,
      message: error.message,
      path: notePath,
    });
  }
  return refusalResult({
    ok: false as const,
    reason: "write_failed" as const,
    message: `Write failed: ${errorMessage(error)}`,
    path: notePath,
  });
}
