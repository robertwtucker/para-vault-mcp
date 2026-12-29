/**
 * SPDX-FileCopyrightText: (c) 2026 Robert Tucker
 * SPDX-License-Identifier: MIT
 */
import { readFile } from "node:fs/promises";
import path from "node:path";
import { BODY_MAX_BYTES, buildBodyEnvelope, type BodyEnvelope } from "./daily.js";
import { CONFIG_RELATIVE_PATH } from "./config.js";
import { parseFrontmatter } from "./frontmatter.js";
import { errorMessage } from "./note-io.js";

function errorEnvelope(message: string): BodyEnvelope {
  return { content: "", truncated: false, totalBytes: 0, error: message };
}

/**
 * Body (frontmatter stripped) of the vault's conventions file, read at call
 * time. Returns undefined when the file is absent. The server never interprets
 * the body; the vault owner's agent does.
 */
export async function readConventionsBody(vaultPath: string): Promise<BodyEnvelope | undefined> {
  let raw: string;
  try {
    raw = await readFile(path.join(vaultPath, CONFIG_RELATIVE_PATH), "utf8");
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code === "ENOENT" || code === "ENOTDIR") return undefined;
    return errorEnvelope(errorMessage(e));
  }
  const parsed = parseFrontmatter(raw);
  if (parsed.error) return errorEnvelope(parsed.error);
  return buildBodyEnvelope(parsed.body, BODY_MAX_BYTES);
}
