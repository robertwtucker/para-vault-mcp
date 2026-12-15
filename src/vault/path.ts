/**
 * SPDX-FileCopyrightText: (c) 2026 Robert Tucker
 * SPDX-License-Identifier: MIT
 */
import { statSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

export type VaultPathForm = "absolute" | "tilde" | "relative";

export type VaultPathInspection =
  | { kind: "unset" }
  | {
      kind: "missing" | "not-directory" | "directory";
      raw: string;
      resolved: string;
      form: VaultPathForm;
    };

export function inspectVaultPath(raw: string | undefined): VaultPathInspection {
  if (!raw) return { kind: "unset" };
  const form: VaultPathForm = raw.startsWith("~")
    ? "tilde"
    : path.isAbsolute(raw)
      ? "absolute"
      : "relative";
  const expanded = form === "tilde" ? path.join(homedir(), raw.slice(1)) : raw;
  const resolved = path.resolve(expanded);
  let stat;
  try {
    stat = statSync(resolved);
  } catch {
    return { kind: "missing", raw, resolved, form };
  }
  return { kind: stat.isDirectory() ? "directory" : "not-directory", raw, resolved, form };
}

export function resolveVaultPath(): string {
  const result = inspectVaultPath(process.env.OBSIDIAN_VAULT_PATH);
  switch (result.kind) {
    case "unset":
      throw new Error(
        "OBSIDIAN_VAULT_PATH is not set. Set it to the absolute path of your Obsidian vault, " +
          "e.g. OBSIDIAN_VAULT_PATH=/Users/you/vault.",
      );
    case "missing":
      throw new Error(`OBSIDIAN_VAULT_PATH does not exist: ${result.resolved}`);
    case "not-directory":
      throw new Error(`OBSIDIAN_VAULT_PATH is not a directory: ${result.resolved}`);
    case "directory":
      return result.resolved;
  }
}
