/**
 * SPDX-FileCopyrightText: (c) 2026 Robert Tucker
 * SPDX-License-Identifier: MIT
 */
import { execFileSync } from "node:child_process";
import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

/**
 * Lays out the Desktop Extension bundle in `outDir`, ready for `mcpb pack`:
 * the built server, the bundled skills, the manifest and its icon, and the
 * production dependencies. Dependencies come from npm, not pnpm, because npm
 * writes real directories and pnpm's symlinked node_modules breaks once zipped.
 * Expects `pnpm build` to have produced dist/.
 */
export async function stageMcpb(repoRoot: string, outDir: string): Promise<void> {
  await rm(outDir, { recursive: true, force: true });
  await mkdir(outDir, { recursive: true });

  for (const entry of ["dist", "skills", "manifest.json", "LICENSE", "README.md"]) {
    await cp(path.join(repoRoot, entry), path.join(outDir, entry), { recursive: true });
  }
  await mkdir(path.join(outDir, "assets"));
  await cp(path.join(repoRoot, "assets/logo.png"), path.join(outDir, "assets/logo.png"));

  const pkg = JSON.parse(await readFile(path.join(repoRoot, "package.json"), "utf8"));
  delete pkg.devDependencies;
  delete pkg.scripts;
  delete pkg.packageManager;
  await writeFile(path.join(outDir, "package.json"), JSON.stringify(pkg, null, 2) + "\n");

  execFileSync("npm", ["install", "--omit=dev", "--ignore-scripts", "--no-bin-links", "--no-package-lock", "--no-audit", "--no-fund"], {
    cwd: outDir,
    stdio: "inherit",
    shell: process.platform === "win32",
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const outDir = process.argv[2];
  if (!outDir) {
    console.error("usage: tsx scripts/stage-mcpb.ts <outDir>");
    process.exit(1);
  }
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  await stageMcpb(repoRoot, path.resolve(outDir));
}
