import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { checkNode, MIN_NODE_MAJOR, nodeGate } from "../../src/doctor/node.js";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

/** Module specifiers of the runtime (non-type-only) imports in a source file. */
function runtimeImports(rel: string): string[] {
  const src = readFileSync(path.join(REPO, rel), "utf8");
  return [...src.matchAll(/^import\s+(?!type\b)[^;]*?from\s+"([^"]+)"/gm)].map((m) => m[1]!);
}

describe("doctor Node gate", () => {
  it("matches the engines floor in package.json", () => {
    const pkg = JSON.parse(readFileSync(path.join(REPO, "package.json"), "utf8"));
    expect(MIN_NODE_MAJOR).toBe(Number(String(pkg.engines.node).replace(/^>=\s*/, "")));
  });

  it("fails below the floor and passes at it", () => {
    expect(checkNode("20.11.0").status).toBe("fail");
    expect(checkNode("22.0.0").status).toBe("pass");
  });

  it("returns a printable report with a fix when Node is too old", () => {
    const out = nodeGate("20.11.0")!;
    expect(out).toContain("✗ Node 20.11.0");
    expect(out).toContain("fix:");
  });

  it("returns nothing when Node is new enough", () => {
    expect(nodeGate("22.0.0")).toBeUndefined();
  });

  // The gate runs before any vault dependency loads, so on an old Node it can
  // still print its fix. That only holds while these modules import nothing
  // that could fail to load there.
  it("stays dependency-free", () => {
    expect(runtimeImports("src/doctor/node.ts").every((s) => s === "./report.js")).toBe(true);
    expect(runtimeImports("src/doctor/report.ts")).toEqual([]);
  });
});
