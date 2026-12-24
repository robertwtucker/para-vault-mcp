# Demo Vault Templates Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ship Project, Area, Idea, Resource and Meeting templates in `examples/demo-vault/Templates/`, with the Obsidian setting and conventions line that make them usable, on the `feat/demo-vault` branch (PR #120).

**Architecture:** Content-only change to the demo vault source plus assertions in its existing test file. The stamp engine already leaves every `{{…}}` except `{{back:…}}`/`{{ahead:…}}` alone, so no script changes. The starter vault and the fixture vault don't change.

**Tech Stack:** Markdown and JSON content; vitest, gray-matter (via `src/vault/frontmatter.ts`), globby.

**Spec:** `docs/superpowers/specs/2026-12-24-demo-vault-templates-design.md`

## Global Constraints

- US English; template section headings in sentence case.
- Placeholders in templates: only `{{title}}` and `{{date:YYYY-MM-DD}}`. No Templater (`<%`) anywhere under `Templates/`.
- `Templates/Project.md` frontmatter carries `status`, `next-action`, `due`, `goal`, `area`, `updated`.
- Template comment prompts are the maintainer's, verbatim (given below), except Area's "Updated during weekly review" → "Updated when you review this area".
- No calendar words (months, weekdays, "holiday", "quarter", "May" in any case) in source prose; ASCII file names. Both are already enforced by the demo test.
- `.obsidian/` in the source holds exactly `daily-notes.json` and `templates.json`.
- The starter vault (`examples/starter-vault/`) is not touched.
- Public repo: no local machine paths or work context in any committed file.

## Review Focus

1. **A template copied by hand into `1-Projects/<Name>/_project.md` with its placeholders still in** (what the conventions line tells an agent to do) must be listed by `findProjects` with no frontmatter error and must not make doctor warn. Test in Task 1.
2. **Stamping must leave the templates byte-identical.** A future token change that touched `{{date:…}}` would break Obsidian's expansion quietly. Test in Task 1.
3. **The demo meeting note and the meeting template drifting apart** in their frontmatter keys, so people copy the wrong shape. Test in Task 1.
4. **Opening the source folder in Obsidian** adds files to `.obsidian/` or rewrites `templates.json`; none of that may ship. Test in Task 2.

---

### Task 1: The five templates, and the meeting note matches

**Files:**
- Create: `examples/demo-vault/Templates/Project.md`, `Area.md`, `Idea.md`, `Resource.md`, `Meeting.md`
- Modify: `examples/demo-vault/3-Resources/Meetings/{{back:1}} - Offline Mode Spec Review Prep.md` (frontmatter line 4)
- Modify: `test/examples/demo-vault.test.ts`
- Also commit: the spec and this plan.

**Interfaces:**
- Consumes: `parseFrontmatter(raw)` from `src/vault/frontmatter.ts` (returns `{ data, error, rawFrontmatter }`); `findProjects`, `runDoctor`, `exitCodeFor`, `stampVault`, `loadVaultConfig` as the test file already imports them.
- Produces: `const TEMPLATES = ["Area", "Idea", "Meeting", "Project", "Resource"]` in the test file (Task 2 doesn't use it).

- [ ] **Step 1: Commit the spec and plan**

```bash
git add docs/superpowers/specs/2026-12-24-demo-vault-templates-design.md docs/superpowers/plans/2026-12-24-demo-vault-templates.md
git commit -m "docs(plan): demo vault templates"
```

- [ ] **Step 2: Write the failing tests** in the existing `describe` in `test/examples/demo-vault.test.ts`:

- `it("ships the five note templates")`: `readdirSync(path.join(SRC, "Templates")).sort()` equals `["Area.md", "Daily Note.md", "Idea.md", "Meeting.md", "Project.md", "Resource.md"]`.
- `it("gives the project template every key the server reads")`: `parseFrontmatter` of `Templates/Project.md` from SRC has `error` undefined and `Object.keys(data)` contains each of `status`, `next-action`, `due`, `goal`, `area`, `updated`.
- `it("uses no Templater code in any template")`: for every file under `SRC/Templates`, contents don't contain `<%`.
- `it("leaves the templates unchanged by stamping")`: for each name in `TEMPLATES`, the stamped `VAULT` file's bytes equal the SRC file's bytes.
- `it("keeps the meeting note's frontmatter keys the same as the meeting template's")`: `Object.keys` of the parsed frontmatter of the one file in `3-Resources/Meetings/` (in VAULT) equals that of `Templates/Meeting.md`, both sorted. Expected: `["created", "tags", "type"]`.
- `it("lists a hand-copied project template as a project, without errors")`: copy the stamped vault to a fresh temp dir (`cpSync(VAULT, dir, { recursive: true })`), copy `Templates/Project.md` byte-for-byte to `1-Projects/New Project/_project.md`, then:
  - `findProjects(dir, cfg, { now: T })`: `projects` contains a row with `name === "New Project"`, `status === "active"`, `frontmatterError` undefined; `parseFailures` is empty.
  - `runDoctor({ vaultPathRaw: dir, nodeVersion: "22.0.0", now: T })` passes `exitCodeFor` the same way the existing "passes doctor with no warnings" test does, with the same expectation.
  - Clean the temp dir up in a `finally`.

- [ ] **Step 3: Run them and watch them fail**

Run: `pnpm vitest run test/examples/demo-vault.test.ts`
Expected: the first five new tests FAIL (ENOENT on `Templates/Project.md` or the wrong `readdirSync` list, and the meeting keys include `attendees`); the hand-copy test FAILs with ENOENT. Every existing test still passes.

- [ ] **Step 4: Write the templates.** Exact copy below. Each line ending in `- [ ] ` or `- ` keeps its one trailing space (Obsidian needs it to continue the list). Blank lines between sections as shown.

`Templates/Project.md`:

```markdown
---
type: project
status: active
created: "{{date:YYYY-MM-DD}}"
updated: "{{date:YYYY-MM-DD}}"
due:
goal: ""
area: ""
next-action: ""
tags: []
---

# {{title}}

## Goal
<!-- What does "done" look like? One clear sentence. -->


## Why this matters
<!-- Connect to an Area of responsibility or larger objective. -->


## Tasks
- [ ] 

## Log
### {{date:YYYY-MM-DD}}
- Created project
```

`Templates/Area.md`:

```markdown
---
type: area
status: active
created: "{{date:YYYY-MM-DD}}"
updated: "{{date:YYYY-MM-DD}}"
standard: ""
tags: []
---

# {{title}}

## Standard to maintain
<!-- What does "good" look like in this area? What would you be embarrassed to let slip? -->


## Active projects
<!-- Links to projects under this area -->


## Archived projects
<!-- Move project links here as they reach done and archive -->


## Key resources
<!-- Links to reference material for this area -->


## Review notes
<!-- Updated when you review this area -->
```

`Templates/Idea.md`:

```markdown
---
type: idea
status: active
created: "{{date:YYYY-MM-DD}}"
updated:
tags:
  - idea
---

# {{title}}

## The idea
<!-- Capture it raw — don't edit, just get it down. -->


## Why it's interesting


## Connections
<!-- What does this relate to? Projects, areas, things you've read? -->


## Next step
<!-- If you were to explore this, what's the first move? -->
```

`Templates/Resource.md`:

```markdown
---
type: resource
status: active
created: "{{date:YYYY-MM-DD}}"
updated: "{{date:YYYY-MM-DD}}"
source: ""
tags: []
---

# {{title}}

## Summary
<!-- What is this about and why did you save it? -->


## Key takeaways


## Notes


## Related
<!-- Links to projects, areas, or other resources -->
```

`Templates/Meeting.md`:

```markdown
---
type: meeting
created: "{{date:YYYY-MM-DD}}"
tags: [meeting]
---

# {{title}}

## Prep
- [ ] 

## Attendees
- 

## Agenda
- 

## Notes
- 

## Action items
- [ ] 
```

- [ ] **Step 5: Drop `attendees: [Priya, Marcus]`** from the meeting note's frontmatter. Its body line "**With:** Priya (engineering lead), Marcus (design)" stays.

- [ ] **Step 6: Run the file and the suite**

Run: `pnpm vitest run test/examples/demo-vault.test.ts && pnpm test && pnpm typecheck`
Expected: all pass, including the calendar-word and ASCII-name tests. If the hand-copy test's doctor call reports a warning, read it before changing anything: a template-placeholder warning there means doctor reads more than the daily template, which this plan didn't expect, and is a ruling to ledger.

- [ ] **Step 7: Commit**

```bash
git add examples/demo-vault/Templates examples/demo-vault/3-Resources/Meetings test/examples/demo-vault.test.ts
git commit -m "feat(demo-vault): project, area, idea, resource and meeting templates"
```

### Task 2: Obsidian finds the templates folder

**Files:**
- Create: `examples/demo-vault/.obsidian/templates.json`
- Modify: `.gitignore:14-15`
- Modify: `test/examples/demo-vault.test.ts` (the #121 test, about line 133)

**Interfaces:**
- Consumes: nothing from Task 1.
- Produces: nothing later tasks use.

- [ ] **Step 1: Change the #121 test** to `it("ships only the exact daily-notes.json and templates.json in the source's .obsidian folder")`: `readdirSync(dir).sort()` equals `["daily-notes.json", "templates.json"]`; the existing `daily-notes.json` deep-equal stays; add `JSON.parse(templates.json)` deep-equals `{ folder: "Templates" }`. Update its comment to name both files.

- [ ] **Step 2: Run it and watch it fail**

Run: `pnpm vitest run test/examples/demo-vault.test.ts -t ".obsidian"`
Expected: FAIL, `["daily-notes.json"]` vs `["daily-notes.json", "templates.json"]`.

- [ ] **Step 3: Add the file and the ignore exception.** `templates.json` is `{"folder": "Templates"}` followed by a newline, formatted like `daily-notes.json`. Add `!examples/demo-vault/.obsidian/templates.json` under the existing `daily-notes.json` exception in `.gitignore`.

- [ ] **Step 4: Run the file and confirm git sees the new file**

Run: `pnpm vitest run test/examples/demo-vault.test.ts && git status --short examples/demo-vault/.obsidian`
Expected: all pass; `?? examples/demo-vault/.obsidian/templates.json` is listed (so the ignore exception works).

- [ ] **Step 5: Commit**

```bash
git add .gitignore examples/demo-vault/.obsidian/templates.json test/examples/demo-vault.test.ts
git commit -m "feat(demo-vault): point Obsidian's Templates plugin at Templates/"
```

### Task 3: Tell the agent and the reader

**Files:**
- Modify: `examples/demo-vault/_system/PARA-conventions.md` (body, after the folder paragraph)
- Modify: `README.md:158`
- Modify: `CHANGELOG.md` (the "Product-team demo vault" bullet under Unreleased)
- Modify: `test/examples/demo-vault.test.ts` ("pins the role-specific facts", about line 78)

**Interfaces:**
- Consumes: the template names from Task 1.
- Produces: nothing.

- [ ] **Step 1: Write the failing assertion** in "pins the role-specific facts": the conventions file (in VAULT) contains `copy \`Templates/Project.md\` to \`1-Projects/<Name>/_project.md\``.

- [ ] **Step 2: Run it and watch it fail**

Run: `pnpm vitest run test/examples/demo-vault.test.ts -t "role-specific"`
Expected: FAIL on the new `toContain`.

- [ ] **Step 3: Add the conventions line** as its own paragraph after the folder paragraph, exact copy:

> To start a project, copy `Templates/Project.md` to `1-Projects/<Name>/_project.md`, fill in `goal` and `next-action`, and replace each `{{…}}` placeholder with the project name or today's date. `Templates/` also has Area, Idea, Resource and Meeting templates.

(Planner's call, beyond the spec's wording: the placeholder clause. An agent or person copying the file outside Obsidian would otherwise leave `{{date:YYYY-MM-DD}}` in `updated`, which `find_project` then shows as a literal string with no date to sort by. Review Focus 1 proves that case doesn't break anything; this sentence keeps it from happening.)

- [ ] **Step 4: Update the docs.**
  - `README.md:158`: after "…areas and an archived project." add: "Its `Templates` folder has Project, Area, Idea, Resource and Meeting templates for starting your own notes, set up for Obsidian's Templates plugin."
  - `CHANGELOG.md`: in the "Product-team demo vault" bullet, after the sentence ending "…so it behaves the same with or without Obsidian.", add: "It also ships Project, Area, Idea, Resource and Meeting templates, with `.obsidian/templates.json` pointing Obsidian's Templates plugin at them, and its conventions file tells the agent how to start a project from `Templates/Project.md`."

- [ ] **Step 5: Run everything**

Run: `pnpm vitest run test/examples/demo-vault.test.ts && pnpm test && pnpm typecheck && grep -rnE '/Us[e]rs/|~/v[a]ult' docs/superpowers/specs/2026-12-24-demo-vault-templates-design.md docs/superpowers/plans/2026-12-24-demo-vault-templates.md examples/demo-vault README.md CHANGELOG.md`
Expected: tests and typecheck pass; `grep` prints nothing (the bracketed letters keep the pattern from matching this plan's own text; older plans aren't in scope).

- [ ] **Step 6: Stamp and look**

Run: `pnpm demo-vault --out "build/templates-check/Waypoint Demo Vault" --today 2027-01-06 --zip build/templates-check.zip && unzip -l build/templates-check.zip | grep -E "Templates/|\.obsidian/"`
Expected: six `Templates/*.md` entries and both `.obsidian` JSON files. Then `rm -r build/templates-check build/templates-check.zip`.

- [ ] **Step 7: Commit**

```bash
git add examples/demo-vault/_system/PARA-conventions.md README.md CHANGELOG.md test/examples/demo-vault.test.ts
git commit -m "docs(demo-vault): conventions line, README and CHANGELOG for the templates"
```

### After the tasks

Push `feat/demo-vault` (a normal push; the branch was rebased and force-pushed earlier, so no force needed) and add a "Templates" bullet to PR #120's description summarizing Tasks 1–3. The PR's manual Desktop and Obsidian checks don't need repeating: the daily-note path, `daily-notes.json` and the projects are unchanged.
