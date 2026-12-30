/**
 * SPDX-FileCopyrightText: (c) 2026 Robert Tucker
 * SPDX-License-Identifier: MIT
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { readFileSync } from "node:fs";
import { InMemoryTransport, LATEST_PROTOCOL_VERSION } from "@modelcontextprotocol/server";
import type { JSONRPCMessage } from "@modelcontextprotocol/server";
import { AjvJsonSchemaValidator } from "@modelcontextprotocol/server/validators/ajv";
import { captureTool } from "../../src/tools/capture.js";
import { editSectionTool } from "../../src/tools/edit-section.js";
import { logWorkTool } from "../../src/tools/log-work.js";
import { nextActionTool } from "../../src/tools/next-action.js";
import { patchNoteTool } from "../../src/tools/patch-note.js";
import { readNoteTool } from "../../src/tools/read-note.js";
import { updateFrontmatterTool } from "../../src/tools/update-frontmatter.js";
import { buildServer } from "../../src/server.js";
import { DEFAULT_CONFIG } from "../../src/vault/config.js";
import { makeTmpVault } from "../helpers/tmp-vault.js";

interface JsonRpcResult {
  id: number;
  result?: Record<string, any>;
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
    clientInfo: { name: "receipt-contract-test", version: "0.0.0" },
  });
  await clientTransport.send({
    jsonrpc: "2.0",
    method: "notifications/initialized",
  } as JSONRPCMessage);
  return { request, close: () => clientTransport.close() };
}

const NOTE = "1-Projects/Sample Active/_project.md";
const MISSING = "1-Projects/Sample Active/missing.md";

const CALLS = {
  capture: {
    success: { content: "an idea" },
    refusal: { content: "x".repeat(9000) },
  },
  log_work: {
    success: { content: "some work" },
    refusal: { content: "x".repeat(9000) },
  },
  read_note: {
    success: { path: NOTE },
    refusal: { path: MISSING },
  },
  update_frontmatter: {
    success: { path: NOTE, set: { status: "waiting" } },
    refusal: { path: MISSING, set: { status: "waiting" } },
  },
  edit_section: {
    success: { path: NOTE, heading: "Log", mode: "append", content: "- x", create_if_missing: true },
    refusal: { path: MISSING, heading: "Log", mode: "append", content: "- x" },
  },
  patch_note: {
    success: { path: NOTE, find: "Implement the thing", replace: "Ship the thing" },
    refusal: { path: MISSING, find: "a", replace: "b" },
  },
  next_action: {
    success: { project: "Sample Active" },
    refusal: { project: "Nope" },
  },
} as const;

type ToolName = keyof typeof CALLS;

type ReasonsOf<Tool extends { handler: (...args: never[]) => Promise<{ structuredContent: object }> }> =
  Record<
    Extract<Awaited<ReturnType<Tool["handler"]>>["structuredContent"], { ok: false }>["reason"],
    true
  >;

// The types come from the handlers, so pnpm typecheck fails when a tool gains
// or loses a reason and this list, which the documentation is checked against,
// does not.
const REASONS: {
  capture: ReasonsOf<typeof captureTool>;
  log_work: ReasonsOf<typeof logWorkTool>;
  read_note: ReasonsOf<typeof readNoteTool>;
  update_frontmatter: ReasonsOf<typeof updateFrontmatterTool>;
  edit_section: ReasonsOf<typeof editSectionTool>;
  patch_note: ReasonsOf<typeof patchNoteTool>;
  next_action: ReasonsOf<typeof nextActionTool>;
} = {
  capture: {
    too_large: true,
    invalid_encoding: true,
    unreadable: true,
    heading_not_found: true,
    duplicate_heading: true,
    unsupported_edit: true,
    write_failed: true,
  },
  log_work: {
    too_large: true,
    invalid_encoding: true,
    unreadable: true,
    heading_not_found: true,
    duplicate_heading: true,
    unsupported_edit: true,
    write_failed: true,
  },
  read_note: { invalid_path: true, not_found: true, unreadable: true },
  update_frontmatter: {
    invalid_input: true,
    invalid_path: true,
    not_found: true,
    unreadable: true,
    invalid_encoding: true,
    write_failed: true,
    version_conflict: true,
    invalid_frontmatter: true,
    unsupported_edit: true,
  },
  edit_section: {
    invalid_input: true,
    invalid_path: true,
    not_found: true,
    unreadable: true,
    invalid_encoding: true,
    write_failed: true,
    version_conflict: true,
    heading_not_found: true,
    duplicate_heading: true,
  },
  patch_note: {
    invalid_input: true,
    invalid_path: true,
    not_found: true,
    unreadable: true,
    invalid_encoding: true,
    write_failed: true,
    version_conflict: true,
    match_not_found: true,
    multiple_matches: true,
    frontmatter_overlap: true,
  },
  next_action: { not_found: true, multiple_projects: true, unreadable: true },
};
type Receipt = Record<string, unknown>;
interface SchemaBranch {
  additionalProperties?: unknown;
  properties: Record<string, Record<string, unknown>>;
  required: string[];
}

interface PublishedTool {
  name: string;
  description: string;
  outputSchema: {
    oneOf?: SchemaBranch[];
    anyOf?: SchemaBranch[];
  };
}

function schemaBranches(tool: PublishedTool): SchemaBranch[] {
  return tool.outputSchema.oneOf ?? tool.outputSchema.anyOf ?? [];
}

function refusalBranch(tool: PublishedTool): SchemaBranch {
  const branch = schemaBranches(tool).find((item) => item.properties.reason !== undefined);
  if (branch === undefined) throw new Error(`${tool.name} publishes no refusal branch`);
  return branch;
}

interface Contract {
  tool: PublishedTool;
  success: Receipt;
  refusal: Receipt;
  accepts: (receipt: Receipt) => boolean;
}

const TOOL_NAMES = Object.keys(CALLS) as ToolName[];

describe("receipt contract published by tools/list", () => {
  let vault: { path: string; cleanup: () => void };
  let client: Awaited<ReturnType<typeof connectClient>>;
  const contracts = new Map<ToolName, Contract>();
  const contract = (name: ToolName) => contracts.get(name)!;

  beforeAll(async () => {
    vault = makeTmpVault();
    client = await connectClient(vault.path);
    const call = async (name: ToolName, args: object): Promise<Receipt> =>
      (await client.request("tools/call", { name, arguments: args })).result?.structuredContent;

    const listed = await client.request("tools/list", {});
    for (const name of TOOL_NAMES) {
      const tool: PublishedTool = listed.result?.tools.find((t: PublishedTool) => t.name === name);
      const validate = new AjvJsonSchemaValidator().getValidator(tool.outputSchema as never);
      contracts.set(name, {
        tool,
        success: await call(name, CALLS[name].success),
        refusal: await call(name, CALLS[name].refusal),
        accepts: (receipt) => validate(receipt).valid,
      });
    }
  });

  afterAll(async () => {
    await client.close();
    vault.cleanup();
  });

  it.each(TOOL_NAMES)("%s returns receipts that match its own schema", (name) => {
    const { success, refusal, accepts } = contract(name);
    if (name === "next_action") expect(success.name).toBe("Sample Active");
    else expect(success.ok).toBe(true);
    expect(refusal.ok).toBe(false);
    expect(accepts(success)).toBe(true);
    expect(accepts(refusal)).toBe(true);
  });

  it("next_action list success matches its own schema", async () => {
    const listed = (await client.request("tools/call", { name: "next_action", arguments: {} }))
      .result?.structuredContent as Receipt;
    expect(Array.isArray(listed.projects)).toBe(true);
    expect(contract("next_action").accepts(listed)).toBe(true);
  });

  it.each(TOOL_NAMES)("%s closes neither branch to new fields", (name) => {
    const branches = schemaBranches(contract(name).tool);
    expect(branches.length).toBeGreaterThanOrEqual(2);
    for (const branch of branches) expect(branch.additionalProperties).not.toBe(false);
  });

  it.each(TOOL_NAMES)("%s accepts a receipt with a field it does not know", (name) => {
    const { success, refusal, accepts } = contract(name);
    expect(accepts({ ...success, addedLater: { nested: true } })).toBe(true);
    expect(accepts({ ...refusal, addedLater: { nested: true } })).toBe(true);
  });

  it.each(TOOL_NAMES)("%s publishes reason as a plain string", (name) => {
    const { reason } = refusalBranch(contract(name).tool).properties;
    expect(reason).toEqual({ type: "string" });
  });

  it.each(TOOL_NAMES)("%s accepts a refusal with a reason it does not know", (name) => {
    const { refusal, accepts } = contract(name);
    expect(accepts({ ...refusal, reason: "added_later" })).toBe(true);
  });

  it.each(TOOL_NAMES)("%s lists its reasons in its description", (name) => {
    const { description } = contract(name).tool;
    const listed = /Refusal reasons: ([a-z_, ]+)\./.exec(description)?.[1]?.split(", ");
    expect(listed?.sort()).toEqual(Object.keys(REASONS[name]).sort());
    expect(description).toContain("Treat an unknown reason as a general refusal.");
  });

  it.each(TOOL_NAMES)("%s still requires each required field and checks its type", (name) => {
    const { tool, success, refusal, accepts } = contract(name);
    const successBranch = schemaBranches(tool).find((branch) =>
      branch.required.every((field) => field in success),
    );
    const refusalSchemaBranch = refusalBranch(tool);
    for (const [branch, receipt] of [
      [successBranch!, success],
      [refusalSchemaBranch, refusal],
    ] as const) {
      if (name !== "next_action") expect(branch.required).toContain("ok");
      for (const field of branch.required) {
        const { [field]: _omitted, ...without } = receipt;
        expect(accepts(without), `without ${field}`).toBe(false);
        if (!(name === "next_action" && field === "nextAction")) {
          expect(accepts({ ...receipt, [field]: null }), `null ${field}`).toBe(false);
        }
      }
    }
    expect(accepts({ ...refusal, limitBytes: "8192" })).toBe(false);
  });

  it.each(TOOL_NAMES)("%s lists its reasons in the README", (name) => {
    const readme = readFileSync(new URL("../../README.md", import.meta.url), "utf8");
    const section = readme.split("### Receipts and refusals")[1]?.split("\n## ")[0] ?? "";
    const row = section.split("\n").find((line) => line.startsWith(`| \`${name}\``));
    const listed = [...(row?.split("|")[2] ?? "").matchAll(/`([a-z_]+)`/g)].map((m) => m[1]);
    expect(listed.sort()).toEqual(Object.keys(REASONS[name]).sort());
  });
});
