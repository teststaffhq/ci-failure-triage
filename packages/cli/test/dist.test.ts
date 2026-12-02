import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { analyze, exportJson, exportMarkdown } from "@teststaff/ci-failure-triage-core";
import { describe, expect, it } from "vitest";

import { asPageFile, fx, SCENARIOS } from "./helpers";
import { CLI_BANNED, found } from "./banned";

/**
 * The built command (`pnpm build` first; `pnpm test:dist`), run as a user runs it: a separate Node process on the
 * fixture files. Its output equals the exports of the engine source, and the file npm ships names no network API.
 */

const DIST = fileURLToPath(new URL("../dist/", import.meta.url));

/**
 * The built file without the modules allowed to open a connection (the portal post, the model summary): esbuild
 * starts each module with a comment naming its source file, so the check covers everything else.
 */
function withoutNetworkModules(text: string): string {
  const parts = text.split(/^(?=\/\/ \S+\.ts$)/m);
  const allowed = parts.filter((p) => /^\/\/ src\/(?:post\.ts|summary\/\S+\.ts)$/m.test(p.split(/\r?\n/)[0]!));
  expect(allowed.length, "the summary modules are in the bundle").toBeGreaterThanOrEqual(4);
  return parts.filter((p) => !allowed.includes(p)).join("");
}
const CLI = fileURLToPath(new URL("../dist/cli.js", import.meta.url));

/** The built file without the section esbuild marks `// src/post.ts` (the portal post, the one module allowed to connect). */
function withoutPost(text: string): { rest: string; post: string } {
  const start = text.indexOf("\n// src/post.ts\n");
  if (start < 0) return { rest: text, post: "" };
  const end = text.indexOf("\n// src/", start + 1);
  // post.ts as the last section would leave no end marker: fail rather than let the rest go unchecked.
  if (end < 0) throw new Error("dist/cli.js: no section after src/post.ts");
  return { rest: text.slice(0, start) + text.slice(end), post: text.slice(start, end) };
}

describe("dist", () => {
  it("is built, one file, starting with the shebang", () => {
    expect(existsSync(CLI), "run `pnpm build` first").toBe(true);
    expect(readdirSync(DIST)).toEqual(["cli.js"]);
    expect(readFileSync(CLI, "utf8").startsWith("#!/usr/bin/env node\n")).toBe(true);
  });

  for (const word of CLI_BANNED) {
    it(`the built file names no ${word} outside the post and summary modules`, () => {
      const text = withoutNetworkModules(readFileSync(CLI, "utf8"));
      expect(found(text, word)).toBe(false);
    });
  }

  it("the portal post's section is there, and fetch is the only network API it names", () => {
    const { post } = withoutPost(readFileSync(CLI, "utf8"));
    expect(post).toContain('INGEST_PATH = "/api/ingest/test-runs"');
    expect(CLI_BANNED.filter((w) => found(post, w))).toEqual(["fetch("]);
  });

  it("loads Anthropic's SDK only by a dynamic import, in the summary module", () => {
    const text = readFileSync(CLI, "utf8");
    expect(text.match(/import\(/g)).toEqual(["import("]);
    expect(text).toContain('import("@anthropic-ai/sdk")');
  });

  it("imports only the engine package and Node built-ins", () => {
    const text = readFileSync(CLI, "utf8");
    // esbuild writes a long import list over several lines: `[^;]*?` lets the match span them.
    const specifiers = [...text.matchAll(/^import\b[^;]*? from "([^"]+)";$/gm)].map((m) => m[1]!);
    expect(specifiers.filter((s) => !s.startsWith("node:") && !s.startsWith("@teststaff/ci-failure-triage-core"))).toEqual([]);
  });

  it("leaves the engine as an import of its package, not a copy of its source", () => {
    const text = readFileSync(CLI, "utf8");
    // esbuild opens each bundled module with a comment naming its file; the engine's would be `// ../core/src/…`.
    expect(text.match(/^\/\/ .*core\/src\/.*$/gm)).toBeNull();
    // And none of the engine's own definitions under another comment (1.2.0's bundle had both of these).
    expect(text).not.toMatch(/^(?:var|let|const) ENGINE_VERSION =|^(?:async )?function analyze\(/m);
    const specifiers = [...text.matchAll(/^import\b[^;]*? from "([^"]+)";$/gm)].map((m) => m[1]!);
    expect(specifiers).toContain("@teststaff/ci-failure-triage-core");
    expect(specifiers).toContain("@teststaff/ci-failure-triage-core/limits");
  });

  it("prints the same Markdown and JSON as the engine's exports", async () => {
    for (const files of Object.values(SCENARIOS)) {
      const paths = files.map(fx);
      const result = await analyze(paths.map(asPageFile));
      const md = execFileSync(process.execPath, [CLI, "--format", "markdown", ...paths], { encoding: "utf8" });
      expect(md).toBe(exportMarkdown(result));
      const json = execFileSync(process.execPath, [CLI, "--format", "json", ...paths], { encoding: "utf8" });
      expect(json).toBe(exportJson(result) + "\n");
    }
    // Two Node processes per scenario: past vitest's default 5 s on a slow machine.
  }, 30_000);

  it("sets the exit code", () => {
    expect(spawnSync(process.execPath, [CLI, "--fail-on", "failures", fx("junit/pytest.xml")]).status).toBe(1);
    expect(spawnSync(process.execPath, [CLI, "--bogus"]).status).toBe(2);
    expect(spawnSync(process.execPath, [CLI, fx("junit/pytest.xml")]).status).toBe(0);
  });
});
