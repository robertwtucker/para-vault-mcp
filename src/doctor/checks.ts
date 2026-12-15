/**
 * SPDX-FileCopyrightText: (c) 2026 Robert Tucker
 * SPDX-License-Identifier: MIT
 */
import { CONFIG_RELATIVE_PATH, type ConfigInspection } from "../vault/config.js";
import type { VaultPathInspection } from "../vault/path.js";
import type { CheckResult } from "./report.js";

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

export function checkVaultPath(inspection: VaultPathInspection): CheckResult[] {
  if (inspection.kind === "unset") {
    return [
      {
        status: "fail",
        label: "OBSIDIAN_VAULT_PATH is not set",
        fix: "set OBSIDIAN_VAULT_PATH to the absolute path of your vault, copied from your MCP client config",
      },
    ];
  }
  const { raw, resolved, form } = inspection;
  // A relative value resolves against whatever directory the MCP client
  // launches from, so it fails even when it happens to resolve here.
  if (form === "relative") {
    return [
      {
        status: "fail",
        label: `OBSIDIAN_VAULT_PATH is relative: ${raw}`,
        fix: "use an absolute path, e.g. /Users/you/vault (no surrounding quotes)",
      },
    ];
  }
  if (inspection.kind === "missing") {
    return [
      {
        status: "fail",
        label: `OBSIDIAN_VAULT_PATH does not exist: ${resolved}`,
        fix: "point OBSIDIAN_VAULT_PATH at your vault's root folder",
      },
    ];
  }
  if (inspection.kind === "not-directory") {
    return [
      {
        status: "fail",
        label: `OBSIDIAN_VAULT_PATH is not a directory: ${resolved}`,
        fix: "point OBSIDIAN_VAULT_PATH at your vault's root folder, not a file inside it",
      },
    ];
  }
  const results: CheckResult[] = [{ status: "pass", label: `vault: ${resolved}` }];
  if (form === "tilde") {
    results.push({
      status: "warn",
      label: `OBSIDIAN_VAULT_PATH starts with ~ (${raw}); this server expands it, but other clients and tools may not — prefer an absolute path`,
    });
  }
  return results;
}

export function checkConventions(inspection: ConfigInspection): CheckResult {
  switch (inspection.source) {
    case "file":
      return { status: "pass", label: `${CONFIG_RELATIVE_PATH} loaded` };
    case "defaults":
      return { status: "warn", label: `${CONFIG_RELATIVE_PATH} not found — defaults in use` };
    case "error":
      return {
        status: "fail",
        label: inspection.error,
        fix: `fix or remove ${CONFIG_RELATIVE_PATH} (remove it to use the defaults)`,
      };
  }
}
