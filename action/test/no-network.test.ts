import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { CLI_BANNED, found } from "../../packages/cli/test/banned";

/**
 * Only two places in the Action open a connection: `github.ts` (the comment, with the job's token, through the
 * `fetch` it is given) and `index.ts` (which hands it `fetch` and wires GitHub's cache toolkit). Every other module
 * names no network, process or code-loading API.
 */

const SRC = fileURLToPath(new URL("../src/", import.meta.url));
const ALLOWED = new Set(["github.ts", "index.ts"]);

describe("no network code outside github.ts and index.ts", () => {
  const files = readdirSync(SRC).filter((f) => f.endsWith(".ts") && !ALLOWED.has(f));

  it("finds the Action's modules", () => {
    expect(files.sort()).toEqual(["cache.ts", "inputs.ts", "main.ts"]);
  });

  for (const word of CLI_BANNED) {
    it(`no module names ${word}`, () => {
      expect(files.filter((f) => found(readFileSync(join(SRC, f), "utf8"), word))).toEqual([]);
    });
  }

  it("github.ts calls only the fetch it is given", () => {
    const text = readFileSync(join(SRC, "github.ts"), "utf8");
    expect(text.match(/\bfetch\(/g)).toEqual(["fetch("]);
    expect(text).toContain("this.o.fetch(");
  });
});
