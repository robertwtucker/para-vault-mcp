/**
 * SPDX-FileCopyrightText: (c) 2026 Robert Tucker
 * SPDX-License-Identifier: MIT
 */
import { inspectVaultConfig } from "../vault/config.js";
import { applyDailyNoteSettings, resolveDailyNoteSettings } from "../vault/daily-settings.js";
import { inspectVaultPath } from "../vault/path.js";
import {
  checkConventions,
  checkDailyNotes,
  checkInbox,
  checkObsidianDailyNotes,
  checkProjects,
  checkTemplate,
  checkVaultPath,
  skippedForConfig,
} from "./checks.js";
import { checkNode } from "./node.js";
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
  const vault = pathInspection.resolved;
  // Never substitute defaults for a broken conventions file: a check run
  // against the wrong folder suggests the wrong fix.
  const conventions = configInspection.source === "error" ? undefined : configInspection.config;

  // Same overlay loadVaultConfig applies, so doctor paths match the server.
  // An unsupported Obsidian format fails the Obsidian check rather than
  // blocking every later check — apply only when translation succeeds.
  let config = conventions;
  let resolved = conventions ? await resolveDailyNoteSettings(vault, conventions) : undefined;
  if (conventions && resolved && !resolved.formatError) {
    config = await applyDailyNoteSettings(vault, conventions);
  }

  results.push(...(config ? await checkProjects(vault, config) : [skippedForConfig("projects folder")]));
  results.push(...(config ? await checkDailyNotes(vault, config, opts.now) : [skippedForConfig("daily notes")]));
  results.push(...(await checkTemplate(vault, config)));
  results.push(...(await checkObsidianDailyNotes(vault, conventions, resolved)));
  results.push(config ? await checkInbox(vault, config) : skippedForConfig("inbox"));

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
