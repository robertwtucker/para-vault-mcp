import { describe, it, expect } from "vitest";
import { formatReport, exitCodeFor } from "../../src/doctor/report.js";

describe("formatReport", () => {
  it("prints one marker line per result, a fix line, and a summary", () => {
    const out = formatReport([
      { status: "pass", label: "a" },
      { status: "fail", label: "b", fix: "do c" },
    ]);
    expect(out).toBe("✓ a\n✗ b\n    fix: do c\n\n1 passed, 0 warnings, 1 failed");
  });

  it("uses distinct markers for warn, info, and skip", () => {
    const out = formatReport([
      { status: "warn", label: "w" },
      { status: "info", label: "i" },
      { status: "skip", label: "s" },
    ]);
    expect(out).toBe("! w\n· i\n- s\n\n0 passed, 1 warning, 0 failed");
  });
});

it("pluralizes warnings other than one", () => {
  expect(formatReport([{ status: "warn", label: "a" }, { status: "warn", label: "b" }])).toMatch(/2 warnings/);
  expect(formatReport([])).toMatch(/0 warnings/);
});

describe("exitCodeFor", () => {
  it("returns 0 when nothing failed", () => {
    expect(
      exitCodeFor([
        { status: "pass", label: "" },
        { status: "warn", label: "" },
        { status: "info", label: "" },
        { status: "skip", label: "" },
      ]),
    ).toBe(0);
  });

  it("returns 1 when any check failed", () => {
    expect(exitCodeFor([{ status: "pass", label: "" }, { status: "fail", label: "" }])).toBe(1);
  });
});
