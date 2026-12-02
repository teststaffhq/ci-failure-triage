import { describe, expect, it } from "vitest";

import { analyze, exportJson, INGEST_LIMITS, ingestBody, type IngestBody, type Result, type Run, type Status, type TestResult } from "../src/index";
import { ctrf, fixture, SCENARIOS, T0 } from "./helpers";

/**
 * The endpoint's rules (TestStaff's `POST /api/ingest/test-runs`), restated: a body that breaks one is refused whole.
 * TestStaff's own repository feeds these bodies to the real handler too.
 */
function endpointProblems(body: IngestBody): string[] {
  const problems: string[] = [];
  const control = { test: (v: string) => [...v].some((c) => c.charCodeAt(0) < 0x20 || c.charCodeAt(0) === 0x7f) };
  const whole = (n: unknown, max: number) => typeof n === "number" && Number.isInteger(n) && n >= 0 && n <= max;
  const keys = Object.keys(body).sort();
  const allowed = ["commit_sha", "duration_ms", "failed", "flaky", "passed", "run_url", "suite", "tests"];
  for (const k of keys) if (!allowed.includes(k)) problems.push(`unknown key ${k}`);
  if (body.suite !== body.suite.trim() || !body.suite || body.suite.length > 200) problems.push("suite");
  for (const k of ["passed", "failed", "flaky"] as const) if (!whole(body[k], 1_000_000)) problems.push(k);
  if (body.duration_ms !== null && !whole(body.duration_ms, 2_147_483_647)) problems.push("duration_ms");
  if (body.commit_sha !== null && !/^[A-Za-z0-9._/-]{1,64}$/.test(body.commit_sha)) problems.push("commit_sha");
  if (body.run_url !== null && (body.run_url.length > 500 || !URL.canParse(body.run_url) || new URL(body.run_url).protocol !== "https:")) problems.push("run_url");
  // The portal's database refuses half a character (a lone surrogate) anywhere in the body.
  if (/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/.test(JSON.stringify(body).replace(/\\u[0-9a-f]{4}/gi, (m) => String.fromCharCode(parseInt(m.slice(2), 16))))) problems.push("lone surrogate");
  if (new TextEncoder().encode(JSON.stringify(body)).length > 256 * 1024) problems.push("body over 256 KB");
  if (body.tests) {
    if (body.tests.length > 2000) problems.push("over 2,000 tests");
    const seen = new Set<string>();
    body.tests.forEach((t, i) => {
      if (Object.keys(t).sort().join() !== "duration_ms,file,name,retries,status") problems.push(`tests.${i} keys`);
      if (!t.name || t.name !== t.name.trim() || t.name.length > 300 || control.test(t.name)) problems.push(`tests.${i}.name`);
      if (t.file !== null && (!t.file || t.file !== t.file.trim() || t.file.length > 300 || control.test(t.file))) problems.push(`tests.${i}.file`);
      if (!["passed", "failed", "flaky", "skipped"].includes(t.status)) problems.push(`tests.${i}.status`);
      if (!whole(t.retries, 10)) problems.push(`tests.${i}.retries`);
      if (t.duration_ms !== null && !whole(t.duration_ms, 2_147_483_647)) problems.push(`tests.${i}.duration_ms`);
      const key = `${t.file ?? ""}\u0000${t.name}`;
      if (seen.has(key)) problems.push(`tests.${i} repeats`);
      seen.add(key);
    });
  }
  return problems;
}

function test(over: Partial<TestResult> & { name: string }): TestResult {
  return { runId: "r1", key: `t${over.name}`, suite: "", file: "tests/a.spec.ts", status: "passed", retries: 0, durationMs: 10, attempts: [], ...over };
}

/** A result with one run of these tests (ingestBody reads the runs and the tests only). */
function resultOf(tests: TestResult[], run: Partial<Run> = {}): Result {
  const n = (s: Status) => tests.filter((t) => t.status === s).length;
  const r = { id: "r1", passed: n("passed"), failed: n("failed"), flaky: n("flaky"), skipped: n("skipped"), durationMs: 1234.4, commit: null, ...run } as Run;
  return { runs: [r], tests } as unknown as Result;
}

describe("ingestBody: every fixture", () => {
  for (const [scenario, files] of Object.entries(SCENARIOS)) {
    it(`${scenario}: a body the endpoint accepts, the latest run's counts and tests, nothing else`, async () => {
      const result = await analyze(files.map((f, i) => fixture(f, T0 + i * 60_000)));
      const { body, runId, otherRuns, testsLeftOut, merged } = ingestBody(result, {
        suite: "e2e",
        commit: "0123456789abcdef0123456789abcdef01234567",
        runUrl: "https://github.com/example/app/actions/runs/42",
      });
      expect(endpointProblems(body)).toEqual([]);
      expect(testsLeftOut).toBeNull();
      const latest = result.runs[result.runs.length - 1]!;
      expect(runId).toBe(latest.id);
      expect(otherRuns).toBe(result.runs.length - 1);
      expect(body).toMatchObject({
        suite: "e2e",
        passed: latest.passed,
        failed: latest.failed,
        flaky: latest.flaky,
        commit_sha: "0123456789abcdef0123456789abcdef01234567",
        run_url: "https://github.com/example/app/actions/runs/42",
      });
      // The per-test shape the JSON export writes, cleaned: the fixtures need no cleaning beyond rounding.
      const exported = (JSON.parse(exportJson(result)) as { runs: { id: string; tests: { name: string; file: string; status: string; retries: number; duration_ms: number | null }[] }[] }).runs.find((r) => r.id === latest.id)!.tests;
      const expected = new Map<string, unknown>();
      for (const t of exported) {
        const e = { name: t.name.trim(), file: t.file.trim() || null, status: t.status, retries: Math.min(10, t.retries), duration_ms: t.duration_ms === null ? null : Math.round(t.duration_ms) };
        expected.set(`${e.file}\u0000${e.name}`, expected.get(`${e.file}\u0000${e.name}`) ?? e);
      }
      expect(body.tests!.length).toBe(expected.size);
      // No fixture holds the same name and file twice, so every exported test is sent as it is.
      expect(merged).toBe(0);
      expect(body.tests).toEqual([...expected.values()]);
      // No message, stack, group or report text: only the five fields per test.
      const text = JSON.stringify(body);
      for (const c of result.clusters) expect(text).not.toContain(c.display.slice(0, 40));
    });
  }

  it("a CI job read as one run: the body describes that run, nothing left over", async () => {
    const result = await analyze(SCENARIOS["playwright-shards"]!.map((f) => fixture(f)), { runs: "single" });
    const p = ingestBody(result, { suite: "e2e" });
    expect(p.otherRuns).toBe(0);
    expect(p.body.passed + p.body.failed + p.body.flaky).toBeGreaterThan(0);
    expect(p.body.tests!.length).toBe(result.tests.length);
  });

  it("is pure: the same body twice, and the result is untouched", async () => {
    const result = await analyze([fixture("junit/surefire-reruns.xml")], { runs: "single" });
    const before = JSON.stringify(result);
    expect(ingestBody(result, { suite: "x" })).toEqual(ingestBody(result, { suite: "x" }));
    expect(JSON.stringify(result)).toBe(before);
  });
});

describe("ingestBody: cleaning each entry to the endpoint's rules", () => {
  const NL = String.fromCharCode(10);
  const TAB = String.fromCharCode(9);
  const DEL = String.fromCharCode(127);
  const NUL = String.fromCharCode(0);

  it("control characters become spaces; text is trimmed; an empty file is null; an empty name gets a placeholder", () => {
    const { body } = ingestBody(
      resultOf([
        test({ name: `  line${NL}break${TAB}tab${DEL}del  `, file: ` e2e/a${NUL}.ts ` }),
        test({ name: "no file", file: "" }),
        test({ name: `${NL}${TAB} `, file: "x.ts" }),
      ]),
    );
    expect(body.tests).toEqual([
      { name: "line break tab del", file: "e2e/a .ts", status: "passed", retries: 0, duration_ms: 10 },
      { name: "no file", file: null, status: "passed", retries: 0, duration_ms: 10 },
      { name: "(unnamed test)", file: "x.ts", status: "passed", retries: 0, duration_ms: 10 },
    ]);
    expect(endpointProblems(body)).toEqual([]);
  });

  it("names and files are cut to 300 characters, never between the halves of a character, and trimmed after the cut", () => {
    const emoji = "\u{1F600}";
    const { body } = ingestBody(
      resultOf([
        test({ name: "n".repeat(299) + emoji + "tail", file: "f".repeat(400) }),
        test({ name: "a".repeat(299) + " b", file: "g".repeat(299) + " h" }),
      ]),
    );
    expect(body.tests![0]!.name).toBe("n".repeat(299));
    expect(body.tests![0]!.file).toBe("f".repeat(300));
    expect(body.tests![1]!.name).toBe("a".repeat(299));
    expect(body.tests![1]!.file).toBe("g".repeat(299));
    expect(endpointProblems(body)).toEqual([]);
  });

  it("half a character from the report (a lone surrogate, which the portal's database refuses) becomes U+FFFD", () => {
    const { body } = ingestBody(
      resultOf([
        test({ name: "a\ud800b", file: "x\udc00.ts" }),
        test({ name: "ok \u{1F600}", file: "\ud83d" }),
      ]),
      { suite: "s\udfff" },
    );
    expect(body.tests!.map((t) => [t.name, t.file])).toEqual([
      ["a�b", "x�.ts"],
      ["ok \u{1F600}", "�"],
    ]);
    expect(body.suite).toBe("s�");
    expect(endpointProblems(body)).toEqual([]);
  });

  it("names that repeat only after the cut to 300 are merged", () => {
    const p = ingestBody(resultOf([test({ name: "n".repeat(300) + "A", status: "passed" }), test({ name: "n".repeat(300) + "B", status: "failed" })]));
    expect(p.merged).toBe(1);
    expect(p.body.tests).toEqual([{ name: "n".repeat(300), file: "tests/a.spec.ts", status: "failed", retries: 0, duration_ms: 10 }]);
    expect(endpointProblems(p.body)).toEqual([]);
  });

  it("on a status tie the entry with more retries is kept, with its own retries and duration", () => {
    const p = ingestBody(
      resultOf([
        test({ name: "x", suite: "a", status: "passed", retries: 0, durationMs: 5 }),
        test({ name: "x", suite: "b", status: "passed", retries: 2, durationMs: 50 }),
        test({ name: "y", suite: "a", status: "flaky", retries: 1, durationMs: 7 }),
        test({ name: "y", suite: "b", status: "failed", retries: 3, durationMs: 70 }),
      ]),
    );
    expect(p.body.tests).toEqual([
      { name: "x", file: "tests/a.spec.ts", status: "passed", retries: 2, duration_ms: 50 },
      { name: "y", file: "tests/a.spec.ts", status: "failed", retries: 3, duration_ms: 70 },
    ]);
  });

  it("counts that are not finite numbers become 0", () => {
    const p = ingestBody(resultOf([test({ name: "a", retries: Number.POSITIVE_INFINITY })], { passed: Number.NaN, failed: Number.POSITIVE_INFINITY, flaky: -3, durationMs: Number.NaN }));
    expect(p.body).toMatchObject({ passed: 0, failed: 0, flaky: 0, duration_ms: null });
    expect(p.body.tests![0]!.retries).toBe(0);
    expect(endpointProblems(p.body)).toEqual([]);
  });

  it("retries are clamped to 0–10 (single-run merging can pass 10); durations are whole milliseconds ≥ 0", () => {
    const { body } = ingestBody(
      resultOf([
        test({ name: "a", status: "flaky", retries: 14, durationMs: 12.6 }),
        test({ name: "b", status: "failed", retries: -1, durationMs: -5 }),
        test({ name: "c", retries: 2.4, durationMs: null }),
        test({ name: "d", durationMs: Number.NaN }),
        test({ name: "e", durationMs: 9e15 }),
      ]),
    );
    expect(body.tests!.map((t) => [t.name, t.retries, t.duration_ms])).toEqual([
      ["a", 10, 13],
      ["b", 0, 0],
      ["c", 2, null],
      ["d", 0, null],
      ["e", 0, 2_147_483_647],
    ]);
    expect(body.duration_ms).toBe(1234);
    expect(endpointProblems(body)).toEqual([]);
  });

  it("the same name and file twice (two suites in one job) is sent once with the worse status, and counted", () => {
    const tests = [
      test({ name: "x", suite: "chrome", status: "passed" }),
      test({ name: "x", suite: "firefox", status: "failed", retries: 1 }),
      test({ name: "x", suite: "safari", status: "flaky" }),
      test({ name: "y", suite: "chrome", status: "skipped" }),
      test({ name: " y ", suite: "firefox", status: "passed" }),
      test({ name: "x", file: "other.ts", status: "passed" }),
      test({ name: "z", file: "", status: "passed" }),
      test({ name: "z", file: " ", status: "flaky" }),
    ];
    const p = ingestBody(resultOf(tests));
    expect(p.merged).toBe(4);
    expect(p.body.tests!.map((t) => [t.name, t.file, t.status])).toEqual([
      ["x", "tests/a.spec.ts", "failed"],
      ["y", "tests/a.spec.ts", "passed"],
      ["x", "other.ts", "passed"],
      ["z", null, "flaky"],
    ]);
    expect(endpointProblems(p.body)).toEqual([]);
  });
});

describe("ingestBody: the run's fields", () => {
  const one = resultOf([test({ name: "a" })], { commit: "abcdef1234567" });

  it("the suite is cleaned, cut to 200 characters, and 'tests' when empty", () => {
    expect(ingestBody(one, { suite: "  e2e\n " }).body.suite).toBe("e2e");
    expect(ingestBody(one, { suite: "s".repeat(250) }).body.suite).toHaveLength(200);
    expect(ingestBody(one, { suite: " \t " }).body.suite).toBe("tests");
    expect(ingestBody(one).body.suite).toBe("tests");
  });

  it("the commit: the CI's when it is a plain commit id, else the reports'", () => {
    expect(ingestBody(one).body.commit_sha).toBe("abcdef1234567");
    expect(ingestBody(one, { commit: "FEDCBA9876543210" }).body.commit_sha).toBe("fedcba9876543210");
    expect(ingestBody(one, { commit: "not a sha; rm -rf" }).body.commit_sha).toBe("abcdef1234567");
    expect(ingestBody(resultOf([test({ name: "a" })]), { commit: null }).body.commit_sha).toBeNull();
  });

  it("the run link: https only, at most 500 characters", () => {
    expect(ingestBody(one, { runUrl: "https://github.com/o/r/actions/runs/1" }).body.run_url).toBe("https://github.com/o/r/actions/runs/1");
    for (const bad of ["http://ci.example/1", "javascript:alert(1)", "https://a b", `https://x.example/${"p".repeat(500)}`, "", null, undefined]) {
      expect(ingestBody(one, { runUrl: bad }).body.run_url).toBeNull();
    }
  });

  it("a run that did not start: zero counts, no tests, still a body the endpoint takes", () => {
    const p = ingestBody(resultOf([], { durationMs: null }));
    expect(p.body).toEqual({ suite: "tests", passed: 0, failed: 0, flaky: 0, duration_ms: null, commit_sha: null, run_url: null, tests: [] });
    expect(endpointProblems(p.body)).toEqual([]);
  });

  it("no run at all (nothing readable): zero counts", () => {
    const p = ingestBody({ runs: [], tests: [] } as unknown as Result);
    expect(p.runId).toBeNull();
    expect(p.body.passed).toBe(0);
  });

  it("several runs (files named one by one): the latest, and how many were left out", async () => {
    const a = ctrf("a.json", [{ name: "only-in-a", status: "failed", message: "Error: boom" }], { start: T0 });
    const b = ctrf("b.json", [{ name: "only-in-b", status: "passed" }], { start: T0 + 60_000 });
    const result = await analyze([a, b]);
    const p = ingestBody(result);
    expect(p.otherRuns).toBe(1);
    expect(p.body.tests!.map((t) => t.name)).toEqual(["only-in-b"]);
    expect(p.body).toMatchObject({ passed: 1, failed: 0 });
  });
});

describe("ingestBody: the size limits (the counts alone)", () => {
  it("2,000 tests go; 2,001 leave the tests out", () => {
    const many = (n: number) => resultOf(Array.from({ length: n }, (_, i) => test({ name: `t${i}`, key: `k${i}` })));
    const ok = ingestBody(many(INGEST_LIMITS.maxTests));
    expect(ok.testsLeftOut).toBeNull();
    expect(ok.body.tests).toHaveLength(2000);
    expect(endpointProblems(ok.body)).toEqual([]);
    const over = ingestBody(many(INGEST_LIMITS.maxTests + 1));
    expect(over.testsLeftOut).toBe("too-many-tests");
    expect(over.body).not.toHaveProperty("tests");
    expect(over.body.passed).toBe(2001);
  });

  it("merged duplicates count once toward 2,000", () => {
    const tests = Array.from({ length: 2000 }, (_, i) => test({ name: `t${i}`, key: `k${i}` }));
    tests.push(test({ name: "t0", key: "dup", suite: "other" }));
    const p = ingestBody(resultOf(tests));
    expect(p.testsLeftOut).toBeNull();
    expect(p.merged).toBe(1);
  });

  it("the size check agrees with TextEncoder at the edge (emoji: 4 bytes, accents: 2)", () => {
    const name = (i: number) => `${i} ${"\u{1F600}".repeat(40)}${"é".repeat(100)}`;
    const make = (n: number) => resultOf(Array.from({ length: n }, (_, i) => test({ name: name(i), key: `k${i}` })));
    const bytes = (b: IngestBody) => new TextEncoder().encode(JSON.stringify(b)).length;
    let lastIn = 0;
    for (let n = 400; n <= 900; n += 1) {
      const p = ingestBody(make(n));
      if (p.testsLeftOut === null) {
        expect(bytes(p.body)).toBeLessThanOrEqual(INGEST_LIMITS.maxBodyBytes);
        lastIn = n;
      } else {
        expect(p.testsLeftOut).toBe("too-large");
        // One more test than the last body that fit passes 250,000 bytes.
        const fit = ingestBody(make(lastIn)).body;
        const entry = JSON.stringify({ name: name(lastIn), file: "tests/a.spec.ts", status: "passed", retries: 0, duration_ms: 10 });
        expect(bytes(fit) + new TextEncoder().encode(entry).length + 1).toBeGreaterThan(INGEST_LIMITS.maxBodyBytes);
        break;
      }
    }
    expect(lastIn).toBeGreaterThan(400);
    expect(lastIn).toBeLessThan(900);
  });

  it("a body over 250 KB (long names, multi-byte text) leaves the tests out", () => {
    const wide = "é".repeat(290); // 2 bytes each in UTF-8
    const tests = Array.from({ length: 600 }, (_, i) => test({ name: `${i} ${wide}`, key: `k${i}`, file: "f".repeat(250) }));
    const p = ingestBody(resultOf(tests));
    expect(p.testsLeftOut).toBe("too-large");
    expect(p.body).not.toHaveProperty("tests");
    expect(endpointProblems(p.body)).toEqual([]);
  });
});
