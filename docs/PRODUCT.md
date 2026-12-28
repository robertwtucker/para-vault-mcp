# Product

`para-vault-mcp` is an MCP server that exposes one person's PARA-method vault of Markdown notes as structured tools, so an agent can find active projects, surface their next actions, and read and write notes without anyone copy-pasting Markdown.

## Who it's for

A single person running their own server against their own vault, on their own machine or self-hosted host. The vault is usually edited in Obsidian, and the server reads Obsidian's Daily Notes settings when they exist, but the server works on the Markdown files themselves.

The caller is an LLM agent. The server gives it reliable, structured access to the files. The agent does the interpreting.

## Non-goals

- **Depending on Obsidian.** Tools read and write plain Markdown and don't need Obsidian installed or running. The server uses no Obsidian APIs.
- **Being an Obsidian plugin.** It is a standalone MCP server that a client launches over stdio, or later reaches over HTTP.
- **Multi-tenant or hosted service.** Each user runs their own instance against their own vault. The project hosts nothing, and shared hosting is out of scope (#136).
- **Convention-specific behavior in deterministic tools.** Tools provide structured substrate; LLMs interpret convention (#7). Personal conventions such as "strikethrough means done" stay out of tool logic and out of config schemas shaped around one user's habits.
- **A UI.** There is no graphical interface. `doctor` is a read-only CLI check.
- **Speculative features.** A new tool needs a real workflow behind it and an issue that discusses it first (`CONTRIBUTING.md`).

## Tool-design principles

**Small tools named for intent.** Each tool does one recognizable job (`find_project`, `next_action`, `capture`, `read_note`). Workflows such as the daily review are composed from tools by the agent or a bundled skill, not built into a single large tool.

**Structured receipts.** A tool returns structured data a caller can act on: paths, counts, versions, and failure details. Write tools report what changed and where. A refusal is an error (`isError: true`) with a clear reason, never success-shaped prose (#83).

**Fail loudly on ambiguity rather than guessing.** When a request has more than one plausible target, or none, the tool refuses and says why. A duplicate heading is refused rather than picking one (#131). A `patch_note` match that occurs zero times or more than once is refused with the match count (#132). Malformed frontmatter is reported, not returned as empty (#1). A file that exists but can't be read is reported as unreadable, not as missing. Broken records stay visible: `find_project` returns its `parseFailures` census regardless of filters.

**Substrate before surface.** Build the deterministic file operation first, and keep interpretation in the caller. Conventions that vary between vaults are declared in `_system/PARA-conventions.md`, not assumed in code. Defaults match the maintainer's vault, and vaults that differ declare their own.

**Deterministic file operations.** The same input against the same file gives the same result. Edits touch only what they name: `update_frontmatter` leaves untouched YAML lines and the body byte-for-byte as they were, and `patch_note` changes only the matched text. Writes are atomic, and an optional `expected_version` refuses a write when the file changed since it was read. See [SECURITY.md](./SECURITY.md).

**Fresh reads, honest state.** Reads come from disk at call time. The server doesn't hand back cached or summarized state that can drift from the file.
