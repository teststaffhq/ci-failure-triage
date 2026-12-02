// Packs packages/core and packages/cli as the release workflow does (npm pack for the engine; pnpm pack for the CLI,
// which turns `workspace:*` into the engine's exact version), installs the tarballs into empty projects (install
// scripts off) and checks what a user gets: the engine alone has no dependencies and the README's example runs; the
// CLI brings the engine and nothing else, and its command runs on a fixture.
// Usage: node scripts/pack-smoke.mjs   (after `pnpm install`; CI runs it after the build)
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const core = join(root, "packages", "core");
const cli = join(root, "packages", "cli");
const work = mkdtempSync(join(tmpdir(), "cft-smoke-"));
const run = (cmd) => (args, cwd) =>
  execFileSync(process.platform === "win32" ? `${cmd}.cmd` : cmd, args, { cwd, encoding: "utf8", shell: process.platform === "win32" });
const npm = run("npm");
const pnpm = run("pnpm");

try {
  npm(["pack", "--pack-destination", work], core);
  const tarball = readdirSync(work).find((f) => f.endsWith(".tgz"));
  if (!tarball) throw new Error("npm pack wrote no tarball");

  const app = join(work, "app");
  mkdirSync(app);
  writeFileSync(join(app, "package.json"), JSON.stringify({ name: "smoke", private: true, type: "module" }));
  npm(["install", "--ignore-scripts", "--no-audit", "--no-fund", join(work, tarball)], app);

  // Everything installed: the package itself and nothing else.
  const tree = JSON.parse(npm(["ls", "--all", "--omit=dev", "--json"], app));
  const deps = Object.keys(tree.dependencies ?? {});
  const nested = Object.values(tree.dependencies ?? {}).flatMap((d) => Object.keys(d.dependencies ?? {}));
  if (deps.join() !== "@teststaff/ci-failure-triage-core" || nested.length > 0) {
    throw new Error(`expected only the package itself, got ${JSON.stringify(tree.dependencies)}`);
  }

  // The README's example, on a fixture.
  const report = join(root, "fixtures", "playwright", "report-shard1.json");
  writeFileSync(
    join(app, "example.mjs"),
    `import { readFile } from "node:fs/promises";
import { analyze, exportMarkdown, ENGINE_VERSION } from "@teststaff/ci-failure-triage-core";
import { LIMITS } from "@teststaff/ci-failure-triage-core/limits";

const data = await readFile(${JSON.stringify(report)});
const result = await analyze([{ name: "report-shard1.json", data }]);
if (!result.summary.tests || !exportMarkdown(result).includes("# CI failure triage") || !LIMITS.maxRuns) process.exit(1);
console.log(\`engine \${ENGINE_VERSION}: \${result.headline}\`);
`,
  );
  process.stdout.write(execFileSync(process.execPath, ["example.mjs"], { cwd: app, encoding: "utf8" }));
  console.log(`pack smoke test passed (${tarball}, no dependencies)`);

  // The CLI: its tarball pins the engine exactly; installed next to the engine's tarball (not yet on npm when a
  // release is prepared), the tree holds the two packages and nothing else.
  const cliPack = join(work, "cli-pack");
  mkdirSync(cliPack);
  pnpm(["pack", "--pack-destination", cliPack], cli);
  const cliTarball = readdirSync(cliPack).find((f) => f.endsWith(".tgz"));
  if (!cliTarball) throw new Error("pnpm pack wrote no CLI tarball");
  const coreVersion = JSON.parse(readFileSync(join(core, "package.json"), "utf8")).version;
  const packed = JSON.parse(execFileSync("tar", ["-xzOf", cliTarball, "package/package.json"], { encoding: "utf8", cwd: cliPack }));
  if (JSON.stringify(packed.dependencies) !== JSON.stringify({ "@teststaff/ci-failure-triage-core": coreVersion })) {
    throw new Error(`the CLI tarball must pin the engine at ${coreVersion}, got ${JSON.stringify(packed.dependencies)}`);
  }
  const user = join(work, "user");
  mkdirSync(user);
  writeFileSync(join(user, "package.json"), JSON.stringify({ name: "smoke-cli", private: true }));
  npm(["install", "--ignore-scripts", "--no-audit", "--no-fund", join(work, tarball), join(cliPack, cliTarball)], user);
  const cliTree = JSON.parse(npm(["ls", "--all", "--omit=dev", "--json"], user));
  const top = Object.keys(cliTree.dependencies ?? {}).sort();
  // npm lists an optional peer that is not installed as an empty entry (Anthropic's SDK, for the summary's anthropic
  // provider): only installed packages count, and the SDK must not be one of them.
  const below = Object.values(cliTree.dependencies ?? {}).flatMap((d) => Object.entries(d.dependencies ?? {}).filter(([, v]) => v.version).map(([k]) => k));
  if (existsSync(join(user, "node_modules", "@anthropic-ai"))) throw new Error("the optional Anthropic SDK was installed");
  if (top.join() !== "@teststaff/ci-failure-triage,@teststaff/ci-failure-triage-core" || below.some((d) => d !== "@teststaff/ci-failure-triage-core")) {
    throw new Error(`expected the CLI and the engine only, got ${JSON.stringify(cliTree.dependencies)}`);
  }
  const bin = join(user, "node_modules", "@teststaff", "ci-failure-triage", "dist", "cli.js");
  const out = execFileSync(process.execPath, [bin, "--format", "markdown", report], { cwd: user, encoding: "utf8" });
  if (!out.startsWith("# CI failure triage")) throw new Error("the installed command printed no report");
  const version = execFileSync(process.execPath, [bin, "--version"], { cwd: user, encoding: "utf8" }).trim();
  console.log(`CLI pack smoke test passed (${cliTarball}, ${version})`);
} finally {
  rmSync(work, { recursive: true, force: true });
}
