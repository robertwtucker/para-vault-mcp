import { describe, it, expect } from "vitest";
import {
  WRITE_TOOL_OUTPUT_SCHEMA,
  receiptResult,
  refusalResult,
  refusalSchema,
  writeReceiptSuccessSchema,
} from "../../src/tools/receipt.js";

describe("receipt helpers", () => {
  it("emits one JSON text block that matches structuredContent", () => {
    const receipt = {
      ok: true as const,
      path: "0-Inbox/Daily/2026-12-29.md",
      section: "Captures",
      position: "prepend" as const,
      line: "- hello",
      createdDailyNote: true,
      bytes: 7,
    };
    const result = receiptResult(receipt);
    expect(result.content).toHaveLength(1);
    expect(result.content[0]?.type).toBe("text");
    expect(JSON.parse(result.content[0]!.text)).toEqual(receipt);
    expect(result.structuredContent).toEqual(receipt);
    expect(result.isError).toBeUndefined();
  });

  it("marks refusals with isError and the same JSON in the text block", () => {
    const refusal = {
      ok: false as const,
      reason: "too_large" as const,
      message: "Refusing to capture: content too large (limit is 8192 bytes). Shorten the content and retry.",
      limitBytes: 8192,
    };
    const result = refusalResult(refusal);
    expect(result.isError).toBe(true);
    expect(result.structuredContent).toEqual(refusal);
    expect(JSON.parse(result.content[0]!.text)).toEqual(refusal);
  });

  it("uses camelCase response fields on the write-tool success schema", () => {
    const parsed = writeReceiptSuccessSchema.parse({
      ok: true,
      path: "0-Inbox/Daily/2026-12-29.md",
      section: "Captures",
      position: "prepend",
      line: "- hello",
      createdDailyNote: false,
      bytes: 7,
    });
    expect(parsed.createdDailyNote).toBe(false);
    expect(
      writeReceiptSuccessSchema.safeParse({
        ok: true,
        path: parsed.path,
        section: parsed.section,
        position: parsed.position,
        line: parsed.line,
        created_daily_note: false,
        bytes: parsed.bytes,
      }).success,
    ).toBe(false);
  });

  it("accepts a too_large refusal and an unknown reason on the capture/log_work output schema", () => {
    const refusal = {
      ok: false,
      reason: "too_large",
      message: "too large",
      limitBytes: 8192,
    };
    expect(WRITE_TOOL_OUTPUT_SCHEMA.parse(refusal)).toEqual(refusal);
    const unknown = { ok: false, reason: "added_later", message: "new" };
    expect(WRITE_TOOL_OUTPUT_SCHEMA.parse(unknown)).toEqual(unknown);
  });

  it("accepts any string as the reason in the refusal schema, and nothing else", () => {
    expect(refusalSchema.parse({ ok: false, reason: "too_large", message: "nope", limitBytes: 8192 }).reason).toBe(
      "too_large",
    );
    expect(refusalSchema.safeParse({ ok: false, reason: "added_later", message: "io" }).success).toBe(true);
    expect(refusalSchema.safeParse({ ok: false, reason: 1, message: "io" }).success).toBe(false);
    expect(refusalSchema.safeParse({ ok: false, message: "io" }).success).toBe(false);
  });

  // pnpm typecheck fails here if either helper starts to accept an unknown reason.
  it("does not let server code send a reason outside the union", () => {
    // @ts-expect-error -- not in RefusalReason
    refusalResult({ ok: false, reason: "added_later", message: "new" });
    // @ts-expect-error -- a plain string could hold any reason
    refusalResult({ ok: false, reason: "too_large" as string, message: "new" });
    // @ts-expect-error -- a refusal always has a reason
    refusalResult({ ok: false, message: "new" });
    // @ts-expect-error -- refusals go through refusalResult, which checks the reason
    receiptResult({ ok: false, reason: "added_later", message: "new" });
  });
});
