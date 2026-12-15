/**
 * SPDX-FileCopyrightText: (c) 2026 Robert Tucker
 * SPDX-License-Identifier: MIT
 */

/**
 * Translates a subset of moment.js format tokens (Obsidian's Daily Notes
 * `format` and `{{date:…}}` / `{{time:…}}` placeholders) into date-fns tokens.
 * Unsupported tokens fail loudly so a vault isn't written under a silently
 * wrong name.
 *
 * Supported: YYYY YY MMMM MMM MM M DD D dddd ddd HH H hh h mm m ss s A a,
 * bracket literals `[…]`, and non-letter punctuation (including `/` for
 * nested folders). Not supported: week numbers, ordinals, timezones, locale
 * meridiem variants beyond A/a, and moment's `dd`/`d` weekday-number forms.
 */
/** `null` means a known moment token we deliberately do not support. */
const TOKEN_MAP: ReadonlyArray<readonly [string, string | null]> = [
  ["YYYY", "yyyy"],
  ["YY", "yy"],
  ["MMMM", "MMMM"],
  ["MMM", "MMM"],
  ["MM", "MM"],
  ["Mo", null],
  ["M", "M"],
  ["DDDD", null],
  ["DDD", null],
  ["DD", "dd"],
  ["Do", null],
  ["D", "d"],
  ["dddd", "EEEE"],
  ["ddd", "EEE"],
  ["dd", null],
  ["d", null],
  ["HH", "HH"],
  ["H", "H"],
  ["hh", "hh"],
  ["h", "h"],
  ["mm", "mm"],
  ["m", "m"],
  ["ss", "ss"],
  ["s", "s"],
  ["A", "a"],
  ["a", "aaa"],
  ["ww", null],
  ["wo", null],
  ["w", null],
  ["WW", null],
  ["Wo", null],
  ["W", null],
  ["GGGG", null],
  ["GG", null],
];

export type MomentTranslateResult =
  | { ok: true; format: string }
  | { ok: false; unsupported: string };

export function translateMomentFormat(momentFormat: string): MomentTranslateResult {
  let i = 0;
  let out = "";
  while (i < momentFormat.length) {
    const ch = momentFormat[i]!;
    if (ch === "[") {
      const end = momentFormat.indexOf("]", i + 1);
      if (end === -1) {
        return { ok: false, unsupported: "unclosed [literal]" };
      }
      const literal = momentFormat.slice(i + 1, end);
      out += `'${literal.replace(/'/g, "''")}'`;
      i = end + 1;
      continue;
    }

    let matched = false;
    for (const [token, dateFns] of TOKEN_MAP) {
      if (momentFormat.startsWith(token, i)) {
        if (dateFns === null) {
          return { ok: false, unsupported: token };
        }
        out += dateFns;
        i += token.length;
        matched = true;
        break;
      }
    }
    if (matched) continue;

    if (/[a-zA-Z]/.test(ch)) {
      // Consume a run of the same letter so "Wo" / "dd" report as one token.
      let j = i + 1;
      while (j < momentFormat.length && momentFormat[j] === ch) j++;
      return { ok: false, unsupported: momentFormat.slice(i, j) };
    }

    if (ch === "'") out += "''";
    else out += ch;
    i++;
  }
  return { ok: true, format: out };
}
