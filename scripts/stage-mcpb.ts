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
 * the npm package's files (dist/, skills/, docs), the production dependencies,
 * and the manifest with its icon. Dependencies come from `pnpm deploy`, so they
 * are exactly the versions pnpm-lock.yaml resolves. The hoisted linker writes
 * real directories, because the default symlinked layout breaks once zipped.
 * Expects `pnpm build` to have produced dist/.
 */
export async function stageMcpb(repoRoot: string, outDir: string): Promise<void> {
  await rm(outDir, { recursive: true, force: true });

  execFileSync("pnpm", ["deploy", "--prod", "--config.node-linker=hoisted", outDir], {
    cwd: repoRoot,
    stdio: "inherit",
    shell: process.platform === "win32",
  });
  // Command shims are symlinks, and the server never runs them.
  await rm(path.join(outDir, "node_modules/.bin"), { recursive: true, force: true });

  await cp(path.join(repoRoot, "manifest.json"), path.join(outDir, "manifest.json"));
  await mkdir(path.join(outDir, "assets"), { recursive: true });
  await cp(path.join(repoRoot, "assets/logo.png"), path.join(outDir, "assets/logo.png"));

  const pkgPath = path.join(outDir, "package.json");
  const pkg = JSON.parse(await readFile(pkgPath, "utf8"));
  delete pkg.devDependencies;
  delete pkg.scripts;
  delete pkg.packageManager;
  await writeFile(pkgPath, JSON.stringify(pkg, null, 2) + "\n");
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
