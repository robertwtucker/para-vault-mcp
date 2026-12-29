/**
 * SPDX-FileCopyrightText: (c) 2026 Robert Tucker
 * SPDX-License-Identifier: MIT
 */
import matter from "@11ty/gray-matter";

export interface ParsedNote {
  data: Record<string, unknown>;
  body: string;
  rawFrontmatter: string;
  error?: string;
}

export function parseFrontmatter(raw: string): ParsedNote {
  try {
    // Pass a (truthy) options object to opt out of gray-matter's cache. The
    // cache is keyed by the whole input string and never evicted, so in this
    // long-lived server every edit to a vault note would add an entry that is
    // held until the process exits. A test pins the cache staying empty.
    //
    // The opt-out first went in to dodge a correctness bug: before 3.1.0 the
    // cache memoized a parse failure as a success, so invalid YAML threw once
    // and then silently returned empty data. That was fixed upstream in
    // 11ty/gray-matter 3.1.0 (11ty/gray-matter#21); the memory reason stands.
    const parsed = matter(raw, {});
    return {
      data: (parsed.data ?? {}) as Record<string, unknown>,
      body: parsed.content,
      rawFrontmatter: extractRawFrontmatter(raw),
    };
  } catch (e) {
    const stripped = raw.replace(/^---\n[\s\S]*?\n---\n?/, "");
    const message = e instanceof Error ? e.message : String(e);
    return { data: {}, body: stripped, rawFrontmatter: extractRawFrontmatter(raw), error: message };
  }
}

// YAML between two --- rules can parse to a string, number, or list.
export function isKeyedObject(data: unknown): boolean {
  return typeof data === "object" && data !== null && !Array.isArray(data);
}

// This is how `rawFrontmatter` is computed: slicing the YAML block from the
// raw input. gray-matter's own `matter` property carries the same block, but
// before 3.1.0 a cache hit dropped it (`Object.assign({}, cached)` skips
// non-enumerable properties), fixed upstream in 3.1.0 (11ty/gray-matter#20).
// parseFrontmatter never hits the cache anyway (see above). Slicing is kept
// rather than switched to `parsed.matter` because readDateField's raw-scalar
// lookup depends on this exact text, and a swap would buy no behavior change.
function extractRawFrontmatter(raw: string): string {
  const m = raw.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  return m ? m[1]! : "";
}

export interface NoteParts {
  /** The text between the delimiter lines, or undefined when no block is closed. */
  block: string | undefined;
  bodyStart: number;
  /** Text that shares a line with the dashes, so it is in neither the block nor the body. */
  delimiterText: string[];
}

const LANGUAGE_MARKER = /^(?:ya?ml|json)$/i;

export function splitNote(raw: string): NoteParts {
  const bom = raw.startsWith("\uFEFF") ? 1 : 0;
  const rest = raw.slice(bom);
  if (!rest.startsWith("---") || rest.charAt(3) === "-") return { block: undefined, bodyStart: bom, delimiterText: [] };
  const closeAt = rest.indexOf("\n---", 3);
  if (closeAt === -1) return { block: undefined, bodyStart: bom, delimiterText: [] };
  const afterCloseMarker = closeAt + 1 + 3;
  const closeBreak = rest.indexOf("\n", afterCloseMarker);
  const closeEnd = closeBreak === -1 ? rest.length : closeBreak + 1;
  const openBreak = rest.indexOf("\n");
  const block = rest.slice(openBreak + 1, closeAt).replace(/\r$/, "");
  const openText = rest.slice(3, openBreak).trim();
  const closeText = rest.slice(closeAt + 1, closeEnd).replace(/^-+/, "").trim();
  const delimiterText = [LANGUAGE_MARKER.test(openText) ? "" : openText, closeText].filter((text) => text !== "");
  return { block, bodyStart: bom + closeEnd, delimiterText };
}

export function noteBodyStart(raw: string): number {
  return splitNote(raw).bodyStart;
}
