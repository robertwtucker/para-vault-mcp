#!/usr/bin/env node
/**
 * SPDX-FileCopyrightText: (c) 2026 Robert Tucker
 * SPDX-License-Identifier: MIT
 */

// Each path is imported only when chosen, so `doctor` never loads the MCP SDK
// and its Node-version check runs before any server dependency does.
async function doctor() {
  const { main } = await import("./doctor/run.js");
  // exitCode, not process.exit(): exiting immediately can truncate the report
  // when stdout is a pipe.
  process.exitCode = await main();
}

async function serve() {
  const { StdioServerTransport } = await import("@modelcontextprotocol/server/stdio");
  const { buildServer } = await import("./server.js");
  const { resolveVaultPath } = await import("./vault/path.js");
  const { loadVaultConfig } = await import("./vault/config.js");
  const vaultPath = resolveVaultPath();
  const config = await loadVaultConfig(vaultPath);
  const { mcp } = buildServer(vaultPath, config);
  const transport = new StdioServerTransport();
  await mcp.connect(transport);
}

(process.argv[2] === "doctor" ? doctor() : serve()).catch((err) => {
  // Errors must go to stderr; stdout is reserved for MCP protocol traffic.
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
