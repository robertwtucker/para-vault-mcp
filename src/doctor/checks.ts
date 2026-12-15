/**
 * SPDX-FileCopyrightText: (c) 2026 Robert Tucker
 * SPDX-License-Identifier: MIT
 */
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { CONFIG_RELATIVE_PATH, type ConfigInspection, type VaultConfig } from "../vault/config.js";
import {
  SUPPORTED_TEMPLATE_PLACEHOLDERS,
  TEMPLATE_RELATIVE_PATH,
  dailyNotePath,
  hasSectionHeading,
} from "../vault/daily.js";
import { findProjects } from "../vault/projects.js";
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
    return [{ status: "fail", label: `projects folder ${folder} could not be read: ${errorMessage(e)}`, fix: permissionFix(folder) }];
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
  let content: string;
  try {
    content = await readFile(path.join(vaultPath, TEMPLATE_RELATIVE_PATH), "utf8");
  } catch (e) {
    const eod = config ? `## ${config.endOfDayCheckSection}` : "the End-of-Day section";
    const fallback = `until then new daily notes use a built-in fallback without ${eod}`;
    return [
      isAbsent(e)
        ? { status: "fail", label: `${TEMPLATE_RELATIVE_PATH} not found`, fix: `create ${TEMPLATE_RELATIVE_PATH}; ${fallback}` }
        : {
            status: "fail",
            label: `${TEMPLATE_RELATIVE_PATH} could not be read: ${errorMessage(e)}`,
            fix: `${permissionFix(TEMPLATE_RELATIVE_PATH)}; ${fallback}`,
          },
    ];
  }

  const results: CheckResult[] = [];
  if (config === undefined) {
    results.push({ status: "pass", label: `${TEMPLATE_RELATIVE_PATH} found` });
    results.push(skippedForConfig("template headings"));
  } else {
    const sections = [config.captureSection, config.workLogSection, config.endOfDayCheckSection];
    const missing = sections.filter((s) => !hasSectionHeading(content, s));
    if (missing.length === 0) {
      results.push({ status: "pass", label: `${TEMPLATE_RELATIVE_PATH} has ${sections.map((s) => `## ${s}`).join(", ")}` });
    }
    for (const section of missing) {
      results.push({
        status: "fail",
        label: `${TEMPLATE_RELATIVE_PATH} has no ## ${section} heading`,
        fix: `add a "## ${section}" heading to ${TEMPLATE_RELATIVE_PATH}`,
      });
    }
  }

  const supported: readonly string[] = SUPPORTED_TEMPLATE_PLACEHOLDERS;
  const unsupported = [
    ...new Set([
      ...(content.match(/\{\{[^}]*\}\}/g) ?? []).filter((p) => !supported.includes(p)),
      ...(content.match(/<%[\s\S]*?%>/g) ?? []),
    ]),
  ];
  if (unsupported.length > 0) {
    const shown = unsupported.slice(0, MAX_LISTED_PLACEHOLDERS).join(", ");
    const more = unsupported.length > MAX_LISTED_PLACEHOLDERS ? `, +${unsupported.length - MAX_LISTED_PLACEHOLDERS} more` : "";
    results.push({
      status: "warn",
      label: `template placeholders this server leaves as-is: ${shown}${more} (only ${supported.join(" and ")} are filled in)`,
    });
  }
  return results;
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
    return isAbsent(e) ? { kind: "absent" } : { kind: "unreadable", error: errorMessage(e) };
  }
  try {
    return { kind: "ok", value: JSON.parse(raw) };
  } catch {
    return { kind: "invalid" };
  }
}

const OBSIDIAN_DEFAULT_FORMAT = "YYYY-MM-DD";

function stringField(obj: unknown, key: string): string | undefined {
  if (typeof obj !== "object" || obj === null) return undefined;
  const value = (obj as Record<string, unknown>)[key];
  return typeof value === "string" ? value : undefined;
}

/** Vault-relative path in canonical form: no `./`, no leading/trailing `/`; "" is the vault root. */
function normalizeVaultRelative(s: string): string {
  const trimmed = path.posix.normalize(s).replace(/^\/+|\/+$/g, "");
  return trimmed === "." ? "" : trimmed;
}

/**
 * Read-only drift check against Obsidian's own Daily Notes settings. The
 * server doesn't use these settings yet (#85); this only reports where the
 * note Obsidian opens and the note the server writes would differ.
 */
export async function checkObsidianDailyNotes(
  vaultPath: string,
  config: VaultConfig | undefined,
): Promise<CheckResult[]> {
  const results: CheckResult[] = [];
  const settingsFile = ".obsidian/daily-notes.json";
  const settings = await readJson(path.join(vaultPath, settingsFile));

  if (settings.kind === "absent") {
    results.push({ status: "info", label: `no Obsidian Daily Notes settings found (${settingsFile})` });
  } else if (settings.kind === "unreadable") {
    results.push({ status: "info", label: `could not read ${settingsFile} (${settings.error}); Obsidian Daily Notes settings not compared` });
  } else if (settings.kind === "invalid") {
    results.push({ status: "info", label: `could not parse ${settingsFile}; Obsidian Daily Notes settings not compared` });
  } else {
    // Obsidian writes "" (or omits the key) for "vault root" and "default format".
    const folder = normalizeVaultRelative(stringField(settings.value, "folder") ?? "");
    const format = stringField(settings.value, "format") || OBSIDIAN_DEFAULT_FORMAT;
    const rawTemplate = stringField(settings.value, "template");

    if (config === undefined) {
      results.push(skippedForConfig("Obsidian daily-notes folder"));
    } else if (folder !== normalizeVaultRelative(config.dailyNotesFolder)) {
      results.push({
        status: "warn",
        label: `Obsidian Daily Notes folder is "${folder || "(vault root)"}" but this server writes to "${config.dailyNotesFolder}"`,
      });
    }
    if (format !== OBSIDIAN_DEFAULT_FORMAT) {
      results.push({
        status: "warn",
        label: `Obsidian Daily Notes format is "${format}" but this server names notes ${OBSIDIAN_DEFAULT_FORMAT}.md`,
      });
    }
    if (rawTemplate) {
      // Normalize before adding .md, so "Templates/Daily Note/" doesn't become ".../.md".
      const normalized = normalizeVaultRelative(rawTemplate);
      const template = normalized.endsWith(".md") ? normalized : `${normalized}.md`;
      if (template !== TEMPLATE_RELATIVE_PATH) {
        results.push({
          status: "warn",
          label: `Obsidian Daily Notes template is "${template}" but this server reads "${TEMPLATE_RELATIVE_PATH}"`,
        });
      }
    }
  }

  const plugins = await readJson(path.join(vaultPath, ".obsidian/community-plugins.json"));
  if (plugins.kind === "ok" && Array.isArray(plugins.value) && plugins.value.includes("periodic-notes")) {
    results.push({
      status: "warn",
      label: "Periodic Notes is enabled; it overrides core Daily Notes settings, and its own settings aren't checked",
    });
  }

  if (settings.kind === "ok" && results.length === 0) {
    results.push({ status: "pass", label: "Obsidian Daily Notes settings match this server's" });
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
