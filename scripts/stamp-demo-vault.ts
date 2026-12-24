/**
 * SPDX-FileCopyrightText: (c) 2026 Robert Tucker
 * SPDX-License-Identifier: MIT
 */
import { addBusinessDays, format, isWeekend, subBusinessDays, subDays } from "date-fns";

/** "Today" (the stamp date) and the last working day before the break. */
export interface Anchors {
  today: Date;
  lastDay: Date;
}

/** Parses `YYYY-MM-DD` as local midnight; throws on anything else. */
export function parseDay(s: string): Date {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (m) {
    const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
    const date = new Date(y, mo - 1, d);
    if (date.getFullYear() === y && date.getMonth() === mo - 1 && date.getDate() === d) {
      return date;
    }
  }
  throw new Error(`invalid date "${s}": expected YYYY-MM-DD`);
}

/** The last working day is the latest weekday on or before `today - breakDays`. */
export function anchors(today: Date, breakDays = 14): Anchors {
  let lastDay = subDays(today, breakDays);
  while (isWeekend(lastDay)) lastDay = subDays(lastDay, 1);
  return { today, lastDay };
}

const TOKEN = /\{\{(back|ahead):([^}]*)\}\}/g;
const ARGS = /^(\d+)(:dddd)?$/;

/**
 * Replaces `{{back:N}}` (N weekdays before the last day) and `{{ahead:N}}`
 * (N weekdays after today), with an optional `:dddd` for the weekday name.
 * Every other `{{…}}` is left alone. `where` names the file in errors.
 */
export function stampText(text: string, a: Anchors, where = "<text>"): string {
  return text.replace(TOKEN, (token, kind: string, args: string) => {
    const m = ARGS.exec(args);
    if (!m) throw new Error(`${where}: malformed token ${token}`);
    const n = Number(m[1]);
    const date = kind === "back" ? subBusinessDays(a.lastDay, n) : addBusinessDays(a.today, n);
    return format(date, m[2] ? "EEEE" : "yyyy-MM-dd");
  });
}
