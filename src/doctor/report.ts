/**
 * SPDX-FileCopyrightText: (c) 2026 Robert Tucker
 * SPDX-License-Identifier: MIT
 */
export type CheckStatus = "pass" | "warn" | "fail" | "info" | "skip";

export interface CheckResult {
  status: CheckStatus;
  label: string;
  fix?: string;
}

const MARKERS: Record<CheckStatus, string> = {
  pass: "✓",
  warn: "!",
  fail: "✗",
  info: "·",
  skip: "-",
};

export function formatReport(results: CheckResult[]): string {
  const lines: string[] = [];
  for (const r of results) {
    lines.push(`${MARKERS[r.status]} ${r.label}`);
    if (r.fix !== undefined) lines.push(`    fix: ${r.fix}`);
  }
  const count = (s: CheckStatus) => results.filter((r) => r.status === s).length;
  const warnings = count("warn");
  lines.push("", `${count("pass")} passed, ${warnings} ${warnings === 1 ? "warning" : "warnings"}, ${count("fail")} failed`);
  return lines.join("\n");
}

export function exitCodeFor(results: CheckResult[]): 0 | 1 {
  return results.some((r) => r.status === "fail") ? 1 : 0;
}
