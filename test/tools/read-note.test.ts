import { createHash } from "node:crypto";
import { chmodSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { InMemoryTransport, LATEST_PROTOCOL_VERSION } from "@modelcontextprotocol/server";
import type { JSONRPCMessage } from "@modelcontextprotocol/server";
import { buildServer } from "../../src/server.js";
import { READ_NOTE_OUTPUT_SCHEMA } from "../../src/tools/receipt.js";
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
    if (msg.id !== undefined && pending.has(msg.id)) {
      pending.get(msg.id)!(msg);
      pending.delete(msg.id);
    }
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
    clientInfo: { name: "read-note-test", version: "0.0.0" },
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

describe("read_note over tools/call", () => {
  let vault: { path: string; cleanup: () => void } | undefined;
  afterEach(() => vault?.cleanup());

  it("returns body, parsed frontmatter, raw frontmatter, and version for a note with frontmatter", async () => {
    vault = makeTmpVault();
    const { request, close } = await connectClient(vault.path);
    const res = await request("tools/call", {
      name: "read_note",
      arguments: { path: "1-Projects/Sample Active/_project.md" },
    });
    const receipt = res.result?.structuredContent as Record<string, unknown>;
    expect(res.result?.isError).toBeFalsy();
    expect(receipt).toEqual(JSON.parse((res.result?.content as { text: string }[])[0]!.text));
    expect(READ_NOTE_OUTPUT_SCHEMA.parse(receipt)).toMatchObject({
      ok: true,
      path: "1-Projects/Sample Active/_project.md",
    });
    expect(receipt.frontmatter).toMatchObject({
      type: "project",
      status: "active",
      updated: "2026-05-01",
    });
    expect(typeof (receipt.frontmatter as { updated: unknown }).updated).toBe("string");
    expect(String(receipt.rawFrontmatter)).toContain("status: active");
    expect(String(receipt.body)).toContain("## Tasks");
    expect(receipt.version).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(receipt).not.toHaveProperty("frontmatterError");
    await close();
  });

  it("returns empty frontmatter and the full body for a note without frontmatter", async () => {
    vault = makeTmpVault();
    const { request, close } = await connectClient(vault.path);
    const res = await request("tools/call", {
      name: "read_note",
      arguments: { path: "1-Projects/Bare Project/Notes.md" },
    });
    const receipt = READ_NOTE_OUTPUT_SCHEMA.parse(res.result?.structuredContent);
    expect(receipt.ok).toBe(true);
    if (!receipt.ok) return;
    expect(receipt.frontmatter).toEqual({});
    expect(receipt.rawFrontmatter).toBe("");
    expect(receipt.body).toContain("Just some notes");
    expect(receipt.version).toMatch(/^sha256:[0-9a-f]{64}$/);
    await close();
  });

  it("keeps version stable for identical bytes and changes it when any byte changes", async () => {
    vault = makeTmpVault();
    const rel = "1-Projects/Bare Project/Notes.md";
    const { request, close } = await connectClient(vault.path);
    const first = await request("tools/call", { name: "read_note", arguments: { path: rel } });
    const second = await request("tools/call", { name: "read_note", arguments: { path: rel } });
    const firstReceipt = READ_NOTE_OUTPUT_SCHEMA.parse(first.result?.structuredContent);
    const secondReceipt = READ_NOTE_OUTPUT_SCHEMA.parse(second.result?.structuredContent);
    expect(firstReceipt.ok && secondReceipt.ok).toBe(true);
    if (!firstReceipt.ok || !secondReceipt.ok) return;
    expect(firstReceipt.version).toBe(secondReceipt.version);
    writeFileSync(path.join(vault.path, rel), "Just some notes. Changed.\n");
    const third = await request("tools/call", { name: "read_note", arguments: { path: rel } });
    const thirdReceipt = READ_NOTE_OUTPUT_SCHEMA.parse(third.result?.structuredContent);
    expect(thirdReceipt.ok).toBe(true);
    if (!thirdReceipt.ok) return;
    expect(thirdReceipt.version).not.toBe(firstReceipt.version);
    expect(thirdReceipt.version).toBe(versionOf("Just some notes. Changed.\n"));
    await close();
  });

  it("reports invalid YAML in frontmatterError on a successful read", async () => {
    vault = makeTmpVault();
    writeFileSync(
      path.join(vault.path, "broken.md"),
      "---\n[unclosed\n---\n\nbody stays\n",
    );
    const { request, close } = await connectClient(vault.path);
    const res = await request("tools/call", {
      name: "read_note",
      arguments: { path: "broken.md" },
    });
    expect(res.result?.isError).toBeFalsy();
    const receipt = READ_NOTE_OUTPUT_SCHEMA.parse(res.result?.structuredContent);
    expect(receipt.ok).toBe(true);
    if (!receipt.ok) return;
    expect(receipt.frontmatterError).toMatch(/./);
    expect(receipt.rawFrontmatter).toContain("[unclosed");
    expect(receipt.body).toContain("body stays");
    await close();
  });

  describe("a note that opens with a --- rule", () => {
    const rel = "1-Projects/Example Project/Notes.md";
    const notKeys = expect.stringMatching(/not a set of YAML keys/);

    async function read(content: string) {
      vault = makeTmpVault();
      mkdirSync(path.join(vault.path, path.dirname(rel)), { recursive: true });
      writeFileSync(path.join(vault.path, rel), content);
      const { request, close } = await connectClient(vault.path);
      const res = await request("tools/call", { name: "read_note", arguments: { path: rel } });
      const patch = await request("tools/call", {
        name: "patch_note",
        arguments: { path: rel, find: "Intro", replace: "Changed" },
      });
      await close();
      expect(res.result?.isError, JSON.stringify(res.result)).toBeFalsy();
      return {
        receipt: READ_NOTE_OUTPUT_SCHEMA.parse(res.result?.structuredContent),
        introIsInBody: patch.result?.isError !== true,
      };
    }

    it.each([
      {
        name: "text between two rules",
        content: "---\n\nIntro\n\n---\n\n## Log\n- a\n",
        rawFrontmatter: "\nIntro\n",
        body: "\n## Log\n- a\n",
      },
      {
        name: "CRLF line endings",
        content: "---\r\n\r\nIntro\r\n\r\n---\r\n\r\n## Log\r\n- a\r\n",
        rawFrontmatter: "\r\nIntro\r\n",
        body: "\r\n## Log\r\n- a\r\n",
      },
      {
        name: "a BOM",
        content: "\uFEFF---\n\nIntro\n\n---\n\n## Log\n",
        rawFrontmatter: "\nIntro\n",
        body: "\n## Log\n",
      },
      {
        name: "trailing spaces after the rules",
        content: "---  \n\nIntro\n\n---  \n\n## Log\n",
        rawFrontmatter: "\nIntro\n",
        body: "\n## Log\n",
      },
      {
        name: "a longer second rule",
        content: "---\n\nIntro\n\n-----\n\n## Log\n",
        rawFrontmatter: "\nIntro\n",
        body: "\n## Log\n",
      },
      {
        name: "a list between the rules",
        content: "---\n- Intro\n- b\n---\n## Log\n",
        rawFrontmatter: "- Intro\n- b",
        body: "## Log\n",
      },
      {
        name: "a third rule",
        content: "---\nIntro\n---\nText\n\n---\n\nEnd\n",
        rawFrontmatter: "Intro",
        body: "Text\n\n---\n\nEnd\n",
      },
    ])("returns all its text and version: $name", async ({ content, rawFrontmatter, body }) => {
      const { receipt, introIsInBody } = await read(content);
      expect(receipt).toEqual({
        ok: true,
        path: rel,
        frontmatter: {},
        rawFrontmatter,
        body,
        version: versionOf(content),
        frontmatterError: notKeys,
      });
      expect(introIsInBody).toBe(false);
    });

    it.each([
      { name: "text", content: "---\n\nIntro\n" },
      { name: "a key", content: "---\nstatus: Intro\n" },
    ])("returns the whole note as body when no second --- closes the block: $name", async ({ content }) => {
      const { receipt, introIsInBody } = await read(content);
      expect(receipt).toEqual({
        ok: true,
        path: rel,
        frontmatter: {},
        rawFrontmatter: "",
        body: content,
        version: versionOf(content),
      });
      expect(introIsInBody).toBe(true);
    });

    it.each([
      {
        name: "after the closing dashes, with keys",
        content: "---\nstatus: Intro\n--- Example Person\nBody\n",
        frontmatter: { status: "Intro" },
        text: '"Example Person"',
        body: "Body\n",
      },
      {
        name: "after the closing dashes, without keys",
        content: "---\n\nIntro\n\nName | Value\n--- | ---\nA | 1\n",
        frontmatter: {},
        text: '"| ---"',
        body: "A | 1\n",
      },
      {
        name: "after the opening dashes",
        content: "--- Example Person\n---\nBody\n",
        frontmatter: {},
        text: '"Example Person"',
        body: "Body\n",
      },
    ])("reports text on a --- line in frontmatterError: $name", async ({ content, frontmatter, text, body }) => {
      const { receipt } = await read(content);
      expect(receipt).toMatchObject({ frontmatter, body, frontmatterError: expect.stringContaining(text) });
    });

    it("does not report the yaml language marker on the opening line", async () => {
      const { receipt } = await read("---yaml\nstatus: active\n---\nBody\n");
      expect(receipt).toMatchObject({ frontmatter: { status: "active" }, body: "Body\n" });
      expect(receipt).not.toHaveProperty("frontmatterError");
    });

    it("treats a first line of more than three dashes as body", async () => {
      const content = "-----\n\nIntro\n\n---\n\nBody\n";
      const { receipt } = await read(content);
      expect(receipt).toMatchObject({ frontmatter: {}, rawFrontmatter: "", body: content });
      expect(receipt).not.toHaveProperty("frontmatterError");
    });

    it("still reports invalid YAML when no second --- closes the block", async () => {
      const content = "---\nIntro: one: two\n";
      const { receipt } = await read(content);
      expect(receipt).toMatchObject({ body: content, frontmatterError: expect.stringMatching(/./) });
    });

    it("starts the body after the second rule when CRLF text between them is invalid YAML", async () => {
      const { receipt } = await read("---\r\nIntro: one: two\r\n---\r\n## Log\r\n");
      expect(receipt).toMatchObject({
        rawFrontmatter: "Intro: one: two",
        body: "## Log\r\n",
        frontmatterError: expect.stringMatching(/./),
      });
    });
  });

  it("refuses paths outside the vault, traversal, reserved dirs, missing files, and non-Markdown files", async () => {
    vault = makeTmpVault();
    const outside = mkdtempSync(path.join(tmpdir(), "read-note-out-"));
    writeFileSync(path.join(outside, "secret.md"), "secret\n");
    symlinkSync(path.join(outside, "secret.md"), path.join(vault.path, "escape.md"));
    mkdirSync(path.join(vault.path, ".obsidian"), { recursive: true });
    writeFileSync(path.join(vault.path, ".obsidian", "app.md"), "x\n");
    writeFileSync(path.join(vault.path, "notes.txt"), "nope\n");
    const { request, close } = await connectClient(vault.path);

    const cases: { path: string; reason: string }[] = [
      { path: path.join(outside, "secret.md"), reason: "invalid_path" },
      { path: "../secret.md", reason: "invalid_path" },
      { path: "escape.md", reason: "invalid_path" },
      { path: ".obsidian/app.md", reason: "invalid_path" },
      { path: "missing.md", reason: "not_found" },
      { path: "notes.txt", reason: "invalid_path" },
    ];
    for (const testCase of cases) {
      const res = await request("tools/call", {
        name: "read_note",
        arguments: { path: testCase.path },
      });
      expect(res.result?.isError).toBe(true);
      const refusal = res.result?.structuredContent;
      expect(refusal).toEqual(JSON.parse((res.result?.content as { text: string }[])[0]!.text));
      expect(READ_NOTE_OUTPUT_SCHEMA.parse(refusal)).toMatchObject({
        ok: false,
        reason: testCase.reason,
      });
    }
    rmSync(outside, { recursive: true, force: true });
    await close();
  });

  it("refuses an unreadable note with isError", async () => {
    vault = makeTmpVault();
    const file = path.join(vault.path, "locked.md");
    writeFileSync(file, "nope\n");
    chmodSync(file, 0);
    const { request, close } = await connectClient(vault.path);
    try {
      const res = await request("tools/call", {
        name: "read_note",
        arguments: { path: "locked.md" },
      });
      expect(res.result?.isError).toBe(true);
      expect(READ_NOTE_OUTPUT_SCHEMA.parse(res.result?.structuredContent)).toMatchObject({
        ok: false,
        reason: "unreadable",
      });
    } finally {
      chmodSync(file, 0o644);
      await close();
    }
  });

  it("advertises readOnlyHint and outputSchema on tools/list", async () => {
    vault = makeTmpVault();
    const { request, close } = await connectClient(vault.path);
    const res = await request("tools/list", {});
    const tool = ((res.result?.tools as { name: string; annotations?: { readOnlyHint?: boolean }; outputSchema?: unknown }[]) ?? []).find(
      (t) => t.name === "read_note",
    );
    expect(tool?.annotations?.readOnlyHint).toBe(true);
    expect(tool?.outputSchema).toBeDefined();
    await close();
  });
});
