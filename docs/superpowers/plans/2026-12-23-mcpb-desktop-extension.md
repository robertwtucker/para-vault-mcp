# MCPB Desktop Extension (#108) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ship `para-vault-mcp` as a one-click Claude Desktop Extension (`.mcpb`). The extension shows "Robert Tucker" in place of "Unknown developer", prompts for the vault folder on install, and runs on Desktop's built-in Node with no config-file edits.

**Architecture:** A root `manifest.json` (MCPB manifest spec 0.3) describes the extension, and a unit test keeps it in sync with `package.json` and the server's tool list. A staging script copies the built `dist/`, `skills/`, manifest and icon into a clean directory and installs production dependencies there with npm, because pnpm's symlinked `node_modules` doesn't survive zipping. `mcpb pack` turns that directory into `build/para-vault-mcp.mcpb`. CI smoke-tests the staged bundle, and the release workflow attaches the `.mcpb` to the GitHub release.

**Tech Stack:** TypeScript (Node ≥22, ESM), vitest, `@anthropic-ai/mcpb` CLI, GitHub Actions.

**Spec:**
- [Issue #108](https://github.com/robertwtucker/para-vault-mcp/issues/108), which holds the scope and acceptance criteria.
- `~/vault/1-Projects/Claude Deep-Dive Presentation/Claude Deep-Dive — Presentation Design.md`, which explains why this is due before 6 Jan 2027 and why non-developers on Desktop are the audience.
- The MCPB manifest spec: https://github.com/modelcontextprotocol/mcpb/blob/main/MANIFEST.md

## Global Constraints

- `manifest_version`: `"0.3"`.
- **Manifest identity:**
  - `name`: `"para-vault-mcp"`.
  - `display_name`: `"PARA Vault"` (matches `serverInfo.title` in `src/server.ts`).
- `author`: `{ "name": "Robert Tucker", "url": "https://github.com/robertwtucker" }`. **No email.**
- `repository.url`: `"https://github.com/robertwtucker/para-vault-mcp"`. `homepage` equals `package.json` `homepage`.
- **Vault path:**
  - The server reads it only from `OBSIDIAN_VAULT_PATH`.
  - The manifest maps it from `user_config.vault_path`, with `type: "directory"` and `required: true`.
- `compatibility.runtimes.node` equals `package.json` `engines.node` (`">=22"`).
- **Icon:**
  - `"icon": "assets/logo.png"`, the same path in the repo and in the bundle, so `mcpb validate` passes against the repo-root manifest.
  - The PNG is 512×512 with an alpha channel and a transparent background. The dark background rectangle was added for Glama's dark theme and looks wrong on other hosts, so it's removed.
- **Pack output:** always `build/para-vault-mcp.mcpb`, a stable, version-free name. The link `https://github.com/robertwtucker/para-vault-mcp/releases/latest/download/para-vault-mcp.mcpb` must keep working across releases.
- **Pinned CLI:** `@anthropic-ai/mcpb` as a devDependency, `~2.1.2`.
- **npm tarball unchanged:**
  - `package.json` `files` stays as is.
  - `build/` is gitignored.
  - `manifest.json` doesn't ship to npm.
- **Code conventions:**
  - New source files carry the repo's SPDX header.
  - US English throughout.
  - Commits use Conventional Commits, as the history does, and end with the session's `Co-Authored-By` trailer.
- **Branch:** `feat/108-mcpb`, off `main`.
- **Release:** none in this plan. The `.mcpb` first ships in the release that also carries the demo vault zip (Plan 2).

## Review Focus

1. **Dependencies found by accident.** Node resolves modules by walking up parent directories. A bundle staged inside the repo can quietly load the repo's `node_modules` and hide a missing dependency. The bundle test must therefore stage into `os.tmpdir()` and spawn from there (Task 2).
2. **A vault path containing a space** (`~/Documents/Obsidian Vault`, `C:\Users\Jane Doe\…`) must work, since these are common for non-developers. The bundle test uses a vault directory named `My Vault` (Task 2).
3. **No symlinks in the staged tree.** pnpm-style symlinks inside the staged `node_modules` break in the zip. The bundle test asserts the staged tree contains none (Task 2).
4. **Version drift.** A release bump that updates `package.json` but not `manifest.json` would install as the old version on Desktop. The manifest test asserts they're equal (Task 1).
5. **Tool-list drift.** A tool added to the server but not to the manifest's static `tools` list would show an incomplete tool list in Desktop's install dialog. The manifest test compares the two (Task 1).

---

### Task 1: Extension manifest

**Files:**
- Create: `manifest.json`
- Create: `test/manifest.test.ts`
- Modify: `assets/logo.svg`, which currently has no git history. Delete the full-size background `<rect width="512" height="512" fill="#15181e"/>`.
- Regenerate: `assets/logo.png` from the SVG, with transparency.
- Modify: `package.json` (devDependency `@anthropic-ai/mcpb@~2.1.2`; script `"mcpb:validate": "mcpb validate manifest.json"`)

**Interfaces:**
- Consumes: `buildServer(vaultPath, config).listToolNames(): string[]` from `src/server.ts`; the config loader the existing `test/server.test.ts` uses to build a server against `test/fixtures/vault`.
- Produces: `manifest.json` at the repo root. Its `server.entry_point` is `"dist/index.js"` and its `icon` is `"assets/logo.png"`. Task 2 copies that file to the same path in the bundle.

- [ ] **Step 1: Write the failing test** in `test/manifest.test.ts`. Read `manifest.json` and `package.json` with `fs.readFileSync` + `JSON.parse`. Cases:

```ts
it("matches package.json version", () => expect(manifest.version).toBe(pkg.version));
it("requires the same Node range as package.json", () =>
  expect(manifest.compatibility.runtimes.node).toBe(pkg.engines.node));
it("runs the bin entry point under the extension dir", () => {
  expect(manifest.server.type).toBe("node");
  expect(manifest.server.entry_point).toBe(pkg.bin["para-vault-mcp"]);
  expect(manifest.server.mcp_config.command).toBe("node");
  expect(manifest.server.mcp_config.args).toEqual([`\${__dirname}/${pkg.bin["para-vault-mcp"]}`]);
});
it("collects the vault folder and passes it as OBSIDIAN_VAULT_PATH", () => {
  expect(manifest.user_config.vault_path).toMatchObject({ type: "directory", required: true });
  expect(manifest.server.mcp_config.env).toEqual({ OBSIDIAN_VAULT_PATH: "${user_config.vault_path}" });
});
it("names the author, with no email", () => {
  expect(manifest.author).toEqual({ name: "Robert Tucker", url: "https://github.com/robertwtucker" });
});
it("points homepage at package.json homepage", () => expect(manifest.homepage).toBe(pkg.homepage));
it("lists exactly the tools the server registers", () =>
  expect(manifest.tools.map((t) => t.name).sort()).toEqual(server.listToolNames().sort()));
it("ships a 512x512 RGBA PNG icon", () => {
  expect(manifest.icon).toBe("assets/logo.png");
  const png = readFileSync(manifest.icon);
  // IHDR: width at bytes 16-19, height at 20-23, color type at byte 25 (6 = RGBA)
  expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([512, 512]);
  expect(png[25]).toBe(6);
});
```

- [ ] **Step 2: Run it and confirm it fails**

Run: `pnpm vitest run test/manifest.test.ts`
Expected: FAIL. ENOENT on `manifest.json`.

- [ ] **Step 3: Create `manifest.json`** with every Global Constraints value plus the following:
  - `description`: the `package.json` description.
  - `long_description`: two plain sentences for a non-developer. Say what PARA is in one clause, then what Claude can do with the tools.
  - `support`: `https://github.com/robertwtucker/para-vault-mcp/issues`.
  - `license`: `"MIT"`.
  - `keywords`: `["obsidian", "para", "productivity", "notes"]`.
  - `compatibility.platforms`: `["darwin", "win32", "linux"]`.
  - `user_config.vault_path`:
    - `title`: `"Obsidian vault folder"`.
    - `description`: `"The folder that holds your PARA vault (the one containing 0-Inbox and 1-Projects)."`
  - `tools`: the five tools (`find_project`, `next_action`, `capture`, `log_work`, `daily_review_status`). Each gets a one-line description adapted from the README table.

- [ ] **Step 3b: Make the icon transparent.** Delete the background `<rect>` from `assets/logo.svg`, then run:

```bash
rsvg-convert -w 512 -h 512 -b none assets/logo.svg -o assets/logo.png
magick identify -format "%wx%h %[channels] %[pixel:p{0,0}]\n" assets/logo.png
```

Expected: `512x512 srgba` and a fully transparent corner pixel (`srgba(0,0,0,0)` or `none`). Open the PNG once on a light background and once on a dark one. The four tiles and white letters should read on both, with no dark square behind them.

- [ ] **Step 4: Install the CLI and validate**

Run: `pnpm add -D @anthropic-ai/mcpb@~2.1.2 && pnpm mcpb:validate`
Expected: the validator reports the manifest valid. Then `pnpm vitest run test/manifest.test.ts` PASSES.

- [ ] **Step 5: Run the full suite and typecheck**

Run: `pnpm typecheck && pnpm test`
Expected: all pass. The existing `tools-list.json` snapshot is unchanged.

- [ ] **Step 6: Commit**

```bash
git add manifest.json test/manifest.test.ts package.json pnpm-lock.yaml assets/logo.svg assets/logo.png
git commit -m "feat(mcpb): add Desktop Extension manifest and transparent icon (#108)"
```

---

### Task 2: Stage and pack the bundle

**Files:**
- Create: `scripts/stage-mcpb.ts`
- Create: `test/mcpb-bundle.test.ts`
- Modify: `package.json`. Add these scripts:
  - `"mcpb:stage": "pnpm build && tsx scripts/stage-mcpb.ts build/mcpb"`
  - `"mcpb:pack": "pnpm run mcpb:stage && mcpb pack build/mcpb build/para-vault-mcp.mcpb"`
- Modify: `.gitignore` (add `build`)
- Modify: `tsconfig.test.json` (add `scripts/**/*` to `include` if the typecheck doesn't already pick it up)

**Interfaces:**
- Consumes: `manifest.json` and the transparent `assets/logo.png` (Task 1); a built `dist/`; `skills/`.
- Produces: `export async function stageMcpb(repoRoot: string, outDir: string): Promise<void>`, with a CLI entry point that takes `outDir` as `argv[2]` and resolves `repoRoot` from the script's own location. Also produces the `pnpm mcpb:stage` and `pnpm mcpb:pack` scripts, which Task 3 calls.

- [ ] **Step 1: Write the failing test** in `test/mcpb-bundle.test.ts`. Wrap it in `describe.skipIf(!process.env.MCPB_BUNDLE_TEST)`, because it runs `npm install` against the network. Do this in `beforeAll` (with a long timeout):
  - Run `pnpm build`.
  - Call `stageMcpb(REPO, stageDir)`, where `stageDir` is under `fs.mkdtemp(path.join(os.tmpdir(), "mcpb-"))`.
  - Copy `test/fixtures/vault` to `<tmp>/My Vault`.

  Cases:

```ts
it("contains the manifest, icon, entry point and skill", () => {
  for (const f of ["manifest.json", "assets/logo.png", "dist/index.js", "skills/daily-review/SKILL.md", "node_modules/@modelcontextprotocol/server/package.json"])
    expect(existsSync(path.join(stageDir, f))).toBe(true);
});
it("has no symlinks anywhere in the tree", () => expect(findSymlinks(stageDir)).toEqual([]));
it("strips dev-only fields from the staged package.json", () => {
  const p = readJson(path.join(stageDir, "package.json"));
  expect(p.type).toBe("module");
  expect(p.devDependencies).toBeUndefined();
  expect(p.scripts).toBeUndefined();
  expect(p.packageManager).toBeUndefined();
});
it("serves all five tools from outside the repo, for a vault path with a space", async () => {
  // spawn: node <stageDir>/dist/index.js, cwd: os.tmpdir(), env OBSIDIAN_VAULT_PATH: "<tmp>/My Vault"
  // initialize, then tools/list
  expect(toolNames.sort()).toEqual(["capture", "daily_review_status", "find_project", "log_work", "next_action"]);
});
```

  Reuse the JSON-RPC client from `test/stdio.test.ts` by extracting its `startServer` into `test/helpers/stdio-client.ts`. The new signature is `startServer(command: string, args: string[], opts: { cwd: string; env: NodeJS.ProcessEnv })`. `stdio.test.ts` keeps its current behavior through the helper.

- [ ] **Step 2: Run it and confirm it fails**

Run: `MCPB_BUNDLE_TEST=1 pnpm vitest run test/mcpb-bundle.test.ts`
Expected: FAIL. `scripts/stage-mcpb.ts` can't be resolved.

- [ ] **Step 3: Implement `stageMcpb(repoRoot, outDir)` in `scripts/stage-mcpb.ts`.** Steps, in order:
  1. Remove and recreate `outDir`.
  2. Copy `dist/`, `skills/`, `manifest.json`, `LICENSE` and `README.md` (`fs.cp`, recursive).
  3. Copy `assets/logo.png` to `assets/logo.png` in `outDir`, the same relative path the manifest names. Don't copy `logo.svg`, which the bundle doesn't need.
  4. Write a reduced `package.json`: the source with `devDependencies`, `scripts` and `packageManager` deleted.
  5. Run `npm install --omit=dev --ignore-scripts --no-package-lock --no-audit --no-fund` with `cwd: outDir`. Use `child_process.execFileSync`, `stdio: "inherit"`, and `shell: true` only on win32.

  npm rather than pnpm, because npm writes real directories.

- [ ] **Step 4: Run it and confirm it passes**

Run: `MCPB_BUNDLE_TEST=1 pnpm vitest run test/mcpb-bundle.test.ts test/stdio.test.ts`
Expected: PASS. Then `pnpm test` (without the env var) passes, with the bundle suite reported as skipped.

- [ ] **Step 5: Pack**

Run: `pnpm mcpb:pack && npx mcpb info build/para-vault-mcp.mcpb`
Expected: `build/para-vault-mcp.mcpb` exists. `info` shows name `para-vault-mcp`, version `0.7.0` and author `Robert Tucker`. Report the file size. A few MB is expected; anything over 30 MB means dev dependencies leaked in.

- [ ] **Step 6: Commit**

```bash
git add scripts/stage-mcpb.ts test/mcpb-bundle.test.ts test/helpers/stdio-client.ts test/stdio.test.ts package.json .gitignore tsconfig.test.json
git commit -m "feat(mcpb): stage and pack the Desktop Extension bundle (#108)"
```

---

### Task 3: CI and release wiring

**Files:**
- Modify: `.github/workflows/ci.yml`
- Modify: `.github/workflows/release.yml`

**Interfaces:**
- Consumes: `pnpm mcpb:validate`, `pnpm mcpb:pack`, and the `MCPB_BUNDLE_TEST` gate (Tasks 1–2).
- Produces: a `para-vault-mcp.mcpb` asset on every published GitHub release.

- [ ] **Step 1: Add a CI step** to the `test` job, after "Smoke-test built server". Name it `Smoke-test staged .mcpb bundle`, and give it `if: matrix.node-version == 22` so the network-bound install runs once. It runs `pnpm mcpb:validate && MCPB_BUNDLE_TEST=1 pnpm vitest run test/mcpb-bundle.test.ts`. Put a comment above it in the file's style: the bundle must run from outside the repo, with real `node_modules`.

- [ ] **Step 2: Add a `mcpb` job to `release.yml`.**
  - `needs: publish`, so a failed npm publish never leaves a dangling `.mcpb`.
  - `permissions: contents: write`.
  - Steps:
    1. Checkout, pnpm and Node 22, as in `publish`.
    2. `pnpm install --frozen-lockfile`.
    3. A "Verify manifest version matches release tag" step that mirrors the existing `package.json` check, using `manifest.json`.
    4. `MCPB_BUNDLE_TEST=1 pnpm vitest run test/mcpb-bundle.test.ts`.
    5. `pnpm mcpb:pack`.
    6. `gh release upload "$GITHUB_REF_NAME" build/para-vault-mcp.mcpb --clobber`, with `GH_TOKEN: ${{ github.token }}`.

- [ ] **Step 3: Lint the workflows**

Run: `actionlint .github/workflows/ci.yml .github/workflows/release.yml`. If actionlint isn't installed, run `npx --yes @action-validator/cli` on each file instead.
Expected: no errors.

- [ ] **Step 4: Commit**

```bash
git add .github/workflows/ci.yml .github/workflows/release.yml
git commit -m "ci(mcpb): smoke-test the bundle and attach it to releases (#108)"
```

- [ ] **Step 5: Push the branch and confirm CI is green**

Run: `git push -u origin feat/108-mcpb && gh run watch`
Expected: all matrix legs pass. The Node 22 leg shows the "Smoke-test staged .mcpb bundle" step passing. The release job can't be exercised until the next release (Plan 2), so note that in the PR body.

---

### Task 4: Docs

**Files:**
- Modify: `README.md` (`### Claude Desktop` section)
- Modify: `CHANGELOG.md` (`## [Unreleased]` → `### Added`)

**Interfaces:**
- Consumes: the stable download link from Global Constraints.

- [ ] **Step 1: Rewrite `### Claude Desktop`** with the `.mcpb` install as the primary path:
  1. Download `https://github.com/robertwtucker/para-vault-mcp/releases/latest/download/para-vault-mcp.mcpb`.
  2. Open it (double-click, or Settings → Extensions → Install Extension).
  3. Pick your vault folder when prompted.

  Say that no Node install is needed, since Desktop runs the extension on its built-in Node. Keep the existing `npx` JSON block under a `#### Manual config (fallback)` subheading. Add one line saying that organizations may block extension installs, and the manual config is the path then.

- [ ] **Step 2: Add a CHANGELOG entry** under `### Added`, in the file's existing style (bold lead, then prose):
  - the `.mcpb` Desktop Extension;
  - the author line it fixes;
  - the vault-folder prompt;
  - the stable release-asset name;
  - the CI smoke test;
  - (#108).

- [ ] **Step 3: Check that the links render**

Run: `grep -n "releases/latest/download/para-vault-mcp.mcpb" README.md`
Expected: one match inside the Claude Desktop section.

- [ ] **Step 4: Commit**

```bash
git add README.md CHANGELOG.md
git commit -m "docs: make the .mcpb the primary Claude Desktop install (#108)"
```

---

### Task 5: Acceptance on Claude Desktop (manual, Robert)

**Files:** none. This is a human-run checklist; record the results in the PR description.

**Interfaces:**
- Consumes: `build/para-vault-mcp.mcpb` from `pnpm mcpb:pack` on the branch.

- [ ] **Step 1: Personal laptop. Install the `.mcpb` in Claude Desktop.**
Expected:
  - the install dialog shows **"Robert Tucker"** (not "Unknown developer") and the PARA Vault icon;
  - the icon has no dark square behind the tiles, on Desktop's light theme and on its dark theme (switch in Settings → Appearance);
  - it prompts for the vault folder;
  - nothing requires editing `claude_desktop_config.json`.

- [ ] **Step 2: Personal laptop. Check the tools work.** First remove or disable the hand-edited `para-vault` entry so the two don't collide. Point the extension at `examples/starter-vault`. In a new chat, ask "What are my active projects?"
Expected: Claude calls `find_project` and names "Backyard Herb Garden".

- [ ] **Step 3: Personal laptop. Confirm the built-in Node works.** In Settings → Extensions → Advanced, turn "Use built-in Node.js for MCP" on, restart Desktop, and repeat the Step 2 question.
Expected: same answer. Record the built-in Node version that Desktop shows. If it's older than 22, the extension refuses to install or fails to start. That's a blocker to raise before the release, because non-developers won't have a system Node to fall back on.

- [ ] **Step 4: Work laptop. Repeat Step 1.**
Expected: either it installs, which answers the Enterprise extension-policy question early, or an admin block message appears. Record which, and update the Deep-Dive project's call-to-action risk in the vault.

- [ ] **Step 5: Open the PR**

The `gh` token can't open PRs on some orgs. This repo is under `robertwtucker`, so `gh pr create` should work. If it's refused, open `https://github.com/robertwtucker/para-vault-mcp/pull/new/feat/108-mcpb` instead. Body:
  - what changed;
  - the acceptance results from Steps 1–4;
  - "release job exercised at the next release";
  - `Closes #108`;
  - the session's PR attribution line.
