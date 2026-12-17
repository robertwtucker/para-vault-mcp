/**
 * SPDX-FileCopyrightText: (c) 2026 Robert Tucker
 * SPDX-License-Identifier: MIT
 */
import { readFile } from "node:fs/promises";
import path from "node:path";
import type { VaultConfig } from "./config.js";
import { format as formatDate } from "date-fns";
import { translateMomentFormat } from "./moment-format.js";

export const OBSIDIAN_DAILY_NOTES_RELATIVE = ".obsidian/daily-notes.json";
export const OBSIDIAN_CORE_PLUGINS_RELATIVE = ".obsidian/core-plugins.json";
export const OBSIDIAN_COMMUNITY_PLUGINS_RELATIVE = ".obsidian/community-plugins.json";

/** Obsidian's default Daily Notes filename format (moment.js). */
export const DEFAULT_MOMENT_FORMAT = "YYYY-MM-DD";

/** date-fns form of {@link DEFAULT_MOMENT_FORMAT}. */
export const DEFAULT_DATE_FNS_FORMAT = "yyyy-MM-dd";

/** Built-in template path when neither Obsidian nor a caller overrides it. */
export const DEFAULT_DAILY_TEMPLATE = "Templates/Daily Note.md";

/** Bare `{{date}}` / `{{time}}` defaults (Obsidian Templates plugin defaults). */
export const DEFAULT_PLACEHOLDER_DATE_FORMAT = "YYYY-MM-DD";
export const DEFAULT_PLACEHOLDER_TIME_FORMAT = "HH:mm";

export type DailyNotesSource = "obsidian" | "fallback";

export type DailyNotesFileRead = "ok" | "absent" | "invalid" | "unreadable";

export interface ResolvedDailyNotes {
  /** Vault-relative folder; `""` means the vault root. */
  folder: string;
  /** Moment.js format Obsidian stores (never empty after resolve). */
  momentFormat: string;
  /** date-fns format used for paths, or undefined when translation failed. */
  dateFnsFormat: string | undefined;
  formatError?: string;
  /**
   * Why `formatError` is set: a folder, template or filename format that would
   * leave the vault or daily-notes folder (#97), or a format token the server
   * can't translate. Lets the doctor give the matching fix.
   */
  formatErrorKind?: "escape" | "unsupported-token";
  /** Vault-relative template path with `.md`, or `""` for no template. */
  template: string;
  source: DailyNotesSource;
  periodicNotesEnabled: boolean;
  /** Conventions `daily-notes-folder` when Obsidian overrode it. */
  conventionsFolderOverridden?: string;
  corePluginDisabled: boolean;
  /** How `.obsidian/daily-notes.json` was read, when consulted. */
  settingsRead: DailyNotesFileRead;
  settingsReadError?: string;
}

type JsonRead =
  | { kind: "ok"; value: unknown }
  | { kind: "absent" }
  | { kind: "invalid" }
  | { kind: "unreadable"; error: string };

async function readJson(file: string): Promise<JsonRead> {
  let raw: string;
  try {
    raw = await readFile(file, "utf8");
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") return { kind: "absent" };
    return { kind: "unreadable", error: e instanceof Error ? e.message : String(e) };
  }
  try {
    return { kind: "ok", value: JSON.parse(raw) };
  } catch {
    return { kind: "invalid" };
  }
}

function stringField(obj: unknown, key: string): string | undefined {
  if (typeof obj !== "object" || obj === null) return undefined;
  const value = (obj as Record<string, unknown>)[key];
  return typeof value === "string" ? value : undefined;
}

/** Vault-relative path in canonical form: no `./`, no leading/trailing `/`; "" is the vault root. */
export function normalizeVaultRelative(s: string): string {
  const trimmed = path.posix.normalize(s).replace(/^\/+|\/+$/g, "");
  return trimmed === "." ? "" : trimmed;
}

export function normalizeTemplatePath(raw: string | undefined): string {
  if (raw === undefined || raw.trim() === "") return "";
  const normalized = normalizeVaultRelative(raw);
  if (normalized === "") return "";
  return normalized.endsWith(".md") ? normalized : `${normalized}.md`;
}

async function isDailyNotesCoreDisabled(vaultPath: string): Promise<boolean> {
  const plugins = await readJson(path.join(vaultPath, OBSIDIAN_CORE_PLUGINS_RELATIVE));
  if (plugins.kind !== "ok" || typeof plugins.value !== "object" || plugins.value === null) {
    return false;
  }
  return (plugins.value as Record<string, unknown>)["daily-notes"] === false;
}

async function isPeriodicNotesEnabled(vaultPath: string): Promise<boolean> {
  const plugins = await readJson(path.join(vaultPath, OBSIDIAN_COMMUNITY_PLUGINS_RELATIVE));
  return plugins.kind === "ok" && Array.isArray(plugins.value) && plugins.value.includes("periodic-notes");
}

function fallbackSettings(
  config: VaultConfig,
  extras: Partial<
    Pick<ResolvedDailyNotes, "periodicNotesEnabled" | "corePluginDisabled" | "settingsRead" | "settingsReadError">
  > = {},
): ResolvedDailyNotes {
  return {
    folder: config.dailyNotesFolder,
    momentFormat: DEFAULT_MOMENT_FORMAT,
    dateFnsFormat: DEFAULT_DATE_FNS_FORMAT,
    template: config.dailyNoteTemplate || DEFAULT_DAILY_TEMPLATE,
    source: "fallback",
    periodicNotesEnabled: extras.periodicNotesEnabled ?? false,
    corePluginDisabled: extras.corePluginDisabled ?? false,
    settingsRead: extras.settingsRead ?? "absent",
    settingsReadError: extras.settingsReadError,
  };
}

/**
 * Resolves the folder / format / template the server should use for daily notes.
 *
 * Precedence: when `.obsidian/daily-notes.json` is present, valid, and the core
 * Daily Notes plugin is not explicitly disabled, its folder/format/template win
 * over `daily-notes-folder` in PARA-conventions.md. Otherwise today's defaults
 * (and the conventions folder key) apply. Periodic Notes is detected only.
 */
export async function resolveDailyNoteSettings(
  vaultPath: string,
  config: VaultConfig,
): Promise<ResolvedDailyNotes> {
  const [coreDisabled, periodicNotesEnabled, settings] = await Promise.all([
    isDailyNotesCoreDisabled(vaultPath),
    isPeriodicNotesEnabled(vaultPath),
    readJson(path.join(vaultPath, OBSIDIAN_DAILY_NOTES_RELATIVE)),
  ]);

  if (coreDisabled) {
    return fallbackSettings(config, {
      periodicNotesEnabled,
      corePluginDisabled: true,
      settingsRead: settings.kind === "unreadable" ? "unreadable" : settings.kind === "invalid" ? "invalid" : settings.kind === "ok" ? "ok" : "absent",
      settingsReadError: settings.kind === "unreadable" ? settings.error : undefined,
    });
  }
  if (settings.kind !== "ok") {
    return fallbackSettings(config, {
      periodicNotesEnabled,
      corePluginDisabled: false,
      settingsRead: settings.kind === "unreadable" ? "unreadable" : settings.kind === "invalid" ? "invalid" : "absent",
      settingsReadError: settings.kind === "unreadable" ? settings.error : undefined,
    });
  }

  const folder = normalizeVaultRelative(stringField(settings.value, "folder") ?? "");
  const momentFormat = stringField(settings.value, "format") || DEFAULT_MOMENT_FORMAT;
  const template = normalizeTemplatePath(stringField(settings.value, "template"));

  const escapeError = vaultEscapeError(vaultPath, folder, "folder")
    ?? (template ? vaultEscapeError(vaultPath, template, "template") : undefined);
  if (escapeError) {
    return {
      ...fallbackSettings(config, {
        periodicNotesEnabled,
        corePluginDisabled: false,
        settingsRead: "ok",
      }),
      formatError: escapeError,
      formatErrorKind: "escape",
      source: "obsidian",
    };
  }

  const translated = translateMomentFormat(momentFormat);
  const formatEscape = translated.ok ? formatEscapeError(momentFormat, translated.format) : undefined;
  if (formatEscape) {
    return {
      ...fallbackSettings(config, {
        periodicNotesEnabled,
        corePluginDisabled: false,
        settingsRead: "ok",
      }),
      formatError: formatEscape,
      formatErrorKind: "escape",
      source: "obsidian",
    };
  }
  const conventionsFolder = normalizeVaultRelative(config.dailyNotesFolder);
  const conventionsFolderOverridden =
    conventionsFolder !== folder ? config.dailyNotesFolder : undefined;

  return {
    folder,
    momentFormat,
    dateFnsFormat: translated.ok ? translated.format : undefined,
    formatErrorKind: translated.ok ? undefined : "unsupported-token",
    formatError: translated.ok
      ? undefined
      : `Unsupported Obsidian Daily Notes format token "${translated.unsupported}" in "${momentFormat}". ` +
        "Supported tokens: YYYY YY MMMM MMM MM M DD D dddd ddd HH H hh h mm m ss s A a, and [literals].",
    template,
    source: "obsidian",
    periodicNotesEnabled,
    conventionsFolderOverridden,
    corePluginDisabled: false,
    settingsRead: "ok",
  };
}

// Any fixed date works: date tokens only ever produce letters and digits, never
// "." or a path separator, so a "..", "." or empty segment, or a leading
// separator, can only come from the format's literal text, which is the same
// for every date.
const FORMAT_SAMPLE_DATE = new Date(2026, 0, 1);

/**
 * The filename format may nest notes in subfolders ("YYYY/MM/YYYY-MM-DD"), but
 * it must never climb out of the daily-notes folder (#97). Checked on both
 * separators, since `\` is a separator on Windows.
 */
function formatEscapeError(momentFormat: string, dateFnsFormat: string): string | undefined {
  const sample = `${formatDate(FORMAT_SAMPLE_DATE, dateFnsFormat)}.md`;
  const climbs = sample.split(/[\\/]/).includes("..");
  if (climbs || path.isAbsolute(sample) || path.win32.isAbsolute(sample)) {
    return `Obsidian Daily Notes format "${momentFormat}" puts notes outside the daily-notes folder`;
  }
  return undefined;
}

function vaultEscapeError(vaultRoot: string, value: string, label: string): string | undefined {
  if (path.isAbsolute(value)) {
    return `Obsidian Daily Notes ${label} must be a vault-relative path, got absolute: ${value}`;
  }
  const resolved = path.resolve(vaultRoot, value);
  if (resolved !== vaultRoot && !resolved.startsWith(vaultRoot + path.sep)) {
    return `Obsidian Daily Notes ${label} resolves outside vault root: ${value}`;
  }
  return undefined;
}

/**
 * Returns a VaultConfig whose daily-note fields match {@link resolveDailyNoteSettings}.
 * Throws when the Obsidian format contains unsupported tokens.
 */
export async function applyDailyNoteSettings(
  vaultPath: string,
  config: VaultConfig,
): Promise<VaultConfig> {
  const resolved = await resolveDailyNoteSettings(vaultPath, config);
  if (resolved.formatError) throw new Error(resolved.formatError);
  return {
    ...config,
    dailyNotesFolder: resolved.folder,
    dailyNoteFormat: resolved.dateFnsFormat ?? DEFAULT_DATE_FNS_FORMAT,
    dailyNoteTemplate: resolved.template,
  };
}
