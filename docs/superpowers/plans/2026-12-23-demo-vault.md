# Product-Team Demo Vault Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ship a second example vault, for a fictional product team, whose dates are stamped relative to a chosen "today". The release attaches it as a downloadable zip next to the `.mcpb`.

**Architecture:** `examples/demo-vault/` holds the vault source. Its dates (in file contents and file names) are written as tokens. `scripts/stamp-demo-vault.ts` renders the source into a real vault for any date and can zip the result. A test stamps it for a fixed date and checks it against the server's own resolvers. The release workflow stamps it for the release day and attaches the zip under a stable name.

**Tech Stack:** TypeScript (Node ≥ 22, ESM), `date-fns` (already a dependency), `globby` (already a dependency), vitest, the `zip` CLI, GitHub Actions.

**Spec:** the Requirements section below. This plan is self-contained.

## Requirements

- **R1.** A second example vault at `examples/demo-vault/` for a fictional product team: **Waypoint**, a route-planning app for delivery fleets. `examples/starter-vault/` stays unchanged as the minimal generic starter.
- **R2.** Three active projects, one per role. Each has `next-action` frontmatter and inline tasks.
  - **PM:** a feature spec with a stakeholder review pending (a `→ waiting on` task).
  - **Product Marketing:** a launch brief with a draft due.
  - **Developer:** an integration spike with an open technical question.
- **R3.** Enough history for a "first day back after the holidays" prompt:
  - five weekday daily notes from the last working week before the break, with Work Log and Captures entries from which each project's state can be reconstructed;
  - at least one meeting note;
  - one or two inbox items;
  - something in `2-Areas`, `3-Resources` and `4-Archive`.
- **R4.** All dates are relative to a chosen "today". A stamp command renders the vault for any date and defaults to the system date.
- **R5.** The vault ships `.obsidian/daily-notes.json` with values that agree with the conventions defaults. When that file is present it overrides the conventions file. Agreeing values make the vault behave the same with or without Obsidian.
- **R6.** The release workflow attaches the vault as a zip under a stable asset name, in the same release as the `.mcpb`.
- **R7.** All content is fictional: no real companies, people, customers or products.

## Global Constraints

- US English in all content and code.
- No new runtime or dev dependencies; use `date-fns` and `globby`.
- The source vault never contains a literal date. Every date is a token (R4).
- `Templates/Daily Note.md` is byte-identical to `test/fixtures/vault/Templates/Daily Note.md`, as in the starter vault.
- `_system/PARA-conventions.md` has empty frontmatter (built-in defaults) plus a `## Daily review` section written for this vault.
- `.obsidian/` contains only `daily-notes.json`, with exactly `{"folder": "0-Inbox/Daily", "format": "YYYY-MM-DD", "template": "Templates/Daily Note"}`.
- Zip asset name: `para-vault-demo-vault.zip`. Its single top-level folder: `Waypoint Demo Vault`.
- Weekdays are Monday through Friday. There's no holiday calendar.
- No local paths, private notes or work context in anything committed.
- **Branch:** `feat/demo-vault`, cut from `feat/108-mcpb`, because Task 4 edits that branch's release jobs. Open the PR against `feat/108-mcpb`. After #114 squash-merges, run `git rebase --onto main feat/108-mcpb` and retarget the PR to `main`. Both land in the same release.

## Token grammar (decided here; Tasks 1 and 3 depend on it)

- **T** is "today", the stamp date.
- **L** is the last working day before the break: the latest weekday on or before T − `breakDays`, with `breakDays` defaulting to 14.
- `{{back:N}}` is the Nth weekday before L, formatted `yyyy-MM-dd`. `N = 0` is L itself.
- `{{ahead:N}}` is the date N weekdays after T, formatted `yyyy-MM-dd`. `N = 0` is T itself.
- An optional `:dddd` suffix (`{{back:2:dddd}}`, `{{ahead:1:dddd}}`) gives the weekday name instead ("Monday").
- Tokens work the same in file contents and in file and folder names.
- Any `{{back:` or `{{ahead:` that doesn't match the grammar is an error that names the file. Every other `{{…}}`, such as Obsidian's `{{date:YYYY-MM-DD}}`, is left untouched.
- **Worked values** for T = Wed 2027-01-06 with the default `breakDays` of 14:
  - T − 14 = Wed 2026-12-23, so L = 2026-12-23.
  - `back:1` = 2026-12-22, `back:2` = 2026-12-21 (Monday), `back:3` = 2026-12-18, `back:4` = 2026-12-17.
  - `ahead:2` = 2027-01-08.

## Review Focus

1. **The dot-folder gets dropped.** A file walk or zip that skips dotfiles loses `.obsidian/daily-notes.json`, and R5 silently fails. Expect it in the stamped output (Task 2 and Task 3 tests) and in the zip (the release step lists it).
2. **The date is off by one.** Parsing `--today 2027-01-06` with `new Date("2027-01-06")` gives UTC midnight, which is still Jan 5 in US time zones. Expect a local-midnight parse (Task 1 test).
3. **Obsidian placeholders get mangled.** The stamper must not touch `{{date:YYYY-MM-DD}}` in the daily-note template (Task 1 test, and the template byte-equality test in Task 3).
4. **A wrong `--out` deletes a real vault.** `--force` replaces the output folder, so pointing `--out` at someone's real vault with `--force` would be catastrophic. Expect `--force` to clear a folder only if it holds the marker file an earlier stamp wrote, and otherwise refuse (Task 2 test).
5. **Junk reaches the zip.** A `.DS_Store` that Finder drops into the source folder must not be copied (Task 2 test).

---

### Task 1: Stamp engine (date math and text substitution)

**Files:**

- Create: `scripts/stamp-demo-vault.ts`
- Test: `test/scripts/stamp-demo-vault.test.ts`

**Interfaces:**

- Produces:

  - `parseDay(s: string): Date` parses `YYYY-MM-DD` as local midnight and throws on anything else.
  - `interface Anchors { today: Date; lastDay: Date }`
  - `anchors(today: Date, breakDays?: number): Anchors`, with `breakDays` defaulting to 14.
  - `stampText(text: string, a: Anchors, where?: string): string`. `where` names the file in error messages.

- [ ] **Step 1: Write the failing tests**

```ts
const T = parseDay("2027-01-06");
const A = anchors(T);

it("parses the day at local midnight", () => {
  expect([T.getFullYear(), T.getMonth(), T.getDate(), T.getHours()]).toEqual([
    2027, 0, 6, 0,
  ]);
});
it("rejects malformed days", () => {
  expect(() => parseDay("2027-1-6")).toThrow();
  expect(() => parseDay("2027-02-30")).toThrow();
});
it("anchors the last day on the latest weekday on or before today minus breakDays", () => {
  expect(format(A.lastDay, "yyyy-MM-dd")).toBe("2026-12-23");
  expect(format(anchors(parseDay("2027-01-09")).lastDay, "yyyy-MM-dd")).toBe(
    "2026-12-25",
  ); // T-14 is a Saturday
});
it("stamps back and ahead tokens by weekdays", () => {
  expect(
    stampText("{{back:0}} {{back:2}} {{back:4}} {{ahead:0}} {{ahead:2}}", A),
  ).toBe("2026-12-23 2026-12-21 2026-12-17 2027-01-06 2027-01-08");
});
it("stamps weekday names", () => {
  expect(stampText("{{back:2:dddd}} / {{ahead:0:dddd}}", A)).toBe(
    "Monday / Wednesday",
  );
});
it("leaves other placeholders alone", () => {
  const tpl =
    'created: "{{date:YYYY-MM-DD}}"\n# {{date:YYYY-MM-DD}} — {{date:dddd}} {{title}}';
  expect(stampText(tpl, A)).toBe(tpl);
});
it("throws on a malformed token and names the file", () => {
  expect(() => stampText("{{back:x}}", A, "notes/a.md")).toThrow(
    /notes\/a\.md/,
  );
  expect(() => stampText("{{ahead:1:MMMM}}", A, "b.md")).toThrow(/b\.md/);
});
```

- [ ] **Step 2: Run the tests to watch them fail**

Run: `pnpm vitest run test/scripts/stamp-demo-vault.test.ts`
Expected: FAIL, because the module doesn't exist.

- [ ] **Step 3: Implement `parseDay`, `anchors` and `stampText` in `scripts/stamp-demo-vault.ts`**

Use `date-fns` `subDays`, `subBusinessDays`, `addBusinessDays`, `isWeekend` and `format` (`EEEE` for weekday names). Match candidate tokens with `/\{\{(back|ahead):([^}]*)\}\}/g`. The capture must match `^\d+(:dddd)?$`, or the function throws `Error("<where>: malformed token {{…}}")`. Start the file with the SPDX header that the other scripts use.

- [ ] **Step 4: Run the tests to watch them pass**

Run: `pnpm vitest run test/scripts/stamp-demo-vault.test.ts`
Expected: PASS (7 tests).

- [ ] **Step 5: Commit**

```bash
git add scripts/stamp-demo-vault.ts test/scripts/stamp-demo-vault.test.ts
git commit -m "feat(demo-vault): date-token stamping engine"
```

### Task 2: Vault stamping, overwrite safety, zip and CLI

**Files:**

- Modify: `scripts/stamp-demo-vault.ts`
- Modify: `package.json` (add a `demo-vault` script)
- Test: `test/scripts/stamp-demo-vault.test.ts`

**Interfaces:**

- Consumes: Task 1's `Anchors`, `anchors` and `stampText`.
- Produces:

  - `STAMP_MARKER = ".stamped-demo-vault"`
  - `stampVault(srcDir: string, outDir: string, opts: { today: Date; breakDays?: number; force?: boolean }): Promise<string[]>` returns the written vault-relative paths, sorted, without the marker.
  - `zipVault(outDir: string, zipPath: string): void`
  - CLI: `tsx scripts/stamp-demo-vault.ts --out <dir> [--today YYYY-MM-DD] [--break-days N] [--force] [--zip <file>]`. `--out` is required, and `--today` defaults to the system date.
  - `package.json` script: `"demo-vault": "tsx scripts/stamp-demo-vault.ts"`

- [ ] **Step 1: Write the failing tests**

Each test builds a small source folder in `mkdtemp`. It holds `a/{{back:0}}.md` containing `"{{ahead:1}}"`, `.obsidian/daily-notes.json`, and a `.DS_Store`.

```ts
it("stamps contents and paths, keeps dot-folders, skips .DS_Store", async () => {
  const written = await stampVault(src, out, { today: parseDay("2027-01-06") });
  expect(written).toEqual([".obsidian/daily-notes.json", "a/2026-12-23.md"]);
  expect(readFileSync(path.join(out, "a/2026-12-23.md"), "utf8")).toBe(
    "2027-01-07",
  );
  expect(existsSync(path.join(out, ".DS_Store"))).toBe(false);
  expect(existsSync(path.join(out, STAMP_MARKER))).toBe(true);
});
it("refuses a non-empty output folder without --force", async () => {
  mkdirSync(out);
  writeFileSync(path.join(out, "keep.md"), "x");
  await expect(stampVault(src, out, { today: T })).rejects.toThrow(/--force/);
});
it("refuses --force on a folder it did not stamp", async () => {
  mkdirSync(out);
  writeFileSync(path.join(out, "keep.md"), "x");
  await expect(stampVault(src, out, { today: T, force: true })).rejects.toThrow(
    /not a stamped demo vault/,
  );
  expect(existsSync(path.join(out, "keep.md"))).toBe(true);
});
it("replaces an earlier stamp with --force", async () => {
  await stampVault(src, out, { today: T });
  await stampVault(src, out, { today: parseDay("2027-01-04"), force: true });
  expect(existsSync(path.join(out, "a/2026-12-23.md"))).toBe(false);
  expect(existsSync(path.join(out, "a/2026-12-21.md"))).toBe(true);
});
it.skipIf(!hasZip)(
  "zips under the output folder's name, dot-folder included",
  async () => {
    await stampVault(src, out, { today: T });
    zipVault(out, zipFile);
    const listing = execFileSync("unzip", ["-l", zipFile], {
      encoding: "utf8",
    });
    expect(listing).toContain(
      `${path.basename(out)}/.obsidian/daily-notes.json`,
    );
    expect(listing).not.toContain(STAMP_MARKER);
  },
);
```

`hasZip` is `spawnSync("zip", ["-v"]).status === 0`.

- [ ] **Step 2: Run the tests to watch them fail**

Run: `pnpm vitest run test/scripts/stamp-demo-vault.test.ts`
Expected: the 5 new tests FAIL, and Task 1's 7 still pass.

- [ ] **Step 3: Implement `stampVault`, `zipVault` and the CLI**

- **`stampVault`:** walk with `globby("**/*", { cwd: srcDir, dot: true, onlyFiles: true })`, skip any segment named `.DS_Store`, run `stampText` over each relative path and each file's contents, then write the marker last.
- **`zipVault`:** run `execFileSync("zip", ["-qrX", absZip, basename(outDir), "-x", "*/" + STAMP_MARKER], { cwd: dirname(outDir) })`. If `zip` is missing, throw `"zip CLI not found"`.
- **CLI:** parse arguments with `node:util` `parseArgs`. Use the `import.meta.url` entry-point check that `scripts/stage-mcpb.ts` uses. The source folder is always `examples/demo-vault`, resolved from the repo root. Print the output path and, if one was made, the zip path.

- [ ] **Step 4: Run the tests to watch them pass**

Run: `pnpm vitest run test/scripts/stamp-demo-vault.test.ts && pnpm typecheck`
Expected: PASS (12 tests), and the typecheck is clean.

- [ ] **Step 5: Commit**

```bash
git add scripts/stamp-demo-vault.ts test/scripts/stamp-demo-vault.test.ts package.json
git commit -m "feat(demo-vault): stamp a vault folder, refuse unsafe overwrites, zip it"
```

### Task 3: The Waypoint demo vault

**Files:**

- Create: `examples/demo-vault/**`. The layout is below, and file names with tokens are written literally.
- Test: `test/examples/demo-vault.test.ts`

**Interfaces:**

- Consumes: Task 2's `stampVault` and `parseDay`, plus the server's `runDoctor`, `findProjects`, `loadVaultConfig`, `resolveDailyNoteSettings` and `appendToSection`.

**Layout.** Folder names, statuses and next-actions are pinned because the tests read them. The prose is the implementer's to write.

```text
_system/PARA-conventions.md         empty frontmatter; "## Daily review" steps for this vault
.obsidian/daily-notes.json          exact JSON from Global Constraints
Templates/Daily Note.md             copy of the fixture template
0-Inbox/Daily/{{back:0}}.md … {{back:4}}.md
0-Inbox/Idea — driver ETA notifications.md
0-Inbox/Competitor route-sharing teardown.md
1-Projects/Offline Mode Spec/_project.md
1-Projects/Route Insights Launch Brief/_project.md
1-Projects/Maps API Migration Spike/_project.md
2-Areas/Customer Feedback.md
2-Areas/Release Planning.md
3-Resources/Meetings/{{back:1}} — Offline Mode Spec Review Prep.md
3-Resources/Geocoding API Notes.md
4-Archive/Pricing Page Refresh/_project.md   status: done
```

**Pinned project facts.** All three projects have `status: active`, `created` and `updated` set with tokens (`updated` between `back:0` and `back:2`), and an `area` naming one of the two Areas.

| Project                           | `next-action`                                                           | Required content                                                   |
| --------------------------------- | ----------------------------------------------------------------------- | ------------------------------------------------------------------ |
| Offline Mode Spec (PM)            | `Nudge Dana for her review of the offline mode spec`                    | Task `- [ ] Spec review sign-off → waiting on Dana (Support lead)` |
| Route Insights Launch Brief (PMM) | `Draft the positioning section of the launch brief`                     | `due: "{{ahead:2}}"`                                               |
| Maps API Migration Spike (Dev)    | `Find out whether batch geocoding stays under the new API's rate limit` | An `## Open question` section                                      |

**Daily notes** follow the template's sections. The header is `# {{back:N}} — {{back:N:dddd}}` and the frontmatter has `created: "{{back:N}}"`. Each Work Log advances at least one project, and together the five notes explain every project's current next-action. The meeting note is dated `back:1` and covers the offline-spec review prep.

- [ ] **Step 1: Write the failing integration test**

`beforeAll` stamps `examples/demo-vault` into `mkdtemp`/`Waypoint Demo Vault` with `today = parseDay("2027-01-06")`.

```ts
it("leaves no unstamped tokens in paths or contents", ...);   // grep the output for {{back: / {{ahead:
it("passes doctor with no warnings", async () => {
  const r = await runDoctor({ vaultPathRaw: VAULT, nodeVersion: "22.0.0", now: T });
  expect(r.filter((x) => x.status === "warn").map((x) => x.label)).toEqual([]);
  expect(exitCodeFor(r)).toBe(0);
});
it("has three active projects, each with a next action", async () => {
  const { projects } = await findProjects(VAULT, cfg, { status: "active", now: T });
  expect(projects.map((p) => p.name).sort()).toEqual(
    ["Maps API Migration Spike", "Offline Mode Spec", "Route Insights Launch Brief"]);
  for (const p of projects) expect(p.nextAction).toBeTruthy();
});
it("pins the role-specific facts", ...);   // waiting-on task line; due === "2027-01-08"; "## Open question"
it("has five weekday daily notes, back:4 through back:0, with matching weekday headers", ...);
  // exact filenames 2026-12-17 … 2026-12-23; each H1 equals `${date} — ${format(date,"EEEE")}`
it("puts something in every PARA folder and the inbox", ...);   // 2-Areas, 3-Resources, 4-Archive non-empty; ≥1 inbox note outside Daily/
it("ships daily-notes.json that the server resolves to the conventions defaults", async () => {
  const s = await resolveDailyNoteSettings(VAULT, cfg);
  expect([s.source, s.folder, s.template, s.momentFormat])
    .toEqual(["obsidian", "0-Inbox/Daily", "Templates/Daily Note.md", "YYYY-MM-DD"]);
});
it("keeps the daily-note template byte-identical to the fixture", ...);
it("lets log_work create today's note in the daily folder", async () => {
  await appendToSection(VAULT, T, cfg.workLogSection, "- demo", cfg);
  expect(existsSync(path.join(VAULT, "0-Inbox/Daily/2027-01-06.md"))).toBe(true);
});
it("stamps deterministically", ...);   // a second stamp into another folder → same file list and bytes
```

`cfg` is `await loadVaultConfig(VAULT)`. The `log_work` test runs last because it writes a file.

- [ ] **Step 2: Run the test to watch it fail**

Run: `pnpm vitest run test/examples/demo-vault.test.ts`
Expected: FAIL, because `examples/demo-vault` doesn't exist.

- [ ] **Step 3: Write the vault per the layout and pinned facts**

- Write the prose in plain US English, with a believable product-team voice and no jargon a marketer wouldn't use. Use fictional first names only.
- The conventions file's `## Daily review` gets three or four steps that point at real files in this vault, such as checking `2-Areas/Release Planning.md` and listing `→ waiting on` tasks.

- [ ] **Step 4: Run the test to watch it pass, then the full suite**

Run: `pnpm vitest run test/examples/demo-vault.test.ts && pnpm test && pnpm typecheck`
Expected: PASS, and everything else stays green.

- [ ] **Step 5: Smoke-test the built server on a stamped vault**

Run: `pnpm build && pnpm demo-vault --out build/demo-vault/"Waypoint Demo Vault" --force --today 2027-01-06`, then start `node dist/index.js` with `OBSIDIAN_VAULT_PATH` set to that folder and call `find_project` through `test/helpers/stdio-client.ts`, the same way the bundle test does.
Expected: the three Waypoint projects come back.

- [ ] **Step 6: Commit**

```bash
git add examples/demo-vault test/examples/demo-vault.test.ts
git commit -m "feat(demo-vault): Waypoint product-team example vault"
```

### Task 4: Release asset and documentation

**Files:**

- Modify: `.github/workflows/release.yml`
- Modify: `README.md` (the examples section near the starter vault)
- Modify: `CHANGELOG.md` (Unreleased → Added)

**Interfaces:**

- Consumes: Task 2's CLI and Task 3's vault.
- Produces: the release asset `para-vault-demo-vault.zip`, linked from the README as `https://github.com/robertwtucker/para-vault-mcp/releases/latest/download/para-vault-demo-vault.zip`.

- [ ] **Step 1: Add a `demo-vault` job and widen the upload job**

- **`demo-vault`:** `needs: publish`, `permissions: contents: read`, and checkout with `persist-credentials: false`. Then the same pnpm and Node 22 setup and `pnpm install --frozen-lockfile` as the `mcpb` job.
- **Its steps:** run the tests with `pnpm vitest run test/scripts/stamp-demo-vault.test.ts test/examples/demo-vault.test.ts`. Then run `pnpm demo-vault --out "build/demo-vault/Waypoint Demo Vault" --zip build/para-vault-demo-vault.zip`, which uses the release day as today. Then check the zip with `unzip -l build/para-vault-demo-vault.zip | grep -q "Waypoint Demo Vault/.obsidian/daily-notes.json"`. Finally upload the artifact `demo-vault` with `if-no-files-found: error`.
- **Upload job:** rename `mcpb-upload` to `release-assets`, set `needs: [mcpb, demo-vault]`, download both artifacts, and run `gh release upload … para-vault-mcp.mcpb para-vault-demo-vault.zip --clobber`. Update its comment, which explains that the stable names keep the `latest/download` links working.

- [ ] **Step 2: Validate the workflow**

Run: `action-validator .github/workflows/release.yml`
Expected: no output and exit code 0.

- [ ] **Step 3: Document it**

- **README:** after the starter-vault paragraph, add a short "Demo vault" subsection.
  - It explains what the vault is and the download link.
  - It covers re-stamping for another date: `pnpm demo-vault --out <dir> --today YYYY-MM-DD [--zip <file>]`.
  - It notes that `examples/demo-vault/` is the token source, not a usable vault.
- **CHANGELOG:** one Added entry covering the vault, the stamp command, its overwrite guard and the release asset.

- [ ] **Step 4: Commit**

```bash
git add .github/workflows/release.yml README.md CHANGELOG.md
git commit -m "ci(release): attach the stamped demo vault zip; document it"
```

### Task 5: Manual acceptance

- [ ] **Step 1: Open it in a fresh Obsidian.** Stamp and zip it with `pnpm demo-vault --out "build/demo-vault/Waypoint Demo Vault" --force --zip build/para-vault-demo-vault.zip`. Unzip it somewhere new, then open the folder in Obsidian as a new vault. Record whether Obsidian rewrites `.obsidian/daily-notes.json`: diff it against the shipped JSON. Then use Obsidian's "Open today's daily note" and confirm it lands in `0-Inbox/Daily/`.
- [ ] **Step 2: Run the "first day back" check in Claude Desktop.** Point the PARA Vault extension at the unzipped vault and ask, in a chat with memory off: "It's my first day back after the holidays. Where do I stand on my projects?" Expected: Claude names all three projects, the waiting-on item, the launch brief's due date and the spike's open question, without asking you for context.
- [ ] **Step 3: Check the content is fictional.** Grep the stamped vault for any real company, product, customer or colleague names you'd never want shown. Keep the term list local: it is not committed.
