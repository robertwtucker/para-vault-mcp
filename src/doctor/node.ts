/**
 * SPDX-FileCopyrightText: (c) 2026 Robert Tucker
 * SPDX-License-Identifier: MIT
 */
// Keep this module free of runtime imports other than ./report.js (itself
// import-free): src/index.ts runs nodeGate before loading any vault
// dependency, so an old Node can still print the fix. A test enforces it.
import { formatReport, type CheckResult } from "./report.js";

// Mirrors package.json engines.node; a test keeps the two in step. Not read at
// runtime because package.json sits outside tsc's rootDir.
export const MIN_NODE_MAJOR = 22;

export function checkNode(nodeVersion: string): CheckResult {
  const major = Number(nodeVersion.split(".")[0]);
  const label = `Node ${nodeVersion} (needs ≥ ${MIN_NODE_MAJOR})`;
  return major >= MIN_NODE_MAJOR
    ? { status: "pass", label }
    : { status: "fail", label, fix: `install Node ${MIN_NODE_MAJOR} or newer` };
}

/** The report to print and stop on when Node is too old; undefined when it's new enough. */
export function nodeGate(nodeVersion: string): string | undefined {
  const result = checkNode(nodeVersion);
  return result.status === "fail" ? formatReport([result]) : undefined;
}
