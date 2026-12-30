import { createHash } from "node:crypto";
import {
  chmodSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { InMemoryTransport, LATEST_PROTOCOL_VERSION } from "@modelcontextprotocol/server";
import type { JSONRPCMessage } from "@modelcontextprotocol/server";
import { buildServer } from "../../src/server.js";
import { UPDATE_FRONTMATTER_OUTPUT_SCHEMA } from "../../src/tools/receipt.js";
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
    clientInfo: { name: "update-frontmatter-test", version: "0.0.0" },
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

function receiptOf(res: JsonRpcResult) {
  const receipt = res.result?.structuredContent;
  expect(receipt).toEqual(JSON.parse((res.result?.content as { text: string }[])[0]!.text));
  return UPDATE_FRONTMATTER_OUTPUT_SCHEMA.parse(receipt);
}

const RICH = [
  "---",
  "# project header",
  "type: project",
  "",
  "status: active # keep going",
  'goal: "Ship the sample feature"',
  "tags:",
  "  - sample",
  "  - active",
  "notes: |",
  "  line one",
  "  line two",
  'area: "[[Health & Fitness]]"',
  "next-action: Write the failing test",
  "---",
  "",
  "## Tasks",
  "- [ ] Write the failing test",
  "",
].join("\n");

describe("update_frontmatter over tools/call", () => {
  let vault: { path: string; cleanup: () => void } | undefined;
  afterEach(() => vault?.cleanup());

  it("sets an existing key, adds a new key, and deletes a key alone and together", async () => {
    vault = makeTmpVault();
    const rel = "note.md";
    const file = path.join(vault.path, rel);
    writeFileSync(file, "---\nstatus: active\nnext-action: Old\n---\nBody\n");
    const { request, close } = await connectClient(vault.path);

    const setOnly = await request("tools/call", {
      name: "update_frontmatter",
      arguments: { path: rel, set: { status: "waiting" } },
    });
    expect(setOnly.result?.isError).toBeFalsy();
    expect(receiptOf(setOnly)).toMatchObject({
      ok: true,
      path: rel,
      changedKeys: ["status"],
    });
    expect(readFileSync(file, "utf8")).toBe("---\nstatus: waiting\nnext-action: Old\n---\nBody\n");

    const addOnly = await request("tools/call", {
      name: "update_frontmatter",
      arguments: { path: rel, set: { updated: "2026-12-28" } },
    });
    expect(receiptOf(addOnly)).toMatchObject({ ok: true, changedKeys: ["updated"] });
    expect(readFileSync(file, "utf8")).toContain('updated: "2026-12-28"');

    const deleteOnly = await request("tools/call", {
      name: "update_frontmatter",
      arguments: { path: rel, delete: ["next-action"] },
    });
    expect(receiptOf(deleteOnly)).toMatchObject({ ok: true, changedKeys: ["next-action"] });
    expect(readFileSync(file, "utf8")).not.toContain("next-action");

    writeFileSync(file, "---\nstatus: active\nnext-action: Old\n---\nBody\n");
    const together = await request("tools/call", {
      name: "update_frontmatter",
      arguments: {
        path: rel,
        set: { status: "done", updated: "2026-12-28" },
        delete: ["next-action"],
      },
    });
    const togetherReceipt = receiptOf(together);
    expect(togetherReceipt).toMatchObject({
      ok: true,
      changedKeys: ["status", "updated", "next-action"],
    });
    if (!togetherReceipt.ok) return;
    const after = readFileSync(file);
    expect(togetherReceipt.version).toBe(versionOf(after));
    expect(togetherReceipt.version).not.toBe(versionOf("---\nstatus: active\nnext-action: Old\n---\nBody\n"));
    await close();
  });

  it("leaves the body and untouched frontmatter lines byte-identical", async () => {
    vault = makeTmpVault();
    const rel = "rich.md";
    writeFileSync(path.join(vault.path, rel), RICH);
    const { request, close } = await connectClient(vault.path);
    const res = await request("tools/call", {
      name: "update_frontmatter",
      arguments: { path: rel, set: { status: "waiting" }, delete: ["next-action"] },
    });
    expect(receiptOf(res).ok).toBe(true);
    expect(readFileSync(path.join(vault.path, rel), "utf8")).toBe(
      RICH.replace("status: active # keep going", "status: waiting # keep going").replace(
        "next-action: Write the failing test\n",
        "",
      ),
    );
    await close();
  });

  it("refuses a stale expected_version, leaves the file unchanged, and reports the current version", async () => {
    vault = makeTmpVault();
    const rel = "note.md";
    const original = "---\nstatus: active\n---\nBody\n";
    writeFileSync(path.join(vault.path, rel), original);
    const { request, close } = await connectClient(vault.path);
    const res = await request("tools/call", {
      name: "update_frontmatter",
      arguments: {
        path: rel,
        set: { status: "done" },
        expected_version: versionOf("other\n"),
      },
    });
    expect(res.result?.isError).toBe(true);
    expect(receiptOf(res)).toMatchObject({
      ok: false,
      reason: "version_conflict",
      version: versionOf(original),
      path: rel,
    });
    expect(readFileSync(path.join(vault.path, rel), "utf8")).toBe(original);
    await close();
  });

  it("leaves no temp file behind when the write fails", async () => {
    vault = makeTmpVault();
    const rel = "note.md";
    const original = "---\nstatus: active\n---\nBody\n";
    writeFileSync(path.join(vault.path, rel), original);
    chmodSync(vault.path, 0o555);
    const { request, close } = await connectClient(vault.path);
    try {
      const res = await request("tools/call", {
        name: "update_frontmatter",
        arguments: { path: rel, set: { status: "done" } },
      });
      expect(res.result?.isError).toBe(true);
      expect(receiptOf(res)).toMatchObject({ ok: false, reason: "write_failed" });
      expect(readFileSync(path.join(vault.path, rel), "utf8")).toBe(original);
      expect(readdirSync(vault.path).filter((name) => name.endsWith(".tmp"))).toEqual([]);
    } finally {
      chmodSync(vault.path, 0o755);
      await close();
    }
  });

  it("refuses out-of-scope paths, reserved dirs, missing notes, and invalid YAML", async () => {
    vault = makeTmpVault();
    const outside = mkdtempSync(path.join(tmpdir(), "update-fm-out-"));
    writeFileSync(path.join(outside, "secret.md"), "---\nstatus: active\n---\n");
    symlinkSync(path.join(outside, "secret.md"), path.join(vault.path, "escape.md"));
    mkdirSync(path.join(vault.path, ".obsidian"), { recursive: true });
    writeFileSync(path.join(vault.path, ".obsidian", "app.md"), "---\nx: 1\n---\n");
    mkdirSync(path.join(vault.path, ".git"), { recursive: true });
    writeFileSync(path.join(vault.path, ".git", "note.md"), "---\nx: 1\n---\n");
    writeFileSync(path.join(vault.path, "broken.md"), "---\n[unclosed\n---\nbody\n");
    const { request, close } = await connectClient(vault.path);

    const cases: { path: string; reason: string }[] = [
      { path: path.join(outside, "secret.md"), reason: "invalid_path" },
      { path: "../secret.md", reason: "invalid_path" },
      { path: "escape.md", reason: "invalid_path" },
      { path: ".obsidian/app.md", reason: "invalid_path" },
      { path: ".git/note.md", reason: "invalid_path" },
      { path: "missing.md", reason: "not_found" },
      { path: "broken.md", reason: "invalid_frontmatter" },
    ];
    for (const testCase of cases) {
      const before =
        testCase.reason === "invalid_frontmatter"
          ? readFileSync(path.join(vault.path, "broken.md"), "utf8")
          : undefined;
      const res = await request("tools/call", {
        name: "update_frontmatter",
        arguments: { path: testCase.path, set: { status: "done" } },
      });
      expect(res.result?.isError).toBe(true);
      expect(receiptOf(res)).toMatchObject({ ok: false, reason: testCase.reason });
      if (before !== undefined) {
        expect(readFileSync(path.join(vault.path, "broken.md"), "utf8")).toBe(before);
      }
    }
    rmSync(outside, { recursive: true, force: true });
    await close();
  });

  it.each([
    ["only |", "|\n", { set: { status: "active" } }],
    ["only >", ">\n", { set: { status: "active" } }],
    ["only |-", "|-\n", { set: { status: "active" } }],
    ["only | with CRLF", "|\r\n", { set: { status: "active" } }],
    ["| above a line that already matches set", "|\nstatus: active\n", { set: { status: "active" } }],
    ["| above a line that looks like the deleted key", "|\nstatus: active\n", { delete: ["status"] }],
  ])("refuses a frontmatter block that is %s and leaves the file unchanged", async (_name, block, edit) => {
    vault = makeTmpVault();
    const rel = "1-Projects/Example Project/_project.md";
    const file = path.join(vault.path, rel);
    const eol = block.includes("\r\n") ? "\r\n" : "\n";
    const original = `---${eol}${block}---${eol}${eol}## Log${eol}- First entry${eol}`;
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, original);
    const { request, close } = await connectClient(vault.path);
    const res = await request("tools/call", {
      name: "update_frontmatter",
      arguments: { path: rel, ...edit },
    });
    expect(readFileSync(file, "utf8")).toBe(original);
    expect(res.result?.isError).toBe(true);
    expect(receiptOf(res)).toMatchObject({
      ok: false,
      reason: "invalid_frontmatter",
      path: rel,
      message: expect.stringContaining("not a set of YAML keys"),
    });
    await close();
  });

  it.each([
    [
      "several keys on one line",
      "{status: active, area: x}",
      { status: "waiting" },
      "more than one key on a single line",
    ],
    [
      "an inline comment with a multiline value",
      "tags: x # note",
      { tags: ["a", "b"] },
      "inline comment and a multiline value",
    ],
    [
      "a multiline value the editor cannot store",
      "status: active",
      { goal: "  first\nsecond" },
      "would be invalid YAML",
    ],
  ])(
    "refuses %s as unsupported_edit when read_note reports no frontmatter error",
    async (_name, block, set, unsupported) => {
      vault = makeTmpVault();
      const rel = "1-Projects/Example Project/_project.md";
      const file = path.join(vault.path, rel);
      const original = `---\n${block}\n---\nBody\n`;
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(file, original);
      const { request, close } = await connectClient(vault.path);

      const read = await request("tools/call", {
        name: "read_note",
        arguments: { path: rel },
      });
      expect(read.result?.isError).toBeFalsy();
      expect(
        (read.result?.structuredContent as { frontmatterError?: string }).frontmatterError,
      ).toBeUndefined();

      const res = await request("tools/call", {
        name: "update_frontmatter",
        arguments: { path: rel, set },
      });
      const receipt = receiptOf(res);
      expect(res.result?.isError).toBe(true);
      expect(receipt).toMatchObject({
        ok: false,
        reason: "unsupported_edit",
        path: rel,
      });
      if (receipt.ok) return;
      expect(receipt.reason).not.toBe("invalid_frontmatter");
      expect(receipt.message).toContain(unsupported);
      expect(receipt.message).toContain("left unchanged");
      expect(JSON.stringify(res.result)).not.toContain(vault.path);
      expect(readFileSync(file, "utf8")).toBe(original);
      await close();
    },
  );

  it.each([
    ["broken YAML", "status: [active"],
    ["duplicate keys", "status: active\nstatus: waiting"],
  ])("refuses %s as invalid_frontmatter and leaves the file unchanged", async (_name, block) => {
    vault = makeTmpVault();
    const rel = "1-Projects/Example Project/_project.md";
    const file = path.join(vault.path, rel);
    const original = `---\n${block}\n---\nBody\n`;
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, original);
    const { request, close } = await connectClient(vault.path);
    const res = await request("tools/call", {
      name: "update_frontmatter",
      arguments: { path: rel, set: { status: "done" } },
    });
    expect(res.result?.isError).toBe(true);
    expect(receiptOf(res)).toMatchObject({
      ok: false,
      reason: "invalid_frontmatter",
      path: rel,
    });
    expect(readFileSync(file, "utf8")).toBe(original);
    await close();
  });

  it.each([
    ["Intro", "Intro"],
    ["[a, b]", "[a, b]"],
    ["a - a list", "- a"],
    ["only |", "|"],
    ["only >", ">"],
  ])("refuses a block that is %s as invalid_frontmatter and leaves the file unchanged", async (_name, block) => {
    vault = makeTmpVault();
    const rel = "1-Projects/Example Project/_project.md";
    const file = path.join(vault.path, rel);
    const original = `---\n${block}\n---\nBody\n`;
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, original);
    const { request, close } = await connectClient(vault.path);

    const read = await request("tools/call", {
      name: "read_note",
      arguments: { path: rel },
    });
    expect(
      (read.result?.structuredContent as { frontmatterError?: string }).frontmatterError,
    ).toBeDefined();

    const res = await request("tools/call", {
      name: "update_frontmatter",
      arguments: { path: rel, set: { status: "waiting" } },
    });
    expect(res.result?.isError).toBe(true);
    expect(receiptOf(res)).toMatchObject({
      ok: false,
      reason: "invalid_frontmatter",
      path: rel,
    });
    expect(readFileSync(file, "utf8")).toBe(original);
    await close();
  });

  it("does not return invalid_frontmatter when read_note reports no frontmatter error", async () => {
    vault = makeTmpVault();
    const rel = "1-Projects/Example Project/_project.md";
    const file = path.join(vault.path, rel);
    mkdirSync(path.dirname(file), { recursive: true });
    const { request, close } = await connectClient(vault.path);
    const cases: { block: string; set: Record<string, unknown> }[] = [
      { block: "{status: active, area: x}", set: { status: "waiting" } },
      { block: "tags: x # note", set: { tags: ["a", "b"] } },
      { block: "status: active", set: { goal: "  first\nsecond" } },
    ];
    for (const testCase of cases) {
      const original = `---\n${testCase.block}\n---\nBody\n`;
      writeFileSync(file, original);
      const read = await request("tools/call", {
        name: "read_note",
        arguments: { path: rel },
      });
      expect(
        (read.result?.structuredContent as { frontmatterError?: string }).frontmatterError,
      ).toBeUndefined();
      const res = await request("tools/call", {
        name: "update_frontmatter",
        arguments: { path: rel, set: testCase.set },
      });
      expect(res.result?.isError).toBe(true);
      expect(receiptOf(res)).toMatchObject({ ok: false, reason: "unsupported_edit" });
      expect(readFileSync(file, "utf8")).toBe(original);
    }
    await close();
  });

  it("still sets a key when the block is empty, only a comment, or ends in an empty | value", async () => {
    vault = makeTmpVault();
    const rel = "note.md";
    const file = path.join(vault.path, rel);
    const { request, close } = await connectClient(vault.path);
    for (const block of ["", "# project header\n", "notes: |\n"]) {
      writeFileSync(file, `---\n${block}---\nBody\n`);
      const res = await request("tools/call", {
        name: "update_frontmatter",
        arguments: { path: rel, set: { status: "active" } },
      });
      expect(receiptOf(res)).toMatchObject({ ok: true, changedKeys: ["status"] });
      expect(readFileSync(file, "utf8")).toBe(`---\n${block}status: active\n---\nBody\n`);
    }
    await close();
  });

  it("keeps a written date string as a string and returns the current version on a no-op", async () => {
    vault = makeTmpVault();
    const rel = "note.md";
    const original = "---\nstatus: active\n---\nBody\n";
    writeFileSync(path.join(vault.path, rel), original);
    const { request, close } = await connectClient(vault.path);
    const written = await request("tools/call", {
      name: "update_frontmatter",
      arguments: { path: rel, set: { updated: "2026-12-28" } },
    });
    expect(receiptOf(written).ok).toBe(true);
    const read = await request("tools/call", {
      name: "read_note",
      arguments: { path: rel },
    });
    const frontmatter = (read.result?.structuredContent as { frontmatter: { updated: unknown } })
      .frontmatter;
    expect(frontmatter.updated).toBe("2026-12-28");

    const noop = await request("tools/call", {
      name: "update_frontmatter",
      arguments: { path: rel, delete: ["missing"] },
    });
    const noopReceipt = receiptOf(noop);
    expect(noopReceipt).toMatchObject({ ok: true, changedKeys: [] });
    if (!noopReceipt.ok) return;
    expect(noopReceipt.version).toBe(versionOf(readFileSync(path.join(vault.path, rel))));
    await close();
  });

  it("preserves CRLF bytes and refuses a key that is both set and deleted", async () => {
    vault = makeTmpVault();
    const rel = "crlf.md";
    const original = "---\r\nstatus: active\r\ngoal: \"Keep me\"\r\n---\r\nBody\r\n";
    writeFileSync(path.join(vault.path, rel), original);
    const { request, close } = await connectClient(vault.path);
    const updated = await request("tools/call", {
      name: "update_frontmatter",
      arguments: { path: rel, set: { status: "done" } },
    });
    expect(receiptOf(updated).ok).toBe(true);
    expect(readFileSync(path.join(vault.path, rel), "utf8")).toBe(
      "---\r\nstatus: done\r\ngoal: \"Keep me\"\r\n---\r\nBody\r\n",
    );

    const refused = await request("tools/call", {
      name: "update_frontmatter",
      arguments: { path: rel, set: { status: "waiting" }, delete: ["status"] },
    });
    expect(refused.result?.isError).toBe(true);
    expect(receiptOf(refused)).toMatchObject({ ok: false, reason: "invalid_input" });
    expect(readFileSync(path.join(vault.path, rel), "utf8")).toBe(
      "---\r\nstatus: done\r\ngoal: \"Keep me\"\r\n---\r\nBody\r\n",
    );
    await close();
  });

  const PROJECT = "1-Projects/Example Project/_project.md";
  const PROJECT_NOTE = "---\nstatus: active\n---\nBody\n";

  async function readNoteFrontmatter(
    request: (method: string, params?: unknown) => Promise<JsonRpcResult>,
    rel: string,
  ) {
    const read = await request("tools/call", {
      name: "read_note",
      arguments: { path: rel },
    });
    expect(read.result?.isError).toBeFalsy();
    return (read.result?.structuredContent as { frontmatter: Record<string, unknown> }).frontmatter;
  }

  it.each([
    ["a nested list of lists", { k: [["a", "b"], ["c"]] }],
    ["an empty nested list", { k: [[]] }],
    ["an empty nested object", { k: [{}] }],
    ["a hex-looking string", { k: "0x10" }],
    ["an octal-looking string", { k: "0o17" }],
    ["the string .inf", { k: ".inf" }],
    ["the string .nan", { k: ".nan" }],
    ["a hex-looking key name", { "0x10": "v" }],
    ["the key name .inf", { ".inf": "v" }],
    ["a key name whose quotes are part of the name", { '"q"': "v" }],
    ["a nested hex-looking key name", { k: { "0x10": "v" } }],
  ])("refuses %s when it does not read back as given and leaves the note unchanged", async (_name, set) => {
    vault = makeTmpVault();
    const file = path.join(vault.path, PROJECT);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, PROJECT_NOTE);
    const { request, close } = await connectClient(vault.path);

    const res = await request("tools/call", {
      name: "update_frontmatter",
      arguments: { path: PROJECT, set },
    });
    const receipt = receiptOf(res);
    expect(res.result?.isError).toBe(true);
    expect(receipt).toMatchObject({
      ok: false,
      reason: "unsupported_edit",
      path: PROJECT,
    });
    if (receipt.ok) return;
    const key = Object.keys(set)[0]!;
    expect(receipt.message.includes(key) || receipt.message.includes(JSON.stringify(key))).toBe(
      true,
    );
    expect(receipt.message).toContain("left unchanged");
    expect(JSON.stringify(res.result)).not.toContain(vault.path);
    expect(readFileSync(file, "utf8")).toBe(PROJECT_NOTE);
    const frontmatter = await readNoteFrontmatter(request, PROJECT);
    expect(frontmatter).toEqual({ status: "active" });
    await close();
  });

  it("never returns ok when a set key is missing or different after the edit", async () => {
    vault = makeTmpVault();
    const file = path.join(vault.path, PROJECT);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, PROJECT_NOTE);
    const { request, close } = await connectClient(vault.path);
    const sets: Record<string, unknown>[] = [
      { k: [["a", "b"], ["c"]] },
      { k: [[]] },
      { k: [{}] },
      { k: "0x10" },
      { k: "0o17" },
      { k: ".inf" },
      { k: ".nan" },
      { "0x10": "v" },
      { ".inf": "v" },
      { '"q"': "v" },
      { k: { "0x10": "v" } },
      { status: "waiting" },
      { status: "active" },
    ];
    for (const set of sets) {
      writeFileSync(file, PROJECT_NOTE);
      const res = await request("tools/call", {
        name: "update_frontmatter",
        arguments: { path: PROJECT, set },
      });
      const receipt = receiptOf(res);
      const frontmatter = await readNoteFrontmatter(request, PROJECT);
      const missingOrDifferent = Object.entries(set).some(
        ([key, value]) =>
          !Object.hasOwn(frontmatter, key) ||
          JSON.stringify(frontmatter[key]) !== JSON.stringify(value),
      );
      if (missingOrDifferent) {
        expect(receipt).toMatchObject({ ok: false, reason: "unsupported_edit" });
        expect(res.result?.isError).toBe(true);
        expect(readFileSync(file, "utf8")).toBe(PROJECT_NOTE);
      } else {
        expect(receipt.ok).toBe(true);
      }
    }
    await close();
  });

  it("still succeeds when a key is set to the value it already has", async () => {
    vault = makeTmpVault();
    const file = path.join(vault.path, PROJECT);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, PROJECT_NOTE);
    const { request, close } = await connectClient(vault.path);
    const res = await request("tools/call", {
      name: "update_frontmatter",
      arguments: { path: PROJECT, set: { status: "active" } },
    });
    expect(res.result?.isError).toBeFalsy();
    expect(receiptOf(res)).toMatchObject({ ok: true, path: PROJECT });
    expect(readFileSync(file, "utf8")).toBe(PROJECT_NOTE);
    expect(await readNoteFrontmatter(request, PROJECT)).toEqual({ status: "active" });
    await close();
  });

  it("still succeeds for a supported value that reads back as given", async () => {
    vault = makeTmpVault();
    const file = path.join(vault.path, PROJECT);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, PROJECT_NOTE);
    const { request, close } = await connectClient(vault.path);
    const res = await request("tools/call", {
      name: "update_frontmatter",
      arguments: { path: PROJECT, set: { status: "waiting" } },
    });
    expect(res.result?.isError).toBeFalsy();
    expect(receiptOf(res)).toMatchObject({
      ok: true,
      path: PROJECT,
      changedKeys: ["status"],
    });
    expect(readFileSync(file, "utf8")).toBe("---\nstatus: waiting\n---\nBody\n");
    expect(await readNoteFrontmatter(request, PROJECT)).toEqual({ status: "waiting" });
    await close();
  });

  it("keeps untouched keys, comments, and the body byte-identical when a supported set succeeds", async () => {
    vault = makeTmpVault();
    const rel = "rich.md";
    writeFileSync(path.join(vault.path, rel), RICH);
    const { request, close } = await connectClient(vault.path);
    const res = await request("tools/call", {
      name: "update_frontmatter",
      arguments: { path: rel, set: { status: "waiting" } },
    });
    expect(receiptOf(res).ok).toBe(true);
    expect(readFileSync(path.join(vault.path, rel), "utf8")).toBe(
      RICH.replace("status: active # keep going", "status: waiting # keep going"),
    );
    await close();
  });

  it("advertises a write tool with destructiveHint and outputSchema", async () => {
    vault = makeTmpVault();
    const { request, close } = await connectClient(vault.path);
    const res = await request("tools/list", {});
    const tool = (
      (res.result?.tools as {
        name: string;
        annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean };
        outputSchema?: unknown;
      }[]) ?? []
    ).find((item) => item.name === "update_frontmatter");
    expect(tool?.annotations?.readOnlyHint).toBe(false);
    expect(tool?.annotations?.destructiveHint).toBe(true);
    expect(tool?.outputSchema).toBeDefined();
    await close();
  });
});
