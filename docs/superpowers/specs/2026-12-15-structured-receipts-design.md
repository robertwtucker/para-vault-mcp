# Structured receipts for `capture` / `log_work` (design)

Issue: #83. Status: draft for approval (docs-only; no implementation in this PR).

## Intent

Make write-tool responses as inspectable as the read side. Keep the existing human prose as the `text` content block; add MCP-native `outputSchema` + `structuredContent` so an agent can see path, section, line, and whether today was created — without a follow-up `daily_review_status`. Mark oversize refusals with `isError: true` and a structured reason so clients stop having to parse prose.

Additive: no Breaking CHANGELOG entry if text stays.

## Goals / non-goals

- **Goals:** dual-emit prose + structured receipt on `capture` / `log_work`; one shared Zod `outputSchema` advertising a success∪refusal discriminated union; oversize refusal sets `isError: true` with `reason: "too_large"`; helpers report path + whether today's note was created; real `tools/call` tests (#43 path); README + CHANGELOG Added.
- **Non-goals:** changing doctor, config, or Obsidian daily-notes resolution; inventing refusal reasons beyond `too_large`; structured receipts on other tools; a Breaking API change.
- **Anti-goals:** dropping the human prose when structured content is present; advertising `outputSchema` without emitting matching `structuredContent` on success (SDK turns that into a protocol/tool error).

## Approaches

1. **Shared write-receipt module + helper signature changes (chosen).** One Zod schema and builders for both tools; `ensureDailyNote` / section writers return creation metadata; tools convert absolute paths to vault-relative receipts and dual-emit. Matches the issue sketch and keeps capture/log_work from drifting.
2. **Twin schema copies in `capture.ts` / `log-work.ts`.** Rejected — Robert chose a shared module.
3. **Success-only `outputSchema`, refuse arm undocumented.** Rejected — advertise the full union so `tools/list` documents refusals; still emit `structuredContent` on error paths (SDK skips validation when `isError` is true, but clients that read it need the shape).

## Design

### Receipt shape (frozen)

**Success:**

```ts
{
  ok: true,
  path: string,                    // vault-relative, POSIX separators
  section: string,                 // config.captureSection / config.workLogSection
  position: "prepend" | "append",  // capture → prepend; log_work → append
  line: string,                    // after "- " normalization
  createdDailyNote: boolean,       // true iff this call created today's file
  bytes: number                    // Buffer.byteLength(line, "utf8")
}
```

**Refusal (only intentional application-level refusal on these tools today):**

```ts
{
  ok: false,
  reason: "too_large",
  limitBytes: number               // 8 * 1024, same constant as today
}
```

Plus `isError: true` and the existing refusal prose in `content`. Keep success prose wording unchanged (it may still mention the section name as today).

`bytes` and `position` are kept (Robert). Count `bytes` on the **inserted line** (after `- ` prefix), not raw `args.content`. `position` is tool-owned — helpers need not return it.

### `outputSchema` advertising (frozen)

One shared Zod discriminated union on `ok` for both tools:

```ts
z.discriminatedUnion("ok", [
  z.object({
    ok: z.literal(true),
    path: z.string(),
    section: z.string(),
    position: z.enum(["prepend", "append"]),
    line: z.string(),
    createdDailyNote: z.boolean(),
    bytes: z.number().int().nonnegative(),
  }),
  z.object({
    ok: z.literal(false),
    reason: z.literal("too_large"),
    limitBytes: z.number().int().positive(),
  }),
]);
```

In `@modelcontextprotocol/server@2.4.0`, `validateToolOutput` returns early when `result.isError` is true. Still advertise the refusal arm and still emit `structuredContent` on refusals. Success paths **must** match the schema or the SDK errors.

### Shared module (frozen)

Extract schema + receipt helpers into something like `src/tools/write-receipt.ts` (exact name left to the builder). `capture` and `log_work` import it; do not duplicate the union.

### Internal signatures

```ts
// daily.ts
export interface EnsureDailyNoteResult {
  path: string;      // absolute
  created: boolean;
}

export async function ensureDailyNote(...): Promise<EnsureDailyNoteResult>;

export interface SectionWriteResult {
  path: string;              // absolute
  createdDailyNote: boolean;
}

export async function appendToSection(...): Promise<SectionWriteResult>;
export async function prependToSectionList(...): Promise<SectionWriteResult>;
```

Compute `created` / `createdDailyNote` **inside** the per-path mutex so concurrent first-writes don't both claim `true`. Creation means "did `stat` miss then this call write the file?" — not which template/settings source won. Export or reuse `toVaultRelative` so receipt `path` matches `inboxStatus` / doctor (vault-relative POSIX, including nested daily layouts from #85).

Doctor does not call the writers or `ensureDailyNote`. No doctor change.

### Server wiring

- Widen `ToolHandler` (or use SDK `CallToolResult`) so handlers may return `structuredContent` + `isError`.
- Pass `outputSchema` only for `capture` and `log_work` in this change.
- Other tools unchanged; `tools/list` should show `outputSchema` only on those two.

### Refusals in / out of scope

| Path | After #83 |
| --- | --- |
| Content `> MAX_BYTES` (8 KiB) | `isError: true`, prose unchanged, structured `{ ok: false, reason: "too_large", limitBytes: 8192 }` |
| Zod input failures | Pre-handler SDK error — no structured receipt |
| FS / IO throws | Generic SDK `createToolError` — no new `reason` |
| Section heading created on the fly | Still success; `createdDailyNote` independent |

### Decisions open for revisit (plan recommendations; Robert did not answer)

These are recorded as the working defaults for implementation. Robert can override before or during the build without reopening the frozen items above.

5. **Helper return path form — absolute (tools relativize).** Mirrors today's `ensureDailyNote` absolute return; tests that `readFileSync` the path stay simple. Alternative: helpers return vault-relative only.
6. **`reason` enum — only `too_large`.** Do not leave an open string or pre-populate future IO reasons. Extend the union + CHANGELOG when a new refusal appears.

### Release train (frozen as tentative)

**Tentative late v0.7 rider; v0.8 is the likely fallback if the theme train is already closed.** Not part of the v0.7 "second vault / first contact" theme (doctor / skills / examples). Independent, additive, low blast radius — own PR, not bundled with doctor. CHANGELOG under Added; do not claim the theme in the release blurb.

### Docs / CHANGELOG (at implementation time)

- README tool table: structured receipt fields + oversize `isError`; optionally fix "Append" for `capture` → it **prepends**.
- CHANGELOG `[Unreleased]` → Added: structured receipts + `isError` on oversize refusal for `capture` / `log_work` (#83). Not Breaking.

### Tests (at implementation time)

Extend the real `tools/call` harness (`test/server.integration.test.ts` or sibling) with a writable temp vault:

| Case | Assert |
| --- | --- |
| `capture` success, new daily | `createdDailyNote: true`, `position: "prepend"`, vault-relative `path`, file contains `line` |
| `capture` success, existing daily | `createdDailyNote: false` |
| `log_work` success | `position: "append"`, Work Log section |
| Oversize refusal | `isError`, `reason: "too_large"`, `limitBytes: 8192`, no write |
| `tools/list` | Only `capture` / `log_work` gain `outputSchema` |

Also update unit tests for handlers and `daily.ts` (`ensureDailyNote` `{ path, created }`, writers under the lock).

## Left to the builder

Exact module filenames under `src/`, helper/result type names, receipt builder API, and whether integration cases live in the existing server integration file or a sibling. Implementation plan belongs under `docs/superpowers/plans/` when coding starts — this spec freezes the receipt contract and decisions only.
