---
name: daily-review
description: Run a daily review of a PARA-method Obsidian vault through the para-vault MCP tools. Use when the user asks for a daily review, end-of-day or morning review, inbox triage, what to work on today, or a check of their active projects.
---

# Daily review

Run the review with the para-vault tools. Read first, report what you find, and write to the vault only when the user says to.

## 1. Open with the vault's state

Call:

```
daily_review_status({ include_body: true, include_previous_body: true, include_conventions_body: true })
```

This returns today's note, the inbox items (oldest first), the previous daily note for reconciliation, end-of-day checkbox state, and the vault's conventions file.

## 2. Follow the owner's steps

If `conventionsBody.content` has a `## Daily review` section, follow it in addition to the steps here. Where the two conflict, the owner's steps win.

If `conventionsBody.error` is set, tell the user the conventions file could not be read, and continue with the steps here.

## 3. Check projects

Call `find_project({ status: "active", sort: "updated" })` to list active projects, least recently updated first.

Then run a stale pass: `find_project({ status: "active", stale_days: 7 })` lists active projects untouched for a week or more. Adjust the threshold if the user prefers.

Status values belong to the vault. If "active" returns nothing, call `find_project` without `status` and use the vocabulary the vault actually has.

## 4. Surface problems

Always report these, even when the rest of the review looks clean:

- `parseFailures`: projects whose `_project.md` could not be read or whose frontmatter had a parse or date problem. Filters can hide them from `projects`; this list always shows them.
- `dateErrors` on any project: date fields that did not validate.
- `dailyNoteError` or any body `error`: a file that exists but could not be read or parsed.

When `parseFailures` or any `dateErrors` is non-empty, suggest running `para-vault-mcp doctor` (or `npx @robertwtucker/para-vault-mcp doctor`) to diagnose the vault.

## 5. Walk the user through the review

1. **Inbox**: go through the inbox items and the previous note's loose ends. Ask where each item belongs.
2. **Projects**: go through active and stale projects. Use `next_action` to show each project's next step.
3. **Priority**: help the user choose what to work on today.

Write only on the user's say-so:

- `log_work` adds a line to today's Work Log.
- `capture` adds an idea, URL, or note to today's Captures.

Neither tool edits project files. If a project's next action changes, tell the user so they can update it.

## Field reference

For what each response field means, including truncation, filter behavior, and error states, see `references/response-fields.md`.
