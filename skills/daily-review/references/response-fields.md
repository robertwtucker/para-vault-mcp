# Response fields

What the para-vault tool responses mean, for the daily review. The tool descriptions the server sends are authoritative; this page collects the points that change how you read a review.

## daily_review_status

- **`dailyNoteExists` and `dailyNoteError`**: when `dailyNoteError` is set, today's note exists but could not be read, and `dailyNoteExists` stays `true`. That is a different state from an absent note (`dailyNoteExists: false`). Report the error; do not treat the note as missing or offer to create it.
- **`inboxItemCount` and `inboxItems`**: the unprocessed items in the inbox folder, each with `name` and `path`, sorted oldest first by modification time.
- **`previousDailyNotePath`**: the vault-relative path of the most recent prior daily note. Use it to reconcile: carry over loose ends and unfinished items from that note into today's review. Absent when no prior note is found.
- **`endOfDayChecks`**: the checkboxes under the vault's End-of-Day Check section of today's note, each as `{ label, checked }`. An empty array means the note has no such section; the field is absent when today's note could not be read or does not exist.
- **Body envelopes**: `dailyNoteBody`, `previousDailyNoteBody`, and `conventionsBody` share one shape, `{ content, truncated, totalBytes, error? }`. Each is read from disk at call time, with no caching, so a second call sees edits made since the first.
  - `content` is capped at 128 KB, cut at a UTF-8 boundary. When `truncated` is `true`, `content` is incomplete and `totalBytes` gives the full size. Say so before drawing conclusions from the body.
  - `error` means the file exists but could not be read (or, for `conventionsBody`, its frontmatter did not parse); `content` is then empty.
  - `previousDailyNoteBody` is present only when `previousDailyNotePath` resolves to a real file. `conventionsBody` is omitted when `_system/PARA-conventions.md` is absent.

## find_project

- **`projects`**: the filtered, sorted, limited result. Each entry carries `name`, `path`, `hasProjectFile`, `status`, `area`, `goal`, `nextAction`, `tags`, `due`, `updated`, `last_reviewed`, `daysSinceUpdate`, and, when the file had problems, `frontmatterError`, `readError`, and `dateErrors`.
- **`path`**: the vault-relative project folder, such as `1-Projects/Example Project`, in both `projects` and `parseFailures`. The project's note is `<path>/_project.md`; pass that to `read_note` and the other note tools.
- **`readError`**: the error code, such as `EACCES`, when `_project.md` exists but could not be read. `parseFailures` gives the same code in `error`.
- **Unreadable projects folder**: if the projects folder itself cannot be read, the call fails with `isError: true` and names the folder and the error code. Report that; do not treat it as a vault with no projects.
- **Sorting**: projects missing the sort key's value sink to the end.
- **`parseFailures`**: a census of every project whose `_project.md` could not be read or whose frontmatter had a parse problem, with `name`, `path`, and the detail (`error`, `dateErrors`, or both). It is present on every call (an empty array when the vault is clean), is never affected by filters, sort, or limit, and is always sorted by name. Filters on `status`, `area`, `#tag`, `stale_days`, and `updated_since` drop a project that could not be read or parsed, and the two date filters drop one with a bad date; this list is where they still show up.
- **`dateErrors`**: per-project date values that failed to validate. On `projects` they ride on the row, so a filter that drops the row drops them too: `stale_days` and `updated_since` exclude projects with bad dates. The same project still appears in `parseFailures`, which keeps its `dateErrors`.
- **`stale_days`**: includes only projects whose `updated` date is at least N calendar days ago. It excludes projects with no `updated` field and projects whose `updated` value did not parse, so a `stale_days` query can miss projects that were never dated. `updated_since` excludes the same projects.
