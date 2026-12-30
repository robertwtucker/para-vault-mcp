/**
 * SPDX-FileCopyrightText: (c) 2026 Robert Tucker
 * SPDX-License-Identifier: MIT
 */
import { isKeyedObject, parseFrontmatter } from "./frontmatter.js";

export type FrontmatterScalar = string | number | boolean | null;
export type FrontmatterValue =
  | FrontmatterScalar
  | FrontmatterValue[]
  | { [key: string]: FrontmatterValue };

export type FrontmatterEditReason = "invalid_input" | "invalid_frontmatter" | "unsupported_edit";

export type FrontmatterEditResult =
  | { ok: true; text: string; changedKeys: string[] }
  | { ok: false; reason: FrontmatterEditReason; message: string };

interface KeySpan {
  key: string;
  start: number;
  end: number;
  lines: string[];
}

export function editFrontmatter(
  raw: string,
  set: Record<string, FrontmatterValue>,
  del: readonly string[],
): FrontmatterEditResult {
  const overlap = Object.keys(set).filter((key) => del.includes(key));
  if (overlap.length > 0) {
    return refuse(
      "invalid_input",
      `The same key cannot be in both set and delete: ${overlap.join(", ")}. Remove it from one of them and retry.`,
    );
  }

  const parsed = parseFrontmatter(stripBom(raw));
  if (parsed.error !== undefined) {
    return refuse(
      "invalid_frontmatter",
      `Frontmatter YAML is invalid and was left unchanged: ${parsed.error}`,
    );
  }

  const located = locateFrontmatter(raw);
  if (!located) {
    if (Object.keys(set).length === 0) {
      return { ok: true, text: raw, changedKeys: [] };
    }
    const eol = detectEol(raw);
    const block = renderNewBlock(set, eol);
    const bom = locatedPrefix(raw);
    const text = bom + block + raw.slice(bom.length);
    const unread = refuseUnreadSet(text, set, true);
    if (unread) return unread;
    return { ok: true, text, changedKeys: Object.keys(set) };
  }

  const lines = splitLines(located.inner);
  const originalIsKeys = isKeyedObject(parsed.data);
  if (hasTopLevelFlow(lines)) {
    return refuse(
      originalIsKeys ? "unsupported_edit" : "invalid_frontmatter",
      "Frontmatter puts more than one key on a single line, so the edit was refused and the file was left unchanged.",
    );
  }

  const spans = scanKeySpans(lines);
  const duplicate = firstDuplicate(spans);
  if (duplicate !== undefined) {
    return refuse(
      "invalid_frontmatter",
      `Frontmatter has duplicate top-level key "${duplicate}" and was left unchanged.`,
    );
  }

  const eol = located.eol;
  const byKey = new Map(spans.map((span) => [span.key, span]));
  const changedSet = new Set<string>();
  const replacements = new Map<number, string[] | null>();

  for (const [key, value] of Object.entries(set)) {
    const span = byKey.get(key);
    if (!span) continue;
    const rendered = renderReplacement(span, key, value, eol);
    if (!rendered.ok || !("lines" in rendered)) return rendered;
    if (rendered.lines.join("") !== span.lines.join("")) {
      replacements.set(span.start, rendered.lines);
      changedSet.add(key);
    }
  }

  for (const key of del) {
    const span = byKey.get(key);
    if (!span) continue;
    replacements.set(span.start, null);
    changedSet.add(key);
  }

  const nextInner: string[] = [];
  for (let i = 0; i < lines.length; ) {
    const replacement = replacements.get(i);
    if (replacement === null) {
      const span = spans.find((item) => item.start === i);
      i = span ? span.end : i + 1;
      continue;
    }
    if (replacement !== undefined) {
      nextInner.push(...replacement);
      const span = spans.find((item) => item.start === i);
      i = span ? span.end : i + 1;
      continue;
    }
    nextInner.push(lines[i]!);
    i += 1;
  }

  for (const [key, value] of Object.entries(set)) {
    if (byKey.has(key)) continue;
    nextInner.push(...renderKey(key, value, eol));
    changedSet.add(key);
  }

  const changed = [
    ...Object.keys(set).filter((key) => changedSet.has(key)),
    ...del.filter((key) => changedSet.has(key)),
  ];

  const text =
    located.bom + located.openLine + nextInner.join("") + located.closeLine + located.body;
  if (text === raw && Object.keys(set).length === 0) return { ok: true, text: raw, changedKeys: [] };

  const reparsed = parseFrontmatter(stripBom(text));
  if (reparsed.error !== undefined) {
    return refuse(
      originalIsKeys ? "unsupported_edit" : "invalid_frontmatter",
      `The edited frontmatter would be invalid YAML, so the file was left unchanged: ${reparsed.error}`,
    );
  }
  // Under a lone | or >, a "key: value" line is valid YAML but part of the text, not a key.
  if (!isKeyedObject(reparsed.data)) {
    return refuse(
      "invalid_frontmatter",
      "The text between the opening and closing --- lines is not a set of YAML keys, so the edit was refused and the file was left unchanged.",
    );
  }
  const unread = refuseUnreadSet(text, set, originalIsKeys, reparsed.data);
  if (unread) return unread;
  return { ok: true, text, changedKeys: changed };
}

function refuseUnreadSet(
  text: string,
  set: Record<string, FrontmatterValue>,
  originalIsKeys: boolean,
  parsed?: Record<string, unknown>,
): Extract<FrontmatterEditResult, { ok: false }> | undefined {
  const data = parsed ?? parseFrontmatter(stripBom(text)).data;
  const mismatched = Object.keys(set).filter(
    (key) => !Object.hasOwn(data, key) || !sameFrontmatterValue(data[key], set[key]!),
  );
  if (mismatched.length === 0) return undefined;
  const named = mismatched.map((key) => JSON.stringify(key)).join(", ");
  const noun = mismatched.length === 1 ? "Key" : "Keys";
  const verb = mismatched.length === 1 ? "does" : "do";
  return refuse(
    originalIsKeys ? "unsupported_edit" : "invalid_frontmatter",
    `${noun} ${named} ${verb} not read back as given, so the file was left unchanged.`,
  );
}

function sameFrontmatterValue(parsed: unknown, requested: FrontmatterValue): boolean {
  if (requested === null || typeof requested !== "object") return Object.is(parsed, requested);
  if (Array.isArray(requested)) {
    if (!Array.isArray(parsed) || parsed.length !== requested.length) return false;
    return requested.every((item, index) => sameFrontmatterValue(parsed[index], item));
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return false;
  const parsedRecord = parsed as Record<string, unknown>;
  const requestedKeys = Object.keys(requested);
  if (Object.keys(parsedRecord).length !== requestedKeys.length) return false;
  return requestedKeys.every(
    (key) =>
      Object.hasOwn(parsedRecord, key) && sameFrontmatterValue(parsedRecord[key], requested[key]!),
  );
}

function locateFrontmatter(raw: string):
  | {
      bom: string;
      openLine: string;
      inner: string;
      closeLine: string;
      body: string;
      eol: string;
    }
  | undefined {
  const bom = raw.startsWith("\uFEFF") ? "\uFEFF" : "";
  const rest = raw.slice(bom.length);
  if (!rest.startsWith("---") || rest.charAt(3) === "-") return undefined;
  const closeAt = rest.indexOf("\n---", 3);
  if (closeAt === -1) return undefined;

  const openBreak = rest.indexOf("\n");
  const openEnd = openBreak === -1 ? rest.length : openBreak + 1;
  const openLine = rest.slice(0, openEnd);
  const inner = rest.slice(openEnd, closeAt + 1);
  const afterCloseMarker = closeAt + 1 + 3;
  const closeBreak = rest.indexOf("\n", afterCloseMarker);
  const closeEnd = closeBreak === -1 ? rest.length : closeBreak + 1;
  const closeLine = rest.slice(closeAt + 1, closeEnd);
  const body = rest.slice(closeEnd);
  return { bom, openLine, inner, closeLine, body, eol: openLine.includes("\r\n") ? "\r\n" : "\n" };
}

function locatedPrefix(raw: string): string {
  return raw.startsWith("\uFEFF") ? "\uFEFF" : "";
}

function stripBom(raw: string): string {
  return raw.startsWith("\uFEFF") ? raw.slice(1) : raw;
}

function detectEol(raw: string): string {
  return raw.includes("\r\n") ? "\r\n" : "\n";
}

function renderNewBlock(set: Record<string, FrontmatterValue>, eol: string): string {
  const lines = Object.entries(set).flatMap(([key, value]) => renderKey(key, value, eol));
  return `---${eol}${lines.join("")}---${eol}`;
}

function splitLines(text: string): string[] {
  if (text.length === 0) return [];
  const lines: string[] = [];
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    if (text[i] === "\n") {
      lines.push(text.slice(start, i + 1));
      start = i + 1;
    }
  }
  if (start < text.length) lines.push(text.slice(start));
  return lines;
}

function lineBody(line: string): string {
  return line.replace(/\r?\n$/, "");
}

function hasTopLevelFlow(lines: string[]): boolean {
  return lines.some((line) => {
    const body = lineBody(line);
    return body.startsWith("{") || body.startsWith("[");
  });
}

function scanKeySpans(lines: string[]): KeySpan[] {
  const spans: KeySpan[] = [];
  let i = 0;
  while (i < lines.length) {
    const key = topLevelKey(lineBody(lines[i]!));
    if (key === undefined) {
      i += 1;
      continue;
    }
    let end = i + 1;
    while (end < lines.length && continuesValue(lines, end)) end += 1;
    spans.push({ key, start: i, end, lines: lines.slice(i, end) });
    i = end;
  }
  return spans;
}

function continuesValue(lines: string[], index: number): boolean {
  const body = lineBody(lines[index]!);
  if (body.startsWith(" ") || body.startsWith("\t") || body.startsWith("-")) return true;
  if (body.trim() !== "") return false;
  for (let i = index + 1; i < lines.length; i++) {
    const next = lineBody(lines[i]!);
    if (next.trim() === "") continue;
    return next.startsWith(" ") || next.startsWith("\t") || next.startsWith("-");
  }
  return false;
}

function topLevelKey(body: string): string | undefined {
  if (body.length === 0 || body.startsWith(" ") || body.startsWith("\t") || body.startsWith("#")) {
    return undefined;
  }
  if (body.startsWith("-")) return undefined;
  const parsed = readKeyToken(body);
  if (!parsed) return undefined;
  const after = body.slice(parsed.length);
  if (!after.startsWith(":")) return undefined;
  return parsed.key;
}

function readKeyToken(body: string): { key: string; length: number } | undefined {
  if (body.startsWith('"') || body.startsWith("'")) {
    const quote = body[0]!;
    let i = 1;
    let key = "";
    while (i < body.length) {
      const ch = body[i]!;
      if (ch === "\\" && quote === '"') {
        key += body[i + 1] ?? "";
        i += 2;
        continue;
      }
      if (ch === quote) return { key, length: i + 1 };
      key += ch;
      i += 1;
    }
    return undefined;
  }
  const match = body.match(/^([^:#\n]+?):/);
  if (!match) return undefined;
  return { key: match[1]!.trimEnd(), length: match[1]!.length };
}

function firstDuplicate(spans: KeySpan[]): string | undefined {
  const seen = new Set<string>();
  for (const span of spans) {
    if (seen.has(span.key)) return span.key;
    seen.add(span.key);
  }
  return undefined;
}

function renderReplacement(
  span: KeySpan,
  key: string,
  value: FrontmatterValue,
  eol: string,
): { ok: true; lines: string[] } | Extract<FrontmatterEditResult, { ok: false }> {
  const comment = inlineComment(span.lines[0] ?? "");
  const oldMultiline = span.lines.length > 1 || valueIsMultiline(span);
  const newLines = renderKey(originalKeyText(span.lines[0] ?? "", key), value, eol);
  const newMultiline = newLines.length > 1;
  if (comment !== undefined && (oldMultiline || newMultiline)) {
    return refuse(
      "unsupported_edit",
      `Key "${key}" has an inline comment and a multiline value, so the replacement was refused and the file was left unchanged.`,
    );
  }
  if (comment !== undefined && newLines.length === 1) {
    const line = newLines[0]!;
    const ending = line.endsWith("\r\n") ? "\r\n" : line.endsWith("\n") ? "\n" : "";
    const body = ending.length === 0 ? line : line.slice(0, -ending.length);
    newLines[0] = `${body}${comment}${ending}`;
  }
  return { ok: true, lines: newLines };
}

function valueIsMultiline(span: KeySpan): boolean {
  return span.lines.length > 1;
}

function originalKeyText(line: string, fallback: string): string {
  const body = lineBody(line);
  const token = readKeyToken(body);
  if (!token) return fallback;
  return body.slice(0, token.length);
}

function inlineComment(line: string): string | undefined {
  const body = lineBody(line);
  const token = readKeyToken(body);
  if (!token) return undefined;
  let i = token.length;
  if (body[i] !== ":") return undefined;
  i += 1;
  while (body[i] === " " || body[i] === "\t") i += 1;
  if (body[i] === '"' || body[i] === "'") {
    const quote = body[i]!;
    i += 1;
    while (i < body.length) {
      if (body[i] === "\\" && quote === '"') {
        i += 2;
        continue;
      }
      if (body[i] === quote) {
        i += 1;
        break;
      }
      i += 1;
    }
  } else {
    while (i < body.length) {
      if (body[i] === "#" && (i === 0 || body[i - 1] === " " || body[i - 1] === "\t")) break;
      i += 1;
    }
  }
  let commentAt = i;
  if (body[commentAt] === "#") {
    while (commentAt > 0 && (body[commentAt - 1] === " " || body[commentAt - 1] === "\t")) {
      commentAt -= 1;
    }
    return body.slice(commentAt);
  }
  const rest = body.slice(i);
  const hash = rest.search(/[ \t]#/);
  if (hash === -1) return undefined;
  return rest.slice(hash);
}

function renderKey(keyText: string, value: FrontmatterValue, eol: string): string[] {
  const key = needsQuote(keyText) && !isQuoted(keyText) ? quoteString(keyText) : keyText;
  if (typeof value === "string" && value.includes("\n")) {
    const marker = value.endsWith("\n") ? (value.endsWith("\n\n") ? "|+" : "|") : "|-";
    const content = value.endsWith("\n") ? value.slice(0, -1) : value;
    const parts = content.split("\n");
    return [`${key}: ${marker}${eol}`, ...parts.map((part) => `  ${part}${eol}`)];
  }
  if (Array.isArray(value)) {
    if (value.length === 0) return [`${key}: []${eol}`];
    return [`${key}:${eol}`, ...value.flatMap((item) => renderListItem(item, eol))];
  }
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value);
    if (entries.length === 0) return [`${key}: {}${eol}`];
    return [
      `${key}:${eol}`,
      ...entries.flatMap(([child, childValue]) =>
        renderKey(child, childValue, eol).map((line) => `  ${line}`),
      ),
    ];
  }
  return [`${key}: ${renderScalar(value)}${eol}`];
}

function renderListItem(value: FrontmatterValue, eol: string): string[] {
  if (value !== null && typeof value === "object") {
    const nested = Array.isArray(value)
      ? value.flatMap((item) => renderListItem(item, eol))
      : Object.entries(value).flatMap(([key, child]) => renderKey(key, child, eol));
    if (nested.length === 0) return [`  -${eol}`];
    return [`  - ${nested[0]!.trimStart()}`, ...nested.slice(1).map((line) => `    ${line}`)];
  }
  if (typeof value === "string" && value.includes("\n")) {
    const rendered = renderKey("item", value, eol);
    return [`  - ${rendered[0]!.slice("item: ".length)}`, ...rendered.slice(1)];
  }
  return [`  - ${renderScalar(value)}${eol}`];
}

function renderScalar(value: FrontmatterScalar): string {
  if (value === null) return "null";
  if (typeof value === "boolean") return value ? "true" : "false";
  if (typeof value === "number") return String(value);
  return needsQuote(value) ? quoteString(value) : value;
}

function needsQuote(value: string): boolean {
  if (value.length === 0) return true;
  if (/^\s|\s$/.test(value)) return true;
  if (/^(?:true|false|null|yes|no|on|off|~)$/i.test(value)) return true;
  if (/^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(value)) return true;
  if (/^\d{4}-\d{2}-\d{2}(?:[Tt ].*)?$/.test(value)) return true;
  if (/[:#\[\]{},&*!|>'"%@`]/.test(value)) return true;
  if (value.startsWith("-") || value.startsWith("?") || value.startsWith(":")) return true;
  return false;
}

function quoteString(value: string): string {
  return `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, "\\n").replace(/\r/g, "\\r").replace(/\t/g, "\\t")}"`;
}

function isQuoted(value: string): boolean {
  return (value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"));
}

function refuse(
  reason: FrontmatterEditReason,
  message: string,
): Extract<FrontmatterEditResult, { ok: false }> {
  return { ok: false, reason, message };
}
