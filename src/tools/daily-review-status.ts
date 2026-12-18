/**
 * SPDX-FileCopyrightText: (c) 2026 Robert Tucker
 * SPDX-License-Identifier: MIT
 */
import { z } from "zod";
import { inboxStatus } from "../vault/daily.js";
import { readConventionsBody } from "../vault/conventions.js";
import type { VaultConfig } from "../vault/config.js";

export const dailyReviewStatusInputSchema = {
  include_body: z
    .boolean()
    .optional()
    .describe(
      "When true, include today's on-disk daily-note body under the `dailyNoteBody` response field as {content, truncated, totalBytes, error?}. Read at call time — no caching, so successive calls reflect live edits. Content is capped at 128 KB with UTF-8-safe truncation; the `truncated` flag surfaces the cut explicitly. Defaults to false.",
    ),
  include_previous_body: z
    .boolean()
    .optional()
    .describe(
      "When true, include the previous daily note's on-disk body under `previousDailyNoteBody` in the same envelope shape as `dailyNoteBody`. Only populated when `previousDailyNotePath` resolves to a real file. Defaults to false.",
    ),
  include_conventions_body: z
    .boolean()
    .optional()
    .describe(
      "When true, include the body (frontmatter stripped) of `_system/PARA-conventions.md` under `conventionsBody` in the same envelope shape as `dailyNoteBody`. Read at call time — no caching. Omitted when the file is absent. This is where vault owners write their own review steps. Defaults to false.",
    ),
};

const inputObjectSchema = z.object(dailyReviewStatusInputSchema);

export const dailyReviewStatusTool = {
  name: "daily_review_status" as const,
  description:
    "Report the state of today's daily-review surface: whether today's daily note exists, the unprocessed items in 0-Inbox/ (count and the list itself, sorted oldest-first by mtime), the vault-relative path of the most recent prior daily note for reconciliation, and the state of the End-of-Day Check checkboxes (if the note has them). Opt in to `include_body: true` to receive today's on-disk daily-note body directly (freshness invariant: read at call time, no caching), and `include_previous_body: true` for the previous note's body, and `include_conventions_body: true` for the body of `_system/PARA-conventions.md` (where the vault owner writes their own review steps). Body fields carry `{content, truncated, totalBytes}` with a 128 KB cap; `truncated: true` surfaces the cut explicitly rather than silently trimming. If today's note exists but cannot be read, `dailyNoteExists` stays true and `dailyNoteError` carries the reason — a present-but-unreadable note is not the same state as an absent one.",
  inputSchema: dailyReviewStatusInputSchema,
  async handler(args: z.infer<typeof inputObjectSchema>, vaultPath: string, config: VaultConfig) {
    const status = await inboxStatus(vaultPath, new Date(), config, {
      includeBody: args.include_body,
      includePreviousBody: args.include_previous_body,
    });
    const conventionsBody = args.include_conventions_body ? await readConventionsBody(vaultPath) : undefined;
    const response = conventionsBody ? { ...status, conventionsBody } : status;
    return { content: [{ type: "text" as const, text: JSON.stringify(response, null, 2) }] };
  },
};
