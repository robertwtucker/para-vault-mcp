# Security

`para-vault-mcp` reads and writes a person's vault on their behalf. This document states its threat model and the invariants every change must preserve. Some invariants hold today; others arrive with planned work (#135, #136).

## Threat model

The server is single-user and self-hosted. It runs with the user's own filesystem permissions and serves one vault, named by `OBSIDIAN_VAULT_PATH`.

It defends against:

- **Paths that escape the vault.** Tool inputs, folder paths in `_system/PARA-conventions.md`, and `.obsidian/daily-notes.json` settings can all name paths. Vault files may be shared, synced, downloaded, or edited by an agent acting on untrusted content, so they are untrusted (#9, #97).
- **Concurrent writers.** Obsidian, sync clients (iCloud, Obsidian Sync), git, and other processes write the same files. A partial or lost write corrupts notes silently.
- **Network exposure.** Once the server speaks HTTP (#133), anyone who can reach the port can read and write the vault unless access is controlled. A web page can also try to reach a loopback listener through DNS rebinding.
- **Leaked credentials.** Tokens that end up in logs, errors, or tool output.

Out of scope: attackers who already control the user's account or machine, and multi-tenant isolation.

## Invariants

**Vault-root containment.** Every path the server reads or writes resolves inside the vault root. Inputs are vault-relative. Absolute paths, `..` traversal, and paths that leave the root after symlinks are resolved (`realpath`) are refused. Containment is checked where the path is used, not only where config is loaded (#97).

**`.obsidian/` and `.git/` are off-limits to tools.** Tools that take a note path refuse anything under `.obsidian/` or `.git/` and operate only on `.md` files (#135). The server's own read of `.obsidian/daily-notes.json` is internal configuration, not a tool capability.

**Atomic writes.** A write goes to a temp file in the same directory, then is renamed over the target, so readers and sync clients never see a partial file. On failure, the temp file is removed and the original is unchanged.

**Optimistic version checks.** Atomic rename prevents torn files, not lost updates (#3). Reads return `version: "sha256:<hex>"` of the raw bytes. Write tools accept an optional `expected_version`; on a mismatch they refuse, leave the file unchanged, and report the current version, so a concurrent edit isn't silently overwritten. A value that isn't `sha256:` plus 64 lowercase hex digits is refused before the note is read, without the current version.

**Loopback-only HTTP by default.** stdio stays the default transport. HTTP mode binds plain HTTP to `127.0.0.1` unless another address is set explicitly. TLS belongs to a reverse proxy or tunnel in front of the server. HTTP mode validates `Origin` to reject DNS-rebinding requests.

**No unauthenticated non-loopback binds.** `auth.mode: none` is allowed only on loopback. Any other bind requires `bearer` or `oauth`; invalid combinations fail at startup.

**Resource Server, never Authorization Server.** In `oauth` mode the server only validates tokens from the user's own identity provider: JWTs checked against the issuer's JWKS for signature, `iss`, `aud`, and `exp`/`nbf`, plus an optional `sub`/`email` allow-list. It serves RFC 9728 metadata and never handles login, consent, token issuance, or Dynamic Client Registration. Static bearer tokens are compared in constant time.

**No secrets in output.** Tokens, keys, and `Authorization` headers never appear in logs, errors, or tool output. In stdio mode, stdout carries only protocol traffic; diagnostics go to stderr.

## Reporting a vulnerability

Don't open a public issue for a suspected vulnerability. Use GitHub private vulnerability reporting on this repository if enabled; otherwise contact the maintainer privately through their GitHub profile. Include the version and reproduction steps, with tokens and vault contents redacted.

Containment escapes, writes outside the vault, unauthenticated remote access, and credential disclosure are in scope.
