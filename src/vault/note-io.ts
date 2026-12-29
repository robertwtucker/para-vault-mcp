/**
 * SPDX-FileCopyrightText: (c) 2026 Robert Tucker
 * SPDX-License-Identifier: MIT
 */
import { isUtf8 } from "node:buffer";
import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { realpathSync } from "node:fs";
import {
  access,
  chmod,
  open,
  realpath,
  rename,
  stat,
  unlink,
  writeFile,
  type FileHandle,
} from "node:fs/promises";
import path from "node:path";

export type NoteIoReason =
  | "invalid_input"
  | "invalid_path"
  | "not_found"
  | "unreadable"
  | "invalid_encoding"
  | "write_failed"
  | "version_conflict";

export interface NoteIoRefusal {
  ok: false;
  reason: NoteIoReason;
  message: string;
  path?: string;
  version?: string;
}

export interface ResolvedNotePath {
  ok: true;
  relativePath: string;
  absolutePath: string;
}

export interface NoteRead {
  ok: true;
  path: string;
  absolutePath: string;
  bytes: Buffer;
  text: string;
  version: string;
}

export interface NoteWrite {
  ok: true;
  path: string;
  version: string;
}

const FORBIDDEN_SEGMENTS = new Set([".obsidian", ".git"]);

const VERSION_FORMAT = /^sha256:[0-9a-f]{64}$/;

const fileLocks = new Map<string, Promise<unknown>>();

export function versionHash(bytes: Buffer): string {
  return `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
}

export async function resolveNotePath(
  vaultPath: string,
  input: string,
): Promise<ResolvedNotePath | NoteIoRefusal> {
  const syntax = checkInputPath(input);
  if (syntax) return syntax;

  let vaultRoot: string;
  try {
    vaultRoot = await realpath(vaultPath);
  } catch (e) {
    return refusal("unreadable", `Vault root is unreadable: ${errorMessage(e)}`);
  }

  const joined = path.resolve(vaultRoot, input);
  if (!isInside(vaultRoot, joined) && joined !== vaultRoot) {
    return refusal("invalid_path", `Path is outside the vault: ${input}`, input);
  }

  let resolved: string;
  try {
    resolved = await realpath(joined);
  } catch (e) {
    const code = errno(e);
    if (code === "ENOENT" || code === "ENOTDIR") {
      const missingParent = await missingPathEscapes(vaultRoot, joined);
      if (missingParent) return missingParent;
      return refusal("not_found", `Note not found: ${toPosix(input)}`, toPosix(input));
    }
    return refusal("unreadable", `Note is unreadable: ${toPosix(input)}`, toPosix(input));
  }

  if (!isInside(vaultRoot, resolved)) {
    return refusal("invalid_path", `Path resolves outside the vault: ${input}`, input);
  }

  const relativePath = toVaultRelative(vaultRoot, resolved);
  if (hasForbiddenSegment(relativePath) || hasForbiddenSegment(input)) {
    return refusal(
      "invalid_path",
      `Path is under a reserved directory (.obsidian or .git): ${input}`,
      relativePath,
    );
  }

  let info;
  try {
    info = await stat(resolved);
  } catch (e) {
    const code = errno(e);
    if (code === "ENOENT") {
      return refusal("not_found", `Note not found: ${relativePath}`, relativePath);
    }
    return refusal("unreadable", `Note is unreadable: ${relativePath}`, relativePath);
  }

  if (info.isDirectory()) {
    return refusal("invalid_path", `Path is a directory, not a Markdown note: ${relativePath}`, relativePath);
  }
  if (!info.isFile()) {
    return refusal("invalid_path", `Path is not a regular Markdown file: ${relativePath}`, relativePath);
  }
  if (!resolved.endsWith(".md") || !input.endsWith(".md")) {
    return refusal("invalid_path", `Only Markdown (.md) notes can be read or written: ${relativePath}`, relativePath);
  }

  try {
    await access(resolved, constants.R_OK);
  } catch {
    return refusal("unreadable", `Note is unreadable: ${relativePath}`, relativePath);
  }

  return { ok: true, relativePath, absolutePath: resolved };
}

export async function readNote(
  vaultPath: string,
  input: string,
): Promise<NoteRead | NoteIoRefusal> {
  const resolved = await resolveNotePath(vaultPath, input);
  if (!resolved.ok) return resolved;

  let fh: FileHandle;
  try {
    fh = await open(resolved.absolutePath, "r");
  } catch (e) {
    const code = errno(e);
    if (code === "ENOENT" || code === "ENOTDIR") {
      return refusal("not_found", `Note not found: ${resolved.relativePath}`, resolved.relativePath);
    }
    return refusal("unreadable", `Note is unreadable: ${resolved.relativePath}`, resolved.relativePath);
  }

  try {
    const bytes = await fh.readFile();
    return {
      ok: true,
      path: resolved.relativePath,
      absolutePath: resolved.absolutePath,
      bytes,
      text: bytes.toString("utf8"),
      version: versionHash(bytes),
    };
  } catch (e) {
    return refusal(
      "unreadable",
      `Note is unreadable: ${resolved.relativePath} (${errorMessage(e)})`,
      resolved.relativePath,
    );
  } finally {
    await fh.close();
  }
}

export async function atomicWrite(file: string, content: string): Promise<void> {
  const target = await writeTarget(file);
  const tmp = path.join(
    path.dirname(target),
    `${path.basename(target)}.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2)}.tmp`,
  );
  let mode: number | undefined;
  try {
    mode = (await stat(target)).mode & 0o777;
  } catch {
    mode = undefined;
  }

  try {
    await writeFile(tmp, content, "utf8");
    if (mode !== undefined) await chmod(tmp, mode);
    await rename(tmp, target);
  } catch (e) {
    await unlink(tmp).catch(() => {});
    throw e;
  }
}

export async function withFileLock<T>(file: string, fn: () => Promise<T>): Promise<T> {
  // Resolve the key synchronously so the map update cannot interleave with
  // another caller that is still waiting on realpath.
  const key = lockKey(file);
  const prev = fileLocks.get(key) ?? Promise.resolve();
  const next = prev.then(fn, fn);
  fileLocks.set(
    key,
    next.then(
      () => undefined,
      () => undefined,
    ),
  );
  return next;
}

// Decoding replaces invalid bytes, so writing the text back would change bytes
// that the edit never named.
export function encodingProblem(bytes: Buffer, relativePath: string): string | undefined {
  if (isUtf8(bytes)) return undefined;
  return `Note is not valid UTF-8, so editing it would change other bytes: ${relativePath}. Convert the note to UTF-8 and retry.`;
}

export async function writeNote(
  vaultPath: string,
  input: string,
  expectedVersion: string | undefined,
  edit: (current: NoteRead) => string | Promise<string>,
): Promise<NoteWrite | NoteIoRefusal> {
  // A version_conflict would tell the caller to retry with the current version,
  // and so to overwrite an edit it never saw.
  if (expectedVersion !== undefined && !VERSION_FORMAT.test(expectedVersion)) {
    return refusal(
      "invalid_input",
      "expected_version must be `sha256:` followed by 64 lowercase hex digits, the format of the version that read_note returns.",
    );
  }

  const initial = await resolveNotePath(vaultPath, input);
  if (!initial.ok) return initial;

  return withFileLock(initial.absolutePath, async () => {
    const resolved = await resolveNotePath(vaultPath, input);
    if (!resolved.ok) return resolved;

    const current = await readNote(vaultPath, input);
    if (!current.ok) return current;

    const problem = encodingProblem(current.bytes, current.path);
    if (problem !== undefined) return refusal("invalid_encoding", problem, current.path);

    if (expectedVersion !== undefined && expectedVersion !== current.version) {
      return {
        ok: false,
        reason: "version_conflict",
        message: `Note changed since it was read. Current version is ${current.version}. Re-read the note and retry with that version.`,
        path: current.path,
        version: current.version,
      };
    }

    let next: string;
    try {
      next = await edit(current);
    } catch (e) {
      return refusal("write_failed", `Edit failed: ${errorMessage(e)}`, current.path);
    }

    if (next === current.text) {
      return { ok: true, path: current.path, version: current.version };
    }

    try {
      await atomicWrite(resolved.absolutePath, next);
    } catch (e) {
      return refusal("write_failed", `Write failed: ${errorMessage(e)}`, current.path);
    }

    const written = Buffer.from(next, "utf8");
    return { ok: true, path: current.path, version: versionHash(written) };
  });
}

function checkInputPath(input: string): NoteIoRefusal | undefined {
  if (input.length === 0 || input.includes("\0")) {
    return refusal("invalid_path", "Path must be a non-empty vault-relative Markdown path.");
  }
  if (path.isAbsolute(input) || input.startsWith("/") || /^[A-Za-z]:[\\/]/.test(input)) {
    return refusal("invalid_path", `Path must be vault-relative, not absolute: ${input}`);
  }
  const segments = input.split(/[\\/]/);
  if (segments.some((segment) => segment === ".." || segment === "." || segment === "")) {
    return refusal("invalid_path", `Path must not contain '.', '..', or empty segments: ${input}`);
  }
  if (segments.some((segment) => FORBIDDEN_SEGMENTS.has(segment))) {
    return refusal("invalid_path", `Path is under a reserved directory (.obsidian or .git): ${input}`);
  }
  return undefined;
}

async function missingPathEscapes(
  vaultRoot: string,
  joined: string,
): Promise<NoteIoRefusal | undefined> {
  let current = path.dirname(joined);
  while (true) {
    try {
      const resolvedParent = await realpath(current);
      if (!isInside(vaultRoot, resolvedParent) && resolvedParent !== vaultRoot) {
        return refusal("invalid_path", "Path resolves outside the vault.");
      }
      return undefined;
    } catch {
      const parent = path.dirname(current);
      if (parent === current) {
        return refusal("invalid_path", "Path resolves outside the vault.");
      }
      current = parent;
    }
  }
}

async function writeTarget(file: string): Promise<string> {
  try {
    return await realpath(file);
  } catch {
    return path.resolve(file);
  }
}

function lockKey(file: string): string {
  try {
    return realpathSync(file);
  } catch {
    try {
      return path.join(realpathSync(path.dirname(file)), path.basename(file));
    } catch {
      return path.resolve(file);
    }
  }
}

function isInside(root: string, candidate: string): boolean {
  const relative = path.relative(root, candidate);
  return relative !== "" && !relative.startsWith(`..${path.sep}`) && relative !== ".." && !path.isAbsolute(relative);
}

function hasForbiddenSegment(relativePath: string): boolean {
  return relativePath.split(/[\\/]/).some((segment) => FORBIDDEN_SEGMENTS.has(segment));
}

function toVaultRelative(vaultRoot: string, absolutePath: string): string {
  return path.relative(vaultRoot, absolutePath).split(path.sep).join("/");
}

function toPosix(input: string): string {
  return input.split(path.sep).join("/");
}

function refusal(reason: NoteIoReason, message: string, rel?: string): NoteIoRefusal {
  return rel === undefined ? { ok: false, reason, message } : { ok: false, reason, message, path: rel };
}

function errno(e: unknown): string | undefined {
  return (e as NodeJS.ErrnoException).code;
}

// Node's filesystem error messages quote absolute paths, and refusals must not.
export function errorMessage(e: unknown): string {
  return errno(e) ?? (e instanceof Error ? e.message : String(e));
}
