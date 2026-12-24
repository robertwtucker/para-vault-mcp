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
import { z } from "zod";
import type { VaultConfig } from "./vault/config.js";

type ToolHandler = (args: unknown) => Promise<{ content: { type: "text"; text: string }[] }>;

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
      version: "0.8.0",
      websiteUrl: "https://github.com/robertwtucker/para-vault-mcp",
    },
    { instructions: SERVER_INSTRUCTIONS, extensions: options?.skills ? [options.skills] : [] },
  );

  const tools = [findProjectTool, nextActionTool, captureTool, logWorkTool, dailyReviewStatusTool] as const;
  const handlerMap = new Map<string, ToolHandler>();

  for (const tool of tools) {
    const handler: ToolHandler = (args) => tool.handler(args as never, vaultPath, config);
    handlerMap.set(tool.name, handler);
    mcp.registerTool(
      tool.name,
      { description: tool.description, inputSchema: z.object(tool.inputSchema) },
      async (args: unknown) => handler(args),
    );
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
