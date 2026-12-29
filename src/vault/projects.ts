/**
 * SPDX-FileCopyrightText: (c) 2026 Robert Tucker
 * SPDX-License-Identifier: MIT
 */
import { readFile } from "node:fs/promises";
import { globby } from "globby";
import path from "node:path";
import { differenceInCalendarDays } from "date-fns";
import { toVaultRelative } from "./daily.js";
import { parseFrontmatter } from "./frontmatter.js";
import { errorMessage } from "./note-io.js";
import type { VaultConfig } from "./config.js";

export interface DateError {
  field: string;
  value: string;
}

export interface ParseFailure {
  name: string;
  path: string;
  error?: string;
  dateErrors?: DateError[];
}

export interface FindProjectsResult {
  projects: ProjectSummary[];
  parseFailures: ParseFailure[];
}

export interface ProjectSummary {
  name: string;
  /** Vault-relative project folder, with `/` separators. */
  path: string;
  hasProjectFile: boolean;
  status?: string;
  goal?: string;
  area?: string;
  nextAction?: string;
  due?: string;
  updated?: string;
  last_reviewed?: string;
  daysSinceUpdate?: number;
  tags: string[];
  frontmatterError?: string;
  readError?: string;
  dateErrors?: DateError[];
  _updatedDate?: Date;
  _dueDate?: Date;
  _lastReviewedDate?: Date;
}

export type ProjectSortKey = "name" | "updated" | "last_reviewed" | "due";
export type SortOrder = "asc" | "desc";

export interface FindProjectsOptions {
  query?: string;
  status?: string;
  area?: string;
  staleDays?: number;
  updatedSince?: string;
  sort?: ProjectSortKey;
  order?: SortOrder;
  limit?: number;
  now?: Date;
}

export async function findProjects(
  vaultPath: string,
  config: VaultConfig,
  options: FindProjectsOptions = {},
): Promise<FindProjectsResult> {
  const projectsRoot = path.join(vaultPath, config.projectsFolder);
  const dirs = await listProjectFolders(vaultPath, projectsRoot);
  const now = options.now ?? new Date();

  const summaries = await Promise.all(
    dirs.map(async (dir) => loadProject(vaultPath, projectsRoot, dir, now)),
  );

  // Built from `summaries`, never from `filtered`. Every frontmatter-derived
  // predicate below is written as "exclude unless the value proves inclusion",
  // and a parse failure proves nothing — so the rows that most need to be seen
  // are exactly the rows filtering drops. The census is the channel that
  // survives, riding the filesystem-derived name/path the parse can't corrupt.
  const parseFailures: ParseFailure[] = summaries
    .filter(
      (p) =>
        p.frontmatterError !== undefined || p.readError !== undefined || p.dateErrors !== undefined,
    )
    .map((p) => ({
      name: p.name,
      path: p.path,
      // readError and frontmatterError are mutually exclusive by construction:
      // loadProject returns on readError before ever attempting to parse, so
      // frontmatterError is only reachable on the read-succeeded path.
      ...(p.readError !== undefined || p.frontmatterError !== undefined
        ? { error: p.readError ?? p.frontmatterError }
        : {}),
      ...(p.dateErrors !== undefined ? { dateErrors: p.dateErrors } : {}),
    }))
    // Sorted by name so the census has a deterministic order, matching the
    // name-tie comparison sortProjects uses below — raw globby directory
    // order isn't guaranteed stable across platforms.
    .sort((a, b) => a.name.localeCompare(b.name));

  const statusFilter = options.status?.toLowerCase();
  const areaFilter = options.area ? normalizeArea(options.area) : undefined;
  const updatedSinceDate = parseDateString(options.updatedSince);

  const filtered = summaries.filter((p) => {
    if (!matchesQuery(p, options.query)) return false;
    if (statusFilter !== undefined && p.status?.toLowerCase() !== statusFilter) return false;
    if (areaFilter !== undefined && (p.area === undefined || normalizeArea(p.area) !== areaFilter)) return false;
    if (options.staleDays !== undefined && (p.daysSinceUpdate === undefined || p.daysSinceUpdate < options.staleDays)) return false;
    if (updatedSinceDate !== undefined) {
      if (p._updatedDate === undefined || p._updatedDate < updatedSinceDate) return false;
    }
    return true;
  });

  const sorted = sortProjects(filtered, options.sort ?? "name", options.order ?? "asc");
  return {
    projects: options.limit !== undefined ? sorted.slice(0, options.limit) : sorted,
    parseFailures,
  };
}

async function listProjectFolders(vaultPath: string, projectsRoot: string): Promise<string[]> {
  try {
    return await globby("*", { cwd: projectsRoot, onlyDirectories: true, dot: false });
  } catch (e) {
    // When the folder is a file, globby throws an error with no code, and its
    // message quotes the absolute path.
    const code = (e as NodeJS.ErrnoException).code ?? "ENOTDIR";
    const folder = toVaultRelative(vaultPath, projectsRoot) || ".";
    throw new Error(`Projects folder is unreadable: ${folder} (${code})`, { cause: e });
  }
}

function sortProjects(
  projects: ProjectSummary[],
  sortKey: ProjectSortKey,
  order: SortOrder,
): ProjectSummary[] {
  const dir = order === "desc" ? -1 : 1;
  return [...projects].sort((a, b) => {
    const av = a[sortKey];
    const bv = b[sortKey];
    if (av === undefined && bv === undefined) return a.name.localeCompare(b.name);
    if (av === undefined) return 1;
    if (bv === undefined) return -1;
    if (av < bv) return -1 * dir;
    if (av > bv) return 1 * dir;
    return a.name.localeCompare(b.name);
  });
}

function normalizeArea(value: string): string {
  let s = value.trim();
  const wikilink = s.match(/^\[\[(.+)\]\]$/);
  if (wikilink) s = wikilink[1]!.trim();
  const pipe = s.indexOf("|");
  if (pipe !== -1) {
    const alias = s.slice(pipe + 1).trim();
    if (alias.length > 0) return alias.toLowerCase();
    s = s.slice(0, pipe);
  }
  const lastSlash = s.lastIndexOf("/");
  if (lastSlash !== -1) s = s.slice(lastSlash + 1);
  return s.trim().toLowerCase();
}

function extractAreaString(value: unknown): string | undefined {
  if (typeof value === "string") return value;
  if (Array.isArray(value) && value.length === 1) {
    const inner = value[0];
    if (Array.isArray(inner) && inner.length === 1 && typeof inner[0] === "string") {
      return inner[0];
    }
  }
  return undefined;
}

async function loadProject(
  vaultPath: string,
  projectsRoot: string,
  dir: string,
  now: Date,
): Promise<ProjectSummary> {
  const projectFile = path.join(projectsRoot, dir, "_project.md");
  const projectPath = toVaultRelative(vaultPath, path.dirname(projectFile));
  let raw: string | undefined;
  try {
    raw = await readFile(projectFile, "utf8");
  } catch (e) {
    // Keeps "there is no _project.md here" distinct from "there is one and
    // we couldn't read it" — the same discrimination readDailyNote applies
    // in src/vault/daily.ts. A bare catch previously collapsed every read
    // failure (permissions, IO error, EISDIR) into "missing", so a corrupted
    // project silently dropped out of every frontmatter-derived filter.
    if ((e as NodeJS.ErrnoException).code === "ENOENT") {
      return { name: dir, path: projectPath, hasProjectFile: false, tags: [] };
    }
    return {
      name: dir,
      path: projectPath,
      hasProjectFile: true,
      tags: [],
      readError: errorMessage(e),
    };
  }
  const { data, error, rawFrontmatter } = parseFrontmatter(raw);
  const dateErrors: DateError[] = [];
  const updatedParsed = readDateField(data, "updated", rawFrontmatter, dateErrors);
  const dueParsed = readDateField(data, "due", rawFrontmatter, dateErrors);
  const lastReviewedParsed = readDateField(data, "last-reviewed", rawFrontmatter, dateErrors);
  return {
    name: dir,
    path: projectPath,
    hasProjectFile: true,
    status: typeof data.status === "string" ? data.status : undefined,
    goal: typeof data.goal === "string" ? data.goal : undefined,
    area: extractAreaString(data.area),
    nextAction: typeof data["next-action"] === "string" ? data["next-action"] : undefined,
    due: dueParsed?.display,
    updated: updatedParsed?.display,
    last_reviewed: lastReviewedParsed?.display,
    daysSinceUpdate: updatedParsed?.date ? differenceInCalendarDays(now, updatedParsed.date) : undefined,
    tags: Array.isArray(data.tags) ? data.tags.filter((t): t is string => typeof t === "string") : [],
    frontmatterError: error,
    dateErrors: dateErrors.length > 0 ? dateErrors : undefined,
    _updatedDate: updatedParsed?.date,
    _dueDate: dueParsed?.date,
    _lastReviewedDate: lastReviewedParsed?.date,
  };
}

interface ParsedDateField {
  display: string;
  date?: Date;
}

function readDateField(
  data: Record<string, unknown>,
  key: string,
  rawFrontmatter: string,
  dateErrors: DateError[],
): ParsedDateField | undefined {
  const value = data[key];
  if (value === undefined) return undefined;
  const rawScalar = rawScalarForKey(rawFrontmatter, key);
  if (rawScalar !== undefined) {
    const cleaned = stripYamlQuotes(rawScalar.trim());
    if (/^\d{4}-\d{2}-\d{2}/.test(cleaned)) {
      const datePart = cleaned.slice(0, 10);
      const date = parseDateString(datePart);
      if (date === undefined) {
        dateErrors.push({ field: key, value: cleaned });
        return undefined;
      }
      return { display: datePart, date };
    }
  }
  // Fallback for values whose raw scalar missed the date-shape regex above —
  // YAML anchors (`updated: &u 2026-05-01`) most notably, where rawScalarForKey
  // returns the anchor text. parseDateString builds a local-midnight Date,
  // matching how updatedSinceDate is constructed on the query side; a UTC-midnight
  // Date here would compare inconsistently in non-UTC timezones and misclassify
  // updated_since boundary dates.
  //
  // A `value instanceof Date` branch used to sit ahead of this one, re-routing
  // js-yaml's UTC-midnight Date objects through parseDateString for that reason.
  // js-yaml 5 (via @11ty/gray-matter 3) dropped the timestamp type from its
  // default schema, so date fields now always arrive as strings: a bare
  // `2026-05-01` resolves to "2026-05-01", and an explicit `!!timestamp` tag
  // fails to resolve at all. That made the branch unreachable, so it was removed
  // rather than kept as a guard against a parser we no longer use (#60).
  if (typeof value === "string" && value.trim().length > 0) {
    const trimmed = value.trim();
    return { display: trimmed, date: parseDateString(trimmed) };
  }
  return undefined;
}

function rawScalarForKey(rawYaml: string, key: string): string | undefined {
  const escaped = key.replace(/[-/\\^$*+?.()|[\]{}]/g, "\\$&");
  const m = rawYaml.match(new RegExp(`^${escaped}:\\s*(.*?)\\s*$`, "m"));
  return m ? m[1] : undefined;
}

function stripYamlQuotes(s: string): string {
  if (s.length >= 2 && ((s[0] === '"' && s.at(-1) === '"') || (s[0] === "'" && s.at(-1) === "'"))) {
    return s.slice(1, -1);
  }
  return s;
}

function parseDateString(s: string | undefined): Date | undefined {
  if (!s) return undefined;
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return undefined;
  const y = Number(m[1]);
  const monthIdx = Number(m[2]) - 1;
  const day = Number(m[3]);
  const d = new Date(y, monthIdx, day);
  if (d.getFullYear() !== y || d.getMonth() !== monthIdx || d.getDate() !== day) return undefined;
  return d;
}

function matchesQuery(p: ProjectSummary, query: string | undefined): boolean {
  if (!query) return true;
  const q = query.trim();
  if (q.startsWith("#")) {
    const tag = q.slice(1).toLowerCase();
    return p.tags.some((t) => t.toLowerCase() === tag);
  }
  return p.name.toLowerCase().includes(q.toLowerCase());
}
