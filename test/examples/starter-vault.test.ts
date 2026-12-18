import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { runDoctor } from "../../src/doctor/run.js";
import { exitCodeFor } from "../../src/doctor/report.js";
import { readConventionsBody } from "../../src/vault/conventions.js";
import { parseFrontmatter } from "../../src/vault/frontmatter.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const STARTER = path.resolve(here, "../../examples/starter-vault");
const TEMPLATE = "Templates/Daily Note.md";

describe("examples/starter-vault", () => {
  it("passes doctor", async () => {
    const results = await runDoctor({
      vaultPathRaw: STARTER,
      nodeVersion: "22.0.0",
      now: new Date(2026, 11, 17),
    });
    expect(results.filter((r) => r.status === "warn").map((r) => r.label)).toEqual([]);
    expect(exitCodeFor(results)).toBe(0);
  });

  it("conventions file has no override keys and a Daily review stub", async () => {
    const body = await readConventionsBody(STARTER);
    expect(body?.content).toContain("## Daily review");
    const raw = readFileSync(path.join(STARTER, "_system/PARA-conventions.md"), "utf8");
    const { data } = parseFrontmatter(raw);
    expect(Object.keys(data)).toEqual([]);
  });

  it("template matches the fixture template", () => {
    const fixture = path.resolve(here, "../fixtures/vault", TEMPLATE);
    expect(readFileSync(path.join(STARTER, TEMPLATE)).equals(readFileSync(fixture))).toBe(true);
  });
});
