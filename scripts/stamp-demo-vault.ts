/**
 * SPDX-FileCopyrightText: (c) 2026 Robert Tucker
 * SPDX-License-Identifier: MIT
 */
import { execFileSync } from "node:child_process";
import { rmSync } from "node:fs";
import { mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { addBusinessDays, format, isWeekend, subBusinessDays, subDays } from "date-fns";
import { globby } from "globby";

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

/** Written into every stamped folder; `--force` replaces only folders that hold it. */
export const STAMP_MARKER = ".stamped-demo-vault";

/**
 * Renders the token source in `srcDir` into a real vault at `outDir`: tokens are
 * stamped in every file's path and contents, dot-folders are kept and
 * `.DS_Store` files are skipped. Everything is stamped in memory first, so a bad
 * token fails before the output folder is touched. A non-empty `outDir` is
 * replaced only with `force`, and only if an earlier stamp wrote it. Returns
 * the vault-relative paths written, sorted, without the marker.
 */
export async function stampVault(
  srcDir: string,
  outDir: string,
  opts: { today: Date; breakDays?: number; force?: boolean },
): Promise<string[]> {
  const a = anchors(opts.today, opts.breakDays);
  const sources = (await globby("**/*", { cwd: srcDir, dot: true, onlyFiles: true })).filter(
    (rel) => !rel.split("/").includes(".DS_Store"),
  );
  if (sources.length === 0) throw new Error(`${srcDir} has no files to stamp`);
  const files = await Promise.all(
    sources.map(async (rel) => ({
      rel: stampText(rel, a, rel),
      content: stampText(await readFile(path.join(srcDir, rel), "utf8"), a, rel),
    })),
  );

  const existing = await readdir(outDir).catch((err: NodeJS.ErrnoException): string[] => {
    if (err.code === "ENOENT") return [];
    throw err;
  });
  if (existing.length > 0) {
    if (!opts.force) {
      throw new Error(`${outDir} is not empty. Pass --force to replace an earlier stamp.`);
    }
    if (!existing.includes(STAMP_MARKER)) {
      throw new Error(`${outDir} is not a stamped demo vault (no ${STAMP_MARKER}); refusing to replace it.`);
    }
    await rm(outDir, { recursive: true });
  }

  for (const f of files) {
    const dest = path.join(outDir, f.rel);
    await mkdir(path.dirname(dest), { recursive: true });
    await writeFile(dest, f.content);
  }
  await mkdir(outDir, { recursive: true });
  await writeFile(
    path.join(outDir, STAMP_MARKER),
    `Stamped from examples/demo-vault for ${format(opts.today, "yyyy-MM-dd")}.\n`,
  );
  return files.map((f) => f.rel).sort();
}

/** Zips `outDir` as a single top-level folder named after it, without the marker. */
export function zipVault(outDir: string, zipPath: string): void {
  const absZip = path.resolve(zipPath);
  // zip adds to an existing archive, which would keep entries from an older stamp.
  rmSync(absZip, { force: true });
  try {
    execFileSync("zip", ["-qrX", absZip, path.basename(outDir), "-x", `*/${STAMP_MARKER}`], {
      cwd: path.dirname(path.resolve(outDir)),
    });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") throw new Error("zip CLI not found");
    throw err;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const usage =
    "usage: tsx scripts/stamp-demo-vault.ts --out <dir> [--today YYYY-MM-DD] [--break-days N] [--force] [--zip <file>]";
  try {
    const args = process.argv.slice(2);
    const { values } = parseArgs({
      args: args[0] === "--" ? args.slice(1) : args,
      options: {
        out: { type: "string" },
        today: { type: "string" },
        "break-days": { type: "string" },
        force: { type: "boolean", default: false },
        zip: { type: "string" },
      },
    });
    if (!values.out) throw new Error(usage);
    const breakDays = values["break-days"];
    if (breakDays !== undefined && !/^\d+$/.test(breakDays)) {
      throw new Error(`--break-days must be a whole number, got "${breakDays}"`);
    }
    const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
    const outDir = path.resolve(values.out);
    const today = values.today ? parseDay(values.today) : parseDay(format(new Date(), "yyyy-MM-dd"));
    await stampVault(path.join(repoRoot, "examples/demo-vault"), outDir, {
      today,
      breakDays: breakDays === undefined ? undefined : Number(breakDays),
      force: values.force,
    });
    console.log(`Stamped ${outDir} for ${format(today, "yyyy-MM-dd")}`);
    if (values.zip) {
      zipVault(outDir, values.zip);
      console.log(`Zipped ${path.resolve(values.zip)}`);
    }
  } catch (err) {
    console.error((err as Error).message);
    process.exit(1);
  }
}
