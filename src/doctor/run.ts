/**
 * SPDX-FileCopyrightText: (c) 2026 Robert Tucker
 * SPDX-License-Identifier: MIT
 */
import { inspectVaultConfig } from "../vault/config.js";
import { inspectVaultPath } from "../vault/path.js";
import { checkConventions, checkNode, checkVaultPath } from "./checks.js";
import { exitCodeFor, formatReport, type CheckResult } from "./report.js";

export interface DoctorOptions {
  vaultPathRaw: string | undefined;
  nodeVersion: string;
  now: Date;
}

/**
 * Runs every check whose prerequisites hold. A check is skipped only when the
 * piece it depends on failed, and the skip line names that piece, so every
 * independent problem shows up on the first run.
 */
export async function runDoctor(opts: DoctorOptions): Promise<CheckResult[]> {
  const results: CheckResult[] = [checkNode(opts.nodeVersion)];

  const pathInspection = inspectVaultPath(opts.vaultPathRaw);
  const pathResults = checkVaultPath(pathInspection);
  results.push(...pathResults);
  if (pathInspection.kind !== "directory" || pathResults.some((r) => r.status === "fail")) {
    results.push({ status: "skip", label: "vault checks skipped until OBSIDIAN_VAULT_PATH is fixed" });
    return results;
  }

  const configInspection = await inspectVaultConfig(pathInspection.resolved);
  results.push(checkConventions(configInspection));

  return results;
}

export async function main(): Promise<0 | 1> {
  const results = await runDoctor({
    vaultPathRaw: process.env.OBSIDIAN_VAULT_PATH,
    nodeVersion: process.versions.node,
    now: new Date(),
  });
  console.log(formatReport(results));
  return exitCodeFor(results);
}
