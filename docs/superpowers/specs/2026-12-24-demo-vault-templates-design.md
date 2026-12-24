# Demo vault templates — short design

**Date:** 2026-12-24 · **Status:** approved · **Related:** #120 (demo vault), #124 (`create_project` tool, deferred)

## Intent

People who try the demo vault need more than a daily note once they start their own projects. Ship a small set of note templates with the demo vault so the next project, area, idea, resource or meeting note starts from the right shape.

## Roles of the examples (unchanged, now written down)

| Example | Job | Templates |
|---|---|---|
| `examples/starter-vault` | The smallest vault the server accepts: built-in defaults, no `.obsidian/`, CI smoke target, README quickstart. | Daily Note only. Stays minimal. |
| `examples/demo-vault` | A realistic vault after a week of use, stamped with dates and released as a zip. What people download and explore. | Daily Note plus the five below. |
| `test/fixtures/vault` | Test fixture. Source of truth for the shared daily-note template. | Daily Note. |

Only the daily-note template is shared, and a test pins both example copies to the fixture. The new templates live only in the demo vault, so there's nothing to drift.

## Goals, non-goals

- **Goal:** `Templates/` in the demo vault holds Project, Area, Idea, Resource and Meeting templates that work with Obsidian's built-in Templates plugin, and that someone can copy by hand without Obsidian.
- **Goal:** `Templates/Project.md` carries every frontmatter key the server reads from a project: `status`, `next-action`, `due`, `goal`, `area`, `updated`.
- **Non-goal:** templates in the starter vault.
- **Non-goal:** server support for creating notes from templates (#124).
- **Anti-goal:** a template that breaks in a vanilla vault, such as Templater code (`<% … %>`).

## Approaches considered

1. **Demo vault only (picked).** Matches each example's job, nothing to keep in sync.
2. Leave as is. Costs nothing, but people copy a Waypoint project and have to clear out its content.
3. One shared template set copied into both vaults. That would change the starter vault's job.

## Design

- **Files:** `examples/demo-vault/Templates/{Project,Area,Idea,Resource,Meeting}.md`, adapted from the maintainer's own templates:
  - **Project:** frontmatter `type: project`, `status: active`, `created`/`updated: "{{date:YYYY-MM-DD}}"`, plus `due`, `goal`, `area`, `next-action` and `tags`. Body: Goal, Why this matters, Tasks, and a Log with one `{{date:YYYY-MM-DD}}` entry.
  - **Area:** standard to maintain, active projects, key resources, review notes.
  - **Idea:** the idea, why it's interesting, connections, next step.
  - **Resource:** summary, key takeaways, notes, related.
  - **Meeting:** the Templater script removed. Frontmatter `type: meeting`, `created: "{{date:YYYY-MM-DD}}"`, `tags: [meeting]`. Body: Prep, Attendees, Agenda, Notes, Action items, with no named attendee.
  - **Existing meeting note:** drop `attendees:` from the frontmatter of the demo's one meeting note, so it matches the template. Its body already names who attended.
  - **Headings:** Area, Idea and Resource open with `# {{title}}`. Project and Meeting open with an empty `# ` and a comment prompt instead, because `{{title}}` is the file name: `_project` for a project and `<date> - <Title>` for a meeting note.
  - Placeholders are limited to `{{title}}` and `{{date:…}}`, which Obsidian's built-in plugin expands. The stamp engine only touches `{{back:…}}` and `{{ahead:…}}`, so these survive stamping unchanged.
- **Comment prompts:** keep the maintainer's `<!-- … -->` prompts verbatim. They're what make a template useful to someone new. Obsidian shows them only in edit mode, and Claude reads them because the server reads files raw. One exception: Area's "Updated during weekly review" becomes "Updated when you review this area", because the demo vault has no weekly review.
- **Obsidian setting (builder's call):** ship `.obsidian/templates.json` set to `{"folder": "Templates"}`, so "Insert template" works on first open. This extends #121's exactness test from one allowed file to exactly two, and adds a second `.gitignore` exception.
- **New notes go to the inbox:** ship `.obsidian/app.json` with only `newFileLocation: "folder"` and `newFileFolderPath: "0-Inbox"`. Without it, a note made in Obsidian, such as one from the meeting template, lands at the vault root, where the daily review never looks. The exactness test grows to three files.
- **Conventions file:** one added line in the body, which the agent reads: "To start a project, copy `Templates/Project.md` to `1-Projects/<Name>/_project.md`, put the project name in its heading, fill in `goal` and `next-action`, and replace each `{{date:…}}` placeholder with today's date. If you can't write files, give the user these steps instead of writing the template anywhere else. `Templates/` also has Area, Idea, Resource and Meeting templates."
- **Docs:** add one sentence about the templates to the README's demo vault paragraph, and update the CHANGELOG's Unreleased entry.

## Tests (added to `test/examples/demo-vault.test.ts`)

- The five templates exist in the source.
- `Templates/Project.md`'s frontmatter has all six server keys.
- No file under `Templates/` contains `<%`.
- Templates aren't projects: `findProjects` still returns exactly the three Waypoint projects (already covered).
- `.obsidian` holds exactly `daily-notes.json` and `templates.json`, the latter deep-equal to `{"folder":"Templates"}`.
- Existing guards still apply: ASCII file names, and no calendar words in the prose. Watch for "may" in template copy, which the calendar regex catches as the month.

## Left to the builder

Nothing material. Section headings follow the maintainer's templates, in sentence case.
