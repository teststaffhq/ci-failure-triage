import { copyFileSync, mkdirSync, readdirSync, readFileSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { CLI_BANNED, found } from "./banned";
import { ALL_FIXTURES, fx, run, SCENARIOS, tempDir } from "./helpers";

/**
 * No network unless the user turns it on (the portal post and the model summary, in `post.ts` and `summary/*.ts`
 * only). Two checks: the source names no network API, and a run of `main()` on every fixture, in every
 * output format and with a history file, with every way Node opens a connection replaced by a function that records
 * the attempt.
 */

const SRC = fileURLToPath(new URL("../src/", import.meta.url));

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) return sources(p);
    return /\.ts$/.test(name) ? [p] : [];
  });
}

/** Files allowed to open a connection, when their flags are set: the portal post and the model summary. */
const NETWORK_FILES = /^(post\.ts|summary[\\/].+\.ts)$/;




describe("no network code in the source", () => {
  const files = sources(SRC).filter((f) => !NETWORK_FILES.test(f.slice(SRC.length)));

  it("finds the CLI's source files", () => {
    expect(files.length).toBeGreaterThanOrEqual(5);
  });

  for (const word of CLI_BANNED) {
    it(`no source names ${word}`, () => {
      expect(files.filter((f) => found(readFileSync(f, "utf8"), word)).map((f) => f.slice(SRC.length))).toEqual([]);
    });
  }
});

describe("zero network requests on every fixture", () => {
  const require = createRequire(import.meta.url);
  const attempts: string[] = [];
  const restore: (() => void)[] = [];

  function trap(obj: Record<string, unknown>, key: string, label: string) {
    const original = obj[key];
    obj[key] = (..._args: unknown[]) => {
      attempts.push(label);
      throw new Error(`network attempt: ${label}`);
    };
    restore.push(() => (obj[key] = original));
  }

  beforeAll(() => {
    trap(globalThis as unknown as Record<string, unknown>, "fetch", "fetch");
    for (const mod of ["node:http", "node:https"]) {
      const m = require(mod) as Record<string, unknown>;
      trap(m, "request", `${mod} request`);
      trap(m, "get", `${mod} get`);
    }
    const http2 = require("node:http2") as Record<string, unknown>;
    trap(http2, "connect", "http2.connect");
    const net = require("node:net") as Record<string, unknown> & { Socket: { prototype: Record<string, unknown> } };
    trap(net, "connect", "net.connect");
    trap(net, "createConnection", "net.createConnection");
    trap(net.Socket.prototype, "connect", "net.Socket#connect");
    const tls = require("node:tls") as Record<string, unknown>;
    trap(tls, "connect", "tls.connect");
    const dns = require("node:dns") as Record<string, unknown> & { promises: Record<string, unknown> };
    for (const k of ["lookup", "resolve", "resolve4", "resolve6", "resolveAny"]) trap(dns, k, `dns.${k}`);
    for (const k of ["lookup", "resolve", "resolve4", "resolve6"]) trap(dns.promises, k, `dns.promises.${k}`);
    const dgram = require("node:dgram") as Record<string, unknown>;
    trap(dgram, "createSocket", "dgram.createSocket");
  });

  afterAll(() => {
    for (const r of restore.reverse()) r();
  });

  it("the traps fire (the harness itself works)", () => {
    expect(() => fetch("http://127.0.0.1:9/")).toThrow("network attempt");
    const net = require("node:net") as { connect: (port: number) => unknown };
    expect(() => net.connect(9)).toThrow("network attempt");
    attempts.length = 0;
  });

  it("every fixture, one by one and as scenarios, in every format, with a history file", async () => {
    const t = tempDir();
    try {
      const formats = [[], ["--format", "markdown"], ["--format", "json"], ["--prompt", "--prompt-test-names"]];
      for (const f of ALL_FIXTURES) for (const format of formats) expect((await run([...format, fx(f)])).code).toBe(0);
      let runId = 0;
      for (const files of Object.values(SCENARIOS)) {
        const r = await run(["--history", join(t.dir, "h.json"), "--fail-on", "new-groups", ...files.map(fx)], { env: { GITHUB_RUN_ID: String(++runId) } });
        expect([0, 1]).toContain(r.code);
      }
      mkdirSync(join(t.dir, "all"));
      ALL_FIXTURES.forEach((f, i) => copyFileSync(fx(f), join(t.dir, "all", `${i}-${f.split("/").pop()}`)));
      expect((await run(["--out", join(t.dir, "out.md"), "--format", "markdown", join(t.dir, "all")])).code).toBe(0);
      expect((await run([`${t.dir.replace(/\\/g, "/")}/all/**/*.xml`])).code).toBe(0);
      // A TestStaff key in the environment without --post-to-teststaff (as in a job that sets it for another step).
      const key = `tsk_ab12cd34_${"k".repeat(43)}`;
      expect((await run([fx(ALL_FIXTURES[0]!)], { env: { TESTSTAFF_API_KEY: key, GITHUB_RUN_ID: "1" } })).code).toBe(0);
      expect((await run(["--format", "json", "--history", join(t.dir, "h2.json"), fx(ALL_FIXTURES[1]!)], { env: { TESTSTAFF_API_KEY: key } })).code).toBe(0);
      // Asked to post, but without a key (or with one that is not TestStaff's): still nothing leaves.
      expect((await run(["--post-to-teststaff", fx(ALL_FIXTURES[0]!)], { env: {} })).code).toBe(0);
      expect((await run(["--post-to-teststaff", fx(ALL_FIXTURES[0]!)], { env: { TESTSTAFF_API_KEY: "not-a-key" } })).code).toBe(0);
    } finally {
      t.done();
    }
    expect(attempts).toEqual([]);
  });
});
