import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { InMemoryTransport, LATEST_PROTOCOL_VERSION } from "@modelcontextprotocol/server";
import type { JSONRPCMessage } from "@modelcontextprotocol/server";
import { buildServer } from "../../src/server.js";
import { PATCH_NOTE_OUTPUT_SCHEMA } from "../../src/tools/receipt.js";
import { DEFAULT_CONFIG } from "../../src/vault/config.js";
import { makeTmpVault } from "../helpers/tmp-vault.js";

interface JsonRpcResult {
  id: number;
  result?: Record<string, unknown>;
  error?: { code: number; message: string };
}

async function connectClient(vaultPath: string) {
  const { mcp } = buildServer(vaultPath, DEFAULT_CONFIG);
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const pending = new Map<number, (m: JsonRpcResult) => void>();
  clientTransport.onmessage = (m) => {
    const msg = m as unknown as JsonRpcResult;
    pending.get(msg.id)?.(msg);
    pending.delete(msg.id);
  };
  await mcp.connect(serverTransport);
  await clientTransport.start();
  let nextId = 0;
  const request = (method: string, params?: unknown) =>
    new Promise<JsonRpcResult>((resolve) => {
      const id = ++nextId;
      pending.set(id, resolve);
      void clientTransport.send({ jsonrpc: "2.0", id, method, params } as JSONRPCMessage);
    });
  await request("initialize", {
    protocolVersion: LATEST_PROTOCOL_VERSION,
    capabilities: {},
    clientInfo: { name: "patch-note-test", version: "0.0.0" },
  });
  await clientTransport.send({
    jsonrpc: "2.0",
    method: "notifications/initialized",
  } as JSONRPCMessage);
  return { request, close: () => clientTransport.close() };
}

function versionOf(bytes: Buffer | string): string {
  return `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
}

const REL = "1-Projects/Example Project/_project.md";

const NOTE = [
  "---",
  "type: project",
  "status: active",
  "---",
  "",
  "Intro line.",
  "",
  "- [ ] Draft the outline",
  "- [ ] Send the draft",
  "",
].join("\n");

describe("patch_note over tools/call", () => {
  let vault: { path: string; cleanup: () => void };
  let client: Awaited<ReturnType<typeof connectClient>>;
  let file: string;

  beforeEach(async () => {
    vault = makeTmpVault();
    file = path.join(vault.path, REL);
    mkdirSync(path.dirname(file), { recursive: true });
    client = await connectClient(vault.path);
  });
  afterEach(async () => {
    await client.close();
    vault.cleanup();
  });

  async function patch(args: Record<string, unknown>) {
    const res = await client.request("tools/call", {
      name: "patch_note",
      arguments: { path: REL, ...args },
    });
    const structured = res.result?.structuredContent;
    expect(structured).toEqual(JSON.parse((res.result?.content as { text: string }[])[0]!.text));
    return { isError: res.result?.isError, receipt: PATCH_NOTE_OUTPUT_SCHEMA.parse(structured) };
  }

  async function expectPatched(original: string, find: string, replace: string, expected: string) {
    writeFileSync(file, original);
    const { isError, receipt } = await patch({ find, replace });
    expect(isError).toBeFalsy();
    expect(readFileSync(file).equals(Buffer.from(expected))).toBe(true);
    expect(receipt).toEqual({ ok: true, path: REL, version: versionOf(expected) });
  }

  async function expectRefused(
    original: string | Buffer,
    args: Record<string, unknown>,
    refusal: Record<string, unknown>,
  ) {
    writeFileSync(file, original);
    const { isError, receipt } = await patch(args);
    expect(isError).toBe(true);
    expect(receipt).toMatchObject({ ok: false, ...refusal });
    expect(readFileSync(file).equals(Buffer.from(original))).toBe(true);
    if (receipt.ok) throw new Error("expected a refusal");
    expect(receipt.message).not.toContain(vault.path);
    return receipt;
  }

  it("replaces a unique match and returns the path and new version", async () => {
    await expectPatched(
      NOTE,
      "- [ ] Draft the outline",
      "- [x] Draft the outline",
      NOTE.replace("- [ ] Draft", "- [x] Draft"),
    );
  });

  it("deletes the match when replace is empty", async () => {
    await expectPatched(NOTE, "- [ ] Send the draft\n", "", NOTE.replace("- [ ] Send the draft\n", ""));
  });

  it("succeeds without changing the file when replace equals find", async () => {
    await expectPatched(NOTE, "Intro line.", "Intro line.", NOTE);
  });

  it("matches across lines and keeps CRLF bytes outside the match", async () => {
    await expectPatched(
      "---\r\ntitle: Keep\r\n---\r\none\r\ntwo\r\nthree\n",
      "one\r\ntwo",
      "1\n2",
      "---\r\ntitle: Keep\r\n---\r\n1\n2\r\nthree\n",
    );
  });

  it("treats find and replace as literal text", async () => {
    await expectPatched("a.c abc\n", "a.c", "$& $1 $$ $` $'", "$& $1 $$ $` $' abc\n");
    await expectPatched("cost (a|b)* [x]\n", "(a|b)* [x]", "\\n", "cost \\n\n");
  });

  it("patches a note with no frontmatter at its first and last characters", async () => {
    await expectPatched("first middle last", "first", "1st", "1st middle last");
    await expectPatched("first middle last", "last", "end", "first middle end");
  });

  it("refuses zero matches with the count", async () => {
    const receipt = await expectRefused(
      NOTE,
      { find: "Not in the note", replace: "x" },
      { reason: "match_not_found", matchCount: 0, path: REL },
    );
    expect(receipt.message).toContain("0");
  });

  it("does not match across a different line ending or case", async () => {
    await expectRefused(
      "one\r\ntwo\r\n",
      { find: "one\ntwo", replace: "x" },
      { reason: "match_not_found", matchCount: 0 },
    );
    await expectRefused("Log\n", { find: "log", replace: "x" }, { reason: "match_not_found" });
  });

  it("refuses multiple matches with the count", async () => {
    const receipt = await expectRefused(
      NOTE,
      { find: "- [ ] ", replace: "- [x] " },
      { reason: "multiple_matches", matchCount: 2, path: REL },
    );
    expect(receipt.message).toContain("2");
  });

  it("counts overlapping matches as ambiguous", async () => {
    await expectRefused(
      "xaaax\n",
      { find: "aa", replace: "b" },
      { reason: "multiple_matches", matchCount: 2 },
    );
  });

  it("refuses a match that appears only in the frontmatter", async () => {
    for (const original of [NOTE, `\uFEFF${NOTE}`, NOTE.replaceAll("\n", "\r\n")]) {
      const receipt = await expectRefused(
        original,
        { find: "status: active", replace: "status: done" },
        { reason: "frontmatter_overlap", matchCount: 0, path: REL },
      );
      expect(receipt.message).toContain("update_frontmatter");
    }
  });

  it("counts body matches only when the frontmatter also matches more than once", async () => {
    await expectRefused(
      "---\na: draft\nb: draft\n---\nbody\n",
      { find: "draft", replace: "final" },
      { reason: "frontmatter_overlap", matchCount: 0 },
    );
    await expectRefused(
      "---\na: draft\n---\ndraft, draft\n",
      { find: "draft", replace: "final" },
      { reason: "multiple_matches", matchCount: 2 },
    );
  });

  it("refuses a match spanning the closing delimiter into the body", async () => {
    const receipt = await expectRefused(
      "---\ntitle: Example\n---\nBody\n",
      { find: "---\nBody", replace: "---\nNew" },
      { reason: "frontmatter_overlap", matchCount: 0, path: REL },
    );
    expect(receipt.message).toContain("update_frontmatter");
    await expectRefused(
      "---\r\ntitle: Example\r\n---\r\nBody\r\n",
      { find: "\nBody", replace: "\nNew" },
      { reason: "frontmatter_overlap", matchCount: 0 },
    );
    await expectRefused(
      "\uFEFF---\ntitle: Example\n---\nBody\n",
      { find: "\nBody", replace: "\nNew" },
      { reason: "frontmatter_overlap", matchCount: 0 },
    );
  });

  it("refuses a spanning match even when the text also matches in the body", async () => {
    await expectRefused(
      "---\ntitle: Example\n---\nBody\n\n---\nBody\n",
      { find: "---\nBody", replace: "---\nNew" },
      { reason: "frontmatter_overlap", matchCount: 1 },
    );
  });

  it("patches only the body when the frontmatter matches too", async () => {
    await expectPatched(
      "---\nstatus: active\n---\nThe status: active line\n",
      "status: active",
      "status: done",
      "---\nstatus: active\n---\nThe status: done line\n",
    );
    await expectPatched(
      "---\ntitle: Example\n---\nBody\n---\nEnd\n",
      "---\n",
      "***\n",
      "---\ntitle: Example\n---\nBody\n***\nEnd\n",
    );
  });

  it("keeps a leading BOM and finds first-line body text behind it", async () => {
    await expectPatched("\uFEFFFirst line\n", "First", "1st", "\uFEFF1st line\n");
    await expectPatched(
      "\uFEFF---\ntitle: Example\n---\nFirst line\n",
      "First",
      "1st",
      "\uFEFF---\ntitle: Example\n---\n1st line\n",
    );
    await expectRefused(
      "\uFEFFFirst line\n",
      { find: "\uFEFFFirst", replace: "1st" },
      { reason: "match_not_found", matchCount: 0 },
    );
  });

  it("refuses an empty find", async () => {
    await expectRefused(NOTE, { find: "", replace: "x" }, { reason: "invalid_input" });
    await expectRefused("", { find: "", replace: "x" }, { reason: "invalid_input" });
  });

  it("refuses unpaired surrogates, which could split a character", async () => {
    await expectRefused("ok \u{1F600}\n", { find: "\uD83D", replace: "x" }, { reason: "invalid_input" });
    await expectRefused("ok\n", { find: "ok", replace: "\uDE00" }, { reason: "invalid_input" });
    await expectPatched("ok \u{1F600}\n", "\u{1F600}", "\u{1F389}", "ok \u{1F389}\n");
  });

  it("refuses a note that is not valid UTF-8 instead of rewriting its other bytes", async () => {
    await expectRefused(
      Buffer.from([0x63, 0x61, 0x66, 0xe9, 0x20, 0x6f, 0x6b, 0x0a]),
      { find: "ok", replace: "yes" },
      { reason: "invalid_encoding", path: REL },
    );
  });

  it("applies with a current expected_version and refuses a stale one", async () => {
    writeFileSync(file, NOTE);
    const first = await patch({
      find: "Intro line.",
      replace: "Intro.",
      expected_version: versionOf(NOTE),
    });
    expect(first.receipt.ok).toBe(true);
    const current = readFileSync(file, "utf8");

    await expectRefused(
      current,
      { find: "Intro.", replace: "x", expected_version: versionOf(NOTE) },
      { reason: "version_conflict", version: versionOf(current), path: REL },
    );
  });

  it("leaves no temp file and no absolute path in the message when the write fails", async () => {
    writeFileSync(file, NOTE);
    chmodSync(path.dirname(file), 0o555);
    try {
      const { isError, receipt } = await patch({ find: "Intro line.", replace: "x" });
      expect(isError).toBe(true);
      expect(receipt).toMatchObject({ ok: false, reason: "write_failed", path: REL });
      expect(JSON.stringify(receipt)).not.toContain(vault.path);
      expect(readFileSync(file, "utf8")).toBe(NOTE);
      expect(readdirSync(path.dirname(file))).toEqual(["_project.md"]);
    } finally {
      chmodSync(path.dirname(file), 0o755);
    }
  });

  it("refuses out-of-scope paths, reserved dirs, and missing notes", async () => {
    const outside = mkdtempSync(path.join(tmpdir(), "patch-note-out-"));
    try {
      const secret = path.join(outside, "secret.md");
      writeFileSync(secret, "ok\n");
      symlinkSync(secret, path.join(vault.path, "escape.md"));
      for (const dir of [".obsidian", ".git"]) {
        mkdirSync(path.join(vault.path, dir), { recursive: true });
        writeFileSync(path.join(vault.path, dir, "note.md"), "ok\n");
      }
      writeFileSync(path.join(vault.path, "plain.txt"), "ok\n");

      const cases = [
        { path: secret, reason: "invalid_path" },
        { path: "../secret.md", reason: "invalid_path" },
        { path: "escape.md", reason: "invalid_path" },
        { path: ".obsidian/note.md", reason: "invalid_path" },
        { path: ".git/note.md", reason: "invalid_path" },
        { path: "plain.txt", reason: "invalid_path" },
        { path: "missing.md", reason: "not_found" },
      ];
      for (const testCase of cases) {
        const { isError, receipt } = await patch({ path: testCase.path, find: "ok", replace: "x" });
        expect(isError).toBe(true);
        expect(receipt).toMatchObject({ ok: false, reason: testCase.reason });
        expect(JSON.stringify(receipt)).not.toContain(vault.path);
      }
      expect(readFileSync(secret, "utf8")).toBe("ok\n");
      expect(readFileSync(path.join(vault.path, ".obsidian/note.md"), "utf8")).toBe("ok\n");
      expect(readFileSync(path.join(vault.path, ".git/note.md"), "utf8")).toBe("ok\n");
      expect(existsSync(path.join(vault.path, "missing.md"))).toBe(false);
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });
});
