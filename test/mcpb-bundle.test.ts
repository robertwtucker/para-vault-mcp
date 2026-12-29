import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { execFileSync, type ChildProcessWithoutNullStreams } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { stageMcpb } from "../scripts/stage-mcpb.js";
import { MODERN_META, startServer } from "./helpers/stdio-client.js";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

/** Every symlink under `dir`, as paths relative to it. */
function findSymlinks(dir: string, rel = ""): string[] {
  return readdirSync(path.join(dir, rel), { withFileTypes: true }).flatMap((entry) => {
    const child = path.join(rel, entry.name);
    if (entry.isSymbolicLink()) return [child];
    return entry.isDirectory() ? findSymlinks(dir, child) : [];
  });
}

const readJson = (file: string) => JSON.parse(readFileSync(file, "utf8"));

/**
 * `name@version` for every package the lockfile resolves (its `packages:` keys).
 * pnpm 12 lockfiles hold more than one YAML document, each with its own
 * `packages:` section, so every section is read.
 */
function lockfilePackages(lockfile: string): Set<string> {
  const sections = lockfile.split(/^packages:$/m).slice(1).map((s) => s.split(/^\S/m)[0]!);
  return new Set(
    sections.flatMap((section) =>
      [...section.matchAll(/^ {2}'?(@?[^@\s']+)@([^(:'\s]+)/gm)].map((m) => `${m[1]}@${m[2]}`),
    ),
  );
}

/** `name@version` for every package installed under `nodeModules`, nested ones included. */
function installedPackages(nodeModules: string): string[] {
  return readdirSync(nodeModules, { withFileTypes: true }).flatMap((entry) => {
    if (!entry.isDirectory() || entry.name.startsWith(".")) return [];
    const dirs = entry.name.startsWith("@")
      ? readdirSync(path.join(nodeModules, entry.name)).map((n) => path.join(nodeModules, entry.name, n))
      : [path.join(nodeModules, entry.name)];
    return dirs.flatMap((dir) => {
      const { name, version } = readJson(path.join(dir, "package.json"));
      const nested = path.join(dir, "node_modules");
      return [`${name}@${version}`, ...(existsSync(nested) ? installedPackages(nested) : [])];
    });
  });
}

/**
 * Stages the Desktop Extension bundle outside the repo and runs it from there.
 * Staging inside the repo would let Node resolve a missing dependency from the
 * repo's own node_modules by walking up parent directories, hiding the gap.
 * Opt-in (MCPB_BUNDLE_TEST=1) because staging runs `pnpm deploy`, which may fetch
 * packages over the network.
 */
describe.skipIf(!process.env.MCPB_BUNDLE_TEST)("staged .mcpb bundle", () => {
  let tmp: string;
  let stageDir: string;
  let vaultDir: string;
  let child: ChildProcessWithoutNullStreams | undefined;

  beforeAll(async () => {
    tmp = mkdtempSync(path.join(os.tmpdir(), "mcpb-"));
    stageDir = path.join(tmp, "bundle");
    vaultDir = path.join(tmp, "My Vault");
    execFileSync("pnpm", ["build"], { cwd: REPO, stdio: "ignore" });
    await stageMcpb(REPO, stageDir);
    cpSync(path.join(REPO, "test/fixtures/vault"), vaultDir, { recursive: true });
  }, 300_000);

  afterAll(() => {
    child?.kill();
    if (tmp) rmSync(tmp, { recursive: true, force: true });
  });

  it("contains the manifest, icon, entry point and skill", () => {
    for (const f of [
      "manifest.json",
      "assets/logo.png",
      "dist/index.js",
      "skills/daily-review/SKILL.md",
      "node_modules/@modelcontextprotocol/server/package.json",
    ])
      expect(existsSync(path.join(stageDir, f)), f).toBe(true);
  });

  it("has no symlinks anywhere in the tree", () => expect(findSymlinks(stageDir)).toEqual([]));

  it("installs only package versions the lockfile resolves", () => {
    const locked = lockfilePackages(readFileSync(path.join(REPO, "pnpm-lock.yaml"), "utf8"));
    const installed = installedPackages(path.join(stageDir, "node_modules"));
    expect(installed.length).toBeGreaterThan(0);
    expect(installed.filter((p) => !locked.has(p))).toEqual([]);
  });

  it("strips dev-only fields from the staged package.json", () => {
    const p = readJson(path.join(stageDir, "package.json"));
    expect(p.type).toBe("module");
    expect(p.devDependencies).toBeUndefined();
    expect(p.scripts).toBeUndefined();
    expect(p.packageManager).toBeUndefined();
  });

  it("serves all registered tools from outside the repo, for a vault path with a space", async () => {
    const server = startServer(process.execPath, [path.join(stageDir, "dist/index.js")], {
      cwd: os.tmpdir(),
      env: { ...process.env, OBSIDIAN_VAULT_PATH: vaultDir },
    });
    child = server.child;
    await server.request(1, "server/discover", MODERN_META);
    const res = await server.request(2, "tools/list", MODERN_META);
    expect(res.error).toBeUndefined();
    const toolNames = res.result?.tools.map((t: { name: string }) => t.name);
    expect(toolNames.sort()).toEqual([
      "capture",
      "daily_review_status",
      "edit_section",
      "find_project",
      "log_work",
      "next_action",
      "patch_note",
      "read_note",
      "update_frontmatter",
    ]);

    // Startup only stats the vault; a tool call proves the spaced path is read.
    const call = await server.request(3, "tools/call", {
      name: "find_project",
      arguments: { query: "Sample" },
      ...MODERN_META,
    });
    expect(call.error).toBeUndefined();
    const { projects } = JSON.parse(call.result?.content[0].text);
    expect(projects.map((p: { name: string }) => p.name)).toContain("Sample Active");
  });
});
