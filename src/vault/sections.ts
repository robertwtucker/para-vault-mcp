/**
 * SPDX-FileCopyrightText: (c) 2026 Robert Tucker
 * SPDX-License-Identifier: MIT
 */
import { noteBodyStart } from "./frontmatter.js";

export type SectionMode = "append" | "prepend" | "replace";

export interface HeadingSpec {
  level: number;
  title: string;
}

export interface AtxHeading {
  level: number;
  title: string;
  line: number;
  start: number;
  end: number;
}

export interface LocatedSection {
  heading: AtxHeading;
  bodyStart: number;
  bodyEnd: number;
}

export type HeadingParse =
  | { ok: true; level: number; title: string }
  | { ok: false; message: string };

export type SectionLocate =
  | { ok: true; section: LocatedSection }
  | {
      ok: false;
      reason: "heading_not_found" | "duplicate_heading";
      message: string;
      matchCount?: number;
    };

export type SectionEdit =
  | { ok: true; text: string; heading: HeadingSpec; createdHeading: boolean }
  | {
      ok: false;
      reason: "invalid_input" | "heading_not_found" | "duplicate_heading";
      message: string;
      matchCount?: number;
    };

export interface SectionEditRequest {
  heading: string;
  level?: number;
  mode: SectionMode;
  content: string;
  createIfMissing?: boolean;
}

export function parseHeadingInput(heading: string, level?: number): HeadingParse {
  if (heading.length === 0) {
    return { ok: false, message: "Heading must be a non-empty title or ATX heading." };
  }
  if (/[\n\r\u2028\u2029]/.test(heading)) {
    return { ok: false, message: "Heading must not contain a line break." };
  }
  if (level !== undefined && (!Number.isInteger(level) || level < 1 || level > 6)) {
    return { ok: false, message: "Heading level must be an integer from 1 to 6." };
  }

  const atx = heading.trimStart().match(/^(#{1,6})([ \t]+)(.*)$/);
  if (atx) {
    const marks = atx[1]!.length;
    const title = normalizeHeadingTitle(atx[3]!);
    if (title.length === 0) {
      return { ok: false, message: "Heading title must be non-empty." };
    }
    if (level !== undefined && level !== marks) {
      return {
        ok: false,
        message: `ATX heading level ${marks} does not match level ${level}.`,
      };
    }
    return { ok: true, level: marks, title };
  }

  const title = heading.trim();
  if (hasNoTitleText(title)) {
    return { ok: false, message: "Heading title must be non-empty." };
  }
  // Markdown needs a space or tab after the marks, so `##Log` is a plain title
  // unless it is refused. One `#` right before the text, as in `#tag`, stays a title.
  if (/^#(#|\s)/.test(title)) {
    return {
      ok: false,
      message: "# marks need a space or tab after them, as in `## Log`.",
    };
  }
  return { ok: true, level: level ?? 2, title };
}

export function findAtxHeadings(raw: string, bodyStart: number): AtxHeading[] {
  const headings: AtxHeading[] = [];
  let fence: { char: string; length: number } | undefined;
  let inComment = false;
  for (const line of iterateLines(raw, bodyStart)) {
    if (fence) {
      if (closesFence(line.text, fence)) fence = undefined;
      continue;
    }
    if (inComment) {
      if (line.text.includes("-->")) inComment = false;
      continue;
    }
    const opened = openFence(line.text);
    if (opened) {
      fence = opened;
      continue;
    }
    const commentAt = line.text.indexOf("<!--");
    if (commentAt !== -1) {
      const closedHere = line.text.indexOf("-->", commentAt + 4) !== -1;
      if (!closedHere) inComment = true;
      if (line.text.trimStart().startsWith("<!--") || !closedHere) continue;
    }
    const heading = parseAtxLine(line.text);
    if (heading) {
      headings.push({
        ...heading,
        line: line.number,
        start: line.start,
        end: line.end,
      });
    }
  }
  return headings;
}

/** Why a comment or code block cannot be skipped, or undefined when each one is closed. */
export function unsupportedMarkdownProblem(raw: string): string | undefined {
  let fence: { char: string; length: number; line: number } | undefined;
  let commentLine: number | undefined;
  for (const line of iterateLines(raw, noteBodyStart(raw))) {
    if (fence) {
      if (closesFence(line.text, fence)) fence = undefined;
      continue;
    }
    if (commentLine !== undefined) {
      // A closer on a heading line does not keep that heading inside the comment,
      // and it does not close the comment for a write that must stay in the section.
      if (parseAtxLine(line.text) && line.text.includes("-->")) {
        return `Line ${commentLine} starts a comment that is not closed. Close it with \`-->\`, then retry.`;
      }
      if (line.text.includes("-->")) commentLine = undefined;
      continue;
    }
    const opened = openFence(line.text);
    if (opened) {
      fence = { ...opened, line: line.number };
      continue;
    }
    const commentAt = line.text.indexOf("<!--");
    if (commentAt === -1) continue;
    const ownLine = line.text.trimStart().startsWith("<!--");
    const closedHere = line.text.indexOf("-->", commentAt + 4) !== -1;
    if (!ownLine && !closedHere) {
      return `Line ${line.number} has a comment that starts after other text and continues onto the next line. Put the comment on its own line and close it, then retry.`;
    }
    if (!closedHere) commentLine = line.number;
  }
  if (commentLine !== undefined) {
    return `Line ${commentLine} starts a comment that is not closed. Close it with \`-->\`, then retry.`;
  }
  if (fence !== undefined) {
    return `Line ${fence.line} starts a code block that is not closed. Close it with a matching fence, then retry.`;
  }
  return undefined;
}

export function locateSection(raw: string, spec: HeadingSpec): SectionLocate {
  const headings = findAtxHeadings(raw, noteBodyStart(raw));
  const matches = headings.filter((heading) => heading.level === spec.level && heading.title === spec.title);
  if (matches.length === 0) {
    return {
      ok: false,
      reason: "heading_not_found",
      message: `No heading matched ${formatHeading(spec)}.`,
    };
  }
  if (matches.length > 1) {
    const lines = matches.map((heading) => heading.line).join(", ");
    return {
      ok: false,
      reason: "duplicate_heading",
      message: `${matches.length} headings matched ${formatHeading(spec)} at lines ${lines}.`,
      matchCount: matches.length,
    };
  }

  const heading = matches[0]!;
  const next = headings.find((candidate) => candidate.start >= heading.end && candidate.level <= spec.level);
  return {
    ok: true,
    section: {
      heading,
      bodyStart: heading.end,
      bodyEnd: next ? next.start : raw.length,
    },
  };
}

export function applySectionEdit(raw: string, request: SectionEditRequest): SectionEdit {
  const parsed = parseHeadingInput(request.heading, request.level);
  if (!parsed.ok) {
    return { ok: false, reason: "invalid_input", message: parsed.message };
  }

  const spec = { level: parsed.level, title: parsed.title };
  const located = locateSection(raw, spec);
  const eol = noteLineEnding(raw);
  const content = normalizeInsertedBreaks(request.content, eol);

  if (!located.ok) {
    if (located.reason === "duplicate_heading" || request.createIfMissing !== true) {
      return located;
    }
    // Markdown shows `## ##` as an empty heading. One that is already in the
    // note can be edited, but the tool must not add another.
    if (hasNoTitleText(spec.title)) {
      return { ok: false, reason: "invalid_input", message: "Heading title must not be only # marks." };
    }
    const withHeading = appendMissingHeading(raw, spec, eol);
    const created = locateSection(withHeading, spec);
    if (!created.ok) return created;
    return {
      ok: true,
      heading: spec,
      createdHeading: true,
      text: editLocatedSection(withHeading, created.section, request.mode, content, eol),
    };
  }

  return {
    ok: true,
    heading: spec,
    createdHeading: false,
    text: editLocatedSection(raw, located.section, request.mode, content, eol),
  };
}

export function noteLineEnding(raw: string): "\r\n" | "\n" {
  const index = raw.indexOf("\n");
  if (index > 0 && raw.charAt(index - 1) === "\r") return "\r\n";
  return "\n";
}

function editLocatedSection(
  raw: string,
  section: LocatedSection,
  mode: SectionMode,
  content: string,
  eol: string,
): string {
  if (mode === "replace") {
    return spliceLines(raw, section.bodyStart, section.bodyEnd, content, eol);
  }
  if (mode === "prepend") {
    return spliceLines(raw, section.bodyStart, section.bodyStart, content, eol);
  }
  const textEnd = sectionTextEnd(raw, section);
  return spliceLines(raw, textEnd, textEnd, content, eol);
}

/** End of the section's last non-blank line, or of its heading when it has no text. */
function sectionTextEnd(raw: string, section: LocatedSection): number {
  let end = section.bodyStart;
  for (const line of iterateLines(raw, section.bodyStart)) {
    if (line.start >= section.bodyEnd) break;
    if (/[^ \t]/.test(line.text)) end = line.end;
  }
  return end;
}

function appendMissingHeading(raw: string, spec: HeadingSpec, eol: string): string {
  const headingLine = formatHeading(spec);
  if (raw.length === 0) return `${headingLine}${eol}`;
  if (endsWithBreak(raw)) return `${raw}${headingLine}${eol}`;
  return `${raw}${eol}${headingLine}${eol}`;
}

function spliceLines(raw: string, start: number, end: number, content: string, eol: string): string {
  const before = raw.slice(0, start);
  const after = raw.slice(end);
  let mid = content;
  if (before.length > 0 && !endsWithBreak(before) && mid.length > 0) {
    mid = `${eol}${mid}`;
  }
  if (mid.length > 0 && !endsWithBreak(mid) && (after.length > 0 || endsWithBreak(before) || before.length === 0)) {
    mid = `${mid}${eol}`;
  }
  return `${before}${mid}${after}`;
}

function normalizeInsertedBreaks(content: string, eol: string): string {
  return content.replace(/\r\n/g, "\n").replace(/\n/g, eol);
}

export function formatHeading(spec: HeadingSpec): string {
  const heading = `${"#".repeat(spec.level)} ${spec.title}`;
  // Without a closing mark of its own, a title that ends in ` #` would be read
  // back without that #, and could then match another section.
  return normalizeHeadingTitle(spec.title) === spec.title ? heading : `${heading} #`;
}

function parseAtxLine(line: string): { level: number; title: string } | undefined {
  // A heading with no title, such as `##`, still ends a section. Callers cannot
  // name it: parseHeadingInput refuses an empty title.
  const match = line.match(/^( {0,3})(#{1,6})(?:[ \t]+(.*)|[ \t]*)$/);
  if (!match) return undefined;
  return { level: match[2]!.length, title: normalizeHeadingTitle(match[3] ?? "") };
}

function hasNoTitleText(title: string): boolean {
  return /^[#\s]*$/.test(title);
}

function normalizeHeadingTitle(raw: string): string {
  return raw.replace(/[ \t]+#+[ \t]*$/, "").trim();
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

function endsWithBreak(text: string): boolean {
  return text.endsWith("\n");
}

function* iterateLines(
  raw: string,
  bodyStart: number,
): Generator<{ text: string; start: number; end: number; number: number }> {
  let number = 1;
  for (let i = 0; i < bodyStart; i++) {
    if (raw.charAt(i) === "\n") number += 1;
  }
  let start = bodyStart;
  while (start < raw.length) {
    const newline = raw.indexOf("\n", start);
    const end = newline === -1 ? raw.length : newline + 1;
    let textEnd = newline === -1 ? raw.length : newline;
    if (textEnd > start && raw.charAt(textEnd - 1) === "\r") textEnd -= 1;
    yield { text: raw.slice(start, textEnd), start, end, number };
    start = end;
    number += 1;
  }
}
