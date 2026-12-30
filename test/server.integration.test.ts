import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { InMemoryTransport, LATEST_PROTOCOL_VERSION } from "@modelcontextprotocol/server";
import type { JSONRPCMessage } from "@modelcontextprotocol/server";
import type { SkillCatalog } from "@modelcontextprotocol/server/ext/skills";
import { buildServer } from "../src/server.js";
import { loadBundledSkills } from "../src/skills.js";
import { DEFAULT_CONFIG, type VaultConfig } from "../src/vault/config.js";
import { WRITE_TOOL_OUTPUT_SCHEMA } from "../src/tools/receipt.js";
import { dailyNotePath, toVaultRelative } from "../src/vault/daily.js";
import { makeTmpVault } from "./helpers/tmp-vault.js";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FIXTURE = path.resolve(__dirname, "fixtures/vault");

interface JsonRpcResult {
  id: number;
  result?: Record<string, any>;
  error?: { code: number; message: string };
}

/**
 * Boots the real McpServer over an in-memory transport pair and completes the
 * MCP initialize handshake. Returns a `request` helper that resolves with the
 * matching JSON-RPC response, plus the initialize result.
 *
 * This is the only test harness that goes through registerTool's dispatch path.
 * test/server.test.ts exercises buildServer's own handler map, which cannot
 * catch drift between our registration call and what a real client invokes.
 */
async function connectClient(options?: { skills?: SkillCatalog; vaultPath?: string; config?: VaultConfig }) {
  const { mcp } = buildServer(options?.vaultPath ?? FIXTURE, options?.config ?? DEFAULT_CONFIG, options);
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

  const init = await request("initialize", {
    protocolVersion: LATEST_PROTOCOL_VERSION,
    capabilities: {},
    clientInfo: { name: "para-vault-mcp-test", version: "0.0.0" },
  });
  await clientTransport.send({
    jsonrpc: "2.0",
    method: "notifications/initialized",
  } as JSONRPCMessage);

  return { request, init, close: () => clientTransport.close() };
}

describe("MCP server over the real wire protocol", () => {
  it("completes the initialize handshake and advertises the package version", async () => {
    const { init, close } = await connectClient();
    const pkg = JSON.parse(
      readFileSync(path.resolve(__dirname, "../package.json"), "utf8"),
    ) as { version: string; homepage: string };

    expect(init.result?.protocolVersion).toBe(LATEST_PROTOCOL_VERSION);
    expect(init.result?.serverInfo?.name).toBe("para-vault-mcp");
    // Guards the failure mode caught by hand during the v0.5 release: src/server.ts
    // carried a hardcoded "0.2.0" while package.json said 0.5.0, so the server
    // would have advertised the wrong version to every client.
    expect(init.result?.serverInfo?.version).toBe(pkg.version);
    expect(init.result?.serverInfo?.title).toBe("PARA Vault");
    expect(init.result?.serverInfo?.websiteUrl).toBe(pkg.homepage);
    await close();
  });

  it("lists all registered tools through tools/list", async () => {
    const { request, close } = await connectClient();
    const res = await request("tools/list", {});
    const names = (res.result?.tools ?? []).map((t: { name: string }) => t.name);

    expect(names.sort()).toEqual([
      "capture",
      "daily_review_status",
      "edit_section",
      "find_project",
      "log_work",
      "next_action",
      "patch_note",
      "read_note",
      "update_frontmatter",
    ]);
    await close();
  });

  it("exposes find_project's input schema as JSON Schema through tools/list", async () => {
    const { request, close } = await connectClient();
    const res = await request("tools/list", {});
    const findProject = (res.result?.tools ?? []).find(
      (t: { name: string }) => t.name === "find_project",
    );

    expect(findProject.inputSchema.type).toBe("object");
    expect(Object.keys(findProject.inputSchema.properties).sort()).toEqual([
      "area",
      "limit",
      "order",
      "query",
      "sort",
      "stale_days",
      "status",
      "updated_since",
    ]);
    await close();
  });

  it("tools/list output is stable", async () => {
    const { request, close } = await connectClient();
    const res = await request("tools/list", {});
    await expect(JSON.stringify(res.result, null, 2) + "\n").toMatchFileSnapshot(
      "__snapshots__/tools-list.json",
    );
    await close();
  });

  it("dispatches tools/call to the find_project handler", async () => {
    const { request, close } = await connectClient();
    const res = await request("tools/call", {
      name: "find_project",
      arguments: { query: "Sample" },
    });
    const payload = JSON.parse(res.result?.content[0].text);

    expect(Array.isArray(payload.projects)).toBe(true);
    expect(payload.projects.length).toBeGreaterThan(0);
    expect(payload.projects.every((p: { name: string }) => p.name.includes("Sample"))).toBe(true);
    expect(payload.parseFailures).toEqual([]);
    await close();
  });
});

describe("unknown parameters over tools/call", () => {
  const NOTE = "1-Projects/Sample Active/_project.md";
  const STALE = `sha256:${"0".repeat(64)}`;
  const VALID_CALLS: Record<string, Record<string, unknown>> = {
    find_project: { query: "Sample" },
    next_action: { project: "Sample Active" },
    capture: { content: "an idea" },
    log_work: { content: "some work" },
    daily_review_status: { include_body: true },
    read_note: { path: NOTE },
    update_frontmatter: { path: NOTE, set: { status: "waiting" } },
    edit_section: { path: NOTE, heading: "Tasks", mode: "append", content: "- [ ] Next" },
    patch_note: { path: NOTE, find: "Implement the thing", replace: "Ship the thing" },
  };

  let vault: { path: string; cleanup: () => void };
  let client: Awaited<ReturnType<typeof connectClient>>;
  beforeEach(async () => {
    vault = makeTmpVault();
    client = await connectClient({ vaultPath: vault.path });
  });
  afterEach(async () => {
    await client.close();
    vault.cleanup();
  });

  const call = async (name: string, args: Record<string, unknown>) =>
    (await client.request("tools/call", { name, arguments: args })).result;

  const vaultFiles = () =>
    Object.fromEntries(
      readdirSync(vault.path, { recursive: true, withFileTypes: true })
        .filter((entry) => entry.isFile())
        .map((entry) => path.join(entry.parentPath, entry.name))
        .map((file) => [path.relative(vault.path, file), readFileSync(file, "utf8")]),
    );

  async function expectRefused(name: string, args: Record<string, unknown>, parameter: string) {
    const before = vaultFiles();
    const result = await call(name, args);
    expect(result?.isError).toBe(true);
    expect(result?.content[0].text).toContain(`Unrecognized key: "${parameter}"`);
    expect(vaultFiles()).toEqual(before);
  }

  it("covers every tool and publishes each input schema as closed", async () => {
    const tools: { name: string; inputSchema: { additionalProperties?: unknown } }[] =
      (await client.request("tools/list", {})).result?.tools;
    expect(tools.map((tool) => tool.name).sort()).toEqual(Object.keys(VALID_CALLS).sort());
    for (const tool of tools) {
      expect(tool.inputSchema.additionalProperties, tool.name).toBe(false);
    }
  });

  it.each(Object.keys(VALID_CALLS))("%s refuses an unknown parameter and names it", async (name) => {
    await expectRefused(name, { ...VALID_CALLS[name], notAParameter: "x" }, "notAParameter");
  });

  it.each(Object.keys(VALID_CALLS))("%s accepts the same call without it", async (name) => {
    expect((await call(name, VALID_CALLS[name]!))?.isError).toBeFalsy();
  });

  it.each(["update_frontmatter", "edit_section", "patch_note"])(
    "%s refuses expectedVersion and leaves the note unchanged",
    async (name) => {
      await expectRefused(name, { ...VALID_CALLS[name], expectedVersion: STALE }, "expectedVersion");
    },
  );

  it("update_frontmatter refuses remove in place of delete", async () => {
    await expectRefused("update_frontmatter", { path: NOTE, remove: ["status"] }, "remove");
  });
});

describe("notes that are not valid UTF-8 over tools/call", () => {
  const NOTE = "1-Projects/Example Project/_project.md";
  const TEXT = "---\nstatus: active\n---\n\nCaf\u00e9\n\n## Log\n- one\n";
  const EDITS: Record<string, Record<string, unknown>> = {
    update_frontmatter: { path: NOTE, set: { status: "waiting" } },
    edit_section: { path: NOTE, heading: "Log", mode: "append", content: "- two" },
    patch_note: { path: NOTE, find: "- one", replace: "- two" },
  };
  const EDITED: Record<string, string> = {
    update_frontmatter: TEXT.replace("active", "waiting"),
    edit_section: `${TEXT}- two\n`,
    patch_note: TEXT.replace("- one", "- two"),
  };
  const DAILY_TEXT = "# Today\n\nCaf\u00e9\n\n## Work Log\n\n- one\n\n## Captures\n\n- idea\n";
  const DAILY_EDITED: Record<string, string> = {
    capture: DAILY_TEXT.replace("- idea", "- two\n- idea"),
    log_work: DAILY_TEXT.replace("- one", "- one\n- two"),
  };

  let vault: { path: string; cleanup: () => void };
  let client: Awaited<ReturnType<typeof connectClient>>;
  beforeEach(async () => {
    vault = makeTmpVault();
    client = await connectClient({ vaultPath: vault.path });
  });
  afterEach(async () => {
    await client.close();
    vault.cleanup();
  });

  const dailyPath = () => toVaultRelative(vault.path, dailyNotePath(vault.path, new Date(), DEFAULT_CONFIG));

  function saveNote(relativePath: string, bytes: Buffer): string {
    const file = path.join(vault.path, relativePath);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, bytes);
    return file;
  }

  async function expectRefused(name: string, args: Record<string, unknown>, notePath: string, bytes: Buffer) {
    const file = saveNote(notePath, bytes);
    const { result } = await client.request("tools/call", { name, arguments: args });
    expect(result?.isError).toBe(true);
    expect(result?.structuredContent).toEqual({
      ok: false,
      reason: "invalid_encoding",
      message: `Note is not valid UTF-8, so editing it would change other bytes: ${notePath}. Convert the note to UTF-8 and retry.`,
      path: notePath,
    });
    expect(JSON.parse(result?.content[0].text)).toEqual(result?.structuredContent);
    expect(readFileSync(file).equals(bytes)).toBe(true);
    expect(readdirSync(path.dirname(file))).toEqual([path.basename(file)]);
  }

  it.each(Object.keys(EDITS))("%s refuses the note and leaves its bytes unchanged", async (name) => {
    await expectRefused(name, EDITS[name]!, NOTE, Buffer.from(TEXT, "latin1"));
  });

  it.each(Object.keys(EDITS))("%s refuses it before comparing expected_version", async (name) => {
    const args = { ...EDITS[name], expected_version: `sha256:${"0".repeat(64)}` };
    await expectRefused(name, args, NOTE, Buffer.from(TEXT, "latin1"));
  });

  it.each(Object.keys(EDITS))("%s still edits a UTF-8 note with a byte order mark", async (name) => {
    const file = saveNote(NOTE, Buffer.from(`\uFEFF${TEXT}`, "utf8"));
    const { result } = await client.request("tools/call", { name, arguments: EDITS[name] });
    expect(result?.structuredContent?.ok).toBe(true);
    expect(readFileSync(file, "utf8")).toBe(`\uFEFF${EDITED[name]}`);
  });

  it.each(Object.keys(DAILY_EDITED))("%s refuses today's note and leaves its bytes unchanged", async (name) => {
    await expectRefused(name, { content: "two" }, dailyPath(), Buffer.from(DAILY_TEXT, "latin1"));
  });

  it.each(Object.keys(DAILY_EDITED))("%s still edits a daily note with a byte order mark", async (name) => {
    const file = saveNote(dailyPath(), Buffer.from(`\uFEFF${DAILY_TEXT}`, "utf8"));
    const { result } = await client.request("tools/call", { name, arguments: { content: "two" } });
    expect(result?.structuredContent?.ok).toBe(true);
    expect(readFileSync(file, "utf8")).toBe(`\uFEFF${DAILY_EDITED[name]}`);
  });

  it.each([...Object.keys(EDITS), ...Object.keys(DAILY_EDITED)])(
    "%s still edits a UTF-8 note that already holds a replacement character",
    async (name) => {
      const withReplacement = (text: string) => text.replace("Caf\u00e9", "Caf\uFFFD");
      const daily = name in DAILY_EDITED;
      const file = saveNote(daily ? dailyPath() : NOTE, Buffer.from(withReplacement(daily ? DAILY_TEXT : TEXT), "utf8"));
      const { result } = await client.request("tools/call", {
        name,
        arguments: EDITS[name] ?? { content: "two" },
      });
      expect(result?.structuredContent?.ok).toBe(true);
      expect(readFileSync(file, "utf8")).toBe(withReplacement((daily ? DAILY_EDITED : EDITED)[name]!));
    },
  );
});

describe("expected_version over tools/call", () => {
  const NOTE = "1-Projects/Example Project/_project.md";
  const TEXT = "---\nstatus: active\n---\n\nCaf\u00e9\n\n## Log\n- one\n";
  const EDITS: Record<string, Record<string, unknown>> = {
    update_frontmatter: { path: NOTE, set: { status: "waiting" } },
    edit_section: { path: NOTE, heading: "Log", mode: "append", content: "- two" },
    patch_note: { path: NOTE, find: "- one", replace: "- two" },
  };
  const EDITED: Record<string, string> = {
    update_frontmatter: TEXT.replace("active", "waiting"),
    edit_section: `${TEXT}- two\n`,
    patch_note: TEXT.replace("- one", "- two"),
  };
  const TOOLS = Object.keys(EDITS);
  const HEX = createHash("sha256").update(TEXT).digest("hex");
  const MALFORMED: Record<string, string> = {
    "an empty string": "",
    "a hash without sha256:": HEX,
    "an uppercase hash": `sha256:${HEX.toUpperCase()}`,
    garbage: "garbage",
    "a hash that is too short": `sha256:${HEX.slice(1)}`,
    "a hash that is too long": `sha256:${HEX}0`,
    "a hash with a trailing newline": `sha256:${HEX}\n`,
    "a hash with a leading space": ` sha256:${HEX}`,
    "an uppercase prefix": `SHA256:${HEX}`,
    "another algorithm": `sha512:${HEX}`,
    "letters that are not hex": `sha256:${"g".repeat(64)}`,
    "digits that are not ASCII": `sha256:${"\u0661".repeat(64)}`,
  };

  let vault: { path: string; cleanup: () => void };
  let client: Awaited<ReturnType<typeof connectClient>>;
  let file: string;
  beforeEach(async () => {
    vault = makeTmpVault();
    file = path.join(vault.path, NOTE);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, TEXT);
    client = await connectClient({ vaultPath: vault.path });
  });
  afterEach(async () => {
    await client.close();
    vault.cleanup();
  });

  const call = async (name: string, args: Record<string, unknown>) =>
    (await client.request("tools/call", { name, arguments: { ...EDITS[name], ...args } })).result;

  function expectMalformed(result: JsonRpcResult["result"]) {
    expect(result?.isError).toBe(true);
    expect(result?.structuredContent).toEqual({
      ok: false,
      reason: "invalid_input",
      message:
        "expected_version must be `sha256:` followed by 64 lowercase hex digits, the format of the version that read_note returns.",
    });
    expect(JSON.parse(result?.content[0].text)).toEqual(result?.structuredContent);
  }

  describe.each(TOOLS)("%s", (name) => {
    it.each(Object.keys(MALFORMED))("refuses %s as invalid_input and leaves the note unchanged", async (label) => {
      expectMalformed(await call(name, { expected_version: MALFORMED[label] }));
      expect(readFileSync(file, "utf8")).toBe(TEXT);
      expect(readdirSync(path.dirname(file))).toEqual([path.basename(file)]);
    });

    it("refuses a malformed version before it looks at the note", async () => {
      expectMalformed(await call(name, { path: "1-Projects/Example Project/missing.md", expected_version: "garbage" }));
      expectMalformed(await call(name, { path: "../outside.md", expected_version: "garbage" }));
      const latin1 = Buffer.from(TEXT, "latin1");
      writeFileSync(file, latin1);
      expectMalformed(await call(name, { expected_version: "garbage" }));
      expect(readFileSync(file).equals(latin1)).toBe(true);
    });

    it("refuses a well-formed version that does not match as version_conflict", async () => {
      const result = await call(name, { expected_version: `sha256:${"0".repeat(64)}` });
      expect(result?.isError).toBe(true);
      expect(result?.structuredContent).toEqual({
        ok: false,
        reason: "version_conflict",
        message: `Note changed since it was read. Current version is sha256:${HEX}. Re-read the note and retry with that version.`,
        path: NOTE,
        version: `sha256:${HEX}`,
      });
      expect(readFileSync(file, "utf8")).toBe(TEXT);
    });

    it.each([
      ["the current version", { expected_version: `sha256:${HEX}` }],
      ["no expected_version", {}],
    ])("writes with %s", async (_label, args) => {
      expect((await call(name, args))?.structuredContent?.ok).toBe(true);
      expect(readFileSync(file, "utf8")).toBe(EDITED[name]);
    });
  });
});

describe("capture and log_work receipts over tools/call", () => {
  let vault: { path: string; cleanup: () => void } | undefined;
  afterEach(() => vault?.cleanup());

  function relativeDailyPath(vaultPath: string): string {
    return path
      .relative(vaultPath, dailyNotePath(vaultPath, new Date(), DEFAULT_CONFIG))
      .split(path.sep)
      .join("/");
  }

  it("returns a structured capture receipt and matching JSON text", async () => {
    vault = makeTmpVault();
    const { request, close } = await connectClient({ vaultPath: vault.path });
    const res = await request("tools/call", {
      name: "capture",
      arguments: { content: "wire capture" },
    });
    expect(res.result?.isError).toBeFalsy();
    const receipt = res.result?.structuredContent;
    expect(receipt).toEqual(JSON.parse(res.result?.content[0].text));
    expect(WRITE_TOOL_OUTPUT_SCHEMA.parse(receipt)).toMatchObject({
      ok: true,
      path: relativeDailyPath(vault.path),
      section: "Captures",
      position: "prepend",
      line: "- wire capture",
      createdDailyNote: true,
    });
    expect(receipt).not.toHaveProperty("result");
    expect(readFileSync(dailyNotePath(vault.path, new Date(), DEFAULT_CONFIG), "utf8")).toContain(
      "- wire capture",
    );
    await close();
  });

  it("reports createdDailyNote false on a second capture", async () => {
    vault = makeTmpVault();
    const { request, close } = await connectClient({ vaultPath: vault.path });
    await request("tools/call", { name: "capture", arguments: { content: "first" } });
    const res = await request("tools/call", { name: "capture", arguments: { content: "second" } });
    expect(res.result?.structuredContent?.createdDailyNote).toBe(false);
    await close();
  });

  it("returns a structured log_work receipt", async () => {
    vault = makeTmpVault();
    const { request, close } = await connectClient({ vaultPath: vault.path });
    const res = await request("tools/call", {
      name: "log_work",
      arguments: { content: "wire log" },
    });
    expect(WRITE_TOOL_OUTPUT_SCHEMA.parse(res.result?.structuredContent)).toMatchObject({
      ok: true,
      section: "Work Log",
      position: "append",
      line: "- wire log",
      createdDailyNote: true,
    });
    expect(JSON.parse(res.result?.content[0].text)).toEqual(res.result?.structuredContent);
    await close();
  });

  it("returns isError and a structured too_large refusal without writing", async () => {
    vault = makeTmpVault();
    const { request, close } = await connectClient({ vaultPath: vault.path });
    const res = await request("tools/call", {
      name: "capture",
      arguments: { content: "x".repeat(9000) },
    });
    expect(res.result?.isError).toBe(true);
    const refusal = res.result?.structuredContent;
    expect(refusal).toEqual(JSON.parse(res.result?.content[0].text));
    expect(WRITE_TOOL_OUTPUT_SCHEMA.parse(refusal)).toMatchObject({
      ok: false,
      reason: "too_large",
      limitBytes: 8192,
    });
    expect(existsSync(dailyNotePath(vault.path, new Date(), DEFAULT_CONFIG))).toBe(false);
    await close();
  });

  it("refuses a capture without an absolute path when the daily note cannot be created", async () => {
    vault = makeTmpVault();
    const note = dailyNotePath(vault.path, new Date(), DEFAULT_CONFIG);
    const inbox = path.dirname(path.dirname(note));
    mkdirSync(inbox);
    chmodSync(inbox, 0o555);
    const { request, close } = await connectClient({ vaultPath: vault.path });
    try {
      const res = await request("tools/call", { name: "capture", arguments: { content: "blocked" } });
      expect(res.result?.isError).toBe(true);
      expect(JSON.stringify(res)).not.toContain(vault.path);
      const refusal = WRITE_TOOL_OUTPUT_SCHEMA.parse(res.result?.structuredContent);
      expect(refusal).toEqual({
        ok: false,
        reason: "write_failed",
        message: "Write failed: EACCES",
        path: relativeDailyPath(vault.path),
      });
      expect(JSON.parse(res.result?.content[0].text)).toEqual(refusal);
    } finally {
      chmodSync(inbox, 0o755);
      await close();
    }
  });

  it("refuses a capture without an absolute path and keeps an existing note when its write fails", async () => {
    vault = makeTmpVault();
    const note = dailyNotePath(vault.path, new Date(), DEFAULT_CONFIG);
    const folder = path.dirname(note);
    const before = "# Today\n\n## Captures\n\n- kept\n";
    mkdirSync(folder, { recursive: true });
    writeFileSync(note, before);
    chmodSync(folder, 0o555);
    const { request, close } = await connectClient({ vaultPath: vault.path });
    try {
      const res = await request("tools/call", { name: "capture", arguments: { content: "blocked" } });
      expect(res.result?.isError).toBe(true);
      expect(JSON.stringify(res)).not.toContain(vault.path);
      expect(WRITE_TOOL_OUTPUT_SCHEMA.parse(res.result?.structuredContent)).toMatchObject({
        ok: false,
        reason: "write_failed",
        message: "Write failed: EACCES",
        path: relativeDailyPath(vault.path),
      });
      expect(readFileSync(note, "utf8")).toBe(before);
      expect(readdirSync(folder)).toEqual([path.basename(note)]);
    } finally {
      chmodSync(folder, 0o755);
      await close();
    }
  });

  it("refuses a log_work without an absolute path when the daily note cannot be created", async () => {
    vault = makeTmpVault();
    const inbox = path.join(vault.path, DEFAULT_CONFIG.inboxFolder);
    mkdirSync(inbox);
    chmodSync(inbox, 0o555);
    const { request, close } = await connectClient({ vaultPath: vault.path });
    try {
      const res = await request("tools/call", { name: "log_work", arguments: { content: "blocked" } });
      expect(res.result?.isError).toBe(true);
      expect(JSON.stringify(res)).not.toContain(vault.path);
      expect(WRITE_TOOL_OUTPUT_SCHEMA.parse(res.result?.structuredContent)).toEqual({
        ok: false,
        reason: "write_failed",
        message: "Write failed: EACCES",
        path: relativeDailyPath(vault.path),
      });
    } finally {
      chmodSync(inbox, 0o755);
      await close();
    }
  });

  it("refuses a log_work without an absolute path and keeps an existing note when its write fails", async () => {
    vault = makeTmpVault();
    const note = dailyNotePath(vault.path, new Date(), DEFAULT_CONFIG);
    const folder = path.dirname(note);
    const before = "# Today\n\n## Work Log\n\n- kept\n";
    mkdirSync(folder, { recursive: true });
    writeFileSync(note, before);
    chmodSync(folder, 0o555);
    const { request, close } = await connectClient({ vaultPath: vault.path });
    try {
      const res = await request("tools/call", { name: "log_work", arguments: { content: "blocked" } });
      expect(res.result?.isError).toBe(true);
      expect(JSON.stringify(res)).not.toContain(vault.path);
      const refusal = WRITE_TOOL_OUTPUT_SCHEMA.parse(res.result?.structuredContent);
      expect(refusal).toEqual({
        ok: false,
        reason: "write_failed",
        message: "Write failed: EACCES",
        path: relativeDailyPath(vault.path),
      });
      expect(JSON.parse(res.result?.content[0].text)).toEqual(refusal);
      expect(readFileSync(note, "utf8")).toBe(before);
      expect(readdirSync(folder)).toEqual([path.basename(note)]);
    } finally {
      chmodSync(folder, 0o755);
      await close();
    }
  });

  it.skipIf(process.getuid?.() === 0).each(["capture", "log_work"] as const)(
    "refuses %s with unreadable when today's note cannot be read, and leaves it unchanged",
    async (name) => {
      vault = makeTmpVault();
      const note = dailyNotePath(vault.path, new Date(), DEFAULT_CONFIG);
      const folder = path.dirname(note);
      const before = Buffer.from("# Today\n\n## Captures\n\n- kept\n\n## Work Log\n\n- kept\n");
      mkdirSync(folder, { recursive: true });
      writeFileSync(note, before);
      chmodSync(note, 0o000);
      const { request, close } = await connectClient({ vaultPath: vault.path });
      try {
        const res = await request("tools/call", { name, arguments: { content: "blocked" } });
        expect(res.result?.isError).toBe(true);
        expect(JSON.stringify(res)).not.toContain(vault.path);
        const refusal = WRITE_TOOL_OUTPUT_SCHEMA.parse(res.result?.structuredContent);
        expect(refusal).toEqual({
          ok: false,
          reason: "unreadable",
          message: `Note is unreadable: ${relativeDailyPath(vault.path)}`,
          path: relativeDailyPath(vault.path),
        });
        expect(JSON.parse(res.result?.content[0].text)).toEqual(refusal);
      } finally {
        chmodSync(note, 0o644);
        await close();
      }
      expect(readFileSync(note).equals(before)).toBe(true);
      expect(readdirSync(folder)).toEqual([path.basename(note)]);
    },
  );

  it.skipIf(process.getuid?.() === 0).each(["capture", "log_work"] as const)(
    "refuses %s with unreadable when the daily folder cannot be read, and leaves the note unchanged",
    async (name) => {
      vault = makeTmpVault();
      const note = dailyNotePath(vault.path, new Date(), DEFAULT_CONFIG);
      const folder = path.dirname(note);
      const before = Buffer.from("# Today\n\n## Captures\n\n- kept\n\n## Work Log\n\n- kept\n");
      mkdirSync(folder, { recursive: true });
      writeFileSync(note, before);
      chmodSync(folder, 0o000);
      const { request, close } = await connectClient({ vaultPath: vault.path });
      try {
        const res = await request("tools/call", { name, arguments: { content: "blocked" } });
        expect(res.result?.isError).toBe(true);
        expect(JSON.stringify(res)).not.toContain(vault.path);
        const refusal = WRITE_TOOL_OUTPUT_SCHEMA.parse(res.result?.structuredContent);
        expect(refusal).toEqual({
          ok: false,
          reason: "unreadable",
          message: `Note is unreadable: ${relativeDailyPath(vault.path)}`,
          path: relativeDailyPath(vault.path),
        });
        expect(JSON.parse(res.result?.content[0].text)).toEqual(refusal);
      } finally {
        chmodSync(folder, 0o755);
        await close();
      }
      expect(readFileSync(note).equals(before)).toBe(true);
      expect(readdirSync(folder)).toEqual([path.basename(note)]);
    },
  );

  it.skipIf(process.getuid?.() === 0).each(["capture", "log_work"] as const)(
    "refuses %s with unreadable when the daily folder cannot be read and today's note is missing",
    async (name) => {
      vault = makeTmpVault();
      const note = dailyNotePath(vault.path, new Date(), DEFAULT_CONFIG);
      const folder = path.dirname(note);
      mkdirSync(folder, { recursive: true });
      chmodSync(folder, 0o000);
      const { request, close } = await connectClient({ vaultPath: vault.path });
      try {
        const res = await request("tools/call", { name, arguments: { content: "blocked" } });
        expect(res.result?.isError).toBe(true);
        expect(JSON.stringify(res)).not.toContain(vault.path);
        const refusal = WRITE_TOOL_OUTPUT_SCHEMA.parse(res.result?.structuredContent);
        expect(refusal).toEqual({
          ok: false,
          reason: "unreadable",
          message: `Note is unreadable: ${relativeDailyPath(vault.path)}`,
          path: relativeDailyPath(vault.path),
        });
        expect(JSON.parse(res.result?.content[0].text)).toEqual(refusal);
      } finally {
        chmodSync(folder, 0o755);
        await close();
      }
      expect(existsSync(note)).toBe(false);
      expect(readdirSync(folder)).toEqual([]);
    },
  );

  it.each(["capture", "log_work"] as const)(
    "still creates today's note for %s when it is missing from a readable folder",
    async (name) => {
      vault = makeTmpVault();
      const note = dailyNotePath(vault.path, new Date(), DEFAULT_CONFIG);
      const { request, close } = await connectClient({ vaultPath: vault.path });
      try {
        const res = await request("tools/call", { name, arguments: { content: "created" } });
        expect(res.result?.isError).toBeFalsy();
        expect(WRITE_TOOL_OUTPUT_SCHEMA.parse(res.result?.structuredContent)).toMatchObject({
          ok: true,
          createdDailyNote: true,
          path: relativeDailyPath(vault.path),
        });
        expect(readFileSync(note, "utf8")).toContain("- created");
      } finally {
        await close();
      }
    },
  );

  it("advertises outputSchema on receipt tools and readOnlyHint on read_note", async () => {
    const { request, close } = await connectClient();
    const res = await request("tools/list", {});
    const tools = res.result?.tools ?? [];
    for (const tool of tools) {
      if (tool.name === "capture" || tool.name === "log_work") {
        expect(tool.outputSchema).toBeDefined();
        expect(tool.annotations).toBeUndefined();
      } else if (tool.name === "read_note") {
        expect(tool.outputSchema).toBeDefined();
        expect(tool.annotations?.readOnlyHint).toBe(true);
      } else if (["update_frontmatter", "edit_section", "patch_note"].includes(tool.name)) {
        expect(tool.outputSchema).toBeDefined();
        expect(tool.annotations?.readOnlyHint).toBe(false);
        expect(tool.annotations?.destructiveHint).toBe(true);
      } else if (tool.name === "next_action") {
        expect(tool.outputSchema).toBeDefined();
      } else {
        expect(tool.outputSchema).toBeUndefined();
      }
    }
    await close();
  });
});

describe("daily_review_status read failures over tools/call", () => {
  let vault: { path: string; cleanup: () => void } | undefined;
  afterEach(() => vault?.cleanup());

  it("reports an unreadable daily note without an absolute path", async () => {
    vault = makeTmpVault();
    const note = dailyNotePath(vault.path, new Date(), DEFAULT_CONFIG);
    mkdirSync(path.dirname(note), { recursive: true });
    writeFileSync(note, "# Today\n");
    chmodSync(note, 0o000);
    const { request, close } = await connectClient({ vaultPath: vault.path });
    const res = await request("tools/call", {
      name: "daily_review_status",
      arguments: { include_body: true },
    });
    expect(JSON.stringify(res)).not.toContain(vault.path);
    const status = JSON.parse(res.result?.content[0].text);
    const message = `Note is unreadable: 0-Inbox/Daily/${path.basename(note)} (EACCES)`;
    expect(status.dailyNoteExists).toBe(true);
    expect(status.dailyNoteError).toBe(message);
    expect(status.dailyNoteBody).toEqual({ content: "", truncated: false, totalBytes: 0, error: message });
    await close();
  });

  it("reports an unreadable previous daily note without an absolute path", async () => {
    vault = makeTmpVault();
    const note = path.join(vault.path, DEFAULT_CONFIG.dailyNotesFolder, "2020-01-01.md");
    mkdirSync(path.dirname(note), { recursive: true });
    writeFileSync(note, "# Earlier\n");
    chmodSync(note, 0o000);
    const { request, close } = await connectClient({ vaultPath: vault.path });
    const res = await request("tools/call", {
      name: "daily_review_status",
      arguments: { include_previous_body: true },
    });
    expect(JSON.stringify(res)).not.toContain(vault.path);
    const status = JSON.parse(res.result?.content[0].text);
    expect(status.previousDailyNotePath).toBe("0-Inbox/Daily/2020-01-01.md");
    expect(status.previousDailyNoteBody).toEqual({
      content: "",
      truncated: false,
      totalBytes: 0,
      error: "EACCES",
    });
    await close();
  });

  it("reports an unreadable conventions file without an absolute path", async () => {
    vault = makeTmpVault();
    const file = path.join(vault.path, "_system", "PARA-conventions.md");
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, "## Daily review\n");
    chmodSync(file, 0o000);
    const { request, close } = await connectClient({ vaultPath: vault.path });
    const res = await request("tools/call", {
      name: "daily_review_status",
      arguments: { include_conventions_body: true },
    });
    expect(JSON.stringify(res)).not.toContain(vault.path);
    const status = JSON.parse(res.result?.content[0].text);
    expect(status.conventionsBody).toEqual({ content: "", truncated: false, totalBytes: 0, error: "EACCES" });
    await close();
  });
});

describe("project tools over tools/call", () => {
  let vault: { path: string; cleanup: () => void };
  beforeEach(() => (vault = makeTmpVault()));
  afterEach(() => vault.cleanup());

  function writeProject(folder: string, content: string): string {
    const file = path.join(vault.path, folder, "_project.md");
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, content);
    return file;
  }

  it.each([
    ["1-Projects", "1-Projects"],
    ["Work/Projects", "Work/Projects"],
    ["./Work//Projects/", "Work/Projects"],
  ])(
    "find_project paths under %s are vault-relative and lead read_note to the project note",
    async (projectsFolder, folder) => {
      writeProject(`${projectsFolder}/Example Project`, "---\nstatus: active\n---\n");
      writeProject(`${projectsFolder}/Broken Project`, "---\nstatus: [unclosed\n---\n");
      const { request, close } = await connectClient({
        vaultPath: vault.path,
        config: { ...DEFAULT_CONFIG, projectsFolder },
      });
      const res = await request("tools/call", { name: "find_project", arguments: {} });
      expect(JSON.stringify(res)).not.toContain(vault.path);
      const { projects, parseFailures } = JSON.parse(res.result?.content[0].text);
      expect(projects.map((p: { path: string }) => p.path)).toContain(`${folder}/Example Project`);
      expect(parseFailures.map((p: { path: string }) => p.path)).toEqual([`${folder}/Broken Project`]);

      for (const project of [`${folder}/Example Project`, parseFailures[0].path]) {
        const read = await request("tools/call", {
          name: "read_note",
          arguments: { path: `${project}/_project.md` },
        });
        expect(read.result?.isError).toBeFalsy();
        expect(read.result?.structuredContent.path).toBe(`${project}/_project.md`);
      }
      await close();
    },
  );

  it("find_project's description says how to get from path to the note", async () => {
    const { request, close } = await connectClient();
    const { result } = await request("tools/list", {});
    const tool = result?.tools.find((t: { name: string }) => t.name === "find_project");
    expect(tool.description).toContain("vault-relative");
    expect(tool.description).toContain("`<path>/_project.md`");
    await close();
  });

  it("find_project gives the error code, and no absolute path, for an unreadable _project.md", async () => {
    chmodSync(writeProject("1-Projects/Locked Project", "---\nstatus: active\n---\n"), 0o000);
    const { request, close } = await connectClient({ vaultPath: vault.path });
    const res = await request("tools/call", { name: "find_project", arguments: {} });
    expect(res.result?.isError).toBeFalsy();
    expect(JSON.stringify(res)).not.toContain(vault.path);
    const { projects, parseFailures } = JSON.parse(res.result?.content[0].text);
    expect(projects.find((p: { name: string }) => p.name === "Locked Project")).toEqual({
      name: "Locked Project",
      path: "1-Projects/Locked Project",
      hasProjectFile: true,
      tags: [],
      readError: "EACCES",
    });
    expect(parseFailures).toEqual([
      { name: "Locked Project", path: "1-Projects/Locked Project", error: "EACCES" },
    ]);
    await close();
  });

  it.each([
    ["find_project", {}],
    ["next_action", {}],
    ["next_action", { project: "Sample Active" }],
  ])("%s %o fails without an absolute path when the projects folder is unreadable", async (name, args) => {
    const folder = path.join(vault.path, "1-Projects");
    chmodSync(folder, 0o000);
    const { request, close } = await connectClient({ vaultPath: vault.path });
    try {
      const res = await request("tools/call", { name, arguments: args });
      expect(JSON.stringify(res)).not.toContain(vault.path);
      expect(res.result).toMatchObject({
        isError: true,
        content: [{ type: "text", text: "Projects folder is unreadable: 1-Projects (EACCES)" }],
      });
    } finally {
      chmodSync(folder, 0o755);
      await close();
    }
  });

  it.each([
    ["./Work//Projects/", "Work/Projects"],
    ["OUTSIDE/1-Projects", "1-Projects"],
    [".", "."],
  ])("names the vault-relative folder when projects-folder is %s and unreadable", async (setting, folder) => {
    const outside = path.join("../".repeat(20), vault.path);
    const projectsFolder = setting.replace("OUTSIDE", outside);
    const absolute = path.join(vault.path, folder);
    mkdirSync(absolute, { recursive: true });
    chmodSync(absolute, 0o000);
    const { request, close } = await connectClient({
      vaultPath: vault.path,
      config: { ...DEFAULT_CONFIG, projectsFolder },
    });
    try {
      for (const name of ["find_project", "next_action"]) {
        const res = await request("tools/call", { name, arguments: {} });
        expect(res.result).toMatchObject({
          isError: true,
          content: [{ type: "text", text: `Projects folder is unreadable: ${folder} (EACCES)` }],
        });
      }
    } finally {
      chmodSync(absolute, 0o755);
      await close();
    }
  });

  it.each(["find_project", "next_action"])(
    "%s fails without an absolute path when the projects folder is a file",
    async (name) => {
      rmSync(path.join(vault.path, "1-Projects"), { recursive: true });
      writeFileSync(path.join(vault.path, "1-Projects"), "");
      const { request, close } = await connectClient({ vaultPath: vault.path });
      const res = await request("tools/call", { name, arguments: {} });
      expect(JSON.stringify(res)).not.toContain(vault.path);
      expect(res.result).toMatchObject({
        isError: true,
        content: [{ type: "text", text: "Projects folder is unreadable: 1-Projects (ENOTDIR)" }],
      });
      await close();
    },
  );

  it("next_action reads a named project and lists every project", async () => {
    const { request, close } = await connectClient({ vaultPath: vault.path });
    const named = await request("tools/call", {
      name: "next_action",
      arguments: { project: "sample waiting" },
    });
    expect(JSON.parse(named.result?.content[0].text)).toEqual({
      name: "Sample Waiting",
      nextAction: "Follow up with legal",
    });
    const all = await request("tools/call", { name: "next_action", arguments: {} });
    expect(JSON.parse(all.result?.content[0].text).projects).toEqual(
      expect.arrayContaining([
        { name: "Bare Project", nextAction: null },
        { name: "Sample Active", status: "active", nextAction: "Write the failing test" },
        { name: "Sample Waiting", status: "waiting", nextAction: "Follow up with legal" },
      ]),
    );
    await close();
  });
});

describe("MCP server with the bundled skills attached", () => {
  const SKILL_URI = "skill://daily-review/SKILL.md";

  it("advertises the skills extension", async () => {
    const { init, close } = await connectClient({ skills: await loadBundledSkills() });

    expect(init.result?.capabilities?.extensions).toHaveProperty(["io.modelcontextprotocol/skills"]);
    expect(init.result?.capabilities?.resources).toBeDefined();
    await close();
  });

  it("instructions point at the skill", async () => {
    const { init, close } = await connectClient({ skills: await loadBundledSkills() });

    expect(init.result?.instructions).toContain(SKILL_URI);
    await close();
  });

  it("skills/list returns one complete entry", async () => {
    const { request, close } = await connectClient({ skills: await loadBundledSkills() });
    const res = await request("skills/list", {});
    const skills = res.result?.skills;

    expect(skills).toHaveLength(1);
    expect(skills[0].uri).toBe(SKILL_URI);
    expect(skills[0].frontmatter.name).toBe("daily-review");
    expect(skills[0].resources.map((file: { uri: string }) => file.uri).sort()).toEqual([
      "skill://daily-review/SKILL.md",
      "skill://daily-review/references/response-fields.md",
    ]);
    for (const file of skills[0].resources) {
      expect(file.digest).toMatch(/^sha256:[0-9a-f]{64}$/);
      expect(file.size).toBeGreaterThan(0);
    }
    await close();
  });

  it("skills/get returns the skill by URI", async () => {
    const { request, close } = await connectClient({ skills: await loadBundledSkills() });
    const res = await request("skills/get", { uri: SKILL_URI });

    expect(res.error).toBeUndefined();
    expect(res.result?.skill.uri).toBe(SKILL_URI);
    expect(res.result?.skill.frontmatter.name).toBe("daily-review");
    await close();
  });

  it("skills/get with an unknown URI returns -32602", async () => {
    const { request, close } = await connectClient({ skills: await loadBundledSkills() });
    const res = await request("skills/get", { uri: "skill://nope/SKILL.md" });

    expect(res.error?.code).toBe(-32602);
    await close();
  });

  it("resources/read returns SKILL.md as text/markdown", async () => {
    const { request, close } = await connectClient({ skills: await loadBundledSkills() });
    const res = await request("resources/read", { uri: SKILL_URI });

    expect(res.result?.contents[0].mimeType).toBe("text/markdown");
    expect(res.result?.contents[0].text.startsWith("---\nname: daily-review")).toBe(true);
    await close();
  });

  it("tools/list is unchanged with skills attached", async () => {
    const { request, close } = await connectClient({ skills: await loadBundledSkills() });
    const res = await request("tools/list", {});
    await expect(JSON.stringify(res.result, null, 2) + "\n").toMatchFileSnapshot(
      "__snapshots__/tools-list.json",
    );
    await close();
  });
});
