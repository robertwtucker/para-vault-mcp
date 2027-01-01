/**
 * SPDX-FileCopyrightText: (c) 2026 Robert Tucker
 * SPDX-License-Identifier: MIT
 */
import { McpServer } from "@modelcontextprotocol/server";
import type { SkillCatalog } from "@modelcontextprotocol/server/ext/skills";
import { findProjectTool } from "./tools/find-project.js";
import { nextActionTool } from "./tools/next-action.js";
import { captureTool } from "./tools/capture.js";
import { logWorkTool } from "./tools/log-work.js";
import { dailyReviewStatusTool } from "./tools/daily-review-status.js";
import { readNoteTool } from "./tools/read-note.js";
import { updateFrontmatterTool } from "./tools/update-frontmatter.js";
import { editSectionTool } from "./tools/edit-section.js";
import { patchNoteTool } from "./tools/patch-note.js";
import { z } from "zod";
import type { VaultConfig } from "./vault/config.js";

type ToolResult = {
  content: { type: "text"; text: string }[];
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
};

type ToolHandler = (args: unknown) => Promise<ToolResult>;

export interface BuiltServer {
  mcp: McpServer;
  listToolNames(): string[];
  callTool(name: string, args: unknown): ReturnType<ToolHandler>;
}

export const SERVER_INSTRUCTIONS =
  "Tools for a PARA-method Obsidian vault. For the daily-review workflow, read the skill at skill://daily-review/SKILL.md.";

export function buildServer(
  vaultPath: string,
  config: VaultConfig,
  options?: { skills?: SkillCatalog },
): BuiltServer {
  const mcp = new McpServer(
    {
      name: "para-vault-mcp",
      title: "PARA Vault",
      version: "0.9.0",
      websiteUrl: "https://github.com/robertwtucker/para-vault-mcp",
    },
    { instructions: SERVER_INSTRUCTIONS, extensions: options?.skills ? [options.skills] : [] },
  );

  const tools = [
    findProjectTool,
    nextActionTool,
    captureTool,
    logWorkTool,
    dailyReviewStatusTool,
    readNoteTool,
    updateFrontmatterTool,
    editSectionTool,
    patchNoteTool,
  ];
  const handlerMap = new Map<string, ToolHandler>();

  for (const tool of tools) {
    const handler: ToolHandler = async (args) => tool.handler(args as never, vaultPath, config);
    handlerMap.set(tool.name, handler);
    const registration: {
      description: string;
      inputSchema: z.ZodObject<z.ZodRawShape>;
      outputSchema?: z.ZodType;
      title?: string;
      annotations?: {
        title?: string;
        readOnlyHint?: boolean;
        destructiveHint?: boolean;
        idempotentHint?: boolean;
        openWorldHint?: boolean;
      };
    } = {
      description: tool.description,
      inputSchema: z.strictObject(tool.inputSchema),
    };
    const extras = tool as {
      outputSchema?: z.ZodType;
      title?: string;
      annotations?: {
        title?: string;
        readOnlyHint?: boolean;
        destructiveHint?: boolean;
        idempotentHint?: boolean;
        openWorldHint?: boolean;
      };
    };
    if (extras.outputSchema !== undefined) registration.outputSchema = extras.outputSchema;
    if (extras.title !== undefined) registration.title = extras.title;
    if (extras.annotations !== undefined) registration.annotations = extras.annotations;
    mcp.registerTool(tool.name, registration, async (args: unknown) => handler(args));
  }

  return {
    mcp,
    listToolNames: () => Array.from(handlerMap.keys()),
    callTool: (name, args) => {
      const h = handlerMap.get(name);
      if (!h) throw new Error(`Unknown tool: ${name}`);
      return h(args);
    },
  };
}
