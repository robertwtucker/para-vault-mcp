/**
 * SPDX-FileCopyrightText: (c) 2026 Robert Tucker
 * SPDX-License-Identifier: MIT
 */
import { format, subDays } from "date-fns";
import { readFile, mkdir, stat, readdir, open, type FileHandle } from "node:fs/promises";
import path from "node:path";
import type { VaultConfig } from "./config.js";
import {
  DEFAULT_DAILY_TEMPLATE,
  DEFAULT_PLACEHOLDER_DATE_FORMAT,
  DEFAULT_PLACEHOLDER_TIME_FORMAT,
} from "./daily-settings.js";
import { translateMomentFormat } from "./moment-format.js";
import { atomicWrite, encodingProblem, errorMessage, withFileLock } from "./note-io.js";
import { noteLineEnding } from "./sections.js";

export const BODY_MAX_BYTES = 128 * 1024;

/** Default template path; prefer `config.dailyNoteTemplate` at call sites. */
export const TEMPLATE_RELATIVE_PATH = DEFAULT_DAILY_TEMPLATE;

/**
 * Exact placeholders the fixture template uses, plus the core Obsidian names.
 * Arbitrary `{{date:…}}` / `{{time:…}}` formats are accepted when their tokens
 * translate; see {@link expandTemplatePlaceholders}.
 */
export const SUPPORTED_TEMPLATE_PLACEHOLDERS = [
  "{{date}}",
  "{{date:YYYY-MM-DD}}",
  "{{date:dddd}}",
  "{{time}}",
  "{{title}}",
] as const;

const PREVIOUS_NOTE_LOOKBACK_DAYS = 366;

/**
 * Where a section's heading starts (`## <section>` anywhere in the note), or -1.
 * The one heading match shared by the section writers, the End-of-Day reader,
 * and the doctor's template check, so they can't disagree about what counts.
 */
export function findSectionHeading(content: string, section: string): number {
  return content.indexOf(`## ${section}`);
}

export function hasSectionHeading(content: string, section: string): boolean {
  return findSectionHeading(content, section) !== -1;
}

export interface BodyEnvelope {
  content: string;
  truncated: boolean;
  totalBytes: number;
  error?: string;
}

export function buildBodyEnvelope(content: string, maxBytes: number): BodyEnvelope {
  const totalBytes = Buffer.byteLength(content, "utf8");
  if (totalBytes < maxBytes) {
    return { content, truncated: false, totalBytes };
  }
  // Strict `<` above is load-bearing, not stylistic. readBodyBounded's oversized
  // branch hands this function a buffer of exactly maxBytes, and only the strict
  // comparison routes that input into the backoff below. Under `<=` it would be
  // returned as-is with a possibly-split multi-byte code point at the tail.
  // Encode, cut, back off to last complete UTF-8 code point boundary.
  const encoded = Buffer.from(content, "utf8");
  let cutAt = Math.min(maxBytes, encoded.length);
  // Back off while the byte at cutAt-1 is a UTF-8 continuation byte (10xxxxxx)
  // AND the leading byte of the code point at cutAt was itself cut.
  // Simplest correct approach: back off any trailing bytes that form an
  // incomplete code point at the boundary. A UTF-8 lead byte is 0xxxxxxx (1B),
  // 110xxxxx (2B), 1110xxxx (3B), or 11110xxx (4B). Continuation bytes are
  // 10xxxxxx. If cutAt lands inside a multi-byte sequence, back off to the
  // preceding lead byte and drop that lead too.
  while (cutAt > 0 && (encoded[cutAt - 1]! & 0xc0) === 0x80) {
    // trailing byte is a continuation; back off
    cutAt--;
  }
  // Now cutAt-1 is either an ASCII byte (0xxxxxxx) or a lead byte (11xxxxxx).
  // If it's a lead byte, the code point is incomplete — drop it too.
  if (cutAt > 0 && (encoded[cutAt - 1]! & 0x80) === 0x80) {
    // top bit set AND we didn't back off past it, so this is a lead byte
    cutAt--;
  }
  const safeContent = encoded.subarray(0, cutAt).toString("utf8");
  return { content: safeContent, truncated: true, totalBytes };
}

export async function readBodyBounded(
  filePath: string,
  maxBytes: number,
): Promise<BodyEnvelope | undefined> {
  // One handle for both the size check and the read. Stat-ing by path and then
  // reopening by path left a window in which the file could be replaced or
  // resized between the two calls (CodeQL js/file-system-race, CWE-367).
  let fh: FileHandle;
  try {
    fh = await open(filePath, "r");
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") return undefined;
    return errorEnvelope(e);
  }
  try {
    const { size } = await fh.stat();
    // Strict `<`, matching buildBodyEnvelope. An exactly-at-limit file goes down
    // the bounded-read branch below, whose UTF-8 backoff depends on that same
    // strict comparison — see the comment there.
    if (size < maxBytes) {
      const content = await fh.readFile("utf8");
      return { content, truncated: false, totalBytes: size };
    }
    // Bounded read for oversized file. Use bytesRead rather than assuming the
    // buffer filled, so a short read can't leave trailing NUL bytes.
    const buf = Buffer.alloc(maxBytes);
    const { bytesRead } = await fh.read(buf, 0, maxBytes, 0);
    const safeContent = buildBodyEnvelope(buf.subarray(0, bytesRead).toString("utf8"), maxBytes).content;
    return { content: safeContent, truncated: true, totalBytes: size };
  } catch (e) {
    return errorEnvelope(e);
  } finally {
    await fh.close();
  }
}

function errorEnvelope(e: unknown): BodyEnvelope {
  return {
    content: "",
    truncated: false,
    totalBytes: 0,
    error: errorMessage(e),
  };
}

/**
 * Absolute path of the daily note for `date`. Throws when the formatted name
 * would land outside the daily-notes folder: resolveDailyNoteSettings already
 * rejects such formats, and this keeps every read and write contained
 * whatever the settings source (#97).
 */
export function dailyNotePath(vaultPath: string, date: Date, config: VaultConfig): string {
  const folderRoot = path.resolve(vaultPath, config.dailyNotesFolder);
  const file = path.resolve(folderRoot, `${format(date, config.dailyNoteFormat)}.md`);
  if (!file.startsWith(folderRoot + path.sep)) {
    throw new Error(`Daily note path resolves outside the daily-notes folder: ${toVaultRelative(vaultPath, file)}`);
  }
  return file;
}

/** Note title Obsidian would use: the formatted path basename without `.md`. */
export function dailyNoteTitle(date: Date, config: VaultConfig): string {
  return path.posix.basename(`${format(date, config.dailyNoteFormat)}.md`, ".md");
}

export interface EnsureDailyNoteResult {
  path: string;
  created: boolean;
}

export interface SectionWriteResult {
  path: string;
  createdDailyNote: boolean;
  /** The entry as written, with the note's line ending. */
  line: string;
}

export async function ensureDailyNote(
  vaultPath: string,
  date: Date,
  config: VaultConfig,
): Promise<EnsureDailyNoteResult> {
  const file = dailyNotePath(vaultPath, date, config);
  try {
    await stat(file);
    return { path: file, created: false };
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    // ENOENT/ENOTDIR mean the note is missing. Any other stat error, such as
    // an unreadable daily folder, means we cannot tell whether it exists.
    if (code !== "ENOENT" && code !== "ENOTDIR") {
      throw new UnreadableDailyNoteError(toVaultRelative(vaultPath, file));
    }
  }
  await mkdir(path.dirname(file), { recursive: true });
  const content = await renderTemplate(vaultPath, date, config);
  await atomicWrite(file, content);
  return { path: file, created: true };
}

/**
 * Whether a `{{…}}` or Templater `<%…%>` placeholder is expanded by
 * {@link expandTemplatePlaceholders}. Templater is never expanded.
 */
export function isSupportedTemplatePlaceholder(placeholder: string): boolean {
  if (placeholder.startsWith("<%")) return false;
  if (placeholder === "{{date}}" || placeholder === "{{time}}" || placeholder === "{{title}}") {
    return true;
  }
  const dated = placeholder.match(/^\{\{(date|time):([^}]*)\}\}$/);
  if (!dated) return false;
  return translateMomentFormat(dated[2]!).ok;
}

export function expandTemplatePlaceholders(template: string, date: Date, title: string): string {
  return template.replace(/\{\{([^}]*)\}\}/g, (full, inner: string) => {
    if (inner === "title") return title;
    if (inner === "date") {
      return formatMoment(date, DEFAULT_PLACEHOLDER_DATE_FORMAT);
    }
    if (inner === "time") {
      return formatMoment(date, DEFAULT_PLACEHOLDER_TIME_FORMAT);
    }
    const dated = inner.match(/^(date|time):(.+)$/);
    if (!dated) return full;
    const translated = translateMomentFormat(dated[2]!);
    if (!translated.ok) return full;
    return format(date, translated.format);
  });
}

function formatMoment(date: Date, momentFormat: string): string {
  const translated = translateMomentFormat(momentFormat);
  if (!translated.ok) return momentFormat;
  return format(date, translated.format);
}

async function renderTemplate(vaultPath: string, date: Date, config: VaultConfig): Promise<string> {
  const ymd = format(date, "yyyy-MM-dd");
  const dddd = format(date, "EEEE");
  const title = dailyNoteTitle(date, config);
  const minimal =
    `---\ntype: daily\ncreated: "${ymd}"\ntags: [daily]\n---\n\n# ${ymd} — ${dddd}\n\n## ${config.captureSection}\n\n## ${config.workLogSection}\n`;

  if (!config.dailyNoteTemplate) {
    return minimal;
  }

  const tplPath = path.join(vaultPath, config.dailyNoteTemplate);
  let template: string;
  try {
    template = await readFile(tplPath, "utf8");
  } catch {
    return minimal;
  }
  return expandTemplatePlaceholders(template, date, title);
}

/** The note is not valid UTF-8, so an edit would change bytes it never named. */
export class InvalidEncodingError extends Error {}

/** The existing daily note, or the folder that holds it, could not be read. */
export class UnreadableDailyNoteError extends Error {
  constructor(relativePath: string) {
    super(`Note is unreadable: ${relativePath}`);
  }
}

/** The Captures section has a comment or code block this write cannot place around. */
export class UnsupportedDailyEditError extends Error {}

async function readForEdit(vaultPath: string, file: string): Promise<string> {
  let bytes: Buffer;
  try {
    bytes = await readFile(file);
  } catch {
    throw new UnreadableDailyNoteError(toVaultRelative(vaultPath, file));
  }
  const problem = encodingProblem(bytes, toVaultRelative(vaultPath, file));
  if (problem !== undefined) throw new InvalidEncodingError(problem);
  return bytes.toString("utf8");
}

export async function appendToSection(
  vaultPath: string,
  date: Date,
  section: string,
  line: string,
  config: VaultConfig,
): Promise<SectionWriteResult> {
  const file = dailyNotePath(vaultPath, date, config);
  return withFileLock(file, async () => {
    const ensured = await ensureDailyNote(vaultPath, date, config);
    const content = await readForEdit(vaultPath, file);
    const eol = noteLineEnding(content);
    const entry = withLineEnding(line, eol);
    await atomicWrite(file, upsertSectionAppend(content, section, entry, eol));
    return { path: file, createdDailyNote: ensured.created, line: entry };
  });
}

function withLineEnding(line: string, eol: string): string {
  return eol === "\r\n" ? line.replace(/\r?\n/g, eol) : line;
}

function appendNewSection(content: string, heading: string, entry: string, eol: string): string {
  const sep = content.endsWith("\n") ? "" : eol;
  return `${content}${sep}${eol}${heading}${eol}${entry}${eol}`;
}

function upsertSectionAppend(content: string, section: string, entry: string, eol: string): string {
  const heading = `## ${section}`;
  const idx = findSectionHeading(content, section);
  if (idx === -1) return appendNewSection(content, heading, entry, eol);
  const afterHeading = idx + heading.length;
  const nextHeading = content.slice(afterHeading).search(/\n##\s/);
  const sectionEnd = nextHeading === -1 ? content.length : afterHeading + nextHeading + 1;
  const before = content.slice(0, sectionEnd).replace(/\s*$/, "");
  // Reuse the note's own breaks, because one note can mix LF and CRLF.
  const gap = content.slice(before.length, sectionEnd);
  const [, lastLineBreak = eol, blankLines = ""] = gap.match(/^[^\n]*?(\r?\n)([^]*)$/) ?? [];
  return `${before}${lastLineBreak}${entry}${eol}${blankLines || eol}${content.slice(sectionEnd)}`;
}

export async function prependToSectionList(
  vaultPath: string,
  date: Date,
  section: string,
  line: string,
  config: VaultConfig,
): Promise<SectionWriteResult> {
  const file = dailyNotePath(vaultPath, date, config);
  return withFileLock(file, async () => {
    const ensured = await ensureDailyNote(vaultPath, date, config);
    const content = await readForEdit(vaultPath, file);
    const eol = noteLineEnding(content);
    const entry = withLineEnding(line, eol);
    await atomicWrite(file, upsertSectionListPrepend(content, section, entry, eol));
    return { path: file, createdDailyNote: ensured.created, line: entry };
  });
}

function upsertSectionListPrepend(content: string, section: string, entry: string, eol: string): string {
  const heading = `## ${section}`;
  const idx = findSectionHeading(content, section);
  if (idx === -1) return appendNewSection(content, heading, entry, eol);
  const afterHeadingStart = idx + heading.length;
  const sectionEnd = captureSectionEnd(content, afterHeadingStart);
  const body = content.slice(afterHeadingStart, sectionEnd);

  const bodyLines = body.split("\n");
  const headingLine = lineNumberAt(content, idx);
  const skip = skippedCaptureLines(bodyLines, headingLine);

  let firstSubsectionLineIdx = -1;
  let firstBulletLineIdx = -1;
  // Line 0 is the rest of the heading line, so never write there.
  for (let i = 1; i < bodyLines.length; i++) {
    if (skip[i]) continue;
    const l = lineText(bodyLines[i]!);
    if (/^###\s/.test(l)) {
      firstSubsectionLineIdx = i;
      break;
    }
    if (firstBulletLineIdx === -1 && /^[-*]\s/.test(l)) {
      firstBulletLineIdx = i;
    }
  }

  let insertLineIdx: number;
  let separateFromText = false;
  if (
    firstBulletLineIdx !== -1 &&
    (firstSubsectionLineIdx === -1 || firstBulletLineIdx < firstSubsectionLineIdx)
  ) {
    insertLineIdx = firstBulletLineIdx;
  } else if (firstSubsectionLineIdx !== -1) {
    insertLineIdx = firstSubsectionLineIdx;
  } else {
    insertLineIdx = firstCaptureLine(bodyLines, skip);
    separateFromText = true;
  }

  const insertAt =
    insertLineIdx < bodyLines.length
      ? bodyLines
          .slice(0, insertLineIdx)
          .reduce((offset, bodyLine) => offset + bodyLine.length + 1, afterHeadingStart)
      : sectionEnd < content.length
        ? sectionEnd + 1
        : content.length;
  if (insertAt === content.length && !content.endsWith("\n")) {
    return `${content}${eol}${entry}`;
  }
  const nextLine = insertLineIdx < bodyLines.length ? lineText(bodyLines[insertLineIdx]!) : "";
  const gap = separateFromText && nextLine.trim() !== "" ? eol : "";
  return `${content.slice(0, insertAt)}${entry}${eol}${gap}${content.slice(insertAt)}`;
}

function lineText(line: string): string {
  return line.endsWith("\r") ? line.slice(0, -1) : line;
}

/** First `\n## ` outside a comment or fence, or the end of the note. */
function captureSectionEnd(content: string, afterHeadingStart: number): number {
  let fence: { char: string; length: number } | undefined;
  let inComment = false;
  let start = afterHeadingStart;
  let first = true;
  while (start < content.length) {
    const newline = content.indexOf("\n", start);
    const end = newline === -1 ? content.length : newline + 1;
    const text = lineText(content.slice(start, newline === -1 ? content.length : newline));
    if (first) {
      first = false;
      start = end;
      continue;
    }
    const heading = /^##\s/.test(text) && start > afterHeadingStart && content.charAt(start - 1) === "\n";
    if (fence) {
      if (heading && headingStaysInsideBlock(content, start, end, fence, false)) {
        start = end;
        continue;
      }
      if (heading) return start - 1;
      if (closesFence(text, fence)) fence = undefined;
      start = end;
      continue;
    }
    if (inComment) {
      // A closer on the heading line does not keep that heading inside the comment.
      if (heading && headingStaysInsideBlock(content, start, end, undefined, true)) {
        start = end;
        continue;
      }
      if (heading) return start - 1;
      if (text.includes("-->")) inComment = false;
      start = end;
      continue;
    }
    const opened = openFence(text);
    if (opened) {
      fence = opened;
      start = end;
      continue;
    }
    const commentAt = text.indexOf("<!--");
    if (commentAt !== -1) {
      const ownLine = text.trimStart().startsWith("<!--");
      const closedHere = text.indexOf("-->", commentAt + 4) !== -1;
      if (ownLine || !closedHere) {
        if (!closedHere) inComment = true;
        start = end;
        continue;
      }
    }
    if (heading) return start - 1;
    start = end;
  }
  return content.length;
}

/**
 * A `## ` line stays inside an open block only when that block closes before the next heading.
 * Any other `## ` line ends Captures, including a heading that is not Work Log or End-of-Day Check.
 * A closer written on the heading line does not keep that heading inside the comment.
 */
function headingStaysInsideBlock(
  content: string,
  headingStart: number,
  from: number,
  fence: { char: string; length: number } | undefined,
  inComment: boolean,
): boolean {
  const headingEnd = content.indexOf("\n", headingStart);
  const heading = lineText(content.slice(headingStart, headingEnd === -1 ? content.length : headingEnd));
  if (inComment && heading.includes("-->")) return false;
  // A blank line before the `## ` line means that line is the next heading, not block text.
  if (previousLineBlank(content, headingStart)) return false;
  if (!blockClosesBeforeNextHeading(content, from, fence, inComment)) return false;
  if (inComment) return commentCloserIsOwnLine(content, from);
  return !fenceEndsAtHeading(content, from, fence);
}

/** The comment closes on a line that is only `-->`, before another `## ` line. */
function commentCloserIsOwnLine(content: string, from: number): boolean {
  let start = from;
  while (start < content.length) {
    const newline = content.indexOf("\n", start);
    const text = lineText(content.slice(start, newline === -1 ? content.length : newline));
    if (text.trim() === "-->") return true;
    if (text.includes("-->") || /^##\s/.test(text)) return false;
    start = newline === -1 ? content.length : newline + 1;
  }
  return false;
}

/**
 * The fence closer is the next line and nothing but blank lines follows it
 * before the next heading. That shape ends the section at the heading.
 */
function fenceEndsAtHeading(
  content: string,
  from: number,
  fence: { char: string; length: number } | undefined,
): boolean {
  if (!fence) return false;
  const newline = content.indexOf("\n", from);
  const next = lineText(content.slice(from, newline === -1 ? content.length : newline));
  if (!closesFence(next, fence)) return false;
  let start = newline === -1 ? content.length : newline + 1;
  while (start < content.length) {
    const lineEnd = content.indexOf("\n", start);
    const text = lineText(content.slice(start, lineEnd === -1 ? content.length : lineEnd));
    if (/^##\s/.test(text)) return true;
    if (text.trim() !== "") return false;
    start = lineEnd === -1 ? content.length : lineEnd + 1;
  }
  return true;
}

function previousLineBlank(content: string, headingStart: number): boolean {
  const previousBreak = content.lastIndexOf("\n", headingStart - 2);
  const previous = lineText(content.slice(previousBreak + 1, headingStart - 1));
  return previous.trim() === "";
}

/** True when the open block closes before another `## ` line. */
function blockClosesBeforeNextHeading(
  content: string,
  from: number,
  fence: { char: string; length: number } | undefined,
  inComment: boolean,
): boolean {
  let openFenceState = fence;
  let commentOpen = inComment;
  let start = from;
  while (start < content.length) {
    const newline = content.indexOf("\n", start);
    const text = lineText(content.slice(start, newline === -1 ? content.length : newline));
    if (openFenceState) {
      if (closesFence(text, openFenceState)) return true;
    } else if (commentOpen && text.includes("-->")) {
      return true;
    }
    if (/^##\s/.test(text)) return false;
    start = newline === -1 ? content.length : newline + 1;
  }
  return false;
}

function lineNumberAt(content: string, index: number): number {
  let line = 1;
  for (let i = 0; i < index; i++) {
    if (content.charAt(i) === "\n") line += 1;
  }
  return line;
}

function openFence(line: string): { char: string; length: number } | undefined {
  const match = line.match(/^( {0,3})(`{3,}|~{3,})(.*)$/);
  if (!match) return undefined;
  const marker = match[2]!;
  const info = match[3]!;
  if (marker.startsWith("`") && info.includes("`")) return undefined;
  return { char: marker.charAt(0), length: marker.length };
}

function closesFence(line: string, fence: { char: string; length: number }): boolean {
  const match = line.match(/^( {0,3})(`+|~+)[ \t]*$/);
  if (!match) return false;
  const marker = match[2]!;
  return marker.charAt(0) === fence.char && marker.length >= fence.length;
}

function skippedCaptureLines(bodyLines: string[], headingLine: number): boolean[] {
  const skip = bodyLines.map(() => false);
  let fence: { char: string; length: number; line: number } | undefined;
  let commentLine: number | undefined;
  for (let i = 0; i < bodyLines.length; i++) {
    const text = lineText(bodyLines[i]!);
    const line = headingLine + i;
    if (fence) {
      skip[i] = true;
      if (closesFence(text, fence)) fence = undefined;
      continue;
    }
    if (commentLine !== undefined) {
      skip[i] = true;
      if (text.includes("-->")) commentLine = undefined;
      continue;
    }
    const opened = openFence(text);
    if (opened) {
      skip[i] = true;
      fence = { ...opened, line };
      continue;
    }
    const commentAt = text.indexOf("<!--");
    if (commentAt === -1) continue;
    const ownLine = text.trimStart().startsWith("<!--");
    const closedHere = text.indexOf("-->", commentAt + 4) !== -1;
    if (!ownLine && !closedHere) {
      throw new UnsupportedDailyEditError(
        `Line ${line} has a comment that starts after other text and continues onto the next line. Put the comment on its own line and close it, then retry.`,
      );
    }
    if (!ownLine) continue;
    skip[i] = true;
    if (!closedHere) commentLine = line;
  }
  if (commentLine !== undefined) {
    throw new UnsupportedDailyEditError(
      `Line ${commentLine} starts a comment that is not closed. Close it with \`-->\`, then retry.`,
    );
  }
  if (fence !== undefined) {
    throw new UnsupportedDailyEditError(
      `Line ${fence.line} starts a code block that is not closed. Close it with a matching fence, then retry.`,
    );
  }
  return skip;
}

/** After the heading, or after the comments at the top of the section. */
function firstCaptureLine(bodyLines: string[], skip: boolean[]): number {
  let i = 1;
  while (i < bodyLines.length && lineText(bodyLines[i]!).trim() === "") i += 1;
  if (i >= bodyLines.length || !skip[i] || !lineText(bodyLines[i]!).trimStart().startsWith("<!--")) {
    return 1;
  }
  while (i < bodyLines.length) {
    if (skip[i] && lineText(bodyLines[i]!).trimStart().startsWith("<!--")) {
      i += 1;
      while (i < bodyLines.length && skip[i] && !openFence(lineText(bodyLines[i]!))) i += 1;
      continue;
    }
    const next = i;
    let look = i;
    while (look < bodyLines.length && lineText(bodyLines[look]!).trim() === "") look += 1;
    if (
      look < bodyLines.length &&
      skip[look] &&
      lineText(bodyLines[look]!).trimStart().startsWith("<!--")
    ) {
      i = look;
      continue;
    }
    return next;
  }
  return i;
}

export interface InboxItem {
  name: string;
  path: string;
}

export interface InboxStatus {
  dailyNoteExists: boolean;
  inboxItemCount: number;
  inboxItems: InboxItem[];
  previousDailyNotePath?: string;
  endOfDayChecks?: { label: string; checked: boolean }[];
  dailyNoteError?: string;
  dailyNoteBody?: BodyEnvelope;
  previousDailyNoteBody?: BodyEnvelope;
}

type DailyNoteRead =
  | { kind: "ok"; content: string }
  | { kind: "missing" }
  | { kind: "error"; message: string };

/**
 * Reads today's daily note, keeping "the file isn't there" distinct from "the
 * file is there and we couldn't read it." The previous single
 * `.catch(() => undefined)` collapsed both into missing, so a permissions or
 * IO failure was reported as an absent note — a record removing itself from
 * the view rather than raising its hand.
 */
async function readDailyNote(vaultPath: string, file: string): Promise<DailyNoteRead> {
  try {
    return { kind: "ok", content: await readFile(file, "utf8") };
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return { kind: "missing" };
    return {
      kind: "error",
      message: `Note is unreadable: ${toVaultRelative(vaultPath, file)} (${errorMessage(e)})`,
    };
  }
}

export async function inboxStatus(
  vaultPath: string,
  date: Date,
  config: VaultConfig,
  options?: { includeBody?: boolean; includePreviousBody?: boolean },
): Promise<InboxStatus> {
  const file = dailyNotePath(vaultPath, date, config);
  const [read, inboxItems, previousDailyNotePath] = await Promise.all([
    readDailyNote(vaultPath, file),
    listInboxItems(vaultPath, config),
    findPreviousDailyNote(vaultPath, date, config),
  ]);

  const includeBody = options?.includeBody === true;
  const includePreviousBody = options?.includePreviousBody === true;
  const content = read.kind === "ok" ? read.content : undefined;

  let dailyNoteBody: BodyEnvelope | undefined;
  if (includeBody) {
    if (read.kind === "ok") {
      dailyNoteBody = buildBodyEnvelope(read.content, BODY_MAX_BYTES);
    } else if (read.kind === "error") {
      dailyNoteBody = { content: "", truncated: false, totalBytes: 0, error: read.message };
    }
  }

  const previousDailyNoteBody =
    includePreviousBody && previousDailyNotePath !== undefined
      ? await readBodyBounded(path.join(vaultPath, previousDailyNotePath), BODY_MAX_BYTES)
      : undefined;

  return {
    dailyNoteExists: read.kind !== "missing",
    inboxItemCount: inboxItems.length,
    inboxItems,
    previousDailyNotePath,
    endOfDayChecks:
      content !== undefined ? extractEndOfDayChecks(content, config.endOfDayCheckSection) : undefined,
    dailyNoteError: read.kind === "error" ? read.message : undefined,
    dailyNoteBody,
    previousDailyNoteBody,
  };
}

async function findPreviousDailyNote(
  vaultPath: string,
  today: Date,
  config: VaultConfig,
): Promise<string | undefined> {
  // Flat formats: scan the folder for YYYY-MM-DD-prefixed names so suffixed
  // variants (e.g. weekly reviews) still win. Nested formats (with `/`) can't
  // use that scan — walk calendar days against the exact format path instead.
  if (!config.dailyNoteFormat.includes("/")) {
    const fromScan = await findPreviousDailyNoteByPrefix(vaultPath, today, config);
    if (fromScan !== undefined) return fromScan;
  }

  for (let i = 1; i <= PREVIOUS_NOTE_LOOKBACK_DAYS; i++) {
    const candidate = dailyNotePath(vaultPath, subDays(today, i), config);
    try {
      await stat(candidate);
      return toVaultRelative(vaultPath, candidate);
    } catch {
      // keep looking
    }
  }
  return undefined;
}

async function findPreviousDailyNoteByPrefix(
  vaultPath: string,
  today: Date,
  config: VaultConfig,
): Promise<string | undefined> {
  const dailyFolder = path.join(vaultPath, config.dailyNotesFolder);
  let entries: import("node:fs").Dirent[];
  try {
    entries = await readdir(dailyFolder, { withFileTypes: true });
  } catch {
    return undefined;
  }
  const todayKey = format(today, "yyyy-MM-dd");
  const dated = entries
    .filter((e) => e.isFile() && e.name.endsWith(".md"))
    .map((e) => {
      const m = e.name.match(/^(\d{4}-\d{2}-\d{2})/);
      return m ? { name: e.name, key: m[1]! } : undefined;
    })
    .filter((x): x is { name: string; key: string } => x !== undefined)
    .filter((x) => x.key < todayKey);
  if (dated.length === 0) return undefined;
  dated.sort((a, b) => {
    if (a.key !== b.key) return a.key < b.key ? 1 : -1;
    // Tie-break: suffixed variant (e.g. "— Weekly Review") wins over plain
    // YYYY-MM-DD.md. Lexically the space after the date sorts before ".md",
    // so ascending name order puts the suffixed variant first.
    return a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
  });
  return toVaultRelative(vaultPath, path.join(dailyFolder, dated[0]!.name));
}

async function listInboxItems(vaultPath: string, config: VaultConfig): Promise<InboxItem[]> {
  const inbox = path.join(vaultPath, config.inboxFolder);
  let entries: import("node:fs").Dirent[];
  try {
    entries = await readdir(inbox, { withFileTypes: true });
  } catch {
    return [];
  }
  const markdown = entries.filter((e) => e.isFile() && e.name.endsWith(".md") && e.name !== ".DS_Store");
  const withStats = await Promise.all(
    markdown.map(async (e) => {
      const full = path.join(inbox, e.name);
      try {
        const s = await stat(full);
        return { name: e.name.replace(/\.md$/, ""), full, mtime: s.mtimeMs };
      } catch {
        // File vanished between readdir and stat (sync race, broken link). Skip.
        return undefined;
      }
    }),
  );
  const valid = withStats.filter((x): x is { name: string; full: string; mtime: number } => x !== undefined);
  valid.sort((a, b) => a.mtime - b.mtime);
  return valid.map((e) => ({
    name: e.name,
    path: toVaultRelative(vaultPath, e.full),
  }));
}

export function toVaultRelative(vaultPath: string, absPath: string): string {
  return path.relative(vaultPath, absPath).split(path.sep).join("/");
}

function extractEndOfDayChecks(content: string, sectionName: string): { label: string; checked: boolean }[] {
  const heading = `## ${sectionName}`;
  const idx = findSectionHeading(content, sectionName);
  if (idx === -1) return [];
  const tail = content.slice(idx);
  const next = tail.slice(heading.length).match(/\n##\s/);
  const block = next && next.index !== undefined ? tail.slice(0, heading.length + next.index) : tail;
  const lines = block.split("\n");
  const checks: { label: string; checked: boolean }[] = [];
  for (const line of lines) {
    const m = line.match(/^\s*-\s*\[( |x)\]\s+(.+?)\s*$/);
    if (m) checks.push({ label: m[2]!.trim(), checked: m[1] === "x" });
  }
  return checks;
}
