import { describe, it, expect } from "vitest";
import {
  WRITE_TOOL_OUTPUT_SCHEMA,
  receiptResult,
  refusalResult,
  refusalSchemaFor,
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

  it("accepts a too_large refusal on the capture/log_work output schema and rejects other reasons", () => {
    const refusal = {
      ok: false,
      reason: "too_large",
      message: "too large",
      limitBytes: 8192,
    };
    expect(WRITE_TOOL_OUTPUT_SCHEMA.parse(refusal)).toEqual(refusal);
    expect(
      WRITE_TOOL_OUTPUT_SCHEMA.safeParse({
        ok: false,
        reason: "not_found",
        message: "missing",
      }).success,
    ).toBe(false);
  });

  it("builds a refusal schema that lists only the reasons a tool can return", () => {
    const schema = refusalSchemaFor(["too_large"]);
    expect(schema.parse({ ok: false, reason: "too_large", message: "nope", limitBytes: 8192 }).reason).toBe(
      "too_large",
    );
    expect(schema.safeParse({ ok: false, reason: "write_failed", message: "io" }).success).toBe(false);
  });
});
