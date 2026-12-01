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
const CLI = fileURLToPath(new URL("../dist/cli.js", import.meta.url));

describe("dist", () => {
  it("is built, one file, starting with the shebang", () => {
    expect(existsSync(CLI), "run `pnpm build` first").toBe(true);
    expect(readdirSync(DIST)).toEqual(["cli.js"]);
    expect(readFileSync(CLI, "utf8").startsWith("#!/usr/bin/env node\n")).toBe(true);
  });

  for (const word of CLI_BANNED) {
    it(`the built file names no ${word}`, () => {
      const text = readFileSync(CLI, "utf8");
      expect(found(text, word)).toBe(false);
    });
  }

  it("imports only the engine package and Node built-ins", () => {
    const text = readFileSync(CLI, "utf8");
    const specifiers = [...text.matchAll(/^import .* from "([^"]+)";$/gm)].map((m) => m[1]!);
    expect(specifiers.filter((s) => !s.startsWith("node:") && !s.startsWith("@teststaff/ci-failure-triage-core"))).toEqual([]);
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
  });

  it("sets the exit code", () => {
    expect(spawnSync(process.execPath, [CLI, "--fail-on", "failures", fx("junit/pytest.xml")]).status).toBe(1);
    expect(spawnSync(process.execPath, [CLI, "--bogus"]).status).toBe(2);
    expect(spawnSync(process.execPath, [CLI, fx("junit/pytest.xml")]).status).toBe(0);
  });
});
