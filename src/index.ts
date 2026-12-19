#!/usr/bin/env node
/**
 * SPDX-FileCopyrightText: (c) 2026 Robert Tucker
 * SPDX-License-Identifier: MIT
 */

// Each path is imported only when chosen, so `doctor` never loads the MCP SDK.
// Its Node-version gate loads first, from a module with no dependencies, so an
// old Node gets the fix line instead of an import error from a vault dependency.
async function doctor() {
  const extra = process.argv.slice(3);
  if (extra.length > 0) {
    // The vault path comes from the environment only, the same as the server's.
    console.log(`note: doctor reads OBSIDIAN_VAULT_PATH; ignoring argument(s): ${extra.join(" ")}`);
  }
  const { nodeGate } = await import("./doctor/node.js");
  const blocked = nodeGate(process.versions.node);
  if (blocked !== undefined) {
    console.log(blocked);
    process.exitCode = 1;
    return;
  }
  const { main } = await import("./doctor/run.js");
  // exitCode, not process.exit(): exiting immediately can truncate the report
  // when stdout is a pipe.
  process.exitCode = await main();
}

async function serve() {
  const { serveStdio } = await import("@modelcontextprotocol/server/stdio");
  const { buildServer } = await import("./server.js");
  const { resolveVaultPath } = await import("./vault/path.js");
  const { loadVaultConfig } = await import("./vault/config.js");
  const { loadBundledSkills } = await import("./skills.js");
  const vaultPath = resolveVaultPath();
  const config = await loadVaultConfig(vaultPath);
  const skills = await loadBundledSkills();
  // serveStdio, not StdioServerTransport + connect(): only serveStdio answers
  // 2026-07-28 clients (server/discover), and it still serves 2025-era initialize.
  serveStdio(() => buildServer(vaultPath, config, { skills }).mcp);
}

(process.argv[2] === "doctor" ? doctor() : serve()).catch((err) => {
  // Errors must go to stderr; stdout is reserved for MCP protocol traffic.
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
