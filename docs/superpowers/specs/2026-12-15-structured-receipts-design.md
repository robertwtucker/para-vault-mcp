# Structured receipts for `capture` / `log_work` (design)

Issue: #83. Status: approved for v0.9, including the 2026-12-28 amendment on the issue. Where this document and that amendment differ, the amendment wins; this file matches the amendment.

## Intent

Make write-tool responses as inspectable as the read side. `capture` and `log_work` return MCP `outputSchema` + `structuredContent`, and the text block is the same JSON, so an agent can see path, section, line, and whether today was created without a follow-up `daily_review_status`. Oversize refusals set `isError: true` and a structured reason.

## Goals / non-goals

- **Goals:** shared receipt and refusal helpers in `src/tools/receipt.ts`; structured receipts on `capture` / `log_work`; JSON text for success and refusal; helpers report path + whether today's note was created; real `tools/call` tests on both protocol eras; README + CHANGELOG.
- **Non-goals:** new tools (#129–#132); changing what `capture` and `log_work` write; changing doctor, config, or Obsidian daily-notes resolution; changing `capture` / `log_work` annotations.
- **Anti-goals:** advertising `outputSchema` without emitting matching `structuredContent` on success.

## Field naming

Input parameters stay snake_case. Response fields are camelCase (`createdDailyNote`). Fields that mirror a frontmatter key keep that key's spelling. #129–#132 follow this rule.

## Design

### Shared module

`src/tools/receipt.ts` holds success/refusal helpers, the shared refusal reasons, and the write-tool `outputSchema`. Later tools reuse the helpers and extend the refusal reasons.

**Success base:** `{ ok: true, path: string }` with a vault-relative POSIX path.

**`capture` / `log_work` success:**

```ts
{
  ok: true,
  path: string,
  section: string,
  position: "prepend" | "append",
  line: string,
  createdDailyNote: boolean,
  bytes: number
}
```

`bytes` is the UTF-8 length of the inserted line after `- ` normalization. `position` is tool-owned: `capture` prepends, `log_work` appends.

**Refusal** (always with `isError: true`):

```ts
{
  ok: false,
  reason: "too_large" | "invalid_input" | "invalid_path" | "not_found"
        | "unreadable" | "write_failed" | "version_conflict"
        | "invalid_frontmatter" | "heading_not_found" | "duplicate_heading"
        | "match_not_found" | "multiple_matches" | "frontmatter_overlap",
  message: string,
  path?: string,
  version?: string,
  limitBytes?: number,
  matchCount?: number
}
```

Each tool's `outputSchema` is a Zod discriminated union on `ok` of its success shape and a refusal shape that lists only the reasons that tool can return. `capture` and `log_work` currently return only `too_large`. The SDK skips `outputSchema` validation when `isError` is true, so tests check refusal shapes against the schema themselves.

### Text content

Success and refusal each return one text block containing `JSON.stringify(structuredContent)`. The refusal `message` is the readable explanation. SDK-generated invalid-input errors stay the SDK's text-only `isError` results.

### Internal signatures

`ensureDailyNote` returns `{ path, created }`. `appendToSection` and `prependToSectionList` return `{ path, createdDailyNote }`, with `path` absolute. Creation is computed inside the per-path mutex. Tools convert the path to vault-relative POSIX form.

### Server wiring

`src/server.ts` passes through `outputSchema`, `annotations`, `title`, `structuredContent`, and `isError`. This issue adds `outputSchema` only on `capture` and `log_work` and leaves their annotations unchanged.

### Docs / CHANGELOG

- README tool table: structured receipt fields, JSON text, oversize `isError`. `capture` prepends.
- CHANGELOG `[Unreleased]`: structured receipts under Added; the changed `capture` / `log_work` text under Changed.
