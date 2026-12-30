/**
 * SPDX-FileCopyrightText: (c) 2026 Robert Tucker
 * SPDX-License-Identifier: MIT
 */
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { CONFIG_RELATIVE_PATH, type ConfigInspection, type VaultConfig } from "../vault/config.js";
import {
  DEFAULT_DAILY_TEMPLATE,
  OBSIDIAN_DAILY_NOTES_RELATIVE,
  type ResolvedDailyNotes,
  resolveDailyNoteSettings,
} from "../vault/daily-settings.js";
import {
  SUPPORTED_TEMPLATE_PLACEHOLDERS,
  dailyNotePath,
  dailyTemplateWriteProblem,
  hasSectionHeading,
  isSupportedTemplatePlaceholder,
} from "../vault/daily.js";
import { findProjects } from "../vault/projects.js";
import type { VaultPathInspection } from "../vault/path.js";
import type { CheckResult } from "./report.js";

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
  // Path values in failure labels go through JSON.stringify so stray quotes
  // and leading/trailing whitespace are visible.
  if (/^["']/.test(raw)) {
    return [
      {
        status: "fail",
        label: `OBSIDIAN_VAULT_PATH is wrapped in quotes: ${raw}`,
        fix: "remove the surrounding quotes; in JSON config the quotes belong to the string, not the path",
      },
    ];
  }
  // A relative value resolves against whatever directory the MCP client
  // launches from, so it fails even when it happens to resolve here.
  if (form === "relative") {
    return [
      {
        status: "fail",
        label: `OBSIDIAN_VAULT_PATH is relative: ${JSON.stringify(raw)}`,
        fix: "use an absolute path, e.g. /Users/you/vault",
      },
    ];
  }
  if (inspection.kind === "missing") {
    return [
      {
        status: "fail",
        label: `OBSIDIAN_VAULT_PATH does not exist: ${JSON.stringify(resolved)}`,
        fix: "point OBSIDIAN_VAULT_PATH at your vault's root folder",
      },
    ];
  }
  if (inspection.kind === "not-directory") {
    return [
      {
        status: "fail",
        label: `OBSIDIAN_VAULT_PATH is not a directory: ${JSON.stringify(resolved)}`,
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
        fix:
          inspection.reason === "unreadable"
            ? permissionFix(CONFIG_RELATIVE_PATH)
            : `fix or remove ${CONFIG_RELATIVE_PATH} (remove it to use the defaults)`,
      };
  }
}

/** Skip line for a check that needs the conventions file, which failed to load. */
export function skippedForConfig(name: string): CheckResult {
  return { status: "skip", label: `${name}: skipped until ${CONFIG_RELATIVE_PATH} is fixed` };
}

/**
 * Fix line for a path that exists but can't be read. On macOS this is often a
 * privacy block (EPERM) on iCloud Drive or ~/Documents rather than Unix
 * permissions, and the terminal running the doctor and the MCP client are
 * granted access separately.
 */
function permissionFix(rel: string): string {
  return `check the permissions on ${rel}; on macOS, also allow your terminal and your MCP client to access it (System Settings › Privacy & Security › Files and Folders)`;
}

const errorMessage = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** ENOENT/ENOTDIR mean "not there"; any other error means "there, but unreadable". */
const isAbsent = (e: unknown) => {
  const code = (e as NodeJS.ErrnoException).code;
  return code === "ENOENT" || code === "ENOTDIR";
};

type FolderState =
  | { kind: "directory" | "missing" | "not-directory" }
  | { kind: "unreadable"; error: string };

async function folderState(absPath: string): Promise<FolderState> {
  try {
    return { kind: (await stat(absPath)).isDirectory() ? "directory" : "not-directory" };
  } catch (e) {
    return isAbsent(e) ? { kind: "missing" } : { kind: "unreadable", error: errorMessage(e) };
  }
}

export async function checkProjects(vaultPath: string, config: VaultConfig): Promise<CheckResult[]> {
  const folder = config.projectsFolder;
  // findProjects can't tell a missing folder from an empty one (globby returns
  // [] for a missing cwd), so existence is checked first.
  const state = await folderState(path.join(vaultPath, folder));
  const setting = `set projects-folder in ${CONFIG_RELATIVE_PATH}`;
  switch (state.kind) {
    case "missing":
      return [{ status: "fail", label: `projects folder ${folder} not found`, fix: `create ${folder}/ in your vault, or ${setting}` }];
    case "not-directory":
      return [
        {
          status: "fail",
          label: `projects folder ${folder} is not a folder`,
          fix: `remove or rename the file at ${folder}, or ${setting}`,
        },
      ];
    case "unreadable":
      return [{ status: "fail", label: `projects folder ${folder} could not be read: ${state.error}`, fix: permissionFix(folder) }];
  }
  let found: Awaited<ReturnType<typeof findProjects>>;
  try {
    found = await findProjects(vaultPath, config);
  } catch (e) {
    // The folder stats as a directory but can't be listed (EACCES/EPERM).
    // findProjects wraps the filesystem error, which the doctor shows in full.
    const reason = e instanceof Error && e.cause !== undefined ? e.cause : e;
    return [{ status: "fail", label: `projects folder ${folder} could not be read: ${errorMessage(reason)}`, fix: permissionFix(folder) }];
  }
  const { projects, parseFailures } = found;
  const count = projects.filter((p) => p.hasProjectFile).length;
  const results: CheckResult[] = [
    { status: "pass", label: `${folder}: ${count} projects, ${parseFailures.length} parse failures` },
  ];
  if (parseFailures.length > 0) {
    results.push({
      status: "warn",
      label: `_project.md files that don't parse: ${parseFailures.map((f) => f.name).join(", ")}`,
    });
  }
  return results;
}

export async function checkDailyNotes(
  vaultPath: string,
  config: VaultConfig,
  now: Date,
): Promise<CheckResult[]> {
  const folder = config.dailyNotesFolder;
  const results: CheckResult[] = [];
  const state = await folderState(path.join(vaultPath, folder));
  if (state.kind === "missing") {
    results.push({ status: "warn", label: `daily-notes folder ${folder} not found; write tools create it on first write` });
  } else if (state.kind === "unreadable") {
    results.push({
      status: "fail",
      label: `daily-notes folder ${folder} could not be checked: ${state.error}`,
      fix: permissionFix(folder),
    });
  } else if (state.kind === "not-directory") {
    results.push({
      status: "fail",
      label: `daily-notes folder ${folder} is not a folder`,
      fix: `remove or rename the file at ${folder}, or set daily-notes-folder in ${CONFIG_RELATIVE_PATH}`,
    });
  } else {
    results.push({ status: "pass", label: `daily-notes folder: ${folder}` });
  }
  const note = dailyNotePath(vaultPath, now, config);
  const rel = path.relative(vaultPath, note).split(path.sep).join("/");
  const noteState = await folderState(note);
  const noteStatus =
    noteState.kind === "missing" ? "not created yet" : noteState.kind === "unreadable" ? "could not be checked" : "exists";
  results.push({ status: "info", label: `today's note: ${rel} (${noteStatus})` });
  return results;
}

const MAX_LISTED_PLACEHOLDERS = 3;

export async function checkTemplate(
  vaultPath: string,
  config: VaultConfig | undefined,
): Promise<CheckResult[]> {
  const templateRel = config?.dailyNoteTemplate ?? DEFAULT_DAILY_TEMPLATE;
  if (!templateRel) {
    const eod = config ? `## ${config.endOfDayCheckSection}` : "the End-of-Day section";
    return [
      {
        status: "warn",
        label: `no daily-note template configured; new notes use a built-in fallback without ${eod}`,
      },
    ];
  }

  let content: string;
  try {
    content = await readFile(path.join(vaultPath, templateRel), "utf8");
  } catch (e) {
    const eod = config ? `## ${config.endOfDayCheckSection}` : "the End-of-Day section";
    const fallback = `until then new daily notes use a built-in fallback without ${eod}`;
    return [
      isAbsent(e)
        ? { status: "fail", label: `${templateRel} not found`, fix: `create ${templateRel}; ${fallback}` }
        : {
            status: "fail",
            label: `${templateRel} could not be read: ${errorMessage(e)}`,
            fix: `${permissionFix(templateRel)}; ${fallback}`,
          },
    ];
  }

  const results: CheckResult[] = [];
  if (config === undefined) {
    results.push({ status: "pass", label: `${templateRel} found` });
    results.push(skippedForConfig("template headings"));
  } else {
    const sections = [config.captureSection, config.workLogSection, config.endOfDayCheckSection];
    const missing = sections.filter((s) => !hasSectionHeading(content, s));
    const writeProblem = dailyTemplateWriteProblem(content, config);
    const refuseWrite =
      writeProblem !== undefined &&
      (writeProblem.reason === "duplicate_heading" || writeProblem.reason === "unsupported_edit");
    if (missing.length === 0 && !refuseWrite) {
      results.push({ status: "pass", label: `${templateRel} has ${sections.map((s) => `## ${s}`).join(", ")}` });
    }
    if (refuseWrite && writeProblem) {
      results.push({
        status: "fail",
        label: `${templateRel}: ${writeProblem.message}`,
        fix:
          writeProblem.reason === "duplicate_heading"
            ? `keep a single "## ${writeProblem.section}" heading in ${templateRel}`
            : `close the open comment or code block in ${templateRel}`,
      });
    }
    for (const section of missing) {
      results.push({
        status: "fail",
        label: `${templateRel} has no ## ${section} heading`,
        fix: `add a "## ${section}" heading to ${templateRel}`,
      });
    }
  }

  const unsupported = [
    ...new Set([
      ...(content.match(/\{\{[^}]*\}\}/g) ?? []).filter((p) => !isSupportedTemplatePlaceholder(p)),
      ...(content.match(/<%[\s\S]*?%>/g) ?? []),
    ]),
  ];
  if (unsupported.length > 0) {
    const shown = unsupported.slice(0, MAX_LISTED_PLACEHOLDERS).join(", ");
    const more = unsupported.length > MAX_LISTED_PLACEHOLDERS ? `, +${unsupported.length - MAX_LISTED_PLACEHOLDERS} more` : "";
    const examples = SUPPORTED_TEMPLATE_PLACEHOLDERS.join(", ");
    results.push({
      status: "warn",
      label: `template placeholders this server leaves as-is: ${shown}${more} (fills ${examples}, and {{date:…}}/{{time:…}} with supported moment tokens; Templater is not expanded)`,
    });
  }
  return results;
}

/**
 * Reports how the server resolves Obsidian Daily Notes settings. After #85 the
 * server reads `.obsidian/daily-notes.json` directly, so this is no longer a
 * drift comparison — it surfaces source, unsupported formats, conventions
 * overrides, and Periodic Notes.
 */
export async function checkObsidianDailyNotes(
  vaultPath: string,
  config: VaultConfig | undefined,
  resolved?: ResolvedDailyNotes,
): Promise<CheckResult[]> {
  const results: CheckResult[] = [];
  const settingsFile = OBSIDIAN_DAILY_NOTES_RELATIVE;

  if (config === undefined) {
    results.push(skippedForConfig("Obsidian Daily Notes settings"));
    return results;
  }

  const daily = resolved ?? (await resolveDailyNoteSettings(vaultPath, config));

  if (daily.corePluginDisabled) {
    results.push({
      status: "info",
      label: `Obsidian core Daily Notes plugin is disabled; using folder "${daily.folder || "(vault root)"}", format ${daily.momentFormat}, template ${daily.template || "(none)"}`,
    });
  } else if (daily.source === "fallback") {
    const why =
      daily.settingsRead === "unreadable"
        ? `could not read ${settingsFile} (${daily.settingsReadError})`
        : daily.settingsRead === "invalid"
          ? `could not parse ${settingsFile}`
          : `no Obsidian Daily Notes settings found (${settingsFile})`;
    results.push({
      status: "info",
      label: `${why}; using folder "${daily.folder || "(vault root)"}", format ${daily.momentFormat}, template ${daily.template || "(none)"}`,
    });
  } else {
    if (daily.formatError) {
      results.push({
        status: "fail",
        label: daily.formatError,
        fix:
          daily.formatErrorKind === "escape"
            ? `under Obsidian Settings › Daily notes, keep the folder, template and date format inside the vault (no ".." segments, no leading "/"), or remove ${settingsFile}`
            : `change the Date format under Obsidian Settings › Daily notes to use supported moment tokens, or remove ${settingsFile} to fall back to YYYY-MM-DD`,
      });
    } else {
      results.push({
        status: "pass",
        label: `Obsidian Daily Notes: folder "${daily.folder || "(vault root)"}", format ${daily.momentFormat}, template ${daily.template || "(none)"}`,
      });
    }
    if (daily.conventionsFolderOverridden !== undefined) {
      results.push({
        status: "warn",
        label: `daily-notes-folder in ${CONFIG_RELATIVE_PATH} is "${daily.conventionsFolderOverridden}" but Obsidian's setting ("${daily.folder || "(vault root)"}") takes precedence`,
      });
    }
  }

  if (daily.periodicNotesEnabled) {
    results.push({
      status: "warn",
      label: "Periodic Notes is enabled; it overrides core Daily Notes settings, and its own settings aren't read",
    });
  }

  return results;
}

export async function checkInbox(vaultPath: string, config: VaultConfig): Promise<CheckResult> {
  const folder = config.inboxFolder;
  const state = await folderState(path.join(vaultPath, folder));
  switch (state.kind) {
    case "directory":
      return { status: "pass", label: `inbox folder: ${folder}` };
    case "unreadable":
      return {
        status: "warn",
        label: `inbox folder ${folder} could not be checked (${state.error}); the inbox will read as empty until permissions allow it`,
      };
    default:
      return { status: "warn", label: `inbox folder ${folder} not found; the inbox will read as empty` };
  }
}
