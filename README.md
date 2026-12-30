# para-vault-mcp

![GitHub package.json version](https://img.shields.io/github/package-json/v/robertwtucker/para-vault-mcp?style=flat-square&link=.%2FCHANGELOG.md)
![MCP SDK](https://img.shields.io/badge/dynamic/json?url=https%3A%2F%2Fraw.githubusercontent.com%2Frobertwtucker%2Fpara-vault-mcp%2Frefs%2Fheads%2Fmain%2Fpackage.json&query=%24.dependencies%5B'%40modelcontextprotocol%2Fserver'%5D&style=flat-square&logo=modelcontextprotocol&label=SDK)
![GitHub License](https://img.shields.io/github/license/robertwtucker/para-vault-mcp?style=flat-square&link=./LICENSE)
![NPM Version](https://img.shields.io/npm/v/%40robertwtucker%2Fpara-vault-mcp?style=flat-square&logo=npm&link=https%3A%2F%2Fwww.npmjs.com%2Fpackage%2F%40robertwtucker%2Fpara-vault-mcp)
[![para-vault-mcp MCP server](https://glama.ai/mcp/servers/robertwtucker/para-vault-mcp/badges/score.svg)](https://glama.ai/mcp/servers/robertwtucker/para-vault-mcp)

An [MCP](https://modelcontextprotocol.io) server that exposes a [PARA-method](https://fortelabs.com/blog/para/) [Obsidian](https://obsidian.md) vault as structured tools — so an agent can find your active projects, surface their next actions, read and edit notes, and write to your daily note without you copy-pasting markdown.

Section names and PARA folder paths are configurable via `_system/PARA-conventions.md`. Defaults match the maintainer's vault; vaults that diverge declare their conventions and continue to work without code changes.

## Status

Nine tools, MIT-licensed, published on npm as `@robertwtucker/para-vault-mcp`. See the [CHANGELOG](CHANGELOG.md) for what shipped in the current release, and [GitHub Issues](https://github.com/robertwtucker/para-vault-mcp/issues) for the roadmap.

## Tools

| Name                  | Purpose                                                                                                |
| --------------------- | ------------------------------------------------------------------------------------------------------ |
| `find_project`        | List PARA projects in `1-Projects/` with optional filtering, sorting, and a limit. Returns `{projects, parseFailures}` — the second field is an unfilterable census of projects whose `_project.md` couldn't be read or parsed, so a broken project can't disappear from filtered views. In both, `path` is the vault-relative project folder, such as `1-Projects/Example Project`; pass `<path>/_project.md` to `read_note` and the other note tools. A present-but-unreadable `_project.md` reports `hasProjectFile: true` plus `readError`, which gives the error code (such as `EACCES`), rather than reporting as absent. |
| `next_action`         | Return the next action for a project (frontmatter `next-action`, falling back to top unchecked task). With no `project`, returns `{ projects }` for every project. An unreadable `_project.md` is refused with `isError: true` when that project is named, and listed with `readError` (the error code, such as `EACCES`) when `project` is omitted. A missing name, or several matches with no exact name, is refused with `isError: true`. |
| `capture`             | Prepend an idea, URL, or note to today's daily-note **Captures** section. Returns a structured receipt (`ok`, `path`, `section`, `position`, `line`, `createdDailyNote`, `bytes`) as `structuredContent` and as JSON text. Content over 8 KiB is refused with `isError: true` and `{ ok: false, reason: "too_large", message, limitBytes }`; a failed write is refused with `reason: "write_failed"`, the vault-relative `path`, and the error code. A daily note that is not valid UTF-8 is left as it is and refused with `reason: "invalid_encoding"`. An unreadable daily note, or a daily folder that cannot be read, is refused with `reason: "unreadable"` and the vault-relative `path`. A note whose only Captures heading is a near miss, such as `## Captures (today)`, is refused with `reason: "heading_not_found"`. Two exact `## Captures` headings are refused with `reason: "duplicate_heading"`. An unclosed comment or code block, or a comment that starts partway through a line and runs on, is left as it is and refused with `reason: "unsupported_edit"`. |
| `log_work`            | Append a work-log entry (something done or worked on) to today's daily-note **Work Log** section. Returns the same receipt shape as `capture` (`position: "append"`). Content over 8 KiB is refused with `isError: true` and a structured `too_large` reason, a failed write with `write_failed`, a daily note that is not valid UTF-8 with `invalid_encoding`, and an unreadable daily note or daily folder with `unreadable`, as in `capture`. A near miss, two exact headings, or an unclosed comment or code block is refused the same way as `capture`. |
| `daily_review_status` | Report the state of today's daily-review surface: today's note existence, inbox items and count, the prior daily note's path for reconciliation, and `## End-of-Day Check` checkboxes. A present-but-unreadable daily note reports `dailyNoteExists: true` plus `dailyNoteError` rather than reporting as missing. Opt in to `include_body: true` and/or `include_previous_body: true` to receive the on-disk daily-note body inline (fresh read, no caching, 128 KB cap with explicit truncation reporting). Opt in to `include_conventions_body: true` to also receive `conventionsBody` (`{content, truncated, totalBytes, error?}`): the body of `_system/PARA-conventions.md` with frontmatter stripped, read at call time under the same cap. Omitted when the file is absent; `error` is set when it is unreadable or its frontmatter no longer parses. |
| `read_note`           | Read a vault-relative Markdown note. Returns `ok`, `path`, parsed `frontmatter`, `rawFrontmatter`, `body`, and `version` (`sha256:<hex>` of the raw bytes) as `structuredContent` and as JSON text. Invalid YAML, or a block that is not a set of keys (such as text between two `---` rules), is still a successful read and sets `frontmatterError`. `frontmatterError` also quotes any text that shares a line with the opening or closing `---`. Paths outside the vault, `..`, `.obsidian/`, `.git/`, missing files, directories, and non-`.md` files are refused with `isError: true`. |
| `update_frontmatter`  | Set or delete YAML frontmatter keys on an existing Markdown note. Returns `ok`, `path`, `changedKeys`, and the new `version` as `structuredContent` and as JSON text. Untouched keys, comments, quoting, and the body stay byte-identical. Optional `expected_version` refuses the write if the file changed. Out-of-scope paths, missing notes, notes that are not valid UTF-8, invalid YAML, an edit to a block that is not a set of keys (such as only `|` or `>`), an edit this tool cannot make on otherwise valid YAML, and a malformed or stale version are refused with `isError: true`. Does not create notes. |
| `edit_section`        | Append, prepend, or replace Markdown under a heading in an existing note. Returns `ok`, `path`, `heading`, `createdHeading`, `mode`, and the new `version` as `structuredContent` and as JSON text. `heading` is the heading it edited, such as `## Log`, and works as input without `level`. `createdHeading` is `true` only when this call added it. Matches ATX headings exactly, skips fenced code, and refuses duplicate headings. A heading with no title, such as `##`, ends a section. Leading whitespace in `heading` is ignored, and a `heading` with no title, such as `##`, is refused. `append` puts `content` on the line right after the section's last text and keeps the blank lines before the next heading. Plain text appended this way joins a paragraph or list item right before it; to keep them apart, start `content` with a blank line (a leading line break). Optional `create_if_missing` adds a missing heading at the end. Optional `expected_version` refuses the write if the file changed. Out-of-scope paths, missing notes, notes that are not valid UTF-8, a missing heading, and a malformed or stale version are refused with `isError: true`. Does not create notes. |
| `patch_note`          | Replace one exact piece of text in the body of an existing note. Returns `ok`, `path`, and the new `version` as `structuredContent` and as JSON text. `find` and `replace` are literal text, and an empty `replace` deletes the match. `find` must match exactly once in the body: zero or several matches are refused with `matchCount`. Frontmatter is never patched: a match found only there, or spanning into the body, is refused and points to `update_frontmatter`. Everything outside the match stays byte-identical. Optional `expected_version` refuses the write if the file changed. Out-of-scope paths, missing notes, notes that are not valid UTF-8, and a malformed or stale version are refused with `isError: true`. Does not create notes. |

`capture` and `log_work` auto-prefix the standard markdown list bullet (`- `) and are idempotent against double-prefixing.

### Receipts and refusals

`capture`, `log_work`, `read_note`, `update_frontmatter`, `edit_section`, and `patch_note` return a receipt. A successful one has `ok: true`. A refusal sets `isError: true` and has `ok: false`, a `reason` to act on, and a readable `message`. `next_action` returns `{ name, nextAction }` for one project and `{ projects }` for every project. Its refusals use the same `ok: false` shape.

| Tool                 | Refusal reasons |
| -------------------- | --------------- |
| `next_action`        | `not_found`, `multiple_projects`, `unreadable` |
| `capture`            | `too_large`, `invalid_encoding`, `unreadable`, `heading_not_found`, `duplicate_heading`, `unsupported_edit`, `write_failed` |
| `log_work`           | `too_large`, `invalid_encoding`, `unreadable`, `heading_not_found`, `duplicate_heading`, `unsupported_edit`, `write_failed` |
| `read_note`          | `invalid_path`, `not_found`, `unreadable` |
| `update_frontmatter` | `invalid_input`, `invalid_path`, `not_found`, `unreadable`, `invalid_encoding`, `write_failed`, `version_conflict`, `invalid_frontmatter`, `unsupported_edit` |
| `edit_section`       | `invalid_input`, `invalid_path`, `not_found`, `unreadable`, `invalid_encoding`, `write_failed`, `version_conflict`, `heading_not_found`, `duplicate_heading` |
| `patch_note`         | `invalid_input`, `invalid_path`, `not_found`, `unreadable`, `invalid_encoding`, `write_failed`, `version_conflict`, `match_not_found`, `multiple_matches`, `frontmatter_overlap` |

**Receipts may gain fields and reasons in later releases.** The published output schemas allow both: they accept extra fields, and `reason` is a plain string. Ignore fields you don't know, and treat an unknown `reason` as a general refusal: the call did not do what you asked, and `message` says why.

`update_frontmatter` uses `invalid_frontmatter` when the YAML is broken, has duplicate keys, or is not a set of keys, so the note itself needs repair. It uses `unsupported_edit` when `read_note` reports no `frontmatterError` but this edit is not supported, such as several keys on one line. Both refusals leave the file unchanged.

**An unknown parameter is refused before the tool runs.** This applies to all nine tools. The result has `isError: true` and a plain-text message that names the parameter, with no receipt. Parameter names are snake_case (`expected_version`), while receipt fields are camelCase.

## Install

On Claude Desktop, install the one-click extension (below). Elsewhere, the recommended install is via `npx` — no clone, no build. The `npx` snippets below pin `@latest` so the MCP client picks up new releases on the next restart; without the tag, npx caches the first-resolved version and won't auto-update.

### Claude Code

```sh
claude mcp add para-vault \
  -e OBSIDIAN_VAULT_PATH=/absolute/path/to/your/vault \
  -- npx -y @robertwtucker/para-vault-mcp@latest
```

Restart Claude Code, then run `/mcp` — you should see `para-vault` listed with all nine tools.

### Claude Desktop

Install the Desktop Extension:

1. Download [`para-vault-mcp.mcpb`](https://github.com/robertwtucker/para-vault-mcp/releases/latest/download/para-vault-mcp.mcpb) from the latest release.
2. Double-click the file, review the install page, and click **Install**.
3. Pick your vault folder when prompted. To change it later, use **Configure** on the extension's page.
4. Open the extension's page (**Settings → Desktop app → Extensions → Manage → PARA Vault**) and turn on **Enabled**. The extension installs disabled.
5. On the same page, under **Tool permissions**, choose **Always allow** for the tools. If you'd rather confirm each write, set `log_work`, `capture`, `update_frontmatter`, `edit_section`, and `patch_note` to **Needs approval**.

If you already run this server through `claude_desktop_config.json`, remove that entry first and restart Desktop. Otherwise Claude sees each tool twice and may call the old one.

No Node install is needed: Claude Desktop runs the extension on its built-in Node, and no config file needs editing. Some organizations block extension installs; if yours does, use the manual config below.

#### Manual config (fallback)

Add an `mcpServers` entry to `claude_desktop_config.json`. This path needs Node.js ≥ 22 installed:

```json
{
  "mcpServers": {
    "para-vault": {
      "command": "npx",
      "args": ["-y", "@robertwtucker/para-vault-mcp@latest"],
      "env": {
        "OBSIDIAN_VAULT_PATH": "/absolute/path/to/your/vault"
      }
    }
  }
}
```

Config file location:

- **macOS:** `~/Library/Application Support/Claude/claude_desktop_config.json`
- **Windows:** `%APPDATA%\Claude\claude_desktop_config.json`

Restart Claude Desktop after editing. `OBSIDIAN_VAULT_PATH` must be an absolute path — Claude Desktop does not expand `~` or shell variables.

### Cursor

Add the same `mcpServers` entry to `~/.cursor/mcp.json` (all projects) or `.cursor/mcp.json` (one project):

```json
{
  "mcpServers": {
    "para-vault": {
      "command": "npx",
      "args": ["-y", "@robertwtucker/para-vault-mcp@latest"],
      "env": {
        "OBSIDIAN_VAULT_PATH": "/absolute/path/to/your/vault"
      }
    }
  }
}
```

### Check your vault

Before restarting your client, run the doctor with the vault path from your MCP client config:

```sh
OBSIDIAN_VAULT_PATH='<exact value from your MCP client config>' \
  npx -y @robertwtucker/para-vault-mcp@latest doctor
```

It runs read-only checks (Node version, vault path, conventions file, projects folder, daily-note template, Obsidian Daily Notes settings, inbox), prints a one-line fix under each failure, and exits non-zero if anything fails. The template check uses the configured section names, and `Captures` and `Work Log` when conventions are absent. It fails a missing heading for either name, and it fails a daily-note template that `capture` or `log_work` would refuse: a near miss, two exact headings, or an unclosed comment or code block. Warnings, such as "defaults in use", don't fail the run. Copy the path from the client config rather than retyping it: that value is the one the server will see.

### From source (contributors)

```sh
git clone https://github.com/robertwtucker/para-vault-mcp.git
cd para-vault-mcp
pnpm install
pnpm run build
# Then point your MCP client at `node /path/to/para-vault-mcp/dist/index.js`.
```

### Requirements

- Node.js ≥ 22
- pnpm 12.x (the repo pins to 12.29.0 for contributor reproducibility)
- An Obsidian vault following the structure below

## Skills

The server bundles a vault-agnostic `daily-review` [Agent Skill](https://agentskills.io) in `skills/daily-review/`. It drives the server's nine tools and follows your own review steps when you have written them down.

**Over MCP.** The server serves the skill as `skill://daily-review/SKILL.md` through the MCP skills extension (SEP-2640), and its `instructions` point to that URI. In Claude Code (MCP-served skills are in public beta from v2.1.331; Team/Enterprise admins must enable them, and they aren't supported with a custom `ANTHROPIC_BASE_URL`), the skill appears as `/para-vault:daily-review`. The prefix is the key you gave this server in your MCP config. Check your host's docs for its support. A host that lets the model read MCP resources can follow that `instructions` pointer and read `skill://daily-review/SKILL.md`; otherwise, use the plain-files copy below. Clients need not declare any capability.

**Claude Desktop chat gets the tools but not the skill over MCP.** It loads MCP skills only from claude.ai connectors, not from local servers in `claude_desktop_config.json`. It also doesn't pass a local server's `instructions` to the model, and it offers no way to attach the server's resources. Upload the plain-files copy instead, as described below.

**As plain files.** Copy `skills/daily-review/` from this repo, or from `node_modules/@robertwtucker/para-vault-mcp/skills/` if the package is installed locally, into your host's skills folder. In Claude Desktop or claude.ai, zip the folder from its parent (`cd skills && zip -r daily-review.zip daily-review/`), then upload it under **Customize → Skills** (or **Plugins**) with **Add → Upload skill**. Skills need **Code execution and file creation** turned on. The uploaded skill drives this server's tools and gets your own steps through `daily_review_status`, so it works with a local server.

**Your own steps.** Add a `## Daily review` section to the body of `_system/PARA-conventions.md`. The skill reads it through `include_conventions_body` and your steps win on any conflict. For example:

```markdown
## Daily review

1. For each inbox item, decide which project or area it belongs in; I'll move it myself.
2. Reconcile yesterday's Work Log against project next actions.
3. Pick the three things that matter today.
```

The server never looks for that heading itself; the skill interprets it.

## Try it in 60 seconds

`examples/starter-vault/` is a vanilla vault on the built-in defaults. Clone the repo (or download that folder), then:

```sh
export OBSIDIAN_VAULT_PATH="$PWD/examples/starter-vault"
npx -y @robertwtucker/para-vault-mcp@latest doctor
```

Point your MCP client's `OBSIDIAN_VAULT_PATH` at the same folder and ask for a daily review. The starter vault is not in the npm package.

### Demo vault

For a fuller example, download [`para-vault-demo-vault.zip`](https://github.com/robertwtucker/para-vault-mcp/releases/latest/download/para-vault-demo-vault.zip) from the latest release. It unzips to `Waypoint Demo Vault`, the vault of someone on the product team at Waypoint, a fictional route-planning app for delivery fleets. It has three active projects (a feature spec waiting on a review, a launch brief with a draft due, and a technical spike with an open question), a week of daily notes before a two-week break, a meeting note, inbox items, areas and an archived project. Its `Templates` folder has Project, Area, Idea, Resource and Meeting templates for starting your own notes, set up for Obsidian's Templates plugin. Point the server at the unzipped folder and ask: "It's my first day back after the holidays. Where do I stand on my projects?"

The vault's dates are relative. The release copy is stamped for the release day, with the history set two weeks earlier. To stamp a fresh copy for another day, clone the repo and run:

```sh
pnpm demo-vault --out "build/Waypoint Demo Vault" --today 2027-01-06 --zip build/para-vault-demo-vault.zip
```

`--today` defaults to today and `--zip` is optional. `--force` replaces an earlier stamp, and refuses any folder the command didn't create. `examples/demo-vault/` is the source with date placeholders in place of dates, not a usable vault.

## Configuration

One required environment variable:

| Variable              | Purpose                                                                   |
| --------------------- | ------------------------------------------------------------------------- |
| `OBSIDIAN_VAULT_PATH` | Absolute path to your Obsidian vault root. No default; required to start. |

## Vault expectations

The defaults below match the maintainer's vault. Vaults with different folder names or section names declare their conventions in `_system/PARA-conventions.md` (see [Customizing conventions](#customizing-conventions) below).

```
<vault root>/
├── 0-Inbox/
│   └── Daily/
│       └── YYYY-MM-DD.md       # daily notes; created automatically by write tools if missing
├── 1-Projects/
│   └── <Project Name>/
│       └── _project.md         # project shell with frontmatter (status, next-action, etc.)
├── 2-Areas/
├── 3-Resources/
└── 4-Archive/
```

**Daily-note sections** referenced by the write tools (must exist in your daily-note template):

- `## Captures` (for `capture`)
- `## Work Log` (for `log_work`)

### Note headings and refusals

These rules match what the tools do today. A refused call leaves the note unchanged.

1. **Headings.** A heading is one to six `#` marks, a space or tab, and a title, on its own line. Underlined titles are not headings. A heading with no title, such as `##`, ends a section.
2. **Sections.** A section runs from just after its heading to the next heading of the same or a higher level, or to the end of the note.
3. **Daily sections.** `capture` and `log_work` need a level-2 heading whose title is exactly the configured name: `Captures` or `Work Log`, or the override in `_system/PARA-conventions.md`. A near miss, such as `## Captures (today)`, is refused with `heading_not_found`. Two exact headings are refused with `duplicate_heading`. If nothing similar is present, they add that section at the end. `capture` prepends. `log_work` appends. When today's note does not exist, both tools refuse a template they cannot write, name the template, and create no daily note. A missing heading is still added.
4. **Comments and code blocks.** Headings inside a closed comment or fenced code block are ignored. `capture` and `log_work` refuse an unclosed comment or code block, or a comment that starts partway through a line and runs on, with `unsupported_edit`.
5. **Naming a heading.** In `edit_section`, write `## Log`, or `Log` for level 2. Leading whitespace is ignored. `##Log` is refused.
6. **One exact match.** `edit_section` matches the title exactly and only once. A missing heading is refused unless `create_if_missing` is true.
7. **Frontmatter read-back.** A frontmatter value set by `update_frontmatter` must read back as given. Otherwise the call is refused and the file stays unchanged.

`doctor` uses the same heading and block rules as `capture` and `log_work` when it checks the daily-note template.

**Project frontmatter** referenced by the project tools:

```yaml
---
type: project
status: active # find_project's `status` filter does case-insensitive equality match
next-action: "..." # next_action returns this if present
area: "..." # find_project's `area` filter normalizes every Obsidian wikilink shape (incl. aliases and path targets) before exact match
updated: 2026-06-10 # find_project sorts and filters by staleness against this
last-reviewed: 2026-06-10 # find_project can sort by this
due: 2026-07-08 # find_project can sort by this
tags: [...]
---
```

`find_project` returns every project in `1-Projects/` by default — vocabulary on `status` is yours, not the tool's. Pass `status: "active"` (or whatever you use) to filter. When `next-action` is absent from frontmatter, `next_action` falls back to the first unchecked `- [ ] ...` task in the body. Date fields are read whether written quoted (`updated: "2026-06-10"`), as bare YAML dates (`updated: 2026-06-10`), or as full timestamps with offsets (`updated: 2026-06-10T20:00:00-08:00`) — `find_project` reports the user's calendar date rather than UTC-slicing the parsed instant. Frontmatter date values that don't parse (e.g. `2026-13-45`) surface in the per-project `dateErrors` array on the response so the caller can flag them, rather than silently rolling over to a different date via JavaScript's `Date` constructor. Whole-file frontmatter parse failures, individual date-value failures, and `_project.md` files that couldn't be read at all also surface in the top-level `parseFailures` census, which is returned regardless of active filters — the per-project fields ride on rows the filters can drop, so the census is the channel that survives. If the projects folder itself can't be read, `find_project` and `next_action` return `isError: true` with the vault-relative folder and the error code, not an empty list.

### Customizing conventions

By default, `para-vault-mcp` assumes this PARA folder layout (`0-Inbox/`, `0-Inbox/Daily/`, `1-Projects/`) and daily-note section names (`## Captures`, `## Work Log`, `## End-of-Day Check`). If your vault uses different names, create `_system/PARA-conventions.md` with frontmatter:

```yaml
---
capture-section: Inbox
work-log-section: Done
end-of-day-check-section: Wrap Up
daily-notes-folder: Journal
inbox-folder: Capture
projects-folder: Projects
---
```

Any unspecified key keeps its default. Folder paths must resolve inside the vault — values that escape `OBSIDIAN_VAULT_PATH` are rejected at startup.

`capture-section` and `work-log-section` must each be a non-empty string. Spaces around the name are trimmed. A `#` may appear later in the name, but the name must not start with `#`, and must not contain a line break or a tab. Any other value stops the server at startup.

The conventions file may use these keys: `capture-section`, `work-log-section`, `end-of-day-check-section`, `daily-notes-folder`, `inbox-folder` and `projects-folder`. `created` and `updated` are allowed and ignored. Any other key stops the server at startup, and the error names the key. A missing file, or a missing key, uses the default.

**Obsidian Daily Notes settings** (`.obsidian/daily-notes.json`) take precedence over `daily-notes-folder` for where notes are written, and also supply the filename format and template path. When that file is missing or the core Daily Notes plugin is disabled, the conventions folder key and the built-in defaults (`yyyy-MM-dd`, `Templates/Daily Note.md`) apply. Nested formats such as `YYYY/MM/DD` are supported; unsupported moment tokens fail with a clear error. Core template placeholders `{{date}}`, `{{time}}`, `{{title}}`, and `{{date:…}}` / `{{time:…}}` are expanded; Templater tags are not.

## Development

```sh
pnpm install         # install dependencies (lockfile-strict)
pnpm test            # run the full test suite
pnpm run typecheck   # tsc --noEmit
pnpm run build       # clear dist/ + tsc; rebuilds dist/ hermetically
pnpm run clean       # remove dist/ and build/ (stamped vaults, .mcpb)
pnpm run dev         # run from source via tsx (no rebuild required)
```

The `prebuild` lifecycle hook clears `dist/` before every `tsc` invocation, so the compiled output never drifts into a strict superset of the current source tree.

## Known limitations

- **Plugin-generated sections are unsupported.** Tools operate on static markdown sections. If you map a tool to a section whose contents are produced by an Obsidian plugin (`tasks`, `dataview`, fenced code blocks owned by a plugin), behavior is undefined.
- **Config file path is hardcoded** to `_system/PARA-conventions.md`. A future release may add an env-var override.
- **Single-process concurrency only.** Writes are serialized in-process; running multiple servers against the same vault is not protected.

## Contributing

Issues and PRs welcome. The codebase is small, fully typed, and TDD-built; running `pnpm test` should always be green on `main`. Contributors don't need to use PARA themselves — the test suite uses a fixture vault that doesn't depend on the maintainer's personal data.

See [CONTRIBUTING.md](./CONTRIBUTING.md) for development conventions, commit style, and PR process.

## License

MIT. See [LICENSE](./LICENSE).
