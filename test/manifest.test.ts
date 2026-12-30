import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildServer } from "../src/server.js";
import { DEFAULT_CONFIG } from "../src/vault/config.js";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const FIXTURE = path.join(REPO, "test/fixtures/vault");

const readJson = (file: string) => JSON.parse(readFileSync(path.join(REPO, file), "utf8"));

/**
 * The Desktop Extension manifest repeats facts that live elsewhere (version,
 * Node range, entry point, tool names). These tests keep the copies in step,
 * so a release bump or a new tool can't ship a stale extension.
 */
describe("manifest.json", () => {
  const manifest = readJson("manifest.json");
  const pkg = readJson("package.json");
  const server = buildServer(FIXTURE, DEFAULT_CONFIG);

  it("matches package.json version", () => expect(manifest.version).toBe(pkg.version));

  it("requires the same Node range as package.json", () =>
    expect(manifest.compatibility.runtimes.node).toBe(pkg.engines.node));

  it("runs the bin entry point under the extension dir", () => {
    expect(manifest.server.type).toBe("node");
    expect(manifest.server.entry_point).toBe(pkg.bin["para-vault-mcp"]);
    expect(manifest.server.mcp_config.command).toBe("node");
    expect(manifest.server.mcp_config.args).toEqual([`\${__dirname}/${pkg.bin["para-vault-mcp"]}`]);
  });

  it("collects the vault folder and passes it as OBSIDIAN_VAULT_PATH", () => {
    expect(manifest.user_config.vault_path).toMatchObject({ type: "directory", required: true });
    expect(manifest.server.mcp_config.env).toEqual({ OBSIDIAN_VAULT_PATH: "${user_config.vault_path}" });
  });

  it("names the author, with no email", () => {
    expect(manifest.author).toEqual({ name: "Robert Tucker", url: "https://github.com/robertwtucker" });
  });

  it("points homepage at package.json homepage", () => expect(manifest.homepage).toBe(pkg.homepage));

  it("lists exactly the tools the server registers", () =>
    expect(manifest.tools.map((t: { name: string }) => t.name).sort()).toEqual(server.listToolNames().sort()));

  it("says capture prepends, and that notes can be read and edited", () => {
    const capture = manifest.tools.find((t: { name: string }) => t.name === "capture");
    expect(capture.description).toMatch(/prepend/i);
    expect(capture.description).not.toMatch(/\bappend/i);
    expect(manifest.long_description).toMatch(/read and edit notes/i);
  });

  it("ships a 512x512 RGBA PNG icon", () => {
    expect(manifest.icon).toBe("assets/logo.png");
    const png = readFileSync(path.join(REPO, manifest.icon));
    // IHDR: width at bytes 16-19, height at 20-23, color type at byte 25 (6 = RGBA)
    expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([512, 512]);
    expect(png[25]).toBe(6);
  });
});
