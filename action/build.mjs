// Builds the Action: one esbuild bundle at ../dist/index.js (committed; CI rebuilds it and fails on any difference).
// The engine and the CLI's input code come from this repository's source, GitHub's toolkit from node_modules.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { build } from "esbuild";

const here = fileURLToPath(new URL(".", import.meta.url));
const root = join(here, "..");
const core = (p) => join(root, "packages", "core", "src", p);
const pkg = JSON.parse(readFileSync(join(here, "package.json"), "utf8"));

rmSync(join(root, "dist"), { recursive: true, force: true });

const result = await build({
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
  write: false,
});

// esbuild names each module's path (comments, and the keys of its CommonJS wrappers, which are only labels). pnpm's
// store folder names differ by OS (Windows shortens long ones), so they are reduced to the package path: the bundle
// is the same byte for byte wherever it is built.
const text = result.outputFiles[0].text.replace(/\.\.\/node_modules\/\.pnpm\/[^/\s"]+\/node_modules\//g, "node_modules/");
mkdirSync(join(root, "dist"), { recursive: true });
writeFileSync(join(root, "dist", "index.js"), text);
