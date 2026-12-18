/**
 * SPDX-FileCopyrightText: (c) 2026 Robert Tucker
 * SPDX-License-Identifier: MIT
 */
import { fileURLToPath } from "node:url";
import type { SkillCatalog } from "@modelcontextprotocol/server/ext/skills";
import { loadSkills } from "@modelcontextprotocol/server/ext/skills/node";

/** The package's `skills/` folder, resolved from this module so it holds from src/ and dist/ alike. */
export const SKILLS_ROOT: string = fileURLToPath(new URL("../skills", import.meta.url));

export async function loadBundledSkills(root: string = SKILLS_ROOT): Promise<SkillCatalog> {
  try {
    return await loadSkills(root, { strict: true });
  } catch (cause) {
    const detail = cause instanceof Error ? cause.message : String(cause);
    throw new Error(
      `Bundled skills failed to load from ${root}; reinstall @robertwtucker/para-vault-mcp. Cause: ${detail}`,
      { cause },
    );
  }
}
