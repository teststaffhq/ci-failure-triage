// Builds the Action: one esbuild bundle at ../dist/index.js (committed; CI rebuilds it and fails on any difference).
// The engine and the CLI's input code come from this repository's source, GitHub's toolkit from node_modules.
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { build } from "esbuild";

const here = fileURLToPath(new URL(".", import.meta.url));
const root = join(here, "..");
const core = (p) => join(root, "packages", "core", "src", p);
const pkg = JSON.parse(readFileSync(join(here, "package.json"), "utf8"));

rmSync(join(root, "dist"), { recursive: true, force: true });

await build({
  absWorkingDir: here,
  entryPoints: ["src/index.ts"],
  outfile: join(root, "dist", "index.js"),
  bundle: true,
  format: "esm",
  platform: "node",
  target: ["node24"],
  alias: {
    "@teststaff/ci-failure-triage-core/limits": core("limits.ts"),
    "@teststaff/ci-failure-triage-core": core("index.ts"),
  },
  minify: false,
  legalComments: "eof",
  // Some of the toolkit's dependencies are CommonJS and require Node's built-ins.
  banner: {
    js: `// ci-failure-triage action ${pkg.version} · Apache-2.0 · https://github.com/teststaffhq/ci-failure-triage\nimport { createRequire as __ctCreateRequire } from "node:module";\nconst require = __ctCreateRequire(import.meta.url);`,
  },
  logLevel: "warning",
});
