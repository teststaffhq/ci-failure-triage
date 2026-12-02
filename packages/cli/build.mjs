// Builds dist/cli.js for npm: one readable (unminified) ESM file with esbuild, the engine left as an import of the
// `@teststaff/ci-failure-triage-core` dependency (the same engine version the CLI was tested with, pinned exactly at
// pack time). Also copies the root LICENSE and NOTICE into the package. Runs on `pnpm build` and on pack (prepack).
import { chmodSync, copyFileSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { build } from "esbuild";

const here = fileURLToPath(new URL(".", import.meta.url));
const dist = join(here, "dist");
const pkg = JSON.parse(readFileSync(join(here, "package.json"), "utf8"));

rmSync(dist, { recursive: true, force: true });

await build({
  absWorkingDir: here,
  entryPoints: { cli: "src/cli.ts" },
  outdir: "dist",
  bundle: true,
  format: "esm",
  platform: "node",
  target: ["node22"],
  packages: "external",
  // tsconfig.json maps the engine's package name to ../core/src (for typecheck and tests), and esbuild applies those
  // paths before `packages: "external"`, which inlined the engine's source up to 1.2.0. Naming it here keeps it an import.
  external: ["@teststaff/ci-failure-triage-core", "@teststaff/ci-failure-triage-core/*"],
  minify: false,
  legalComments: "inline",
  banner: { js: `#!/usr/bin/env node\n// ${pkg.name} ${pkg.version} · ${pkg.license} · https://github.com/teststaffhq/ci-failure-triage` },
  logLevel: "warning",
});
chmodSync(join(dist, "cli.js"), 0o755);

for (const name of ["LICENSE", "NOTICE"]) copyFileSync(join(here, "..", "..", name), join(here, name));
