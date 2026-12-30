/**
 * SPDX-FileCopyrightText: (c) 2026 Robert Tucker
 * SPDX-License-Identifier: MIT
 */
import { readFile } from "node:fs/promises";
import path from "node:path";
import { applyDailyNoteSettings } from "./daily-settings.js";
import { parseFrontmatter } from "./frontmatter.js";

export interface VaultConfig {
  captureSection: string;
  workLogSection: string;
  endOfDayCheckSection: string;
  dailyNotesFolder: string;
  /** date-fns format for the daily-note filename (and nested path segments). */
  dailyNoteFormat: string;
  /**
   * Vault-relative template path with `.md`. Empty string means no template —
   * new notes use the built-in minimal fallback.
   */
  dailyNoteTemplate: string;
  inboxFolder: string;
  projectsFolder: string;
}

export const DEFAULT_CONFIG: VaultConfig = {
  captureSection: "Captures",
  workLogSection: "Work Log",
  endOfDayCheckSection: "End-of-Day Check",
  dailyNotesFolder: "0-Inbox/Daily",
  dailyNoteFormat: "yyyy-MM-dd",
  dailyNoteTemplate: "Templates/Daily Note.md",
  inboxFolder: "0-Inbox",
  projectsFolder: "1-Projects",
};

export const CONFIG_RELATIVE_PATH = "_system/PARA-conventions.md";

const FOLDER_KEYS = ["dailyNotesFolder", "inboxFolder", "projectsFolder"] as const;

const FRONTMATTER_KEY_MAP: Record<string, keyof VaultConfig> = {
  "capture-section": "captureSection",
  "work-log-section": "workLogSection",
  "end-of-day-check-section": "endOfDayCheckSection",
  "daily-notes-folder": "dailyNotesFolder",
  "inbox-folder": "inboxFolder",
  "projects-folder": "projectsFolder",
};

const IGNORED_KEYS = new Set(["created", "updated"]);
const SECTION_NAME_KEYS = {
  "capture-section": "captureSection",
  "work-log-section": "workLogSection",
} as const;

export type ConfigInspection =
  | { source: "file"; config: VaultConfig }
  | { source: "defaults"; config: VaultConfig }
  | { source: "error"; error: string; reason: "unreadable" | "invalid" };

/**
 * Loads the vault conventions without throwing, reporting where the config
 * came from. Only "the file isn't there" (ENOENT, or ENOTDIR when `_system`
 * is a file) means defaults; any other read failure is an error. A bare catch
 * used to collapse both into defaults, so an unreadable conventions file was
 * silently ignored — the same missing-vs-unreadable discrimination
 * readDailyNote and loadProject already apply.
 */
export async function inspectVaultConfig(vaultPath: string): Promise<ConfigInspection> {
  const configPath = path.join(vaultPath, CONFIG_RELATIVE_PATH);
  let raw: string;
  try {
    raw = await readFile(configPath, "utf8");
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") {
      return { source: "defaults", config: { ...DEFAULT_CONFIG } };
    }
    const message = e instanceof Error ? e.message : String(e);
    return { source: "error", reason: "unreadable", error: `Failed to read ${CONFIG_RELATIVE_PATH}: ${message}` };
  }
  const { data, error } = parseFrontmatter(raw);
  if (error) {
    return {
      source: "error",
      reason: "invalid",
      error: `Failed to parse ${CONFIG_RELATIVE_PATH} frontmatter: ${error}`,
    };
  }
  for (const key of Object.keys(data)) {
    if (!Object.hasOwn(FRONTMATTER_KEY_MAP, key) && !IGNORED_KEYS.has(key)) {
      return {
        source: "error",
        reason: "invalid",
        error: `Unknown key \`${key}\` in ${CONFIG_RELATIVE_PATH}`,
      };
    }
  }
  const merged: VaultConfig = { ...DEFAULT_CONFIG };
  for (const [fmKey, configKey] of Object.entries(SECTION_NAME_KEYS)) {
    if (!Object.hasOwn(data, fmKey)) continue;
    const name = sectionName(data[fmKey]);
    if (name === undefined) {
      return {
        source: "error",
        reason: "invalid",
        error: `\`${fmKey}\` in \`${CONFIG_RELATIVE_PATH}\` must be a non-empty name that does not start with \`#\` and does not contain a line break or a tab.`,
      };
    }
    merged[configKey] = name;
  }
  for (const [fmKey, configKey] of Object.entries(FRONTMATTER_KEY_MAP)) {
    if (Object.hasOwn(SECTION_NAME_KEYS, fmKey)) continue;
    const value = data[fmKey];
    if (typeof value === "string" && value.trim().length > 0) {
      merged[configKey] = value.trim();
    }
  }
  try {
    for (const key of FOLDER_KEYS) {
      assertContainedFolder(vaultPath, merged[key], key);
    }
  } catch (e) {
    return { source: "error", reason: "invalid", error: e instanceof Error ? e.message : String(e) };
  }
  return { source: "file", config: merged };
}

/**
 * Loads conventions, then overlays Obsidian Daily Notes settings when present
 * (see {@link applyDailyNoteSettings}). `inspectVaultConfig` stays
 * conventions-only so the doctor can report each source separately.
 */
export async function loadVaultConfig(vaultPath: string): Promise<VaultConfig> {
  const result = await inspectVaultConfig(vaultPath);
  if (result.source === "error") throw new Error(result.error);
  return applyDailyNoteSettings(vaultPath, result.config);
}

function sectionName(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const name = value.replace(/^ +| +$/g, "");
  if (name.length === 0 || name.startsWith("#") || /[\n\r\t]/.test(name)) return undefined;
  return name;
}

function assertContainedFolder(
  vaultRoot: string,
  value: string,
  key: keyof VaultConfig,
): void {
  if (path.isAbsolute(value)) {
    throw new Error(
      `${key} in ${CONFIG_RELATIVE_PATH} must be a vault-relative path, got absolute: ${value}`,
    );
  }
  const resolved = path.resolve(vaultRoot, value);
  if (
    resolved !== vaultRoot &&
    !resolved.startsWith(vaultRoot + path.sep)
  ) {
    throw new Error(
      `${key} in ${CONFIG_RELATIVE_PATH} resolves outside vault root: ${value}`,
    );
  }
}
