import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { describe, expect, it } from "vitest";

import * as source from "../src/index";
import type * as limitsModule from "../src/limits";
import { BANNED, found } from "./banned";
import { fixture, SCENARIOS } from "./helpers";

/**
 * The built package (`pnpm build` first; `pnpm test:dist`): what npm ships has no network or storage API either, and
 * gives the same results as the source the other tests check.
 */

const DIST = fileURLToPath(new URL("../dist/", import.meta.url));

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    return statSync(p).isDirectory() ? files(p) : [p];
  });
}

const rel = (f: string) => relative(DIST, f).split(sep).join("/");
const load = (name: string) => import(/* @vite-ignore */ pathToFileURL(join(DIST, name)).href);

describe("dist", () => {
  it("is built", () => {
    expect(existsSync(join(DIST, "index.js")), "run `pnpm build` first").toBe(true);
  });

  const scripts = existsSync(DIST) ? files(DIST).filter((f) => f.endsWith(".js")) : [];

  it("has one file per entry and nothing else that runs", () => {
    expect(scripts.map(rel).sort()).toEqual(["index.js", "limits.js"]);
  });

  for (const word of BANNED) {
    it(`no built file names ${word}`, () => {
      expect(scripts.filter((f) => found(readFileSync(f, "utf8"), word)).map(rel)).toEqual([]);
    });
  }

  it("gives the same exports as the source for every fixture scenario", async () => {
    const built = (await load("index.js")) as typeof source;
    expect(built.ENGINE_VERSION).toBe(source.ENGINE_VERSION);
    for (const names of Object.values(SCENARIOS)) {
      const a = await source.analyze(names.map((f) => fixture(f)));
      const b = await built.analyze(names.map((f) => fixture(f)));
      expect(built.exportJson(b)).toBe(source.exportJson(a));
      expect(built.exportMarkdown(b)).toBe(source.exportMarkdown(a));
      expect(built.exportPrompt(b)).toBe(source.exportPrompt(a));
      // History: the same entry and comparison (fingerprints and keys from the built engine equal the source's).
      const entry = source.historyEntry(a, { id: "1-1" });
      expect(built.historyEntry(b, { id: "1-1" })).toEqual(entry);
      const h = source.appendHistory(source.emptyHistory("e2e"), entry);
      expect(built.compareWithHistory(b, h)).toEqual(source.compareWithHistory(a, h));
      expect(built.exportComment(b, built.compareWithHistory(b, h), { suite: "e2e" })).toBe(source.exportComment(a, source.compareWithHistory(a, h), { suite: "e2e" }));
      const meta = { suite: "e2e", commit: "0123456789abcdef", runUrl: "https://ci.example/runs/1" };
      expect(built.ingestBody(b, meta)).toEqual(source.ingestBody(a, meta));
    }
    expect(built.FINGERPRINT_VERSION).toBe(source.FINGERPRINT_VERSION);
  });

  it("the limits entry carries the same numbers", async () => {
    const limits = (await load("limits.js")) as typeof limitsModule;
    expect(limits.LIMITS).toEqual(source.LIMITS);
    expect(limits.THRESHOLDS).toEqual(source.THRESHOLDS);
  });
});
